import { expect, test } from 'bun:test';
import type { DailyGap } from '../../src/history/gap-model';
import { compareGaps, rankChanges } from '../src/dashboard/gapChange';
import { comparisonCsv, gapCsv } from '../src/dashboard/gapCsv';

const row: DailyGap = { day: '2027-01-01', ticker: 'ABC', symbol: 'A,"B', issuer: 'ondo', side: 'sell',
  median: 0.3, low: 0, high: 1, samples: 30, last: '2027-01-01T01:05:00.000Z' };
const prior = { ...row, day: '2026-12-31', last: '2026-12-31T23:58:00.000Z', median: 0.1 };
const csv = (...others: DailyGap[]) => comparisonCsv(compareGaps([row,...others], [row], row.day, 30));

test('comparison CSV appends prior observations, exact signed change and status to standard fields', () => {
  const [header,line] = gapCsv([row])!.split('\r\n');
  expect(csv(prior)).toBe([header + ',prior_day_utc,prior_median_bps,prior_samples,change_bps,comparison_status',
    line + ',"2026-12-31",0.1,30,+0.2,"compared"', ''].join('\r\n'));
  expect(csv(prior)).toContain('"A,""B"');
  expect(csv({ ...prior, median: 0.30000000000000004 })).toEndWith(',-0.00000000000000004,"compared"\r\n');
  expect(csv({ ...prior, median: 0.3 })).toEndWith(',0.3,30,0,"compared"\r\n');
  expect(csv({ ...prior, samples: 29 })).toEndWith(',0.1,29,,"prior_below_minimum"\r\n');
  expect(csv()).toEndWith(',"2026-12-31",,,,"missing_prior"\r\n');
  expect(csv(prior, prior)).toEndWith(',"2026-12-31",,,,"ambiguous_prior"\r\n');
  expect(csv(prior, row)).toEndWith(',0.1,30,,"ambiguous_current"\r\n');
  expect(comparisonCsv([])).toBeNull();
});

test('CSV follows ranked order without changing the normal export or allowing unsafe labels', () => {
  const first = { ...row, ticker: 'DEF' };
  const rows = [first,row,prior];
  const before = gapCsv(rows);
  const sorted = rankChanges(compareGaps(rows, [first,row], row.day, 30));
  expect(comparisonCsv(sorted)!.split('\r\n')[1]).toContain('"ABC"');
  expect(gapCsv(rows)).toBe(before);
  for (const symbol of [' +1', '＝1', '@x', 'a\nb']) {
    expect(() => comparisonCsv([...sorted, { ...sorted[0], current: { ...row, symbol } }])).toThrow('Unsafe label');
  }
  expect(() => csv({ ...prior, median: Infinity })).toThrow();
});
