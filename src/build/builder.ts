/**
 * Build service. Turns an approved quote route into wallet steps:
 *   1. approve(Permit2, exact amount)      only if the ERC-20 allowance to Permit2 is short
 *   2. Permit2 PermitSingle typed data     only if the Permit2 allowance to the router is short or expiring
 *   3. the swap transaction                after finalize; validated and simulated before it is returned
 * Kerb never holds keys; every step is signed in the user's wallet.
 */
import { encodeFunctionData, getAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { randomUUID } from 'node:crypto';
import { rhcClient } from '../chain/clients';
import { erc20Abi, permit2Abi } from '../chain/abis';
import { ADDR, RHC_CHAIN_ID, USDG_DECIMALS } from '../config/constants';
import { env } from '../config/env';
import { findListing } from '../config/registry';
import { assertRobinhoodCanonical } from '../chain/canonical';
import { readConversion } from '../issuers/conversions';
import { getQuoteById } from '../db/repo';
import { enumerateRoutes, routeKey as routeKeyOf, type RoutePlan } from '../venues/plan';
import { quotePlan } from '../venues/routes';
import { checkPriceImpact, freshShareMarkMid, QuoteError, REFERENCE_UNAVAILABLE_MSG, resolveChainlinkBackupRef, type RouteOption } from '../quote/engine';
import { blockedReference, minimumMessage, protectedMinimum } from '../quote/protection';
import { getShareMark } from '../marks/robinhood';
import { premiumBps, pricePerShare, raw, sharesPerToken, toShares, toTokenAmount } from '../normalize/units';
import { encodeSwap, payloadHash, permitTypedData, type PermitSingle, type SwapIntent } from './encode';
import { validateTx } from './validate';

export const PERMIT_TTL_S = 30 * 60;
export const TX_DEADLINE_S = 10 * 60;

export class BuildError extends Error {
  constructor(public code: string, message: string, public status = 400, options?: ErrorOptions) { super(message, options); }
}

export function planFromOption(opt: Pick<RouteOption, 'listingId' | 'routeKey'> & { side?: 'buy' | 'sell' }, side?: 'buy' | 'sell'): RoutePlan {
  const found = findListing(opt.listingId);
  if (!found) throw new BuildError('LISTING_NOT_ENABLED', `listing ${opt.listingId} is not enabled`);
  const s = side ?? (opt.routeKey.startsWith('sell|') ? 'sell' : 'buy');
  const plan = enumerateRoutes(found.ticker, found.listing, s).find((p) => routeKeyOf(p) === opt.routeKey);
  if (!plan) throw new BuildError('ROUTE_NOT_ALLOWED', 'route is no longer in the verified registry');
  return plan;
}

export type Step =
  | { kind: 'approve'; description: string; tx: { chainId: number; from: Address; to: Address; data: Hex; value: '0' } }
  | { kind: 'permit'; description: string; typedData: ReturnType<typeof permitTypedData> }
  | { kind: 'swap'; description: string; tx: { chainId: number; from: Address; to: Address; data: Hex; value: '0'; gas: string | null }; payloadHash: Hex };

export interface BuildRecord {
  buildId: string;
  quoteId: string;
  routeId: string;
  user: Address;
  side: 'buy' | 'sell';
  listingId: string;
  routeKey: string;
  tokenIn: Address;
  tokenOut: Address;
  totalIn: string;
  swapIn: string;
  minOut: string;
  feeBps: number;
  feeRaw: string;
  feeRecipient: Address | null;
  permit: PermitSingle | null;
  status: 'awaiting_approval' | 'awaiting_permit' | 'ready' | 'submitted' | 'expired';
  tx: { to: Address; data: Hex; value: '0'; gas: string | null } | null;
  payloadHash: Hex | null;
  createdAt: string;
  expiresAt: string;
  eligibilitySnapshot: string;
  normalizationVersion: string;
}

const jsonPermit = (p: PermitSingle) => ({ ...p, details: { ...p.details, amount: p.details.amount }, sigDeadline: p.sigDeadline });

/** Read what the wallet still needs before a swap can execute. */
export async function readAllowances(user: Address, token: Address) {
  const c = rhcClient();
  const [bal, erc20Allow, p2, eth] = await Promise.all([
    c.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [user] }),
    c.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [user, ADDR.permit2] }),
    c.readContract({ address: ADDR.permit2, abi: permit2Abi, functionName: 'allowance', args: [user, token, ADDR.universalRouter] }),
    c.getBalance({ address: user }),
  ]);
  return { balance: bal, erc20ToPermit2: erc20Allow, permit2: { amount: p2[0], expiration: Number(p2[1]), nonce: Number(p2[2]) }, eth };
}

