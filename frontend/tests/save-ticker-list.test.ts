import { expect, test } from 'bun:test';
import { readStars, saveStars, visibleAdditions } from '../src/dashboard/watchStorage';
import { tickerList } from '../src/dashboard/tickerList';

test('only append unique visible canonical matches, preserving saved order and unavailable stars', () => {
  const assets = ['AAPL','syrupUSDC','META','NVDA','XAU'].map(ticker => ({ ticker }));
  const list = tickerList('meta, $NVDA; aapl ; syrupusdc, AAPL, XAU, <invalid>', assets)!;
  const visible = [...list.matched].filter(t => t !== 'XAU');
  const watch = ['OLD','META','SPY'];
  expect(list.unknown).toBe(1);
  const { additions, existing } = visibleAdditions([...visible, 'NVDA'], watch);
  expect(additions).toEqual(['AAPL','syrupUSDC','NVDA']);
  expect(existing).toBe(1);
  const stored = new Map([['kerb-watchlist', JSON.stringify(watch)], ['other', 'preserved']]);
  const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string,v: string) => { stored.set(k,v); } };
  expect(saveStars(watch, [...watch, ...additions], storage)).toBe(true);
  expect(readStars(storage)).toEqual(['OLD','META','SPY','AAPL','syrupUSDC','NVDA']);
  expect(stored.get('other')).toBe('preserved');
});

test('no silent limits, no write for unchanged or stale previews', () => {
  const symbols = Array.from({ length: 1001 }, (_, i) => 'T' + i);
  expect(visibleAdditions(symbols, []).additions).toEqual(symbols);
  expect(visibleAdditions(['AAPL','AAPL'], ['AAPL'])).toEqual({ existing: 1, additions: [] });
  const storage = { getItem: () => '["B","A"]', setItem: () => { throw new Error('unexpected write'); } };
  expect(saveStars(['A','B'], ['A','B','C'], storage)).toBe(false);
  expect(saveStars(['B','A'], ['B','A'], storage)).toBe(true);
});

test('invalid and unavailable storage never falls back to replacing the saved list', () => {
  for (const value of ['{}', '["A",1]', 'invalid']) {
    expect(() => saveStars([], ['A'], { getItem: () => value, setItem: () => {} })).toThrow();
  }
  const denied = () => { throw new Error('denied'); };
  expect(() => saveStars([], ['A'], { getItem: denied, setItem: denied })).toThrow('denied');
  expect(() => saveStars([], ['A'], { getItem: () => null, setItem: denied })).toThrow('denied');
});
