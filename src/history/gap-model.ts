import { z } from 'zod';

export const indexDays = 7;
export const gapIndexSchema = z.object({
  asOf: z.iso.datetime(),
  rows: z.array(z.object({
    day: z.iso.date(), ticker: z.string().regex(/^[A-Z0-9.-]{1,12}$/), symbol: z.string().min(1).max(32),
    issuer: z.enum(['robinhood', 'ondo']), side: z.enum(['buy', 'sell']),
    median: z.number().finite(), low: z.number().finite(), high: z.number().finite(),
    samples: z.number().int().positive().max(1440), last: z.iso.datetime(),
  }).refine(r => r.low <= r.median && r.median <= r.high && r.last.startsWith(r.day))).max(5000),
});
export type GapIndex = z.infer<typeof gapIndexSchema>;
export type DailyGap = GapIndex['rows'][number];

export function dailyRanking(rows: DailyGap[], day: string, side: DailyGap['side'],
  sort: 'discount' | 'premium', ticker = '') {
  return rows.filter(r => r.day === day && r.side === side && (!ticker || r.ticker === ticker))
    .sort((a, b) => (a.median - b.median) * (sort === 'discount' ? 1 : -1)
      || b.samples - a.samples || a.symbol.localeCompare(b.symbol));
}
