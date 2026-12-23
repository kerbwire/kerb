import { dailyRanking, type DailyGap } from '../../../src/history/gap-model';

// The calendar stays on the selected UTC day even if no stars have samples that day.
export function gapSelection(rows: DailyGap[], day: string, side: DailyGap['side'],
  sort: 'discount' | 'premium', ticker: string, watch?: readonly string[]) {
  const saved = watch && new Set(watch);
  const scope = saved ? rows.filter(r => saved.has(r.ticker)) : rows;
  const tickers = [...new Set(scope.map(r => r.ticker))].sort();
  const selected = tickers.includes(ticker) ? ticker : '';
  return {
    tickers, selected,
    baseline: dailyRanking(scope, day, side, 'discount'),
    ranked: dailyRanking(scope, day, side, sort, selected),
  };
}