/** Re-quote the exact route; refuse if the pool can no longer deliver the approved minimum or strays past sanity bounds. */
export async function requoteGuard(plan: RoutePlan, swapIn: bigint, minOut: bigint, side: 'buy' | 'sell', feeBps: number, option: RouteOption) {
  const q = await quotePlan(plan, swapIn).catch((cause: unknown) => {
    throw new BuildError('NO_ROUTE', 'the route no longer quotes; request a fresh quote', 409, { cause });
  });
  const userGets = side === 'buy' ? q.amountOut : q.amountOut - (q.amountOut * BigInt(feeBps)) / 10_000n;
  if (userGets < minOut) throw new BuildError('PRICE_MOVED', 'the price moved past your minimum; request a fresh quote', 409);
  if (swapIn <= 0n || q.amountOut <= 0n) {
    throw new BuildError('NO_ROUTE', 'the route no longer quotes; request a fresh quote', 409);
  }
  const found = findListing(option.listingId);
  if (!found) throw new BuildError('LISTING_NOT_ENABLED', 'listing is no longer verified', 409);
  const m = sharesPerToken(option.sharesPerToken);
  const execPx = side === 'buy'
    ? toTokenAmount(raw(swapIn), USDG_DECIMALS).div(toShares(raw(q.amountOut), found.listing.decimals, m))
    : toTokenAmount(raw(q.amountOut), USDG_DECIMALS).div(toShares(raw(swapIn), found.listing.decimals, m));
  const ref = await getShareMark(found.ticker.ticker);
  const blocked = blockedReference(ref, env().POOL_SANITY_BPS);
  if (blocked) throw new BuildError(blocked.code, blocked.message, 409);
  let effectiveRefMid = freshShareMarkMid(ref);
  if (!effectiveRefMid) {
    effectiveRefMid = await resolveChainlinkBackupRef(found.ticker);
  }
  if (!effectiveRefMid) {
    if (!env().DATA_ONLY) {
      throw new BuildError('REFERENCE_UNAVAILABLE', REFERENCE_UNAVAILABLE_MSG, 503);
    }
  } else {
    const prem = premiumBps(pricePerShare(execPx), effectiveRefMid);
    if (prem === null) {
      if (!env().DATA_ONLY) {
        throw new BuildError('REFERENCE_UNAVAILABLE', REFERENCE_UNAVAILABLE_MSG, 503);
      }
    } else if (Math.abs(prem) > env().POOL_SANITY_BPS) {
      throw new BuildError('PRICE_SANITY_FAILED', `Execution price is ${prem} bps from the reference price; refusing.`, 409);
    }
  }
  if (effectiveRefMid && !protectedMinimum(side, side === 'buy' ? BigInt(option.totalInRaw) : swapIn,
      minOut, found.listing.decimals, m, effectiveRefMid, env().POOL_SANITY_BPS)) {
    throw new BuildError('UNSAFE_MINIMUM', minimumMessage, 409);
  }
  try {
    await checkPriceImpact(plan, swapIn, q.amountOut, found.listing, m, effectiveRefMid, execPx);
  } catch (cause) {
    if (cause instanceof QuoteError) {
      throw new BuildError(cause.code, cause.message, cause.code === 'REFERENCE_UNAVAILABLE' ? 503 : 409, { cause });
    }
    throw cause;
  }
  return q;
}

export function newBuild(args: {
  quoteId: string; opt: RouteOption; side: 'buy' | 'sell'; user: Address; eligibilitySnapshot: string; ttlMs: number;
}): BuildRecord {
  const { opt } = args;
  return {
    buildId: `b_${randomUUID()}`,
    quoteId: args.quoteId,
    routeId: opt.routeId,
    user: getAddress(args.user),
    side: args.side,
    listingId: opt.listingId,
    routeKey: opt.routeKey,
    tokenIn: opt.tokenIn,
    tokenOut: opt.tokenOut,
    totalIn: opt.totalInRaw,
    swapIn: opt.swapInRaw,
    minOut: opt.minOutRaw,
    feeBps: opt.kerbFee.bps,
    feeRaw: opt.kerbFee.raw,
    feeRecipient: opt.kerbFee.bps > 0 ? opt.kerbFee.recipient : null,
    permit: null,
    status: 'awaiting_approval',
    tx: null,
    payloadHash: null,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + args.ttlMs).toISOString(),
    eligibilitySnapshot: args.eligibilitySnapshot,
    normalizationVersion: opt.conversion.normalizationVersion,
  };
}

