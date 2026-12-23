import { expect, test } from 'bun:test';
import { searchTape } from '../src/dashboard/afterHoursModel';

const ranked = [
  { ticker: 'MSFT', name: 'Microsoft' },
  { ticker: 'AAPL', name: 'Apple' },
  { ticker: 'AA', name: 'Alcoa' },
  { ticker: 'BRK.B', name: 'Berkshire Hathaway' },
];

test('single ticker and company searches preserve rank and support partial matches', () => {
  expect(searchTape(ranked, ' $aa ')).toEqual(ranked.slice(1,3));
  expect(searchTape(ranked, ' pPlE ')).toEqual([ranked[1]]);
  expect(searchTape(ranked, 'HATHAWAY')).toEqual([ranked[3]]);
  for (const search of ['', '  ', ' ; , ，；']) expect(searchTape(ranked, search)).toBe(ranked);
});

test('lists match whole tickers once within the existing scope without reordering', () => {
  expect(searchTape(ranked, 'brk.b, $AA； ; $msft， AA, unknown')).toEqual([ranked[0], ranked[2], ranked[3]]);
  expect(searchTape(ranked, 'AA,')).toEqual([ranked[2]]);
  expect(searchTape(ranked, 'Apple, AAP, XX')).toEqual([]);
  expect(searchTape(ranked.slice(1), 'MSFT, AAPL')).toEqual([ranked[1]]);
  expect(searchTape([], 'AA, AAPL')).toEqual([]);
  expect(ranked.map(row => row.ticker)).toEqual(['MSFT','AAPL','AA','BRK.B']);
});
