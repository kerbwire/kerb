import { expect, test } from 'bun:test';
import { addToWatchlist, watchBackup } from '../src/dashboard/watchBackup';

const assets = ['AAPL', 'SPY', 'QQQ', 'syrupUSDC', 'BRK.B'].map(ticker => ({ ticker }));

test('copies only actual stars from the directory in saved order', () => {
  expect(watchBackup(assets, [], '').saved).toEqual([]);
  const watch = ['SPY', 'SPY', 'unknown', 'AAPL', '0x' + '1'.repeat(40), '=1+1', '\nQQQ'];
  expect(watchBackup(assets, watch, '').saved.join('\n')).toBe('SPY\nAAPL');
});

test('previews pasted symbols once and preserves exact casing and punctuation', () => {
  const watch = ['SPY'];
  const preview = watchBackup(assets, watch, ' $spy  aapl, $AAPL;\r\nSYRUPusdc\tbrk.b MISSING missing Q ');
  expect(preview.rows.map(r => r.status)).toEqual(['Already saved', 'New', 'Duplicate', 'New', 'New', 'Unsupported', 'Duplicate', 'Unsupported']);
  expect(preview.additions).toEqual(['AAPL', 'syrupUSDC', 'BRK.B']);
  expect(watch).toEqual(['SPY']);
});

test('refuses oversized lists as a whole and never imports arbitrary input', () => {
  for (const raw of ['AAPL '.repeat(601), 'AAPL ' + 'x'.repeat(16384)]) {
    expect(watchBackup(assets, [], raw)).toMatchObject({ additions: [], rows: [], tooLong: true });
  }
  const invalid = ['0x' + 'a'.repeat(40), '<script>', '=AAPL', '$$SPY', 'ＳＰＹ'];
  const preview = watchBackup(assets, [], invalid.join(' '));
  expect(preview.additions).toEqual([]);
  expect(preview.rows.every(r => r.label === 'Invalid entry')).toBe(true);
});

test('adds in a single write retaining other stars and leaving alert storage alone', () => {
  const writes: string[] = [];
  const current = ['SPY', 'OLD', 'AAPL'];
  expect(addToWatchlist(current, ['QQQ', 'BRK.B', 'QQQ', 'SPY'], {
    getItem: key => { expect(key).toBe('kerb-watchlist'); return JSON.stringify(current); },
    setItem: (key, data) => writes.push(key, data),
  })).toEqual(['SPY','OLD','AAPL','QQQ','BRK.B']);
  expect(writes).toEqual(['kerb-watchlist', '["SPY","OLD","AAPL","QQQ","BRK.B"]']);
  expect(current).toEqual(['SPY','OLD','AAPL']);
});

test('leaves unreadable or unwritable storage untouched', () => {
  let writes = 0;
  for (const raw of ['?', 'null', '{}', '[1]']) {
    expect(() => addToWatchlist([], ['QQQ'], { getItem: () => raw, setItem: () => { writes++; } })).toThrow();
  }
  expect(writes).toBe(0);
  expect(() => addToWatchlist([], ['QQQ'], { getItem: () => null, setItem: () => { throw Error('Full'); } })).toThrow('Full');
});

test('never merges an outdated import after removal, reorder, clearing or another addition', () => {
  for (const saved of [['SPY'], ['AAPL', 'SPY'], [], ['SPY', 'AAPL', 'QQQ']]) {
    let writes = 0;
    expect(addToWatchlist(['SPY', 'AAPL'], ['BRK.B'], {
      getItem: () => JSON.stringify(saved), setItem: () => { writes++; },
    })).toBeNull();
    expect(writes).toBe(0);
  }
});

test('selected imports follow preview order without duplicating a differently cased star', () => {
  const current = ['spy', 'OLD'];
  const preview = watchBackup(assets, current, 'BRK.B SPY spy syrupUSDC QQQ brk.b unknown');
  expect(preview.rows.map(r => r.status)).toEqual(['New','Already saved','Duplicate','New','New','Duplicate','Unsupported']);
  const selected = preview.additions.filter(t => t !== 'syrupUSDC');
  let writes = 0;
  const storage = { getItem: () => JSON.stringify(current), setItem: () => { writes++; } };
  expect(addToWatchlist(current, [], storage)).toEqual(current);
  expect(writes).toBe(0);
  expect(addToWatchlist(current, selected, storage)).toEqual([...current, 'BRK.B', 'QQQ']);
  expect(writes).toBe(1);
});
