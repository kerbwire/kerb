import { key, readStars, type WatchStorage } from './watchStorage';

export type Removal = { ticker: string; order: string[] };

export function removeStar(ticker: string, storage: WatchStorage) {
  const order = readStars(storage);
  if (!order.includes(ticker)) return { next: order, removal: null };
  const next = order.filter(t => t !== ticker);
  storage.setItem(key, JSON.stringify(next));
  return { next, removal: { ticker, order } };
}

// Anchor to a surviving neighbor in saved order, never the sorted or searched view.
export function restoreStar({ ticker, order }: Removal, storage: WatchStorage) {
  const current = readStars(storage);
  if (current.includes(ticker)) return current;
  const index = order.indexOf(ticker);
  const saved = new Set(current);
  const before = order.slice(0, index).reverse().find(t => saved.has(t));
  const after = order.slice(index + 1).find(t => saved.has(t));
  const position = before !== undefined ? current.indexOf(before) + 1
    : after !== undefined ? current.indexOf(after) : Math.min(index, current.length);
  const next = [...current.slice(0, position), ticker, ...current.slice(position)];
  storage.setItem(key, JSON.stringify(next));
  return next;
}
