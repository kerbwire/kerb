// Only a separator opts into exact matching. Single searches keep their aliases and name matching.
export function tickerList(search: string, assets: readonly { ticker: string }[]) {
  if (!/[,;，；]/.test(search)) return null;
  const requested = new Set<string>();
  for (const part of search.split(/[,;，；]/)) {
    const token = part.trim();
    if (token) requested.add(token.replace(/^\$\s*/, '').toUpperCase());
  }
  if (!requested.size) return null;
  const matched = new Set<string>();
  for (const { ticker } of assets) {
    if (requested.delete(ticker.toUpperCase())) matched.add(ticker);
  }
  return { matched, unknown: requested.size };
}
