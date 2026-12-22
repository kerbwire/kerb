/**
 * The board: one row per ticker, one column group per issuer token, all in underlying-share terms.
 * Built from the same quote engine as trading (buy and sell of up to ~$100), so the numbers are what the pools would
 * actually pay or charge right now, not a mid-price estimate. Cached briefly to protect the RPC.
 */
import { env } from '../config/env';
import { enabledTickers, listingId, type Listing } from '../config/registry';
import { boardReads, getQuote, type Quote, type RouteOption } from './engine';
import { Decimal } from '../normalize/units';
import { getShareMark } from '../marks/robinhood';

const SHORT_REASON: Record<string, string> = {
  NORMALIZATION_UNVERIFIED: 'shares-per-token not published on-chain yet',
  TOKEN_PAUSED: 'paused by the issuer',
  NO_ROUTE: 'no verified pool',
  UNSAFE_MINIMUM: 'minimum output too low after costs',
  PRICE_SANITY_FAILED: 'pool price far from the market',
  IMPACT_TOO_HIGH: 'pool too thin at this size',
  IMPACT_CHECK_FAILED: 'price impact could not be verified; try again later',
  CONVERSION_READ_FAILED: 'conversion read failed',
};
const TTL_MS = 30_000;

export interface BoardListing {
  listingId: string;
  symbol: string;
  issuer: string;
  sharesPerToken: string | null;
  buyPerShare: string | null;
  sellPerShare: string | null;
  spreadBps: number | null;        // buy vs sell
  buyVsRefBps: number | null;
  sellVsRefBps: number | null;
  flags: string[];
  unavailable: string | null;      // refusal reason when the issuer token is not comparable
}

export interface BoardRow {
  ticker: string;
  name: string;
  reference: Quote['reference'];
  listings: BoardListing[];
  /** Cheapest buy across issuers vs the most expensive, bps. Null with fewer than two comparable issuers. */
  crossIssuerBuyGapBps: number | null;
  error: string | null;
}

export interface Board { asOf: string; probeUsd: string; rows: BoardRow[]; note: string }

let cache: { at: number; value: Board } | null = null;
let inflight: Promise<Board> | null = null;

export async function getBoard(): Promise<Board> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  if (inflight) return inflight;
  inflight = buildBoard().then((b) => { cache = { at: Date.now(), value: b }; return b; }).finally(() => { inflight = null; });
  return inflight;
}

export function clearBoardCache() { cache = null; }

async function buildBoard(): Promise<Board> {
  const tickers = enabledTickers();
  const { MAX_TRADE_USD, POOL_SANITY_BPS } = env();
  // Leave room for a sell above the reference price: the cap also applies to gross proceeds.
  const probeUsd = String(Math.min(100, Math.max(1, Math.floor(MAX_TRADE_USD / (1 + POOL_SANITY_BPS / 10_000)))));
  const rows: BoardRow[] = [];
  const shared = env().DATA_ONLY ? boardReads() : undefined;
  // Limit concurrent tickers to avoid a cold board overwhelming the public RPC.
  for (let i = 0; i < tickers.length; i += 3) {
    const batch = await Promise.all(tickers.slice(i, i + 3).map(async (t): Promise<BoardRow> => {
      try {
        const buy = await getQuote({ ticker: t.ticker, side: 'buy', amount: probeUsd }, shared);
        const refMid = buy.reference ? new Decimal(buy.reference.mid) : buy.routes[0] ? new Decimal(buy.routes[0].execPricePerShare) : null;
        const sell = refMid ? await getQuote({ ticker: t.ticker, side: 'sell', amount: new Decimal(probeUsd).div(refMid).toDecimalPlaces(8, Decimal.ROUND_DOWN).toString() }, shared).catch(() => null) : null;
        return toRow(t.ticker, t.name, buy, sell, t.listings);
      } catch {
        const ref = await (shared ? shared.mark(t.ticker) : getShareMark(t.ticker));
        const reference = ref ? { source: ref.source, basis: ref.basis, bid: ref.bid.toString(), ask: ref.ask.toString(), mid: ref.mid.toString(), generatedAt: ref.generatedAt, staleSeconds: ref.staleSeconds } : null;
        return { ticker: t.ticker, name: t.name, reference, listings: [], crossIssuerBuyGapBps: null, error: 'Quote unavailable; try again later.' };
      }
    }));
    rows.push(...batch);
  }
  return {
    asOf: new Date().toISOString(),
    probeUsd,
    rows,
    note: `Prices per underlying share for a ~$${probeUsd} trade on Robinhood Chain pools, before any fee. Reference is the Robinhood quote for the underlying share. Information only.`,
  };
}

function toRow(ticker: string, name: string, buy: Quote, sell: Quote | null, listings: Listing[]): BoardRow {
  const ref = buy.reference && Number.isFinite(buy.reference.staleSeconds) && buy.reference.staleSeconds <= 15 * 60 ? new Decimal(buy.reference.mid) : null;
  const vsRef = (p: string | null) => (p && ref ? new Decimal(p).div(ref).minus(1).mul(10_000).toDecimalPlaces(1).toNumber() : null);
  const out: BoardListing[] = listings.map((listing) => {
    const { symbol, issuer } = listing;
    const b = buy.routes.find((r) => r.symbol === symbol) as RouteOption | undefined;
    const s = sell?.routes.find((r) => r.symbol === symbol) as RouteOption | undefined;
    const refusal = buy.refusals.find((r) => r.symbol === symbol);
    const buyPx = b?.execPricePerShare ?? null;
    const sellPx = s?.execPricePerShare ?? null;
    return {
      listingId: listingId(listing),
      symbol, issuer,
      sharesPerToken: b?.sharesPerToken ?? s?.sharesPerToken ?? null,
      buyPerShare: buyPx, sellPerShare: sellPx,
      spreadBps: buyPx && sellPx ? new Decimal(buyPx).div(sellPx).minus(1).mul(10_000).toDecimalPlaces(1).toNumber() : null,
      buyVsRefBps: vsRef(buyPx), sellVsRefBps: vsRef(sellPx),
      flags: [...new Set([...(b?.flags ?? []), ...(s?.flags ?? [])])],
      unavailable: refusal && !b ? (SHORT_REASON[refusal.code] ?? 'quote unavailable; try again later') : null,
    };
  });
  const buys = out.map((l) => l.buyPerShare).filter((x): x is string => !!x).map((x) => new Decimal(x));
  const gap = buys.length >= 2 ? Decimal.max(...buys).div(Decimal.min(...buys)).minus(1).mul(10_000).toDecimalPlaces(1).toNumber() : null;
  return { ticker, name, reference: buy.reference, listings: out, crossIssuerBuyGapBps: gap, error: null };
}
