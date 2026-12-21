/**
 * Robinhood's public token API (no key; 60 rps; prices cached 15 s upstream).
 *   /rhj/assets            token list, multiplier, status, trading capabilities per session
 *   /rhj/prices/{symbol}   underlying bid/ask (per SHARE) and tokenBid/tokenAsk (per TOKEN)
 */
import { isAddress, type Address } from 'viem';
import { RHC_CHAIN_ID } from '../config/constants';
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

type AssetSnapshot = { at: number; byAddr: Map<string, RhAsset>; rows: readonly RhAsset[] };
let assetsCache: AssetSnapshot | null = null;
let assetsRequest = 0;

async function getJson(path: string): Promise<any> {
  const r = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(8_000), redirect: 'error' });
  if (!r.ok) throw new Error(`rhj ${path} -> ${r.status}`);
  return r.json();
}

let assetsPending: Promise<AssetSnapshot> | undefined;
async function assetSnapshot(fresh: boolean): Promise<AssetSnapshot> {
  if (!fresh && assetsCache && Date.now() - assetsCache.at < 60_000) return assetsCache;
  if (!fresh && assetsPending) return assetsPending;
  const pending = fetchAssets(++assetsRequest);
  assetsPending = pending;
  try { return await pending; }
  finally { if (assetsPending === pending) assetsPending = undefined; }
}

async function fetchAssets(request: number): Promise<AssetSnapshot> {
  const j = await getJson('/assets');
  const byAddr = new Map<string, RhAsset>();
  for (const a of j.assets as RhAsset[]) {
    for (const d of a.deployments) {
      if (d.chainId === RHC_CHAIN_ID && isAddress(d.contractAddress, { strict: false })) byAddr.set(d.contractAddress.toLowerCase(), a);
    }
  }
  const snapshot = { at: Date.now(), byAddr, rows: j.assets as RhAsset[] };
  if (request === assetsRequest) assetsCache = snapshot;
  return snapshot;
}

export async function getAssets(fresh = false): Promise<Map<string, RhAsset>> {
  return (await assetSnapshot(fresh)).byAddr;
}

/** The reference directory must see conflicting rows before indexing by address. */
export async function getAssetRows(): Promise<readonly RhAsset[]> {
  return (await assetSnapshot(false)).rows;
}

export async function getAsset(token: Address, fresh = false): Promise<RhAsset | undefined> {
  return (await getAssets(fresh)).get(token.toLowerCase());
}

/** Underlying per-share mark. Returns null rather than a fabricated price. */
export async function getShareMark(symbol: string): Promise<ShareMark | null> {
  try {
    const j = await getJson(`/prices/${encodeURIComponent(symbol)}`);
    const q = j.quotes?.[0];
    if (!q || !q.bid || !q.ask) return null;
    const bid = pricePerShare(q.bid), ask = pricePerShare(q.ask);
    if (!bid.isFinite() || !ask.isFinite() || bid.lte(0) || ask.lte(0) || ask.lt(bid)) return null;
    const generatedAt = q.generatedAt as string;
    const generatedMs = typeof generatedAt === 'string' ? Date.parse(generatedAt) : NaN;
    const ageMs = Date.now() - generatedMs;
    if (!Number.isFinite(ageMs) || ageMs < 0) return null;
    return {
      source: 'robinhood_rhj',
      basis: 'per_share',
      bid, ask,
      mid: bid.plus(ask).div(2) as PricePerShare,
      isTradingHalt: Boolean(q.isTradingHalt),
      generatedAt,
      staleSeconds: Math.round(ageMs / 1000),
    };
  } catch {
    return null;
  }
}

/** Which Robinhood session is open for this asset right now, per the issuer's own capability flags. */
export function tradableNow(a: RhAsset): boolean {
  return Object.values(a.tradingCapabilities ?? {}).some((c) => c.fractional === 'TRADING_STATUS_TRADABLE');
}
