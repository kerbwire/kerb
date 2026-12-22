import { z } from 'zod';
import { Decimal } from '../normalize/units';

export const markTickers = ['AAPL', 'NVDA', 'TSLA', 'META', 'GOOGL'] as const;
export type MarkTicker = typeof markTickers[number];
const price = z.string().regex(/^\d+(\.\d+)?$/).max(48).refine(x => Number(x) > 0 && Number.isFinite(Number(x)));
const source = z.object({
  issuer: z.enum(['Robinhood','Ondo GM','xStocks']), network: z.string().min(1).max(32),
  bid: price, ask: price, depth: z.union([z.literal(1000), z.literal(10000)]),
  asOf: z.iso.datetime(), expiresAt: z.iso.datetime(),
});
export const estimateSchema = z.object({
  ticker: z.enum(markTickers), status: z.enum(['available','regular','halted','insufficient','divergent']),
  asOf: z.iso.datetime(), expiresAt: z.iso.datetime(), value: price.nullable(), low: price.nullable(), high: price.nullable(),
  sources: z.array(source).max(3), excluded: z.number().int().nonnegative(),
});
export const markSchema = z.object({
  estimate: estimateSchema, recent: z.array(z.object({
    time: z.iso.datetime(), value: price, sources: z.number().int().min(2).max(3),
  })).max(48),
});
export type Estimate = z.infer<typeof estimateSchema>;
export type MarkSource = z.infer<typeof source>;
export type MarkResult = z.infer<typeof markSchema>;

const mid = (s: MarkSource) => new Decimal(s.bid).plus(s.ask).div(2);
const weight = (s: MarkSource) => s.depth === 10000 ? 2 : 1;
const number = (n: Decimal) => n.toSignificantDigits(12, Decimal.ROUND_HALF_UP).toFixed();
const compare = (a: MarkSource, b: MarkSource) => mid(a).cmp(mid(b));

export function unavailable(ticker: MarkTicker, status: Exclude<Estimate['status'], 'available'>, now: number, excluded = 0): Estimate {
  return { ticker, status, asOf: new Date(now).toISOString(), expiresAt: new Date(now + 30_000).toISOString(),
    value: null, low: null, high: null, sources: [], excluded };
}

// Use only two-sided observations. Deeper quotes carry at most twice the
// weight. An issuer deployed to several chains never gets multiple votes.
export function estimateMark(ticker: MarkTicker, candidates: MarkSource[], now: number): Estimate {
  const issuers = new Map<string, MarkSource>();
  for (const candidate of candidates) {
    const parsed = source.safeParse(candidate);
    if (!parsed.success) continue;
    const s = parsed.data;
    const age = now - Date.parse(s.asOf);
    if (age < 0 || age >= 60_000 || Date.parse(s.expiresAt) <= now) continue;
    const ask = new Decimal(s.ask), bid = new Decimal(s.bid);
    if (bid.gt(ask) || ask.gt(bid.mul('1.02'))) continue;
    const existing = issuers.get(s.issuer);
    if (!existing || s.depth > existing.depth || (s.depth === existing.depth &&
        ask.div(bid).lt(new Decimal(existing.ask).div(existing.bid)))) issuers.set(s.issuer, s);
  }
  const sorted = [...issuers.values()].sort(compare);
  if (sorted.length < 2) return unavailable(ticker, 'insufficient', now, candidates.length);
  const center = mid(sorted[1]);
  const kept = sorted.length > 2 ? sorted.filter(s => mid(s).minus(center).abs().lte(center.mul('0.02'))) : sorted;
  if (kept.length < 2 || mid(kept[kept.length - 1]).gt(mid(kept[0]).mul('1.03')))
    return unavailable(ticker, 'divergent', now, candidates.length);
  const votes = kept.flatMap(s => Array<Decimal>(weight(s)).fill(mid(s)));
  const central = votes[Math.floor((votes.length - 1) / 2)].plus(votes[Math.floor(votes.length / 2)]).div(2);
  const asOf = Math.min(...kept.map(s => Date.parse(s.asOf)));
  const expiry = Math.min(asOf + 60_000, ...kept.map(s => Date.parse(s.expiresAt)));
  return { ticker, status: 'available', asOf: new Date(asOf).toISOString(), expiresAt: new Date(expiry).toISOString(),
    value: number(central), low: number(Decimal.min(...kept.map(s => s.bid))), high: number(Decimal.max(...kept.map(s => s.ask))),
    sources: kept, excluded: candidates.length - kept.length };
}
