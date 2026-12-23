import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DailyGap } from '../../src/history/gap-model';
import { DailyGaps } from '../src/dashboard/DailyGapIndex';
import { gapSelection } from '../src/dashboard/gapSelection';
import { gapCsv } from '../src/dashboard/gapCsv';
import { gapTrend } from '../src/dashboard/GapTrend';

const day = '2026-12-20', prior = '2026-12-19';
const row: DailyGap = { day, ticker: 'AAPL', symbol: 'AAPL', issuer: 'robinhood', side: 'buy',
  median: -2, low: -4, high: 5, samples: 30, last: day + 'T16:00:00Z' };
const rows: DailyGap[] = [
  row, { ...row, symbol: 'AAPLon', issuer: 'ondo', samples: 29, median: 5 },
  { ...row, ticker: 'NVDA', symbol: 'NVDA', samples: 60, median: 3 },
  { ...row, side: 'sell', samples: 59 }, { ...row, day: prior, samples: 4, last: prior + 'T16:00:00Z' },
];

test('Any keeps all listings. Each minimum includes its boundary and excludes the row below it', () => {
  expect(gapSelection(rows, day, 'buy', 'discount', '').baseline).toHaveLength(3);
  for (const minimum of [5,30,60]) {
    const data = [row, rows[1], rows[2]].map((r,i) => ({ ...r, samples: minimum + i - 1 }));
    const { baseline, ranked } = gapSelection(data, day, 'buy', 'premium', '', undefined, minimum);
    expect(baseline).toEqual([data[2], data[1]]);
    expect(ranked).toEqual([data[1], data[2]]);
    expect(gapCsv(ranked)).toBe(gapCsv([data[1], data[2]]));
  }
});

test('a sample floor never pools issuer, side or day counts, or clears the selected stock', () => {
  const result = gapSelection(rows, day, 'buy', 'discount', 'AAPL', ['AAPL','NVDA'], 60);
  expect(result).toEqual({ selected: 'AAPL', tickers: ['AAPL','NVDA'], baseline: [rows[2]], ranked: [] });
  expect(gapCsv(result.ranked)).toBeNull();
  expect(gapSelection(rows, day, 'sell', 'discount', 'AAPL', ['AAPL'], 60).baseline).toEqual([]);
  expect(gapSelection(rows, prior, 'buy', 'premium', '', undefined, 5).ranked).toEqual([]);
  expect(gapSelection(rows, day, 'buy', 'premium', 'AAPL', ['AAPL'], 30).ranked).toEqual([row]);
});

test('seven-day detail keeps observations below the daily floor and the default control is Any', () => {
  const data = { asOf: row.last, rows };
  expect(gapTrend(data,row).days.slice(-2).map(d => d.row?.samples)).toEqual([4,30]);
  const html = renderToStaticMarkup(<DailyGaps data={data}/>);
  expect(html).toContain('Minimum samples');
  expect(html).toContain('Any');
  expect(html).toContain('3 listings');
});
