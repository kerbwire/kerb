import { getAddress, type Address, type Hex } from 'viem';
import { z } from 'zod';
import registryJson from './registry.rhc.json';
import { env } from './env';
import { RHC_CHAIN_ID } from './constants';

export interface V4PoolKey { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address }

export type PoolRef =
  | { venue: 'uniswap-v3'; fee: number; address: Address }
  | { venue: 'uniswap-v4'; key: V4PoolKey; id: Hex };

export type Conversion = 'erc8056_ui_multiplier' | 'ondo_svalue';
export type IssuerId = 'robinhood' | 'ondo';

export interface ListingBase {
  issuer: IssuerId;
  symbol: string;
  address: Address;
  decimals: number;
  conversion: Conversion;
  /** False when the shares-per-token conversion could not be read on-chain. Unverified listings are never executable. */
  verified: boolean;
}
export interface RobinhoodListing extends ListingBase { issuer: 'robinhood'; conversion: 'erc8056_ui_multiplier'; chainlinkFeed: Address }
export interface OndoListing extends ListingBase {
  issuer: 'ondo';
  conversion: 'ondo_svalue';
  /** The same asset's BNB Chain address: sValue is read from Ondo's BNB SyntheticSharesOracle (primary). */
  ondoOracleAssetBsc: Address;
  /** The same asset's Ethereum address, for a cross-check where Ondo's Ethereum oracle carries it. */
  ondoOracleAsset: Address | null;
  compliance: Address | null;
  /** Ondo-token <-> Robinhood-token StablePair pool. Ondo routes are USDG -> RH token -> Ondo token. */
  stablePair: { key: V4PoolKey; id: Hex };
}
export type Listing = RobinhoodListing | OndoListing;

export interface TickerEntry {
  ticker: string;
  name: string;
  isin: string;
  listings: Listing[];
  /** Verified USDG <-> Robinhood-token pools (hookless, sane vs reference at verification time). */
  usdgPools: PoolRef[];
}
export interface Registry { chainId: number; generatedAt: string; block: string; tickers: TickerEntry[] }

const registry = registryJson as unknown as Registry;

export function getRegistry(): Registry {
  return registry;
}

export function enabledTickers(): TickerEntry[] {
  const allow = new Set(env().ENABLED_TICKERS.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
  return registry.tickers.filter((t) => allow.has(t.ticker));
}

export const catalogFilters = z.object({
  class: z.enum(['stock', 'etf', 'gold', 'commodity', 'treasury', 'credit', 'real_estate', 'stable_quote']).optional(),
  chain: z.enum(['rhc', 'ethereum', 'solana', 'bnb', 'base', 'arbitrum', 'plume', 'hyperliquid']).optional(),
  routeMode: z.enum(['dex_route', 'data_only', 'skip']).optional(),
  tier: z.enum(['T1', 'T1-data', 'T2', 'T3', 'skip']).optional(),
}).strict();

const assetClasses: Record<string, 'stock' | 'etf'> = {
  AAPL: 'stock', NVDA: 'stock', TSLA: 'stock', META: 'stock', GOOGL: 'stock', MSTR: 'stock',
  CRCL: 'stock', SPCX: 'stock', GME: 'stock', AMZN: 'stock', MSFT: 'stock', COIN: 'stock', PLTR: 'stock',
  SPY: 'etf', QQQ: 'etf',
};

export class CatalogFilterError extends Error {
  code = 'FILTER_METADATA_UNAVAILABLE';
  constructor() { super('Catalog metadata is unavailable for this filter'); }
}

export function filteredTickers(filters: z.infer<typeof catalogFilters>): TickerEntry[] {
  const tickers = enabledTickers();
  if ((filters.class && tickers.some((t) => !assetClasses[t.ticker]))
    || (filters.chain && registry.chainId !== RHC_CHAIN_ID)
    || ((filters.routeMode || filters.tier) && tickers.some((t) => t.listings.some((l) => !['robinhood', 'ondo'].includes(l.issuer))))
    || (filters.routeMode && tickers.some((t) => !t.usdgPools.length || !t.listings.some((l) => l.issuer === 'robinhood')
      || t.listings.some((l) => l.issuer === 'ondo' && !l.stablePair)))) throw new CatalogFilterError();
  // T1 is the roadmap's issuer tier, not proof of current execution eligibility.
  if ((filters.chain && filters.chain !== 'rhc') || (filters.routeMode && filters.routeMode !== 'dex_route')
    || (filters.tier && filters.tier !== 'T1')) return [];
  return tickers.filter((t) => !filters.class || assetClasses[t.ticker] === filters.class);
}

export function getTicker(ticker: string): TickerEntry | undefined {
  return enabledTickers().find((t) => t.ticker === ticker.toUpperCase());
}

export function listingId(l: Listing): string {
  return `rhc:${getAddress(l.address)}`;
}

export function findListing(id: string): { ticker: TickerEntry; listing: Listing } | undefined {
  for (const t of enabledTickers()) for (const l of t.listings) if (listingId(l) === id) return { ticker: t, listing: l };
  return undefined;
}

/** Every token address Kerb will ever put in a swap path (payment token + verified listings). */
export function allowedTokens(): Set<string> {
  const s = new Set<string>();
  for (const t of enabledTickers()) for (const l of t.listings) s.add(l.address.toLowerCase());
  return s;
}
