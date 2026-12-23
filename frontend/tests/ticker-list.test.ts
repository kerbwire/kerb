import { expect, test } from 'bun:test';
import { tickerList } from '../src/dashboard/tickerList';

const assets = ['AAPL', 'AA', 'BRK.B', 'syrupUSDC'].map(ticker => ({ ticker }));

test('single searches stay on the ordinary ticker, name, ISIN and address path', () => {
  for (const value of ['', 'Apple', ' $aa ', 'US0378331005', '0x1234', ' , ; ']) {
    expect(tickerList(value, assets)).toBeNull();
  }
});

test('lists match whole canonical symbols once in directory order', () => {
  expect(tickerList('  $syrupusdc , ; $ brK.b；aA， $AA, ', assets))
    .toEqual({ matched: new Set(['AA', 'BRK.B', 'syrupUSDC']), unknown: 0 });
  expect(tickerList('AA,', assets)?.matched.has('AAPL')).toBe(false);
});

test('unmatched names, aliases and invalid tokens contribute only a unique count', () => {
  expect(tickerList('Apple, $APPLE, AAPLon, US0378331005, <img>, AAPL', assets))
    .toEqual({ matched: new Set(['AAPL']), unknown: 4 });
  expect(tickerList('$$AA; $,BRK', assets)).toEqual({ matched: new Set(), unknown: 3 });
});
