/**
 * Depth ladder: what one underlying share costs (buy) or pays (sell) at increasing trade sizes, per issuer token,
 * using the best verified route at each size. Pool execution only (no Kerb fee, no gas), so issuers compare cleanly.
 * Unlike quotes, large sizes are not refused here; they are reported with their impact so thin pools are visible.
 */
import { parseUnits } from 'viem';
import { USDG_DECIMALS } from '../config/constants';
import { getTicker, listingId, type Listing, type TickerEntry } from '../config/registry';
import { enumerateRoutes, type RoutePlan } from '../venues/plan';
import { quotePlan } from '../venues/routes';
import { readConversion } from '../issuers/conversions';
import { getShareMark } from '../marks/robinhood';
import { Decimal, fromTokenAmount, raw, toShares, toTokenAmount, type SharesPerToken } from '../normalize/units';
import { QuoteError } from './engine';

export const DEPTH_SIZES_USD = ['100', '1000', '10000'] as const;
const TTL_MS = 60_000;

export interface DepthLevel {
  usd: string;
  buyPerShare: string | null;
  sellPerShare: string | null;
  buyVsRefBps: number | null;
  sellVsRefBps: number | null;
  /** Price move vs the smallest size on the same side, bps (positive = worse for the trader). */
  buyImpactBps: number | null;
  sellImpactBps: number | null;
  buyRoute: string | null;
  sellRoute: string | null;
}

export interface DepthListing {
  listingId: string;
  symbol: string;
  issuer: string;
  sharesPerToken: string | null;
  levels: DepthLevel[];
  unavailable: string | null;
}

export interface Depth {
  ticker: string;
  name: string;
  asOf: string;
  reference: { mid: string; bid: string; ask: string; staleSeconds: number } | null;
  sizesUsd: string[];
  listings: DepthListing[];
  note: string;
}

const cache = new Map<string, { at: number; value: Depth }>();
const inflight = new Map<string, Promise<Depth>>();

export async function getDepth(ticker: string): Promise<Depth> {
  const t = getTicker(ticker);
  if (!t) throw new QuoteError('TICKER_NOT_ENABLED', `${ticker} is not enabled`);
  const hit = cache.get(t.ticker);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const running = inflight.get(t.ticker);
  if (running) return running;
  const p = buildDepth(t).then((d) => { cache.set(t.ticker, { at: Date.now(), value: d }); return d; }).finally(() => inflight.delete(t.ticker));
  inflight.set(t.ticker, p);
  return p;
}

async function buildDepth(t: TickerEntry): Promise<Depth> {
  const ref = await getShareMark(t.ticker);
  const refMid = ref && Number.isFinite(ref.staleSeconds) && ref.staleSeconds <= 15 * 60 ? new Decimal(ref.mid) : null;
  const listings = await Promise.all(t.listings.map((l) => listingDepth(t, l, refMid)));
  return {
    ticker: t.ticker,
    name: t.name,
    asOf: new Date().toISOString(),
    reference: ref ? { mid: ref.mid.toString(), bid: ref.bid.toString(), ask: ref.ask.toString(), staleSeconds: ref.staleSeconds } : null,
    sizesUsd: [...DEPTH_SIZES_USD],
    listings,
    note: 'Price per underlying share at each trade size through the best verified Robinhood Chain pool route, before fees and gas. Information only.',
  };
}

// The weekend estimator cannot size a sell from a stale Friday reference.
// Use each verified pool's own small buy for sizing, never as an official mark.
export async function markDepth(t: TickerEntry) {
  const asOf = new Date().toISOString();
  const rows = await Promise.all(t.listings.filter(l => l.verified).map(l => listingDepth(t, l, null, true)));
  return { asOf, rows };
}

