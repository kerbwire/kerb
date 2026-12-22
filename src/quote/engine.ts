/**
 * Comparison engine. For one ticker, quote every verified issuer listing over every verified route, convert to
 * underlying shares exactly once, and rank:
 *   buy  -> net underlying shares received per total dollar spent (Kerb fee and gas included)
 *   sell -> net dollars received per underlying share sold (Kerb fee and gas deducted)
 * A price comparison never implies the issuers grant the same legal rights; every option carries its issuer.
 */
import { parseUnits, type Address } from 'viem';
import { randomUUID } from 'node:crypto';
import { blockedReference, currentObservation, minimumMessage, protectedMinimum } from './protection';
import { env, effectiveFeeBps } from '../config/env';
import { ADDR, USDG_DECIMALS } from '../config/constants';
import { getTicker, listingId, type Listing, type TickerEntry } from '../config/registry';
import { enumerateRoutes, routeKey, type RoutePlan, type Side } from '../venues/plan';
import { quotePlan } from '../venues/routes';
import { readConversion, type ConversionState } from '../issuers/conversions';
import { getShareMark, getAsset, type ShareMark } from '../marks/robinhood';
import { readTokenMark, ethUsd, type TokenMark } from '../marks/chainlink';
import { rhcClient } from '../chain/clients';
import {
  Decimal, applySlippage, feeOf, fromTokenAmount, perTokenToPerShare, premiumBps, pricePerShare, raw, sharesToRaw, toShares, toTokenAmount,
  type PricePerShare, type Shares, NormalizationError,
} from '../normalize/units';

export type Flag =
  | 'CORPORATE_ACTION_PENDING' | 'REFERENCE_STALE' | 'REFERENCE_UNAVAILABLE' | 'PREMIUM_HIGH' | 'DISCOUNT_HIGH'
  | 'IMPACT_HIGH' | 'REFERENCE_SPREAD' | 'TRADING_HALT' | 'ISSUER_SESSION_CLOSED' | 'ONDO_COMPLIANCE_CHECKED_ON_TRANSFER';

export type RefusalCode =
  | 'NORMALIZATION_UNVERIFIED' | 'TOKEN_PAUSED' | 'NO_ROUTE' | 'PRICE_SANITY_FAILED' | 'IMPACT_TOO_HIGH' | 'IMPACT_CHECK_FAILED'
  | 'UNSAFE_MINIMUM' | 'AMOUNT_TOO_LARGE' | 'AMOUNT_TOO_SMALL' | 'CONVERSION_READ_FAILED' | 'TICKER_NOT_ENABLED';

export interface QuoteRequest {
  ticker: string;
  side: Side;
  /** buy: USD (USDG) to spend including the Kerb fee. sell: underlying shares to sell. */
  amount: string;
  slippageBps?: number;
}

export interface RouteOption {
  routeId: string;
  listingId: string;
  issuer: Listing['issuer'];
  symbol: string;
  token: Address;
  decimals: number;
  routeLabel: string;
  routeKey: string;
  tokenIn: Address;
  tokenOut: Address;
  /** Raw integer strings. */
  totalInRaw: string;        // what leaves the wallet (buy: USDG incl. fee; sell: tokens)
  swapInRaw: string;         // what goes into the pools
  expectedOutRaw: string;    // pool output (buy: tokens; sell: gross USDG)
  minOutRaw: string;         // slippage-protected minimum the user receives (buy: tokens; sell: net USDG)
  kerbFee: { bps: number; raw: string; usd: string; token: Address; recipient: Address | null };
  /** Human decimals. */
  sharesPerToken: string;
  expectedShares: string;
  minShares: string;
  expectedNetUsd: string | null;   // sell only
  minNetUsd: string | null;        // sell only
  execPricePerShare: string;       // pool execution price, excluding Kerb fee and gas
  allInPricePerShare: string | null; // including Kerb fee and gas; null if gas cannot be priced
  gas: { units: string; eth: string; usd: string | null };
  premiumBps: number | null;
  impactBps: number | null;
  score: string | null;
  flags: Flag[];
  conversion: { source: string; readAt: string; normalizationVersion: string; pending: ConversionState['pending'] };
}

export interface Refusal { listingId: string; symbol: string; issuer: string; code: RefusalCode; detail: string }

