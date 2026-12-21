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
    if (rd[0] === 0n || rd[1] <= 0n || rd[4] < rd[0]) return null;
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

type FeedClient = ReturnType<typeof rhcClient>;
const gasMarks = new WeakMap<FeedClient, { at: number; until: number; value: number | null }>();
const gasReads = new WeakMap<FeedClient, Promise<number | null>>();
const GAS_MAX_AGE_S = 26 * 3600;

/** Share one read per provider. A one-minute cache must never extend the feed's lifetime. */
export async function ethUsd(): Promise<number | null> {
  const client = rhcClient();
  const cached = gasMarks.get(client);
  const now = Date.now();
  if (cached && now >= cached.at && now < cached.until) return cached.value;
  const pending = gasReads.get(client);
  if (pending) return pending;

  const request = readFeed(ETH_USD_FEED).then(r => {
    const at = Date.now();
    const expires = r ? Date.parse(r.updatedAt) + GAS_MAX_AGE_S * 1000 : 0;
    const value = r && r.staleSeconds < GAS_MAX_AGE_S && at < expires ? Number(r.price) : null;
    const until = value === null ? at + 60_000 : Math.min(at + 60_000, expires);
    gasMarks.set(client, { at, until, value });
    return value;
  }).finally(() => { gasReads.delete(client); });
  gasReads.set(client, request);
  return request;
}
