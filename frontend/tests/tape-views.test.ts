import { expect, test } from 'bun:test';
import { addView, editView, parseViews, viewKey, writeViews, type TapeView } from '../src/dashboard/tapeViewStore';

const first: TapeView = { name: 'My list', filter: 'gaps', savedOnly: true, search: '$NVDA; AAPL', minimumGap: 25 };
const second: TapeView = { name: '折价', filter: 'discounts', savedOnly: false, search: '', minimumGap: 0 };
const raw = JSON.stringify([first]);
const locks = { request: (_key: string, _options: unknown, run: (lock: object) => unknown) => run({}) } as unknown as LockManager;

test('a view contains only a unique name and four live controls with exact search text', () => {
  const input = { ...first, search: '  $Aapl; NVDA ', watch: ['META'], alerts: [2], price: 42 };
  expect(addView([], '  自选 1  ', input)).toEqual([{ ...first, name: '自选 1', search: input.search }]);
  for (const name of ['my list', ' ＭＹ   List ', ' ', 'x'.repeat(33), '---', 'a\u200bb', '<svg>']) {
    expect(typeof addView([first], name, input)).toBe('string');
  }
  expect(addView([], '中'.repeat(32), { ...second, search: 'A'.repeat(256) })).toHaveLength(1);
  for (const search of ['X'.repeat(257), 'a\nb', 'a\u202eb']) {
    expect(typeof addView([], '输入', { ...first, search })).toBe('string');
  }
});

test('validate the entire stored list without truncation or partial recovery', () => {
  const eight = Array.from({length:8}, (_, i) => ({ ...second, name: 'View ' + i }));
  expect(parseViews(null)).toEqual([]);
  expect(parseViews(JSON.stringify(eight))).toEqual(eight);
  expect(typeof addView(eight, 'New', first)).toBe('string');
  for (const data of ['', '{', 'null', '{}', ' '.repeat(32769), JSON.stringify([...eight, first])]) expect(parseViews(data)).toBeNull();
  for (const item of [null, first, {...second, name: 'MY LIST'}, {...second, name: 'bad\nname'},
    {...second, filter: 'unknown'}, {...second, search: 'a'.repeat(257)}, {...second, minimumGap: 75},
    {...second, minimumGap: '25'}, {...second, savedOnly: 1}, {...second, extra: 2}]) {
    expect(parseViews(JSON.stringify([first, item]))).toBeNull();
  }
});

test('locked writes reject stale saves and removals even before storage events arrive', async () => {
  let value: string | null = null;
  const store = { getItem: () => value, setItem: (key: string, next: string) => { expect(key).toBe(viewKey); value = next; } };
  expect(await writeViews(store, locks, null, [first])).toBe(raw);
  const newer = await writeViews(store, locks, raw, [first, second]);
  expect(await writeViews(store, locks, raw, [])).toBeNull();
  expect(await writeViews(store, locks, null, [second])).toBeNull();
  expect(value).toBe(newer);
  expect(await writeViews(store, locks, newer, [second])).toBe(JSON.stringify([second]));
  expect(await writeViews(store, locks, newer, [first])).toBeNull();
  expect(value).toBe(JSON.stringify([second]));
});

test('denied locks, invalid storage and quota failures never clear a saved list', async () => {
  let writes = 0;
  const store = { getItem: () => raw, setItem: () => { writes++; throw new Error('quota'); } };
  await expect(writeViews(store, undefined, raw, [])).rejects.toThrow();
  await expect(writeViews(store, locks, 'bad', [])).rejects.toThrow();
  await expect(writeViews(store, locks, raw, [first, first])).rejects.toThrow();
  expect(writes).toBe(0);
  await expect(writeViews(store, locks, raw, [])).rejects.toThrow('quota');
  expect(writes).toBe(1);
});

test('editing preserves position and settings by default at capacity, allowing case-only renames', () => {
  const full = [first, second, ...Array.from({ length: 6 }, (_, i) => ({ ...first, name: 'View ' + i }))];
  const original = structuredClone(full);
  expect(editView(full, 0, ' MY LIST ')).toEqual([{ ...first, name: 'MY LIST' }, ...full.slice(1)]);
  expect(editView(full, 1, 'New', { ...first, name: 'ignored' } as TapeView)).toEqual([
    first, { ...first, name: 'New' }, ...full.slice(2),
  ]);
  for (const name of [' ＭＹ   LIST ', '  ', 'x'.repeat(33), '<bad>']) {
    expect(typeof editView(full, 1, name)).toBe('string');
  }
  expect(typeof editView(full, 9, 'Missing')).toBe('string');
  for (const change of [{ search: 'a'.repeat(257) }, { minimumGap: 1 }, { filter: 'broken' }, { savedOnly: 1 }]) {
    expect(typeof editView(full, 0, 'New', { ...second, ...change } as TapeView)).toBe('string');
  }
  expect(full).toEqual(original);
});

test('the lock protects an edit even if a competing write arrives just before confirmation', async () => {
  let value = raw;
  const storage = { getItem: () => value, setItem: (_key: string, next: string) => { value = next; } };
  const edited = editView([first], 0, 'Renamed', second);
  if (typeof edited === 'string') throw new Error(edited);
  value = JSON.stringify([second]);
  expect(await writeViews(storage, locks, raw, edited)).toBeNull();
  expect(value).toBe(JSON.stringify([second]));
});
