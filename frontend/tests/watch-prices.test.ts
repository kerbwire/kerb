import { expect, test } from 'bun:test';
import type { Asset } from '../../src/client';
import type { DirectoryMark } from '../src/dashboard/DirectoryControls';
import { watchRows } from '../src/dashboard/watchPrices';

const marks: DirectoryMark[] = [
  { label: 'High', value: '42.0000000001234' }, { label: 'Missing' }, { label: 'Low', value: '0.00001' },
  { label: 'Old', value: '42', status: 'Stale' }, { label: 'Halt', status: 'Halted' },
  { label: 'Waiting', status: 'Loading' }, { label: 'Quotes', status: 'View quotes' },
  ...['0', '-2', 'Infinity', 'NaN', ''].map(value => ({ label: 'Bad', value })),
];
const assets = marks.map((_, i) => ({ ticker: 'T' + i, name: 'Asset', listings: [], isin: '' } as Asset));
const markFor = (asset: Asset) => marks[assets.indexOf(asset)];

test('one mark per match drives status counts, filtering, stable sorting and cells', () => {
  let calls = 0;
  const rows = watchRows(assets, 'With price', 'Lowest price', item => { calls++; return markFor(item); });
  expect(calls).toBe(assets.length);
  expect(rows.counts).toEqual({ All: 12, 'With price': 2, 'Without price': 10 });
  expect(rows.shown.map(r => r.item)).toEqual([assets[0], assets[2]]);
  expect(rows.ordered.map(r => r.mark.value)).toEqual(['0.00001', '42.0000000001234']);
  const missing = watchRows(assets, 'Without price', 'Highest price', markFor);
  expect(missing.ordered.map(r => r.item)).toEqual(assets.filter(a => !rows.shown.some(r => r.item === a)));
  expect(missing.ordered.every(r => !r.mark.value)).toBeTrue();
  expect(marks[3].value).toBe('42');
});

test('recomputes on searched subsets and changed readings without dropping unpriced rows from All', () => {
  const subset = assets.slice(0, 2);
  expect(watchRows(subset, 'All', 'Saved order', markFor).ordered.map(r => r.item)).toEqual(subset);
  const stale = watchRows(subset, 'With price', 'Ticker A–Z', () => marks[3]);
  expect(stale.counts).toEqual({ All: 2, 'With price': 0, 'Without price': 2 });
  expect(stale.shown).toEqual([]);
  expect(watchRows([], 'All', 'Saved order', markFor).counts.All).toBe(0);
});
