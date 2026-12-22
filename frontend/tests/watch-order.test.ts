import { expect, test } from 'bun:test';
import { orderWatchlist, type WatchOrder } from '../src/dashboard/watchOrder';

const rows = ['Z', 'c', 'A', 'F', 'B', 'D', 'E', 'G'].map((ticker, i) =>
  ({ ticker, value: [undefined, '10', '2', 'NaN', '10', '0', 'Infinity', '-1'][i] }));
const symbols = (order: WatchOrder) => orderWatchlist(rows, order, item => item).map(r => r.ticker).join('');

test('sorts available numeric prices stably with unavailable marks last in both directions', () => {
  expect(symbols('Highest price')).toBe('cBAZFDEG');
  expect(symbols('Lowest price')).toBe('AcBZFDEG');
});

test('ticker order ignores case and leaves original saved order intact', () => {
  expect(symbols('Ticker A–Z')).toBe('ABcDEFGZ');
  expect(symbols('Saved order')).toBe('ZcAFBDEG');
});

test('keeps filtered rows and identity when every mark is unavailable', () => {
  const filtered = rows.slice(2);
  expect(orderWatchlist(filtered, 'Lowest price', () => ({}))).toEqual(filtered);
  expect(orderWatchlist(filtered, 'Highest price', row => row)[0]).toBe(rows[4]);
});
