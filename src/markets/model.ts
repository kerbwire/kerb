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
  network: z.enum(['Ethereum', 'Solana']),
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
