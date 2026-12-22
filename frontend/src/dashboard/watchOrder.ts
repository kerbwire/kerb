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