async function checkIssuerState(b: BuildRecord) {
  const found = findListing(b.listingId);
  if (!found || !found.listing.verified) throw new BuildError('LISTING_NOT_ENABLED', 'listing is no longer verified', 409);
  const quote = await getQuoteById(b.quoteId);
  const option = quote?.routes.find((r) => r.routeId === b.routeId && r.listingId === b.listingId && r.routeKey === b.routeKey);
  if (!option) throw new BuildError('QUOTE_NOT_FOUND', 'original quote is unavailable; request a fresh quote', 409);
  const rh = found.ticker.listings.find((l) => l.issuer === 'robinhood');
  if (!rh) throw new BuildError('LISTING_NOT_ENABLED', 'route token is unavailable', 409);
  await assertRobinhoodCanonical(rhcClient(), rh.address);
  const [symbol, decimals] = await Promise.all([
    rhcClient().readContract({ address: rh.address, abi: erc20Abi, functionName: 'symbol' }),
    rhcClient().readContract({ address: rh.address, abi: erc20Abi, functionName: 'decimals' }),
  ]);
  if (symbol !== rh.symbol || decimals !== rh.decimals) throw new BuildError('LISTING_NOT_ENABLED', 'route token identity changed', 409);
  for (const listing of found.listing.issuer === 'robinhood' ? [found.listing] : [found.listing, rh]) {
    const conversion = await readConversion(listing, true).catch((cause: unknown) => {
      throw new BuildError('CONVERSION_READ_FAILED', 'Could not verify issuer conversion and controls; try again later', 503, { cause });
    });
    if (conversion.paused) throw new BuildError('TOKEN_PAUSED', 'issuer has paused a route token', 409);
    if (conversion.pending) throw new BuildError('CORPORATE_ACTION_PENDING', 'issuer has a pending conversion change; request a fresh quote after it takes effect', 409);
    if (listing.address === found.listing.address &&
        (conversion.normalizationVersion !== option.conversion.normalizationVersion || !conversion.sharesPerToken.eq(option.sharesPerToken))) {
      throw new BuildError('CONVERSION_CHANGED', 'issuer conversion changed; request a fresh quote', 409);
    }
  }
  return option;
}

/** Compute the steps the wallet must take now. Mutates and returns the build record. */
export async function prepareSteps(b: BuildRecord): Promise<{ build: BuildRecord; steps: Step[] }> {
  const option = await checkIssuerState(b);
  const plan = planFromOption({ listingId: b.listingId, routeKey: b.routeKey }, b.side);
  await requoteGuard(plan, BigInt(b.swapIn), BigInt(b.minOut), b.side, b.feeBps, option);
  const now = Math.floor(Date.now() / 1000);
  const totalIn = BigInt(b.totalIn);
  const a = await readAllowances(b.user, b.tokenIn);
  if (a.balance < totalIn) throw new BuildError('INSUFFICIENT_BALANCE', `wallet holds ${a.balance} of ${b.tokenIn}, needs ${totalIn}`);
  if (a.eth === 0n) throw new BuildError('NO_GAS', 'wallet has no ETH on Robinhood Chain for gas');

  b.tx = null;
  b.payloadHash = null;
  const steps: Step[] = [];
  if (a.erc20ToPermit2 < totalIn) {
    b.status = 'awaiting_approval';
    steps.push({
      kind: 'approve',
      description: `Allow Permit2 to move exactly this trade's amount of ${b.tokenIn === ADDR.usdg ? 'USDG' : 'the token'} (not unlimited).`,
      tx: { chainId: RHC_CHAIN_ID, from: b.user, to: b.tokenIn, value: '0', data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ADDR.permit2, totalIn] }) },
    });
  }
  const p2ok = a.permit2.amount >= totalIn && a.permit2.expiration > now + 120;
  if (!p2ok) {
    const permit: PermitSingle = {
      details: { token: b.tokenIn, amount: totalIn, expiration: now + PERMIT_TTL_S, nonce: a.permit2.nonce },
      spender: ADDR.universalRouter,
      sigDeadline: BigInt(now + PERMIT_TTL_S),
    };
    b.permit = permit;
    if (!steps.length) b.status = 'awaiting_permit';
    steps.push({ kind: 'permit', description: 'Sign a Permit2 message letting the Uniswap router spend this amount for 30 minutes.', typedData: permitTypedData(permit) });
  } else {
    b.permit = null;
    if (!steps.length) b.status = 'ready';
  }
  return { build: b, steps };
}

