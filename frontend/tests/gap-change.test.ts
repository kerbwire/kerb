import { expect, test } from 'bun:test';
import type { DailyGap } from '../../src/history/gap-model';
import { compareGaps, previousDay, rankChanges } from '../src/dashboard/gapChange';
import { gapSelection } from '../src/dashboard/gapSelection';
import { gapBps } from '../src/dashboard/GapTrend';

const current: DailyGap = {
  day: '2027-01-01', ticker: 'AAPL', symbol: 'AAPLon', issuer: 'ondo', side: 'buy',
  median: 0.3, low: -1, high: 5, samples: 30, last: '2027-01-01T03:10:00Z',
};
const prior = { ...current, day: '2026-12-31', median: 0.1, last: '2026-12-31T23:59:00Z' };
const compare = (...others: DailyGap[]) => compareGaps([current, ...others], [current], current.day, 30)[0];

test('the comparison uses the immediately preceding UTC calendar day, including leap day', () => {
  expect(previousDay(current.day)).toBe('2026-12-31');
  expect(previousDay('2024-03-01')).toBe('2024-02-29');
  expect(previousDay('2026-03-01')).toBe('2026-02-28');
  expect(previousDay('2026-05-01')).toBe('2026-04-30');
  expect(compare({ ...prior, day: '2026-12-30' })).toMatchObject({ status: 'missing_prior', change: null });
});

test('matches ticker, symbol, issuer and side exactly and keeps the ranked row even without a match', () => {
  for (const row of [{ ...prior, ticker: 'OTHER' }, { ...prior, symbol: 'AAPL' },
    { ...prior, issuer: 'robinhood' as const }, { ...prior, side: 'sell' as const }]) {
    expect(compare(row)).toMatchObject({ current, change: null, status: 'missing_prior' });
    expect(compare(row, prior).change?.toFixed()).toBe('0.2');
  }
});

test('raw decimal subtraction distinguishes tiny moves and equality from absent data', () => {
  for (const [median, expected] of [[0.1, '+0.2'], [0.3, '0'], [0.30000000000000004, '-0.00000000000000004'],
    [0.29999999999999993, '+0.00000000000000007']] as const) {
    const result = compare({ ...prior, median });
    expect(result.status).toBe('compared');
    expect(gapBps(result.change!)).toBe(expected);
  }
});

test('each day must meet the inclusive cutoff and conflicts are detected before filtering', () => {
  const short = { ...prior, samples: 29 };
  expect(compare(prior).status).toBe('compared');
  expect(compare(short)).toMatchObject({ prior: short, status: 'prior_below_minimum', change: null });
  const low = { ...current, samples: 29 };
  expect(compareGaps([low, prior], [low], current.day, 30)[0].change).toBeNull();
  expect(compare(prior, short)).toMatchObject({ prior: undefined, status: 'ambiguous_prior', change: null });
  expect(compare(prior, low)).toMatchObject({ prior, status: 'ambiguous_current', change: null });
  expect(compare(prior, prior, current).status).toBe('ambiguous_both');
  const rows = [current, low, prior];
  const { ranked } = gapSelection(rows, current.day, 'buy', 'discount', '', ['AAPL'], 30);
  expect(ranked).toEqual([current]);
  expect(compareGaps(rows, ranked, current.day, 30)[0].change).toBeNull();
});

test('sorts absolute unrounded differences, signed ties by listing, zero ahead of missing', () => {
  const values = [['ZZZ', -2], ['AAA', 2], ['CC', 0.12341], ['DD', 0.12342],
    ['BB', 1e-17], ['ZERO', 0], ['ABSENT', null], ['MISSING', null]] as const;
  const today = values.map(([ticker, median]) => ({ ...current, ticker, median: median ?? 5 }));
  const yesterday = today.slice(0, 6).map(r => ({ ...prior, ticker: r.ticker, median: 0 }));
  const comparisons = compareGaps([...today, ...yesterday], today, current.day, 0);
  for (const rows of [comparisons, [...comparisons].reverse()]) {
    const sorted = rankChanges(rows);
    expect(sorted.map(c => c.current.ticker)).toEqual(['AAA','ZZZ','DD','CC','BB','ZERO','ABSENT','MISSING']);
    expect(sorted.slice(0, 2).map(c => c.change?.toFixed())).toEqual(['2','-2']);
    expect(sorted.slice(2, 4).map(c => gapBps(c.change!))).toEqual(['+0.123','+0.123']);
  }
  expect(comparisons[0].current.ticker).toBe('ZZZ');
});
