// Only a separator opts into exact matching. Single searches keep their aliases and name matching.
export function isTickerList(search: string) {
  return /[,;，；]/.test(search) && /[^,;，；\s]/.test(search);
}

export function reviewTickerList(search: string, assets: readonly { ticker: string }[]) {
  if (!isTickerList(search)) return null;
  const requested = new Map<string, { input: string; ticker?: string }>();
  let repeated = 0;
  for (const part of search.split(/[,;，；]/)) {
    const token = part.trim();
    if (!token) continue;
    const key = token.replace(/^\$\s*/, '').toUpperCase();
    if (requested.has(key)) repeated++;
    else requested.set(key, { input: token });
  }
  const matched = new Set<string>();
  for (const { ticker } of assets) {
    const entry = requested.get(ticker.toUpperCase());
    if (entry && entry.ticker === undefined) {
      entry.ticker = ticker;
      matched.add(ticker);
    }
  }
  return { matched, unknown: requested.size - matched.size, repeated, entries: [...requested.values()] };
}

export function tickerList(search: string, assets: readonly { ticker: string }[]) {
  const list = reviewTickerList(search, assets);
  return list && { matched: list.matched, unknown: list.unknown };
}

// Keep arbitrary input out of links and metadata. Limit only its plain-text preview.
export function unknownPreview(input: string) {
  const chars = Array.from(input.slice(0, 66)).slice(0, 33);
  const text = chars.slice(0, 32).join('').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '�');
  return chars.length > 32 ? text + '…' : text;
}

// Resolve only canonical, currently visible rows. Directory and Watchlist order stay untouched.
export function requestedOrder<T extends { ticker: string }>(list: NonNullable<ReturnType<typeof reviewTickerList>>, visible: readonly T[]) {
  const byTicker = new Map(visible.map(asset => [asset.ticker, asset]));
  const rows: T[] = [];
  for (const { ticker } of list.entries) {
    if (ticker === undefined) continue;
    const row = byTicker.get(ticker);
    if (row) rows.push(row);
  }
  return rows;
}