async function listingDepth(t: TickerEntry, l: Listing, refMid: Decimal | null, mark = false): Promise<DepthListing> {
  const base = { listingId: listingId(l), symbol: l.symbol, issuer: l.issuer };
  let m: SharesPerToken;
  try {
    const conv = await readConversion(l);
    if (mark && conv.pending) return { ...base, sharesPerToken: null, levels: [], unavailable: 'conversion change pending' };
    if (conv.paused) return { ...base, sharesPerToken: null, levels: [], unavailable: 'paused by the issuer' };
    m = conv.sharesPerToken;
  } catch {
    return { ...base, sharesPerToken: null, levels: [], unavailable: 'shares-per-token could not be verified; try again later' };
  }
  const buyPlans = enumerateRoutes(t, l, 'buy');
  const sellPlans = enumerateRoutes(t, l, 'sell');
  if (!buyPlans.length && !sellPlans.length) return { ...base, sharesPerToken: m.toString(), levels: [], unavailable: 'no verified pool' };

  const levels: DepthLevel[] = [];
  let sellAnchor = refMid;
  for (const usd of DEPTH_SIZES_USD) {
    const pendingBuy = bestBuy(buyPlans, usd, l, m);
    if (mark && !sellAnchor) {
      const first = await pendingBuy;
      if (!first || !first.px.gt(0)) break;
      sellAnchor = first.px;
    }
    const [buy, sell] = await Promise.all([
      pendingBuy,
      sellAnchor ? bestSell(sellPlans, new Decimal(usd).div(sellAnchor), l, m) : Promise.resolve(null),
    ]);
    levels.push({
      usd,
      buyPerShare: buy?.px.toDecimalPlaces(6).toString() ?? null,
      sellPerShare: sell?.px.toDecimalPlaces(6).toString() ?? null,
      buyVsRefBps: buy && refMid ? bps(buy.px.div(refMid)) : null,
      sellVsRefBps: sell && refMid ? bps(sell.px.div(refMid)) : null,
      buyImpactBps: null,
      sellImpactBps: null,
      buyRoute: buy?.label ?? null,
      sellRoute: sell?.label ?? null,
    });
  }
  const b0 = levels[0]?.buyPerShare, s0 = levels[0]?.sellPerShare;
  for (const lv of levels) {
    if (b0 && lv.buyPerShare) lv.buyImpactBps = bps(new Decimal(lv.buyPerShare).div(b0));
    if (s0 && lv.sellPerShare) lv.sellImpactBps = bps(new Decimal(s0).div(lv.sellPerShare)); // lower sell price = worse
  }
  return { ...base, sharesPerToken: m.toString(), levels, unavailable: null };
}

const bps = (ratio: Decimal) => ratio.minus(1).mul(10_000).toDecimalPlaces(1).toNumber();

async function bestBuy(plans: RoutePlan[], usd: string, l: Listing, m: SharesPerToken) {
  const amountIn = parseUnits(usd, USDG_DECIMALS);
  let best: { px: Decimal; label: string } | null = null;
  for (const p of plans) {
    const q = await quotePlan(p, amountIn).catch(() => null);
    if (!q || q.amountOut === 0n) continue;
    const shares = toShares(raw(q.amountOut), l.decimals, m);
    const px = new Decimal(usd).div(shares);
    if (!best || px.lt(best.px)) best = { px, label: p.label };
  }
  return best;
}

async function bestSell(plans: RoutePlan[], shares: Decimal, l: Listing, m: SharesPerToken) {
  const amountIn = fromTokenAmount(shares.div(m), l.decimals);
  if (amountIn === 0n) return null;
  const actualShares = toShares(amountIn, l.decimals, m);
  let best: { px: Decimal; label: string } | null = null;
  for (const p of plans) {
    const q = await quotePlan(p, amountIn).catch(() => null);
    if (!q || q.amountOut === 0n) continue;
    const px = toTokenAmount(raw(q.amountOut), USDG_DECIMALS).div(actualShares);
    if (!best || px.gt(best.px)) best = { px, label: p.label };
  }
  return best;
}
