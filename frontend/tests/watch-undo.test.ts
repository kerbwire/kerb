import { expect, test } from 'bun:test';
import { removeStar, restoreStar } from '../src/dashboard/watchUndo';
import { localize } from '../src/locale';

const order = ['TSLA', 'OLD', 'AAPL', 'NVDA', 'SPY'];
function mock(list = order) {
  return {
    raw: JSON.stringify(list), writes: 0,
    getItem(key: string) { expect(key).toBe('kerb-watchlist'); return this.raw; },
    setItem(key: string, value: string) {
      expect(key).toBe('kerb-watchlist');
      this.writes++;
      this.raw = value;
    },
  };
}

test('restores first, middle, last and only stars in saved order including unavailable neighbors', () => {
  for (const items of [order, ['TSLA']]) for (const ticker of items) {
    const storage = mock(items);
    const { removal, next } = removeStar(ticker, storage);
    expect(next).toEqual(items.filter(t => t !== ticker));
    expect(restoreStar(removal!, storage)).toEqual(items);
    expect(storage.writes).toBe(2);
  }
});

test('keeps concurrent additions and removals and uses the nearest surviving neighbors', () => {
  const removed = { ticker: 'AAPL', order };
  expect(restoreStar(removed, mock(['TSLA', 'NVDA', 'META']))).toEqual(['TSLA', 'AAPL', 'NVDA', 'META']);
  expect(restoreStar(removed, mock(['META', 'SPY']))).toEqual(['META', 'AAPL', 'SPY']);
  expect(restoreStar(removed, mock([]))).toEqual(['AAPL']);
});

test('does not rewrite an already restored star or recreate an externally deleted ticker', () => {
  const storage = mock(['SPY', 'AAPL']);
  expect(restoreStar({ ticker: 'AAPL', order }, storage)).toEqual(['SPY', 'AAPL']);
  expect(removeStar('NVDA', storage).removal).toBeNull();
  expect(storage.writes).toBe(0);
});

test('removes repeated entries once and restores only one', () => {
  const storage = mock(['SPY', 'AAPL', 'SPY']);
  const { removal } = removeStar('SPY', storage);
  expect(restoreStar(removal!, storage)).toEqual(['SPY', 'AAPL']);
});

test('rejects corrupt storage and reports failed writes without losing the undo position', () => {
  const storage = mock();
  const { removal } = removeStar('AAPL', storage);
  const prior = storage.raw;
  for (const raw of ['{', 'null', '[1]']) {
    storage.raw = raw;
    expect(() => restoreStar(removal!, storage)).toThrow();
    expect(() => removeStar('SPY', storage)).toThrow();
    expect(storage.raw).toBe(raw);
  }
  storage.raw = prior;
  expect(() => restoreStar(removal!, { ...storage, setItem() { throw Error('blocked'); } })).toThrow();
  expect(restoreStar(removal!, storage)).toEqual(order);
});

test('undo and removal messages are available in Simplified Chinese', () => {
  expect(localize('Undo', 'zh-CN')).toBe('撤销');
  expect(localize('{ticker} removed from Watchlist.', 'zh-CN')).toContain('移除 {ticker}');
});