export interface Quote {
  quoteId: string;
  ticker: string;
  name: string;
  side: Side;
  amount: string;
  slippageBps: number;
  createdAt: string;
  expiresAt: string;
  routes: RouteOption[];
  refusals: Refusal[];
  reference: { source: string; basis: 'per_share'; bid: string; ask: string; mid: string; generatedAt: string; staleSeconds: number } | null;
  chainlink: { listingId: string; basis: 'per_token'; price: string; updatedAt: string; staleSeconds: number }[];
  disclosures: string[];
}

export const QUOTE_TTL_MS = 30_000;
const GAS_OVERHEAD = 140_000n; // permit + fee transfer + settle/sweep around the swap
export const REF_STALE_S = 15 * 60;
export const CHAINLINK_BACKUP_STALE_S = 3600;
export const REFERENCE_UNAVAILABLE_MSG = 'Fresh underlying reference price is required for executable quotes; try again later.';

export function freshShareMarkMid(ref: ShareMark | null): PricePerShare | null {
  if (!ref || !Number.isFinite(ref.staleSeconds) || ref.staleSeconds < 0 || ref.staleSeconds > REF_STALE_S ||
      !currentObservation(ref.generatedAt, REF_STALE_S)) return null;
  const mid = pricePerShare(ref.mid);
  return mid.isFinite() && mid.gt(0) ? mid : null;
}

/** Resolve a fresh per-share backup reference from the ticker's RHC Chainlink token feed divided by Robinhood sharesPerToken. */
export async function resolveChainlinkBackupRef(
  t: TickerEntry,
  preReadMarks?: Map<string, TokenMark | null>,
  preReadConversions?: Map<string, ConversionState>,
): Promise<PricePerShare | null> {
  for (const l of t.listings) {
    if (l.issuer !== 'robinhood') continue;
    const lid = listingId(l);
    const m = preReadMarks?.has(lid) ? preReadMarks.get(lid)! : await readTokenMark(l.chainlinkFeed);
    preReadMarks?.set(lid, m);
    if (!m || !Number.isFinite(m.staleSeconds) || m.staleSeconds < 0 || m.staleSeconds > CHAINLINK_BACKUP_STALE_S ||
        !currentObservation(m.updatedAt, CHAINLINK_BACKUP_STALE_S) || !m.price.isFinite() || m.price.lte(0)) {
      continue;
    }
    let conv: ConversionState | null = preReadConversions?.get(lid) ?? null;
    if (!conv) {
      conv = await readConversion(l).catch(() => null);
      if (conv) preReadConversions?.set(lid, conv);
    }
    if (!conv || conv.pending || conv.paused) continue;
    const perShare = perTokenToPerShare(m.price, conv.sharesPerToken);
    if (perShare.isFinite() && perShare.gt(0)) return perShare;
  }
  return null;
}

// Created once per information board. Never share inputs with executable quotes.
export function boardReads() {
  let gas: Promise<[bigint, number | null]> | undefined;
  const marks = new Map<string, { at: number; pending: Promise<ShareMark | null> }>();
  return {
    gas: () => gas ??= Promise.all([rhcClient().getGasPrice(), ethUsd()]),
    mark(ticker: string) {
      const hit = marks.get(ticker);
      if (hit && Date.now() - hit.at < 5_000) {
        return hit.pending.then(ref => ref && ({
          ...ref, staleSeconds: Math.max(ref.staleSeconds, Math.round((Date.now() - Date.parse(ref.generatedAt)) / 1000)),
        }));
      }
      const pending = getShareMark(ticker);
      marks.set(ticker, { at: Date.now(), pending });
      return pending;
    },
  };
}

