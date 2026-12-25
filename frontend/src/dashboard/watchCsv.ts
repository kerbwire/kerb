import { csvText, downloadCsv } from './csv';
import { typeOf } from './DirectoryControls';
import type { watchRows } from './watchPrices';

export type WatchSnapshot = ReturnType<typeof watchRows>['ordered'];
const codes = { Loading: 'loading', Stale: 'stale', Halted: 'halted', 'View quotes': 'view_quotes' } as const;
const columns = 'snapshot_utc,ticker,asset_type,reference_status,reference_usd,reading_utc';

function readingTime(time?: string) {
  if (!time) return '';
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(time) ||
      !Number.isFinite(Date.parse(time))) throw new Error('Invalid reading time');
  return time.endsWith('Z') ? time : new Date(time).toISOString();
}

export function watchCsv(rows: WatchSnapshot, snapshot: Date) {
  if (!rows.length) return null;
  const at = snapshot.toISOString();
  const lines = rows.map(({ ticker, item, mark, available }) => {
    // Keep directory identifiers and unrounded decimal strings, never formatted cells or labels.
    if (ticker !== item.ticker || !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,11}$/.test(ticker)) throw new Error('Invalid ticker');
    const status = mark.status ? codes[mark.status] : available ? 'available' : 'unavailable';
    const value = status === 'available' ? mark.value : '';
    if (status === 'available' && (!value || !/^\d+(?:\.\d+)?$/.test(value) ||
        !Number.isFinite(Number(value)) || Number(value) <= 0)) throw new Error('Invalid price');
    return [at, csvText(ticker), csvText(typeOf(item)), csvText(status), value, readingTime(mark.time)].join(',');
  });
  return [columns, ...lines, ''].join('\r\n');
}

export function downloadWatchlist(rows: WatchSnapshot) {
  const snapshot = new Date();
  const csv = watchCsv(rows, snapshot);
  if (csv) downloadCsv(csv, 'kerb-watchlist-' + snapshot.toISOString().replaceAll(':', '-') + '.csv');
}
