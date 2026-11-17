/**
 * Chainlink Data Feeds on Robinhood Chain (free on-chain reads).
 * The equity feeds ("Robinhood AAPL / USD" etc.) report the price of ONE TOKEN, i.e. the Robinhood multiplier is
 * embedded (Robinhood oracle docs). They run on the us_equities_24/5 schedule and hold the last value off-hours.
 */
import { formatUnits, getAddress, type Address } from 'viem';
import { rhcClient } from '../chain/clients';
import { chainlinkAbi } from '../chain/abis';
import { pricePerToken, type PricePerToken } from '../normalize/units';

export const ETH_USD_FEED = getAddress('0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9');
export const USDG_USD_FEED = getAddress('0x61B7e5650328764B076A108EFF5fa7282a1B9aD2');

export interface FeedReading {
  feed: Address;
  price: string;
  updatedAt: string;
  staleSeconds: number;
}

export async function readFeed(feed: Address): Promise<FeedReading | null> {
  try {
    const c = rhcClient();
    const [rd, dec] = await Promise.all([
      c.readContract({ address: feed, abi: chainlinkAbi, functionName: 'latestRoundData' }),
      c.readContract({ address: feed, abi: chainlinkAbi, functionName: 'decimals' }),
    ]);
    if (rd[1] <= 0n) return null;
    const updatedAt = Number(rd[3]);
    if (!Number.isSafeInteger(updatedAt) || updatedAt <= 0 || updatedAt > Math.floor(Date.now() / 1000)) return null;
    return {
      feed,
      price: formatUnits(rd[1], dec),
      updatedAt: new Date(updatedAt * 1000).toISOString(),
      staleSeconds: Math.max(0, Math.round(Date.now() / 1000 - updatedAt)),
    };
  } catch {
    return null;
  }
}

export interface TokenMark { source: 'chainlink_rhc'; basis: 'per_token'; price: PricePerToken; updatedAt: string; staleSeconds: number; schedule: 'us_equities_24/5' }

export async function readTokenMark(feed: Address): Promise<TokenMark | null> {
  const r = await readFeed(feed);
  if (!r) return null;
  return { source: 'chainlink_rhc', basis: 'per_token', price: pricePerToken(r.price), updatedAt: r.updatedAt, staleSeconds: r.staleSeconds, schedule: 'us_equities_24/5' };
}

let ethCache: { at: number; v: number | null } | null = null;
/** ETH/USD for showing gas in dollars. Heartbeat 24 h; stale beyond 26 h is treated as unavailable. */
export async function ethUsd(): Promise<number | null> {
  if (ethCache && Date.now() - ethCache.at < 60_000) return ethCache.v;
  const r = await readFeed(ETH_USD_FEED);
  const v = r && r.staleSeconds < 26 * 3600 ? Number(r.price) : null;
  ethCache = { at: Date.now(), v };
  return v;
}
