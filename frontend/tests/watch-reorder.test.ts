import { expect, test } from 'bun:test';
import { applyOrder, moveStar } from '../src/dashboard/watchOrder';
import { saveStars } from '../src/dashboard/watchStorage';

const available = ['A','B','C'];
const original = ['X','B','Y','A','C','Z'];

test('move up and down in a preview without mutating or wrapping', () => {
  const draft = ['B','A','C'];
  expect(moveStar(draft, 0, -1)).toBe(draft);
  expect(moveStar(draft, 2, 1)).toBe(draft);
  expect(moveStar([], 0, 1)).toEqual([]);
  expect(moveStar(['A'], 0, -1)).toEqual(['A']);
  expect(moveStar(draft, 1, -1)).toEqual(['A','B','C']);
  expect(moveStar(draft, 1, 1)).toEqual(['B','C','A']);
  expect(draft).toEqual(['B','A','C']);
});

test('reorder just known tickers, preserving unavailable slots and duplicate counts', () => {
  expect(applyOrder(original, available, ['C','A','B'])).toEqual(['X','C','Y','A','B','Z']);
  expect(original).toEqual(['X','B','Y','A','C','Z']);
  expect(applyOrder(['A','X','A','B','C'], available, ['C','B','A'])).toEqual(['C','X','B','A','A']);
  expect(applyOrder(['X','Y'], available, [])).toEqual(['X','Y']);
  for (const invalid of [['B','A'], ['A','A','C'], ['C','B','D']]) {
    expect(() => applyOrder(original, available, invalid)).toThrow();
  }
});

test('recheck the entire saved order, including unavailable entries, before writing', () => {
  const updated = applyOrder(original, available, ['A','C','B']);
  for (const changed of [[], original.slice(1), [...original,'Q'], [...original].reverse()]) {
    const storage = { getItem: () => JSON.stringify(changed), setItem: () => { throw Error('unexpected write'); } };
    expect(saveStars(original, updated, storage)).toBe(false);
  }
});
