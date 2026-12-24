import { saveStars, visibleAdditions, type WatchStorage } from './watchStorage';

type Ticker = { ticker: string };
type Status = 'New' | 'Already saved' | 'Duplicate' | 'Unsupported';
type Row = { label: string; status: Status };
const symbol = /^[a-z0-9][a-z0-9._-]{0,30}$/i;

export function backupEntries(text: string) {
  if (text.length > 16_384) return null;
  const entries = text.split(/[\s,;]+/).filter(Boolean);
  return entries.length <= 600 ? entries : null;
}

// Only canonical symbols from the current directory can enter or leave the list.
export function watchBackup(assets: Ticker[], watch: string[], text: string) {
  const directory = new Map(assets.filter(a => symbol.test(a.ticker)).map(a => [a.ticker.toUpperCase(), a.ticker]));
  const saved = [...new Set(watch)].filter(t => directory.get(t.toUpperCase()) === t);
  const existing = new Set(watch.map(t => t.toUpperCase()));
  const rows: Row[] = [];
  const additions: string[] = [];
  const entries = backupEntries(text);
  const tooLong = !entries;
  if (tooLong) return { saved, rows, additions, tooLong };
  const seen = new Set<string>();
  for (const entry of entries) {
    const name = entry.replace(/^\$/, '');
    const key = name.toUpperCase();
    const ticker = symbol.test(name) && directory.get(key);
    const status: Status = seen.has(key) ? 'Duplicate' : !ticker ? 'Unsupported'
      : existing.has(key) ? 'Already saved' : 'New';
    // Do not echo arbitrary pasted text such as wallet addresses.
    rows.push({ label: ticker || (symbol.test(name) ? name : 'Invalid entry'), status });
    if (ticker && status === 'New') additions.push(ticker);
    seen.add(key);
  }
  return { saved, rows, additions, tooLong };
}

export function addToWatchlist(current: string[], selected: string[], storage: WatchStorage) {
  const { additions } = visibleAdditions(selected, current);
  const next = [...current, ...additions];
  return saveStars(current, next, storage) ? next : null;
}
