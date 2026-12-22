import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { dailyRanking, gapIndexSchema, type GapIndex } from '../../src/history/gap-model';
import { DailyGaps, DailyGapIndex } from '../src/dashboard/DailyGapIndex';

const asOf = '2026-12-20T16:00:00.000Z';
const day = asOf.slice(0, 10);
const row = { day, ticker: 'NVDA', issuer: 'robinhood' as const, side: 'buy' as const, symbol: 'NVDA',
  median: 21, low: -3, high: 50, samples: 100, last: asOf };
const data: GapIndex = { asOf, rows: [row, { ...row, symbol: 'NVDAon', issuer: 'ondo', median: -200, low: -200 }] };

test('starts folded, sorts paired issuer observations and shows direction, breadth and date', () => {
  const start = renderToStaticMarkup(<DailyGapIndex/>);
  expect(start).toContain('Daily Gap Index');
  expect(start).not.toContain('open=""');
  const html = renderToStaticMarkup(<DailyGaps data={data}/>);
  expect(html.indexOf('NVDAon')).toBeLessThan(html.indexOf('+0.21%'));
  expect(html).toContain('-2.00%');
  expect(html).toContain('Samples');
  expect(html).toContain('Largest discount');
  expect(html).toContain('Largest premium');
  expect(html).toContain('aria-sort="ascending"');
  expect(html).toContain('1 below');
  expect(html).toContain('1 above');
  expect(html).toContain('Dec 20');
  expect(html).toContain('90 seconds');
  expect(dailyRanking(data.rows, day, 'buy', 'premium')[0]).toEqual(row);
  expect(dailyRanking(data.rows, day, 'sell', 'premium')).toHaveLength(0);
});

test('rejects inconsistent or empty observations and never fabricates a daily value', () => {
  for (const replace of [{ samples: 0 }, { high: -10 }, { day: '2025-01-01' }, { low: Infinity }]) {
    expect(gapIndexSchema.safeParse({ asOf, rows: [{ ...row, ...replace }] }).success).toBe(false);
  }
  const empty = renderToStaticMarkup(<DailyGaps data={{ asOf, rows: [] }}/>);
  expect(empty).toContain('No paired prices');
  expect(empty).not.toContain('0.00%');
});
