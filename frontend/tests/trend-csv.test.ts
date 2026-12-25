import { expect, test } from 'bun:test';
import type { DailyGap } from '../../src/history/gap-model';
import { gapTrend } from '../src/dashboard/GapTrend';
import { trendCsv } from '../src/dashboard/gapCsv';

const asOf = '2028-03-01T00:30:00.000Z';
const listing: DailyGap = { day: '2028-03-01', ticker: 'BRK.B', symbol: 'BRK,"B"', issuer: 'ondo',
  side: 'sell', median: 0, low: -1e-10, high: 0.30000000000000004, samples: 30, last: asOf };
const prior = { ...listing, day: '2028-02-29', median: -1e-10, samples: 1, last: '2028-02-29T12:00:00Z' };
const series = (rows: DailyGap[]) => gapTrend({ asOf, rows }, listing).days;

test('trend export preserves seven UTC days, exact numbers, quoted labels and below-minimum samples', () => {
  const days = series([listing, prior, { ...prior, side: 'buy' }]);
  const lines = trendCsv(asOf, listing, days).split('\r\n');
  expect(lines).toHaveLength(9);
  expect(lines[0]).toBe('snapshot_utc,ticker,symbol,issuer,side,day_utc,partial,status,median_bps,low_bps,high_bps,samples,last_observation_utc');
  const prefix = '"2028-03-01T00:30:00.000Z","BRK.B","BRK,""B""","ondo","sell",';
  expect(lines.slice(1, 6)).toEqual([24, 25, 26, 27, 28].map(n => prefix + '"2028-02-' + n + '",false,"missing",,,,,'));
  expect(lines[6]).toBe(prefix + '"2028-02-29",false,"observed",-0.0000000001,-0.0000000001,0.30000000000000004,1,"2028-02-29T12:00:00Z"');
  expect(lines[7]).toBe(prefix + '"2028-03-01",true,"observed",0,-0.0000000001,0.30000000000000004,30,"2028-03-01T00:30:00.000Z"');
  expect(lines[8]).toBe('');
});

test('conflicts and missing partial days keep identity without inventing any measurements', () => {
  const lines = trendCsv(asOf, listing, series([prior, prior])).split('\r\n');
  expect(lines[6]).toEndWith('"sell","2028-02-29",false,"conflicting",,,,,');
  expect(lines[7]).toEndWith('"sell","2028-03-01",true,"missing",,,,,');
  expect(trendCsv(asOf, listing, series([listing, listing]))).toContain('true,"conflicting",,,,,');
});

test('rejects unsafe cells before a download, even with no observed days', () => {
  for (const symbol of ['=1', ' ＠x', '＋1', '-2', 'a\rb', 'a\u202eb', '  ']) {
    expect(() => trendCsv(asOf, { ...listing, symbol }, series([]))).toThrow();
  }
  expect(() => trendCsv(asOf, listing, series([{ ...listing, low: NaN }]))).toThrow();
  expect(() => trendCsv(asOf, listing, series([{ ...listing, last: '=unsafe' }]))).toThrow();
  expect(() => trendCsv(asOf, listing, series([]).slice(1))).toThrow();
});
