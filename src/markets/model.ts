import { z } from 'zod';

// Comparison data is deliberately not a RouteOption. Never add build IDs or payloads here.
export const extraAssets = [
  { ticker: 'XAU', name: 'Gold', category: 'Gold', unit: 'troy oz', symbols: ['PAXG', 'XAUT'] },
  {
    ticker: 'syrupUSDC',
    name: 'Maple USDC vault',
    category: 'Credit',
    unit: 'vault share',
    symbols: ['syrupUSDC'],
  },
  { ticker: 'USDY', name: 'Ondo US Dollar Yield', category: 'Credit', unit: 'USDY', symbols: ['USDY'] },
] as const;

export function cleanSymbol(term: string) {
  return term.trim().replace(/^\$/, '').toUpperCase();
}
export function resolveMarket(term: string, tickers: string[]) {
  const key = cleanSymbol(term);
  return (
    extraAssets.find((a) => [a.ticker, a.name, ...a.symbols].some((s) => s.toUpperCase() === key))?.ticker ??
    tickers.find((t) => [t, t + 'ON', t + 'X'].includes(key))
  );
}

const value = z
  .string()
  .max(130)
  .regex(/^\d+(\.\d+)?$/);
const offer = z.object({
  network: z.enum(['Ethereum', 'Solana', 'BNB Chain', 'Base']),
  source: z.enum(['KyberSwap', 'Jupiter']),
  issuer: z.string(),
  symbol: z.string(),
  address: z.string(),
  comparisonOnly: z.literal(true),
  result: z
    .object({
      output: value,
      price: value,
      tokens: value,
      multiplier: value,
      gasUsd: value.nullable(),
      observedAt: z.iso.datetime(),
      expiresAt: z.iso.datetime(),
    })
    .nullable(),
});
export const marketsSchema = z.object({
  ticker: z.string(),
  amount: value,
  side: z.enum(['buy', 'sell']),
  unit: z.string(),
  currency: z.literal('USDC'),
  offers: z.array(offer),
});
export type Markets = z.infer<typeof marketsSchema>;
export type Offer = Markets['offers'][number];

// Several xStocks have the same EVM address on multiple chains.
export const offerKey = (o: Pick<Offer, 'network' | 'address'>) => o.network + ':' + o.address;
export const quoteCurrency = (o: Pick<Offer, 'network'>) => o.network === 'BNB Chain' ? 'Binance-Peg USDC' : 'USDC';

// A reference is the underlying security, not a token listing or a tradeable route.
export const referenceSymbol = z.string().regex(/^[A-Z][A-Z0-9.-]{0,11}$/);
export const referenceIsin = z.string().regex(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/);
export const REFERENCE_STALE_MS = 90_000;
const positive = z.string().regex(/^\d{1,18}(?:\.\d{1,30})?$/).refine(s => Number(s) > 0);
const referencePrice = z.object({
  ticker: referenceSymbol,
  bid: positive,
  ask: positive,
  mid: positive,
  generatedAt: z.iso.datetime(),
  halted: z.boolean(),
  stale: z.boolean(),
}).strict().refine(p => Number(p.bid) <= Number(p.mid) && Number(p.mid) <= Number(p.ask));
const referenceInstrument = z.object({
  ticker: referenceSymbol,
  name: z.string().min(1).max(160),
  isin: referenceIsin,
  referenceOnly: z.literal(true),
  price: referencePrice.nullable(),
}).strict().refine(row => !row.price || row.price.ticker === row.ticker);

export const referenceCatalogSchema = z.object({
  source: z.literal('robinhood_rhj'),
  basis: z.literal('per_share'),
  currency: z.literal('USD'),
  tickers: z.array(referenceInstrument).max(5000),
}).strict().refine(({ tickers }) =>
  new Set(tickers.map(a => a.ticker)).size === tickers.length &&
  new Set(tickers.map(a => a.isin)).size === tickers.length);
export type ReferenceCatalog = z.infer<typeof referenceCatalogSchema>;
export type ReferencePrice = z.infer<typeof referencePrice>;
