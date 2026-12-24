import { expect, test } from 'bun:test';
import { filterTapeGap, searchTape } from '../src/dashboard/afterHoursModel';

const rows = [null, 0, 24.9, 25, 49.9, 50, 99.9, 100, 199.9, 200, NaN, Infinity, -Infinity]
  .map((gapBps, i) => ({ ticker: 'T' + i, name: 'Example ' + i, gapBps }));

test('Any preserves the full view, while an inclusive gap minimum requires a finite displayed value', () => {
  expect(filterTapeGap(rows, 0)).toBe(rows);
  for (const [minimum, first] of [[25, 3], [50, 5], [100, 7], [200, 9]]) {
    expect(filterTapeGap(rows, minimum)).toEqual(rows.slice(first, 10));
  }
  expect(filterTapeGap([], 50)).toEqual([]);
});

test('filtering after ticker search preserves rank, including ties, and never mutates the source', () => {
  const ranked = [rows[9], rows[3], { ...rows[3], ticker: 'Z' }, rows[0], rows[5]];
  const before = structuredClone(ranked);
  const matches = searchTape(ranked, 'Z, T0, T5, T3');
  expect(filterTapeGap(matches, 25)).toEqual([ranked[1], ranked[2], ranked[4]]);
  expect(filterTapeGap(matches, 100)).toEqual([]);
  expect(ranked).toEqual(before);
});