export async function getQuote(req: QuoteRequest, board?: ReturnType<typeof boardReads>): Promise<Quote> {
  const e = env();
  const t = getTicker(req.ticker);
  if (!t) throw new QuoteError('TICKER_NOT_ENABLED', `${req.ticker} is not enabled`);
  const slippageBps = req.slippageBps ?? e.DEFAULT_SLIPPAGE_BPS;
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 500) throw new QuoteError('BAD_SLIPPAGE', 'slippage must be 1-500 bps');

  const amount = new Decimal(req.amount);
  if (!amount.isFinite() || amount.lte(0)) throw new QuoteError('AMOUNT_TOO_SMALL', 'amount must be positive');

  if (req.side === 'buy' && amount.gt(e.MAX_TRADE_USD)) throw new QuoteError('AMOUNT_TOO_LARGE', `max ${e.MAX_TRADE_USD} USD per trade`);
  if (req.side === 'buy' && amount.lt(1)) throw new QuoteError('AMOUNT_TOO_SMALL', 'minimum 1 USD');

  const started = Date.now();
  const shared = e.DATA_ONLY ? board : undefined;
  const [ref, [gasPrice, ethPx]] = await Promise.all([
    shared ? shared.mark(t.ticker) : getShareMark(t.ticker),
    shared ? shared.gas() : Promise.all([rhcClient().getGasPrice(), ethUsd()]),
  ]);
  const blocked = blockedReference(ref, e.POOL_SANITY_BPS);
  if (!e.DATA_ONLY && blocked) throw new QuoteError(blocked.code, blocked.message, { status: 409 });
  const refMid = freshShareMarkMid(ref);
  const chainlinkMarks = new Map<string, TokenMark | null>();
  const rhConversions = new Map<string, ConversionState>();
  let effectiveRefMid: PricePerShare | null = refMid;
  if (!e.DATA_ONLY && !effectiveRefMid) {
    effectiveRefMid = await resolveChainlinkBackupRef(t, chainlinkMarks, rhConversions);
    if (!effectiveRefMid) {
      throw new QuoteError('REFERENCE_UNAVAILABLE', REFERENCE_UNAVAILABLE_MSG);
    }
  }
  if (req.side === 'sell' && effectiveRefMid && amount.mul(effectiveRefMid).gt(e.MAX_TRADE_USD)) {
    throw new QuoteError('AMOUNT_TOO_LARGE', `max ${e.MAX_TRADE_USD} USD per trade`);
  }

  const routes: RouteOption[] = [];
  const refusals: Refusal[] = [];
  const rhAsset = await getAsset(t.listings[0].address).catch(() => undefined);

  await Promise.all(t.listings.map(async (listing) => {
    const lid = listingId(listing);
    const refuse = (code: RefusalCode, detail: string) => refusals.push({ listingId: lid, symbol: listing.symbol, issuer: listing.issuer, code, detail });
    let conv: ConversionState;
    try {
      conv = rhConversions.get(lid) ?? await readConversion(listing);
    } catch (err) {
      if (err instanceof NormalizationError && err.code === 'NORMALIZATION_UNVERIFIED') return refuse('NORMALIZATION_UNVERIFIED', 'Shares-per-token for this issuer token could not be verified on-chain, so it is not comparable or executable.');
      return refuse('CONVERSION_READ_FAILED', 'Could not verify shares-per-token; try again later.');
    }
    if (conv.paused) return refuse('TOKEN_PAUSED', 'The issuer has paused this token.');

    const plans = enumerateRoutes(t, listing, req.side);
    if (!plans.length) return refuse('NO_ROUTE', 'No verified pool route for this listing.');

    const results = await Promise.all(plans.map((p) => priceRoute(t, listing, p, conv, req, amount, slippageBps, effectiveRefMid, refMid, ref, gasPrice, ethPx).catch((err) => ({ error: err as Error, plan: p }))));
    const good = results.filter((r): r is RouteOption => !('error' in r));
    const bad = results.filter((r): r is { error: Error; plan: RoutePlan } => 'error' in r);
    if (!good.length) {
      const refUnavailable = bad.find((b) => b.error instanceof QuoteError && b.error.code === 'REFERENCE_UNAVAILABLE');
      if (refUnavailable) throw refUnavailable.error;
      const sanity = bad.find((b) => b.error instanceof QuoteError && ['PRICE_SANITY_FAILED', 'IMPACT_TOO_HIGH', 'IMPACT_CHECK_FAILED', 'UNSAFE_MINIMUM', 'AMOUNT_TOO_LARGE', 'AMOUNT_TOO_SMALL'].includes(b.error.code));
      if (sanity) return refuse((sanity.error as QuoteError).code as RefusalCode, sanity.error.message);
      return refuse('NO_ROUTE', 'Every route for this listing failed to quote.');
    }
    good.sort((a, b) => compareRoutes(a, b, req.side));
    const best = good[0];
    if (rhAsset && !Object.values(rhAsset.tradingCapabilities ?? {}).some((c) => c.fractional === 'TRADING_STATUS_TRADABLE')) best.flags.push('ISSUER_SESSION_CLOSED');
    if (ref?.isTradingHalt) best.flags.push('TRADING_HALT');
    if (blocked?.code === 'REFERENCE_SPREAD') best.flags.push('REFERENCE_SPREAD');
    routes.push(best);
  }));

  routes.sort((a, b) => compareRoutes(a, b, req.side));

  // The board omits the supplementary feed. Keep it in all direct quotes.
  const chainlink = [];
  if (!shared) for (const l of t.listings) if (l.issuer === 'robinhood') {
    const lid = listingId(l);
    const m = chainlinkMarks.has(lid) ? chainlinkMarks.get(lid)! : await readTokenMark(l.chainlinkFeed);
    if (m) chainlink.push({ listingId: lid, basis: 'per_token' as const, price: m.price.toString(), updatedAt: m.updatedAt, staleSeconds: m.staleSeconds });
  }

  const now = Date.now();
  if (now < started || now - started >= QUOTE_TTL_MS) {
    throw new QuoteError('QUOTE_EXPIRED', 'The price took too long to verify. Refresh the quote.', { status: 409 });
  }
  return {
    quoteId: `q_${randomUUID()}`,
    ticker: t.ticker,
    name: t.name,
    side: req.side,
    amount: amount.toString(),
    slippageBps,
    createdAt: new Date(started).toISOString(),
    expiresAt: new Date(started + QUOTE_TTL_MS).toISOString(),
    routes,
    refusals,
    reference: ref ? { source: ref.source, basis: 'per_share', bid: ref.bid.toString(), ask: ref.ask.toString(), mid: ref.mid.toString(), generatedAt: ref.generatedAt, staleSeconds: ref.staleSeconds } : null,
    chainlink,
    disclosures: [
      'Prices are compared in underlying-share equivalents. Different issuers grant different legal rights; a token is not a share.',
      'Robinhood Stock Tokens and Ondo tokens are issued by different entities with different terms, redemption and corporate-action handling.',
      ...(ethPx == null || !Number.isFinite(ethPx) || ethPx <= 0 ? ['Gas cannot be priced in USD; all-in prices and scores are unavailable, and routes are ordered by execution price only.'] : []),
      ...(e.DATA_ONLY
        ? ['Information only. Kerb does not execute trades, and nothing here is an offer, a solicitation or investment advice.',
          'Prices are what the on-chain pools would pay or charge right now for this size, before any fee.']
        : [`Kerb charges ${effectiveFeeBps() / 100}% of the trade in USDG, shown on every route.`,
          'Quotes are simulated against current on-chain state and can change before your transaction is included.']),
    ],
  };
}

