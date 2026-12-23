import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DailyGap } from '../../src/history/gap-model';
import { DailyGaps } from '../src/dashboard/DailyGapIndex';
import { gapSelection } from '../src/dashboard/gapSelection';
import { gapCsv } from '../src/dashboard/gapCsv';
import { localize } from '../src/locale';

const day = '2026-12-20';
const base: DailyGap = { day, ticker: 'SPY', symbol: 'SPY', issuer: 'robinhood', side: 'buy',
  median: -12, low: -30, high: 50, samples: 10, last: day + 'T17:00:00Z' };
const rows: DailyGap[] = [
  base, { ...base, symbol: 'SPYon', issuer: 'ondo', median: 16 },
  { ...base, ticker: 'AAPL', symbol: 'AAPL', median: -23 },
  { ...base, ticker: 'NVDA', symbol: 'NVDA', median: 41 },
  { ...base, side: 'sell', median: 8 },
  { ...base, day: '2026-12-19', last: '2026-12-19T20:00:00Z', median: 32 },
];

test('scopes overview and CSV to all issuers of saved stocks, respecting side, date and sort', () => {
  const scope = gapSelection(rows, day, 'buy', 'premium', '', ['SPY', 'SPY', 'OLD']);
  expect(scope.tickers).toEqual(['SPY']);
  expect(scope.baseline.map(r => r.median)).toEqual([-12, 16]);
  expect(scope.ranked.map(r => r.median)).toEqual([16, -12]);
  expect(gapCsv(scope.ranked)).toBe(gapCsv([rows[1], base]));
  expect(gapSelection(rows, day, 'sell', 'discount', '', ['SPY']).ranked).toEqual([rows[4]]);
  expect(gapSelection(rows, '2026-12-19', 'buy', 'discount', '', ['SPY']).ranked).toEqual([rows[5]]);
});

test('ticker narrows rows inside the saved scope and clears when no longer eligible', () => {
  const view = (watch: string[]) => gapSelection(rows, day, 'buy', 'discount', 'SPY', watch);
  expect(view(['SPY','NVDA']).baseline).toHaveLength(3);
  expect(view(['SPY','NVDA']).ranked).toHaveLength(2);
  expect(view(['NVDA'])).toMatchObject({ selected: '', ranked: [rows[3]] });
});

test('empty, unsupported and unsampled watchlists never export unfiltered data', () => {
  for (const watch of [[], ['XAU'], ['AAPL']]) {
    const result = gapSelection(rows, day, 'sell', 'premium', '', watch);
    expect(result.baseline).toEqual([]);
    expect(gapCsv(result.ranked)).toBeNull();
  }
  expect(gapSelection(rows, day, 'sell', 'premium', '').ranked).toEqual([rows[4]]);
});

test('the index starts unfiltered with a distinct accessible name and translated reset', () => {
  const html = renderToStaticMarkup(<DailyGaps watch={['SPY']} data={{ rows, asOf: base.last }}/>);
  expect(html).toContain('Watchlist only · Daily Gap Index');
  expect(html).toContain('aria-pressed="false"');
  expect(html).toContain('4 listings');
  expect(localize('Show all tickers', 'zh-CN')).toBe('显示全部股票');
  expect(localize('Watchlist only · Daily Gap Index', 'zh-CN')).toBe('仅自选 · 每日价差指数');
});
