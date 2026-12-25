import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DailyGap, GapIndex } from '../../src/history/gap-model';
import { gapTrend, GapTrend } from '../src/dashboard/GapTrend';
import { DailyGaps } from '../src/dashboard/DailyGapIndex';

const asOf = '2027-01-02T00:01:00Z';
const row: DailyGap = { day: '2027-01-02', ticker: 'AAPL', issuer: 'ondo', symbol: 'AAPLon', side: 'buy',
  median: -0.1, low: -12, high: 40, samples: 1, last: asOf };
const earlier = { ...row, day: '2026-12-28', median: -0.3, samples: 21, last: '2026-12-28T12:00:00Z' };
const data: GapIndex = { rows: [row, earlier], asOf };

test('uses exactly seven UTC dates through the snapshot across a year boundary', () => {
  const { days, change } = gapTrend(data, row);
  expect(days.map(d => d.day)).toEqual(['2026-12-27','2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02']);
  expect(days.filter(d => d.partial)).toEqual([days[6]]);
  expect(days.filter(d => !d.row)).toHaveLength(5);
  expect(change).toEqual({ from: earlier.day, to: row.day, bps: '+0.2' });
});

test('isolates ticker, symbol, issuer and side, even if other series fill a missing day', () => {
  const wrong: DailyGap[] = [{ ...earlier, ticker: 'A' }, { ...earlier, symbol: 'AAPL' },
    { ...earlier, issuer: 'robinhood' }, { ...earlier, side: 'sell' },
    { ...earlier, day: '2026-12-26' }, { ...earlier, day: '2027-01-03' }];
  const result = gapTrend({ asOf, rows: [row, ...wrong] }, row);
  expect(result.change).toBeNull();
  expect(result.days.filter(d => d.row)).toHaveLength(1);
});

test('sell change is later minus earlier including true zero, never synthetic missing values', () => {
  const sell = { ...row, side: 'sell' as const, median: 0, day: '2027-01-01' };
  for (const [value, expected] of [[2, '-2'], [0, '0'], [-0.00001, '+0.00001']] as const) {
    const result = gapTrend({ asOf, rows: [...data.rows, { ...earlier, side: 'sell', median: value }, sell] }, sell);
    expect(result.change).toEqual({ from: earlier.day, to: sell.day, bps: expected });
    expect(result.days[6].row).toBeNull();
  }
});

test('ambiguous same-day observations are excluded from changes', () => {
  const duplicate = { ...data, rows: [row, earlier, { ...earlier, median: 13 }] };
  expect(gapTrend(duplicate, row).change).toBeNull();
  const html = renderToStaticMarkup(<GapTrend listing={row} data={duplicate} close={() => {}}/>);
  for (const label of ['Conflicting data', 'needs two days', 'No data', 'Partial', 'Daily median (bps)', 'Samples']) {
    expect(html).toContain(label);
  }
});

test('rankings retain comparison links and CSV before expanding the exact listing', () => {
  const table = renderToStaticMarkup(<DailyGaps data={data}/>);
  expect(table).toContain('7-day buy gap for AAPLon');
  expect(table).toContain('/dashboard/compare?ticker=AAPL');
  expect(table).toContain('Export CSV');
  expect(table).not.toContain('id="gap-trend"');
});

test('coverage counts raw signs, excludes conflicts and gaps, and chooses the latest tied UTC days', () => {
  const series = [-0.0000001, 1.234501, 0, -0.0000001, 1.234502, 1.234502, 20].map((median, i) => ({
    ...row, day: gapTrend(data, row).days[i].day, median,
  }));
  const result = gapTrend({ asOf, rows: [...series].reverse().concat(series[6]) }, row);
  expect(result.coverage).toEqual({ observed: 6, missing: 0, conflicting: 1, below: 2, at: 1, above: 3,
    lowest: series[3], highest: series[5] });
  const sparse = gapTrend({ asOf, rows: [row, earlier, earlier, { ...earlier, side: 'sell' }] }, row);
  expect(sparse.coverage).toMatchObject({ observed: 1, missing: 5, conflicting: 1, below: 1, above: 0, at: 0 });
});

test('coverage uses unrounded medians, marks partial extrema and shows no range with fewer than two observations', () => {
  const render = (rows: DailyGap[]) => renderToStaticMarkup(<GapTrend listing={row} data={{ rows, asOf }} minimum={60} close={() => {}}/>);
  const low = { ...earlier, median: -0.10001 };
  expect(gapTrend({ asOf, rows: [low, row] }, row).coverage.lowest).toBe(low);
  expect(render([low, row])).toContain('Jan 2</time> · Partial');
  expect(render([low, row])).toContain('includes days below the sample minimum');
  expect(render([row])).toContain('Only median');
  expect(render([row])).not.toContain('Lowest median');
  expect(render([row, row])).not.toContain('Only median');
  expect(render([])).not.toContain('Highest median');
  expect(gapTrend({ asOf, rows: [] }, row).coverage).toEqual({
    observed: 0, missing: 7, conflicting: 0, below: 0, at: 0, above: 0, lowest: null, highest: null,
  });
  const flat = gapTrend({ asOf, rows: [row, { ...earlier, median: row.median }] }, row);
  expect(flat.coverage.lowest).toBe(row);
  expect(flat.coverage.highest).toBe(row);
});
