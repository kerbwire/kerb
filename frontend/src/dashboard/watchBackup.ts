type Ticker = { ticker: string };
type Status = 'New' | 'Already saved' | 'Duplicate' | 'Unsupported';
type Row = { label: string; status: Status };
const symbol = /^[a-z0-9][a-z0-9._-]{0,30}$/i;

// Only canonical symbols from the current directory can enter or leave the list.
export function watchBackup(assets: Ticker[], watch: string[], text: string) {
  const directory = new Map(assets.filter(a => symbol.test(a.ticker)).map(a => [a.ticker.toUpperCase(), a.ticker]));
  const saved = [...new Set(watch)].filter(t => directory.get(t.toUpperCase()) === t);
  const rows: Row[] = [];
  const additions: string[] = [];
  const entries = text.length <= 16384 ? text.split(/[\s,;]+/).filter(Boolean) : null;
  const tooLong = !entries || entries.length > 600;
  if (tooLong) return { saved, rows, additions, tooLong };
  const seen = new Set<string>();
  for (const entry of entries) {
    const name = entry.replace(/^\$/, '');
    const key = name.toUpperCase();
    const ticker = symbol.test(name) && directory.get(key);
    const status: Status = seen.has(key) ? 'Duplicate' : !ticker ? 'Unsupported'
      : saved.includes(ticker) ? 'Already saved' : 'New';
    // Do not echo arbitrary pasted text such as wallet addresses.
    rows.push({ label: ticker || (symbol.test(name) ? name : 'Invalid entry'), status });
    if (ticker && status === 'New') additions.push(ticker);
    seen.add(key);
  }
  return { saved, rows, additions, tooLong };
}

export function addToWatchlist(current: string[], additions: string[], storage: Pick<Storage, 'getItem' | 'setItem'>) {
  const key = 'kerb-watchlist';
  const raw = storage.getItem(key);
  const saved: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(saved) || !saved.every(t => typeof t === 'string')) throw new Error('Invalid watchlist');
  const next = [...new Set([...saved, ...current, ...additions])];
  storage.setItem(key, JSON.stringify(next));
  return next;
}
