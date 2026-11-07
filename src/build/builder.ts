/**
 * Build service. Turns an approved quote route into wallet steps:
 *   1. approve(Permit2, exact amount)      only if the ERC-20 allowance to Permit2 is short
 *   2. Permit2 PermitSingle typed data     only if the Permit2 allowance to the router is short or expiring
 *   3. the swap transaction                after finalize; validated and simulated before it is returned
 * Kerb never holds keys; every step is signed in the user's wallet.
 */
import { encodeFunctionData, getAddress, parseEther, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { randomUUID } from 'node:crypto';
import { rhcClient } from '../chain/clients';
import { erc20Abi, permit2Abi } from '../chain/abis';
import { tokenOverride } from '../chain/overrides';
import { ADDR, RHC_CHAIN_ID } from '../config/constants';
import { env } from '../config/env';
import { findListing } from '../config/registry';
import { enumerateRoutes, quotePlan, type RoutePlan } from '../venues/routes';
import type { RouteOption } from '../quote/engine';
import { encodeSwap, payloadHash, permitTypedData, type PermitSingle, type SwapIntent } from './encode';
import { validateTx } from './validate';

export const PERMIT_TTL_S = 30 * 60;
export const TX_DEADLINE_S = 10 * 60;

export class BuildError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

export function planFromOption(opt: Pick<RouteOption, 'listingId' | 'routeKey'> & { side?: 'buy' | 'sell' }, side?: 'buy' | 'sell'): RoutePlan {
  const found = findListing(opt.listingId);
  if (!found) throw new BuildError('LISTING_NOT_ENABLED', `listing ${opt.listingId} is not enabled`);
  const s = side ?? (opt.routeKey.startsWith('sell|') ? 'sell' : 'buy');
  const plan = enumerateRoutes(found.ticker, found.listing, s).find((p) => routeKeyOf(p) === opt.routeKey);
  if (!plan) throw new BuildError('ROUTE_NOT_ALLOWED', 'route is no longer in the verified registry');
  return plan;
}

// local import to avoid a cycle in tests
import { routeKey as routeKeyOf } from '../venues/routes';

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

/** Re-quote the exact route; refuse if the pool can no longer deliver the approved minimum. */
export async function requoteGuard(plan: RoutePlan, swapIn: bigint, minOut: bigint, side: 'buy' | 'sell', feeBps: number) {
  const q = await quotePlan(plan, swapIn).catch(() => null);
  if (!q) throw new BuildError('NO_ROUTE', 'the route no longer quotes; request a fresh quote', 409);
  const userGets = side === 'buy' ? q.amountOut : q.amountOut - (q.amountOut * BigInt(feeBps)) / 10_000n;
  if (userGets < minOut) throw new BuildError('PRICE_MOVED', 'the price moved past your minimum; request a fresh quote', 409);
  return q;
}

export function newBuild(args: {
  quoteId: string; opt: RouteOption; side: 'buy' | 'sell'; user: Address; eligibilitySnapshot: string; ttlMs: number;
}): BuildRecord {
  const e = env();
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
    feeRecipient: e.KERB_FEE_BPS > 0 ? e.KERB_FEE_RECIPIENT! : null,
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

/** Compute the steps the wallet must take now. Mutates and returns the build record. */
export async function prepareSteps(b: BuildRecord): Promise<{ build: BuildRecord; steps: Step[] }> {
  const now = Math.floor(Date.now() / 1000);
  const totalIn = BigInt(b.totalIn);
  const a = await readAllowances(b.user, b.tokenIn);
  if (a.balance < totalIn) throw new BuildError('INSUFFICIENT_BALANCE', `wallet holds ${a.balance} of ${b.tokenIn}, needs ${totalIn}`);
  if (a.eth === 0n) throw new BuildError('NO_GAS', 'wallet has no ETH on Robinhood Chain for gas');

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
  const plan = planFromOption({ listingId: b.listingId, routeKey: b.routeKey }, b.side);
  const now = Math.floor(Date.now() / 1000);
  let permit: SwapIntent['permit'];
  if (b.permit) {
    if (!permitSignature) throw new BuildError('PERMIT_SIGNATURE_REQUIRED', 'sign the Permit2 message first');
    const signer = await recoverTypedDataAddress({ ...(permitTypedData(b.permit) as any), signature: permitSignature });
    if (signer.toLowerCase() !== b.user.toLowerCase()) throw new BuildError('BAD_PERMIT_SIGNATURE', 'permit was not signed by the trading wallet');
    if (Number(b.permit.sigDeadline) <= now) throw new BuildError('PERMIT_EXPIRED', 'permit expired; rebuild');
    permit = { permit: b.permit, signature: permitSignature };
  }
  const intent: SwapIntent = {
    side: b.side, user: b.user, plan, totalIn: BigInt(b.totalIn), swapIn: BigInt(b.swapIn), minOut: BigInt(b.minOut),
    feeBps: b.feeBps, feeRaw: BigInt(b.feeRaw), feeRecipient: b.feeRecipient, deadline: BigInt(now + TX_DEADLINE_S), permit,
  };
  await requoteGuard(plan, intent.swapIn, intent.minOut, b.side, b.feeBps);
  const { data } = encodeSwap(intent);
  validateTx({ chainId: RHC_CHAIN_ID, to: ADDR.universalRouter, value: 0n, data }, {
    chainId: RHC_CHAIN_ID, user: b.user, side: b.side, plan, totalIn: intent.totalIn, minOut: intent.minOut,
    feeBps: b.feeBps, feeRaw: intent.feeRaw, feeRecipient: b.feeRecipient, maxDeadlineSeconds: PERMIT_TTL_S, nowSeconds: now,
  });
  const gas = await simulate(b.user, data, plan.tokenIn, intent.totalIn);
  const hash = payloadHash({ chainId: RHC_CHAIN_ID, from: b.user, to: ADDR.universalRouter, value: 0n, data });
  b.tx = { to: ADDR.universalRouter, data, value: '0', gas: gas ? ((gas * 13n) / 10n).toString() : null };
  b.payloadHash = hash;
  b.status = 'ready';
  return {
    build: b,
    step: { kind: 'swap', description: 'Review and sign the swap in your wallet.', tx: { chainId: RHC_CHAIN_ID, from: b.user, ...b.tx }, payloadHash: hash },
  };
}

/**
 * Simulate from the user's address on current state. If the ERC-20 approval to Permit2 is still pending
 * (the user just sent it), simulate with that approval overridden so the user is not blocked on inclusion;
 * the wallet's own estimate will catch a still-missing approval.
 */
async function simulate(user: Address, data: Hex, tokenIn: Address, totalIn: bigint): Promise<bigint | null> {
  const c = rhcClient();
  try {
    await c.call({ account: user, to: ADDR.universalRouter, data, value: 0n });
    return await c.estimateGas({ account: user, to: ADDR.universalRouter, data, value: 0n }).catch(() => null);
  } catch (first: any) {
    try {
      const o = await tokenOverride(c, tokenIn, user, await c.readContract({ address: tokenIn, abi: erc20Abi, functionName: 'balanceOf', args: [user] }), [{ spender: ADDR.permit2, amount: totalIn }]);
      await c.call({ account: user, to: ADDR.universalRouter, data, value: 0n, stateOverride: [o] });
      return null;
    } catch (e: any) {
      throw new BuildError('SIMULATION_FAILED', `swap simulation reverted: ${e.shortMessage ?? first.shortMessage ?? 'unknown'}`, 422);
    }
  }
}

export const _parseEther = parseEther;
export { jsonPermit };