async function priceRoute(
  t: TickerEntry, listing: Listing, plan: RoutePlan, conv: ConversionState, req: QuoteRequest, amount: Decimal,
  slippageBps: number, effectiveRefMid: PricePerShare | null, refMid: PricePerShare | null, ref: ShareMark | null, gasPrice: bigint, ethPx: number | null,
): Promise<RouteOption> {
  const e = env();
  if (!e.DATA_ONLY && !effectiveRefMid) {
    throw new QuoteError('REFERENCE_UNAVAILABLE', REFERENCE_UNAVAILABLE_MSG);
  }
  const feeBps = effectiveFeeBps();
  const m = conv.sharesPerToken;
  const flags: Flag[] = [];
  if (conv.pending) flags.push('CORPORATE_ACTION_PENDING');
  if (!ref) flags.push('REFERENCE_UNAVAILABLE');
  else if (!refMid) flags.push('REFERENCE_STALE');
  if (listing.issuer === 'ondo') flags.push('ONDO_COMPLIANCE_CHECKED_ON_TRANSFER');

  let totalIn: bigint, swapIn: bigint, feeRaw: bigint, expectedOut: bigint, minOut: bigint;
  let expectedShares: Shares, minShares: Shares, execPx: Decimal, allInPx: Decimal | null, score: Decimal | null;
  let expectedNetUsd: Decimal | null = null, minNetUsd: Decimal | null = null;
  let gasUnits: bigint;

  if (req.side === 'buy') {
    totalIn = parseUnits(amount.toFixed(USDG_DECIMALS, Decimal.ROUND_DOWN), USDG_DECIMALS);
    feeRaw = feeOf(totalIn, feeBps);
    swapIn = totalIn - feeRaw;
    const q = await quotePlan(plan, swapIn);
    if (q.amountOut === 0n) throw new QuoteError('AMOUNT_TOO_SMALL', 'route output rounds to zero');
    expectedOut = q.amountOut;
    minOut = applySlippage(expectedOut, slippageBps);
    if (minOut === 0n) throw new QuoteError('AMOUNT_TOO_SMALL', 'minimum output rounds to zero');
    expectedShares = toShares(raw(expectedOut), listing.decimals, m);
    minShares = toShares(raw(minOut), listing.decimals, m);
    gasUnits = q.gasEstimate + GAS_OVERHEAD;
    const swapUsd = toTokenAmount(raw(swapIn), USDG_DECIMALS);
    execPx = swapUsd.div(expectedShares);
    const gasUsd = ethPx != null && Number.isFinite(ethPx) && ethPx > 0 ? new Decimal((gasUnits * gasPrice).toString()).div('1e18').mul(ethPx) : null;
    const totalUsd = toTokenAmount(raw(totalIn), USDG_DECIMALS);
    allInPx = gasUsd ? totalUsd.plus(gasUsd).div(expectedShares) : null;
    score = gasUsd ? expectedShares.div(totalUsd.plus(gasUsd)) : null;
  } else {
    const sharesIn = amount as Shares;
    totalIn = sharesToRaw(sharesIn, listing.decimals, m);
    swapIn = totalIn;
    if (totalIn === 0n) throw new QuoteError('AMOUNT_TOO_SMALL', 'amount rounds to zero tokens');
    const q = await quotePlan(plan, swapIn);
    expectedOut = q.amountOut; // gross USDG
    if (expectedOut === 0n) throw new QuoteError('AMOUNT_TOO_SMALL', 'route output rounds to zero');
    if (toTokenAmount(raw(expectedOut), USDG_DECIMALS).gt(e.MAX_TRADE_USD)) throw new QuoteError('AMOUNT_TOO_LARGE', `max ${e.MAX_TRADE_USD} USD per trade`);
    feeRaw = feeOf(expectedOut, feeBps);
    const net = expectedOut - feeRaw;
    minOut = applySlippage(net, slippageBps); // net USDG the user must receive
    if (minOut === 0n) throw new QuoteError('AMOUNT_TOO_SMALL', 'minimum output rounds to zero');
    expectedShares = toShares(raw(totalIn), listing.decimals, m);
    minShares = expectedShares;
    gasUnits = q.gasEstimate + GAS_OVERHEAD;
    const gasUsd = ethPx != null && Number.isFinite(ethPx) && ethPx > 0 ? new Decimal((gasUnits * gasPrice).toString()).div('1e18').mul(ethPx) : null;
    const grossUsd = toTokenAmount(raw(expectedOut), USDG_DECIMALS);
    expectedNetUsd = toTokenAmount(raw(net), USDG_DECIMALS);
    minNetUsd = toTokenAmount(raw(minOut), USDG_DECIMALS);
    execPx = grossUsd.div(expectedShares);
    allInPx = gasUsd ? expectedNetUsd.minus(gasUsd).div(expectedShares) : null;
    score = allInPx;
  }

  // Sanity vs the per-share reference: a pool far from the underlying market is broken or manipulated.
  const prem = premiumBps(pricePerShare(execPx), effectiveRefMid);
  if (!e.DATA_ONLY && prem === null) {
    throw new QuoteError('REFERENCE_UNAVAILABLE', REFERENCE_UNAVAILABLE_MSG);
  }
  if (prem !== null) {
    const signed = req.side === 'buy' ? prem : -prem; // positive = worse for the user
    if (Math.abs(prem) > e.POOL_SANITY_BPS) throw new QuoteError('PRICE_SANITY_FAILED', `Execution price is ${prem} bps from the reference price; refusing.`);
    if (signed > 150) flags.push(req.side === 'buy' ? 'PREMIUM_HIGH' : 'DISCOUNT_HIGH');
  }

  if (!e.DATA_ONLY && effectiveRefMid &&
      !protectedMinimum(req.side, totalIn, minOut, listing.decimals, m, effectiveRefMid, e.POOL_SANITY_BPS)) {
    throw new QuoteError('UNSAFE_MINIMUM', minimumMessage);
  }
  const impact = await checkPriceImpact(plan, swapIn, expectedOut, listing, m, effectiveRefMid, execPx);
  if (impact !== null && impact > e.MAX_IMPACT_BPS / 2) flags.push('IMPACT_HIGH');

  const gasEth = new Decimal((gasUnits * gasPrice).toString()).div('1e18');
  const feeUsd = toTokenAmount(raw(feeRaw), USDG_DECIMALS);
  return {
    routeId: `r_${randomUUID().slice(0, 8)}`,
    listingId: listingId(listing),
    issuer: listing.issuer,
    symbol: listing.symbol,
    token: listing.address,
    decimals: listing.decimals,
    routeLabel: plan.label,
    routeKey: routeKey(plan),
    tokenIn: plan.tokenIn,
    tokenOut: plan.tokenOut,
    totalInRaw: totalIn.toString(),
    swapInRaw: swapIn.toString(),
    expectedOutRaw: expectedOut.toString(),
    minOutRaw: minOut.toString(),
    kerbFee: { bps: feeBps, raw: feeRaw.toString(), usd: feeUsd.toFixed(6), token: ADDR.usdg, recipient: e.KERB_FEE_RECIPIENT ?? null },
    sharesPerToken: m.toString(),
    expectedShares: expectedShares.toSignificantDigits(12).toString(),
    minShares: minShares.toSignificantDigits(12).toString(),
    expectedNetUsd: expectedNetUsd?.toFixed(6) ?? null,
    minNetUsd: minNetUsd?.toFixed(6) ?? null,
    execPricePerShare: execPx.toDecimalPlaces(6).toString(),
    allInPricePerShare: allInPx?.toDecimalPlaces(6).toString() ?? null,
    gas: { units: gasUnits.toString(), eth: gasEth.toSignificantDigits(6).toString(), usd: ethPx != null && Number.isFinite(ethPx) && ethPx > 0 ? gasEth.mul(ethPx).toDecimalPlaces(4).toString() : null },
    premiumBps: prem,
    impactBps: impact,
    score: score?.toSignificantDigits(20).toString() ?? null,
    flags,
    conversion: { source: conv.source, readAt: conv.readAt, normalizationVersion: conv.normalizationVersion, pending: conv.pending },
  };
}