/** Build, validate and simulate the final swap transaction. */
export async function finalizeSwap(b: BuildRecord, permitSignature: Hex | null): Promise<{ build: BuildRecord; step: Extract<Step, { kind: 'swap' }> }> {
  const option = await checkIssuerState(b);
  const plan = planFromOption({ listingId: b.listingId, routeKey: b.routeKey }, b.side);
  const now = Math.floor(Date.now() / 1000);
  let permit: SwapIntent['permit'];
  if (b.permit) {
    if (!permitSignature) throw new BuildError('PERMIT_SIGNATURE_REQUIRED', 'sign the Permit2 message first');
    const typedData = permitTypedData(b.permit);
    const signer = await recoverTypedDataAddress({ ...typedData, signature: permitSignature }).catch(() => null);
    if ((!signer || signer.toLowerCase() !== b.user.toLowerCase()) &&
        !(await rhcClient().verifyTypedData({ address: b.user, ...typedData, message: { ...typedData.message }, signature: permitSignature }))) {
      throw new BuildError('BAD_PERMIT_SIGNATURE', 'permit was not signed by the trading wallet');
    }
    if (Number(b.permit.sigDeadline) <= now) throw new BuildError('PERMIT_EXPIRED', 'permit expired; rebuild');
    permit = { permit: b.permit, signature: permitSignature };
  }
  const intent: SwapIntent = {
    side: b.side, user: b.user, plan, totalIn: BigInt(b.totalIn), swapIn: BigInt(b.swapIn), minOut: BigInt(b.minOut),
    feeBps: b.feeBps, feeRaw: BigInt(b.feeRaw), feeRecipient: b.feeRecipient, deadline: BigInt(now + TX_DEADLINE_S), permit,
  };
  await requoteGuard(plan, intent.swapIn, intent.minOut, b.side, b.feeBps, option);
  const { data } = encodeSwap(intent);
  validateTx({ chainId: RHC_CHAIN_ID, to: ADDR.universalRouter, value: 0n, data }, {
    chainId: RHC_CHAIN_ID, user: b.user, side: b.side, plan, totalIn: intent.totalIn, minOut: intent.minOut,
    feeBps: b.feeBps, feeRaw: intent.feeRaw, feeRecipient: b.feeRecipient, maxDeadlineSeconds: PERMIT_TTL_S, nowSeconds: now,
  });
  const gas = await simulate(b.user, data);
  const hash = payloadHash({ chainId: RHC_CHAIN_ID, from: b.user, to: ADDR.universalRouter, value: 0n, data });
  b.tx = { to: ADDR.universalRouter, data, value: '0', gas: gas ? ((gas * 13n) / 10n).toString() : null };
  b.payloadHash = hash;
  b.status = 'ready';
  return {
    build: b,
    step: { kind: 'swap', description: 'Review and sign the swap in your wallet.', tx: { chainId: RHC_CHAIN_ID, from: b.user, ...b.tx }, payloadHash: hash },
  };
}

/** Simulate the exact transaction from the actual recipient without overriding token state. */
async function simulate(user: Address, data: Hex): Promise<bigint | null> {
  const c = rhcClient();
  try {
    await c.call({ account: user, to: ADDR.universalRouter, data, value: 0n });
    return await c.estimateGas({ account: user, to: ADDR.universalRouter, data, value: 0n }).catch(() => null);
  } catch (e: unknown) {
    throw new BuildError('SIMULATION_FAILED', 'swap simulation failed: recipient restrictions or current chain state could not be verified', 422, { cause: e });
  }
}

export { jsonPermit };
