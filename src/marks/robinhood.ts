/**
 * Robinhood's public token API (no key; 60 rps; prices cached 15 s upstream).
 *   /rhj/assets            token list, multiplier, status, trading capabilities per session
 *   /rhj/prices/{symbol}   underlying bid/ask (per SHARE) and tokenBid/tokenAsk (per TOKEN)
 */
import { getAddress, type Address } from 'viem';
import { pricePerShare, type PricePerShare } from '../normalize/units';

const BASE = 'https://api.robinhood.com/rhj';

export interface RhAsset {
  tokenSymbol: string;
  tokenName: string;
  isin: string;
  status: string;
  currentMultiplier: string;
  pendingMultiplier: string;
  tokenDecimals: number;
  tradingCapabilities: Record<string, { fractional: string; whole: string }>;
  deployments: { contractAddress: string; chainId: number }[];
}

export interface ShareMark {
  source: 'robinhood_rhj';
  basis: 'per_share';
  bid: PricePerShare;
  ask: PricePerShare;
  mid: PricePerShare;
  isTradingHalt: boolean;
  generatedAt: string;
  staleSeconds: number;
}

let assetsCache: { at: number; byAddr: Map<string, RhAsset> } | null = null;

async function getJson(path: string): Promise<any> {
  const r = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(8_000) });
  if (!r.ok) throw new Error(`rhj ${path} -> ${r.status}`);
  return r.json();
}

export async function getAssets(): Promise<Map<string, RhAsset>> {
  if (assetsCache && Date.now() - assetsCache.at < 60_000) return assetsCache.byAddr;
  const j = await getJson('/assets');
  const byAddr = new Map<string, RhAsset>();
  for (const a of j.assets as RhAsset[]) {
    for (const d of a.deployments) byAddr.set(getAddress(d.contractAddress).toLowerCase(), a);
  }
  assetsCache = { at: Date.now(), byAddr };
  return byAddr;
}

export async function getAsset(token: Address): Promise<RhAsset | undefined> {
  return (await getAssets()).get(token.toLowerCase());
}

/** Underlying per-share mark. Returns null rather than a fabricated price. */
export async function getShareMark(symbol: string): Promise<ShareMark | null> {
  try {
    const j = await getJson(`/prices/${encodeURIComponent(symbol)}`);
    const q = j.quotes?.[0];
    if (!q || !q.bid || !q.ask) return null;
    const bid = pricePerShare(q.bid), ask = pricePerShare(q.ask);
    if (bid.lte(0) || ask.lte(0) || ask.lt(bid)) return null;
    const generatedAt = q.generatedAt as string;
    return {
      source: 'robinhood_rhj',
      basis: 'per_share',
      bid, ask,
      mid: bid.plus(ask).div(2) as PricePerShare,
      isTradingHalt: Boolean(q.isTradingHalt),
      generatedAt,
      staleSeconds: Math.max(0, Math.round((Date.now() - Date.parse(generatedAt)) / 1000)),
    };
  } catch {
    return null;
  }
}

/** Which Robinhood session is open for this asset right now, per the issuer's own capability flags. */
export function tradableNow(a: RhAsset): boolean {
  return Object.values(a.tradingCapabilities ?? {}).some((c) => c.fractional === 'TRADING_STATUS_TRADABLE');
}
