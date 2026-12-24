import { expect, test } from 'bun:test';
import { isTickerList, requestedOrder, reviewTickerList, tickerList, unknownPreview } from '../src/dashboard/tickerList';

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

test('review preserves first input order, counts extra occurrences and keeps unknowns local', () => {
  const query = ' $brk.b； ;foo-Bar，$FOO-BAR, AA; $aa;AA; $; $, syrupusdc';
  const list = reviewTickerList(query, assets)!;
  expect(list.entries).toEqual([
    { input: '$brk.b', ticker: 'BRK.B' }, { input: 'foo-Bar' }, { input: 'AA', ticker: 'AA' },
    { input: '$' }, { input: 'syrupusdc', ticker: 'syrupUSDC' },
  ]);
  expect(list.repeated).toBe(4);
  expect(list.unknown).toBe(2);
  expect([...list.matched]).toEqual(['AA', 'BRK.B', 'syrupUSDC']);
  expect(reviewTickerList(query, [...assets, { ticker: 'FOO-BAR' }])?.unknown).toBe(1);
  expect(tickerList(query, assets)).toEqual({ matched: list.matched, unknown: 2 });
  expect(reviewTickerList(' ；， ', assets)).toBeNull();
});

test('only unknown display text is shortened, with control characters made visible', () => {
  expect(unknownPreview('a\u202Eb\u0000')).toBe('a�b�');
  expect(unknownPreview('🌕'.repeat(33))).toBe('🌕'.repeat(32) + '…');
  const input = 'x'.repeat(10000);
  expect(reviewTickerList(input + ',' + input + 'a, AA', assets)?.entries.length).toBe(3);
  expect(unknownPreview(input)).toBe('x'.repeat(32) + '…');
});

test('list mode ends with single searches or blank separators', () => {
  for (const query of ['', '  , ； ', 'AAPL', 'Apple', 'US0378331005', 'AAPL,', 'foo；bar', '$，', 'x-y;z']) {
    expect(isTickerList(query)).toBe(reviewTickerList(query, assets) !== null);
  }
});

test('list order uses first positions of visible exact matches and preserves directory rows', () => {
  const query = 'foo, syrupusdc, BRK.B；$aa, $SYRUPUSDC，aa,AAPL';
  const list = reviewTickerList(query, assets)!;
  const directory = Object.freeze([...assets]);
  expect(requestedOrder(list, directory)).toEqual([...assets].reverse());
  expect(requestedOrder(list, [assets[1], assets[3]])).toEqual([assets[3], assets[1]]);
  expect(requestedOrder(list, [])).toEqual([]);
  const loaded = [...assets, { ticker: 'FOO' }];
  expect(requestedOrder(reviewTickerList(query, loaded)!, loaded)[0]).toBe(loaded[4]);
  expect(directory).toEqual(assets);
});
