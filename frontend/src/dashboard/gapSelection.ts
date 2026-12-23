import { dailyRanking, type DailyGap } from '../../../src/history/gap-model';

// The calendar stays on the selected UTC day even if no stars have samples that day.
export function gapSelection(rows: DailyGap[], day: string, side: DailyGap['side'],
  sort: 'discount' | 'premium', ticker: string, watch?: readonly string[], minimum = 0) {
  const saved = watch && new Set(watch);
  const scope = saved ? rows.filter(r => saved.has(r.ticker)) : rows;
  const tickers = [...new Set(scope.map(r => r.ticker))].sort();
  const selected = tickers.includes(ticker) ? ticker : '';
  // Keep the stock selector stable when a listing falls below the daily minimum.
  const eligible = minimum ? scope.filter(r => r.samples >= minimum) : scope;
  return {
    tickers, selected,
    baseline: dailyRanking(eligible, day, side, 'discount'),
    ranked: dailyRanking(eligible, day, side, sort, selected),
  };
}
