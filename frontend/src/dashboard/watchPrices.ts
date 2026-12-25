import type { Asset } from '../../../src/client';
import type { DirectoryMark } from './DirectoryControls';
import { orderWatchlist, type WatchOrder } from './watchOrder';

export const priceFilters = ['All', 'With price', 'Without price'] as const;
export type PriceFilter = typeof priceFilters[number];

export function watchRows(matches: Asset[], filter: PriceFilter, order: WatchOrder, markFor: (item: Asset) => DirectoryMark) {
  // Snapshot each searched row once so filtering, sorting and the rendered cell agree.
  const rows = matches.map(item => {
    const source = markFor(item);
    const price = Number(source.value);
    const available = !source.status && Number.isFinite(price) && price > 0;
    const mark = available ? source : { ...source, value: undefined };
    return { ticker: item.ticker, item, mark, available };
  });
  const priced = rows.filter(row => row.available).length;
  const counts = { All: rows.length, 'With price': priced, 'Without price': rows.length - priced };
  const shown = filter === 'All' ? rows : rows.filter(row => row.available === (filter === 'With price'));
  return { counts, shown, ordered: orderWatchlist(shown, order, row => row.mark) };
}