/** Compare a route with a smaller $5 probe when the trade is large enough. */
export async function checkPriceImpact(
  plan: RoutePlan, swapIn: bigint, expectedOut: bigint, listing: Listing, m: ConversionState['sharesPerToken'],
  refMid: Decimal | null, execPx: Decimal,
): Promise<number | null> {
  try {
    if (swapIn <= 0n || expectedOut <= 0n) throw new Error('invalid route rate');
    let probeIn: bigint;
    if (plan.side === 'buy') {
      probeIn = parseUnits('5', USDG_DECIMALS);
    } else {
      const hasValidRef = refMid !== null && refMid.isFinite() && refMid.gt(0);
      if (!hasValidRef && !env().DATA_ONLY) {
        throw new QuoteError('REFERENCE_UNAVAILABLE', REFERENCE_UNAVAILABLE_MSG);
      }
      const probePrice = hasValidRef ? refMid : execPx;
      if (!probePrice.isFinite() || probePrice.lte(0)) throw new Error('invalid probe reference price');
      probeIn = fromTokenAmount(new Decimal(5).div(probePrice).div(m), listing.decimals);
    }
    if (probeIn <= 0n) throw new Error('invalid probe size');
    if (probeIn >= swapIn) return null;
    const pq = await quotePlan(plan, probeIn);
    if (pq.amountOut <= 0n) throw new Error('invalid probe rate');
    const probeRate = new Decimal(pq.amountOut.toString()).div(probeIn.toString());
    const rate = new Decimal(expectedOut.toString()).div(swapIn.toString());
    const delta = probeRate.div(rate).minus(1).mul(10_000);
    const impact = delta.toDecimalPlaces(1, Decimal.ROUND_UP).toNumber();
    if (!Number.isFinite(impact) || delta.lt(-env().MAX_IMPACT_BPS)) throw new Error('inconsistent route rates');
    if (delta.gt(env().MAX_IMPACT_BPS)) throw new QuoteError('IMPACT_TOO_HIGH', `Price impact ${impact} bps exceeds ${env().MAX_IMPACT_BPS} bps; try a smaller amount.`);
    return impact;
  } catch (cause) {
    if (cause instanceof QuoteError) throw cause;
    throw new QuoteError('IMPACT_CHECK_FAILED', 'Could not verify price impact; try again later.', { cause });
  }
}

function compareRoutes(a: RouteOption, b: RouteOption, side: Side): number {
  if (a.score !== null && b.score !== null) return new Decimal(b.score).cmp(a.score);
  if (a.score !== null) return -1;
  if (b.score !== null) return 1;
  const cmp = new Decimal(a.execPricePerShare).cmp(b.execPricePerShare);
  return side === 'buy' ? cmp : -cmp;
}

export class QuoteError extends Error {
  public status?: number;
  constructor(public code: string, message: string, options?: ErrorOptions & { status?: number }) {
    super(message, options);
    this.status = options?.status ?? (code === 'REFERENCE_UNAVAILABLE' ? 503 : undefined);
  }
}
