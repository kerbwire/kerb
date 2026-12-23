export type WatchStorage = Pick<Storage, 'getItem' | 'setItem'>;
export const key = 'kerb-watchlist';

export function readStars(storage: WatchStorage): string[] {
  const raw = storage.getItem(key);
  const list: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(list) || !list.every(t => typeof t === 'string')) throw new Error('Invalid watchlist');
  return list;
}

export function sameStars(a: string[], b: string[]) {
  return a.length === b.length && a.every((ticker, i) => ticker === b[i]);
}

// Re-read immediately before writing. A stale preview must never merge a removed star back in.
export function saveStars(expected: string[], next: string[], storage: WatchStorage) {
  if (!sameStars(readStars(storage), expected)) return false;
  if (!sameStars(next, expected)) storage.setItem(key, JSON.stringify(next));
  return true;
}

export function visibleAdditions(visible: string[], watch: string[]) {
  const saved = new Set(watch.map(t => t.toUpperCase()));
  const additions: string[] = [];
  const seen = new Set<string>();
  let existing = 0;
  for (const ticker of visible) {
    const symbol = ticker.toUpperCase();
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    if (saved.has(symbol)) existing++;
    else additions.push(ticker);
  }
  return { additions, existing };
}
