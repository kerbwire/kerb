import { z } from 'zod';
import { RHC_CHAIN_ID } from '../config/constants';
import { getRegistry } from '../config/registry';
import { getAssets } from '../marks/robinhood';
import { pricePerShare } from '../normalize/units';
import {
  extraAssets, referenceCatalogSchema, referenceIsin, referenceSymbol, REFERENCE_STALE_MS,
  type ReferenceCatalog, type ReferencePrice,
} from './model';

// This directory never contributes addresses or tokens to the quote or build registries.
const native = getRegistry().tickers;
const reserved = new Set([
  ...native.flatMap(t => [t.ticker, t.ticker + 'X', t.ticker + 'ON', ...t.listings.map(l => l.symbol)]),
  ...extraAssets.flatMap(a => [a.ticker, ...a.symbols]),
].map(s => s.toUpperCase()));
const nativeIds = new Set(native.map(t => t.isin));
const nativeAddresses = new Set(native.flatMap(t => t.listings.map(l => l.address.toLowerCase())));
const deployment = z.object({
  chainId: z.number().int(),
  contractAddress: z.string().regex(/^0x[a-f0-9]{40}$/i).refine(s => !/^0x0{40}$/i.test(s)),
});
const identity = z.object({ tokenSymbol: referenceSymbol, deployments: z.array(deployment) });
const instrument = identity.extend({
  isin: referenceIsin, status: z.literal('ASSET_STATUS_ACTIVE'),
  tokenName: z.string().trim().min(1).max(160).regex(/^[^\p{Cc}]+$/u),
});
const decimal = z.string().regex(/^\d{1,18}(?:\.\d{1,24})?$/);
const price = identity.extend({
  currency: z.literal('USD'), bid: decimal, ask: decimal,
  isTradingHalt: z.boolean(), generatedAt: z.iso.datetime(),
});
function address(item: z.infer<typeof identity>) {
  const chain = item.deployments.filter(d => d.chainId === RHC_CHAIN_ID);
  return chain.length === 1 ? chain[0]!.contractAddress.toLowerCase() : undefined;
}

function underlyingPrice(item: z.infer<typeof instrument>, quote: unknown, now: number): ReferencePrice | null {
  const parsed = price.safeParse(quote);
  if (!parsed.success) return null;
  const q = parsed.data;
  const timestamp = Date.parse(q.generatedAt), age = now - timestamp;
  if (q.tokenSymbol !== item.tokenSymbol || address(q) !== address(item) || !Number.isFinite(age) || age < 0) return null;
  // RHJ bid/ask are already per underlying share. Never use tokenBid/Ask or apply a multiplier here.
  const bid = pricePerShare(q.bid), ask = pricePerShare(q.ask);
  if (bid.lte(0) || ask.lt(bid)) return null;
  return {
    ticker: item.tokenSymbol, bid: bid.toFixed(), ask: ask.toFixed(), mid: bid.plus(ask).div(2).toFixed(),
    generatedAt: new Date(timestamp).toISOString(), halted: q.isTradingHalt, stale: age >= REFERENCE_STALE_MS,
  };
}

function unique<T>(values: T[], key: (v: T) => string) {
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const row of values) {
    const k = key(row);
    if (seen.has(k)) duplicates.add(k);
    seen.add(k);
  }
  return values.filter(row => !duplicates.has(key(row)));
}

/** Validate both halves independently. A missing or mismatched price leaves a searchable name only. */
export function referenceRows(assets: Iterable<unknown>, quotes: unknown, now: number): ReferenceCatalog {
  const rows = Array.from(assets).flatMap(candidate => {
    const parsed = instrument.safeParse(candidate);
    if (!parsed.success) return [];
    const a = parsed.data, contract = address(a);
    if (!contract || nativeAddresses.has(contract) || nativeIds.has(a.isin) || reserved.has(a.tokenSymbol)) return [];
    return [a];
  });
  const available = new Set(unique(rows, a => a.tokenSymbol));
  const distinct = new Set(unique(rows, a => a.isin));
  const unambiguous = unique(rows, a => address(a)!).filter(a => available.has(a) && distinct.has(a));
  const payload = z.object({ quotes: z.array(z.unknown()).max(5000) }).safeParse(quotes);
  const keyed = (payload.success ? payload.data.quotes : []).flatMap(row => {
    const symbol = z.object({ tokenSymbol: referenceSymbol }).safeParse(row);
    return symbol.success ? [{ ticker: symbol.data.tokenSymbol, row }] : [];
  });
  const byTicker = new Map(unique(keyed, x => x.ticker).map(x => [x.ticker, x.row]));
  const tickers = unambiguous.map(a => ({
    ticker: a.tokenSymbol, name: a.tokenName.replace(/\s*•\s*Robinhood Token$/i, '').trim() || a.tokenSymbol,
    isin: a.isin, referenceOnly: true, price: underlyingPrice(a, byTicker.get(a.tokenSymbol), now),
  })).sort((a,b) => a.ticker.localeCompare(b.ticker, 'en'));
  return referenceCatalogSchema.parse({ source: 'robinhood_rhj', basis: 'per_share', currency: 'USD', tickers });
}

async function bulkPrices(): Promise<unknown> {
  const response = await fetch('https://api.robinhood.com/rhj/prices', {
    signal: AbortSignal.timeout(8_000), redirect: 'error',
  });
  if (!response.ok) throw new Error('Reference prices unavailable');
  return response.json();
}

// One public feed for the whole directory. Requests share a bounded cache, including failures.
export function createReferenceReader(
  assets: () => Promise<Iterable<unknown>> = async () => (await getAssets()).values(),
  prices: () => Promise<unknown> = bulkPrices,
  now = Date.now,
) {
  let cached: { until: number; data: ReferenceCatalog | null } | undefined;
  let pending: Promise<ReferenceCatalog | null> | undefined;
  return async function read() {
    if (cached && now() < cached.until) return cached.data;
    if (!pending) {
      pending = Promise.all([assets(), prices().catch(() => null)])
        .then(([entries, quotes]) => referenceRows(entries, quotes, now()))
        .catch(() => null)
        .then(data => {
          cached = { until: now() + 20_000, data };
          return data;
        }).finally(() => { pending = undefined; });
    }
    return pending;
  };
}

export const readReferenceCatalog = createReferenceReader();
