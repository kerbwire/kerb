export const watchOrders = ['Saved order', 'Ticker A–Z', 'Highest price', 'Lowest price'] as const;
export type WatchOrder = typeof watchOrders[number];

export function orderWatchlist<T extends { ticker: string }>(
  items: T[], order: WatchOrder, markFor: (item: T) => { value?: string },
) {
  if (order === 'Saved order') return items;
  if (order === 'Ticker A–Z') {
    return [...items].sort((a, b) => a.ticker.localeCompare(b.ticker, 'en', { sensitivity: 'base' }));
  }
  // Use the same availability check as the price cell. Equal keys retain saved order.
  const direction = order === 'Highest price' ? -1 : 1;
  return items.map(item => {
    const price = Number(markFor(item).value);
    return { item, price: Number.isFinite(price) && price > 0 ? price : null };
  }).sort((a, b) => {
    if (a.price === null) return b.price === null ? 0 : 1;
    if (b.price === null) return -1;
    return direction * (a.price - b.price);
  }).map(row => row.item);
}

export function moveStar(order: string[], index: number, offset: -1 | 1) {
  const target = index + offset;
  if (index < 0 || index >= order.length || target < 0 || target >= order.length) return order;
  const next = [...order];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

// Fill only the slots occupied by known tickers. Keep unavailable entries at
// their original indices and preserve the multiplicity of any legacy duplicates.
export function applyOrder(watch: string[], available: string[], order: string[]) {
  const known = new Set(available);
  const counts = new Map<string, number>();
  for (const ticker of watch) {
    if (known.has(ticker)) counts.set(ticker, (counts.get(ticker) ?? 0) + 1);
  }
  if (order.length !== counts.size || new Set(order).size !== counts.size || order.some(t => !counts.has(t))) {
    throw new Error('Invalid saved order');
  }
  const sorted = order.flatMap(t => Array<string>(counts.get(t)!).fill(t));
  let index = 0;
  return watch.map(t => known.has(t) ? sorted[index++] : t);
}
