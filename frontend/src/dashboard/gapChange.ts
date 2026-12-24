import type { DailyGap } from '../../../src/history/gap-model';
import { Decimal } from '../../../src/normalize/units';

// Cover the full decimal span of two finite JS numbers, even at opposite
// exponent extremes, without changing precision elsewhere in the app.
const Median = Decimal.clone({ precision: 650 });
type Status = 'compared' | 'current_below_minimum' | 'missing_prior' | 'prior_below_minimum' |
  'ambiguous_current' | 'ambiguous_prior' | 'ambiguous_both';
export type GapComparison = {
  current: DailyGap; priorDay: string; prior?: DailyGap; change: Decimal | null; status: Status;
};

export function previousDay(day: string) {
  return new Date(Date.parse(day + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
}

const identity = (r: DailyGap) => JSON.stringify([r.ticker, r.symbol, r.issuer, r.side]);

export function compareGaps(rows: readonly DailyGap[], ranked: readonly DailyGap[], day: string, minimum: number): GapComparison[] {
  const priorDay = previousDay(day);
  // Detect conflicts before filtering on sample count. A null entry is ambiguous.
  const currentRows = new Map<string, DailyGap | null>();
  const priorRows = new Map<string, DailyGap | null>();
  for (const row of rows) {
    const index = row.day === day ? currentRows : row.day === priorDay ? priorRows : null;
    if (!index) continue;
    const key = identity(row);
    index.set(key, index.has(key) ? null : row);
  }
  return ranked.map(current => {
    const key = identity(current);
    const prior = priorRows.get(key);
    const status: Status = currentRows.get(key) === null ? (prior === null ? 'ambiguous_both' : 'ambiguous_current')
      : prior === null ? 'ambiguous_prior' : !prior ? 'missing_prior'
      : current.samples < minimum ? 'current_below_minimum' : prior.samples < minimum ? 'prior_below_minimum' : 'compared';
    const change = status === 'compared' && prior ? new Median(current.median).minus(prior.median) : null;
    return { current, priorDay, prior: prior ?? undefined, change, status };
  });
}

const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function rankChanges(comparisons: readonly GapComparison[]) {
  return [...comparisons].sort(({ current: a, change: x }, { current: b, change: y }) => {
    if (x && !y) return -1;
    if (!x && y) return 1;
    // Break equal magnitudes independently of input order and the previous sort.
    return (x && y ? y.abs().cmp(x.abs()) : 0) ||
      lexical(a.ticker, b.ticker) || lexical(a.symbol, b.symbol) || lexical(a.issuer, b.issuer) ||
      a.median - b.median || b.samples - a.samples || lexical(a.last, b.last) || a.low - b.low || a.high - b.high;
  });
}
