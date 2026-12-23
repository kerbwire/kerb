import type { DailyGap } from '../../../src/history/gap-model';
import { csvText, downloadCsv } from './csv';

const columns = 'day_utc,ticker,symbol,issuer,side,median,low,high,samples,last_observation_utc,units';

function cell(value: string | number) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Invalid gap');
    return String(value);
  }
  return csvText(value);
}

export function gapCsv(rows: readonly DailyGap[]) {
  if (!rows.length) return null;
  const lines = rows.map(r => [r.day, r.ticker, r.symbol, r.issuer, r.side,
    r.median, r.low, r.high, r.samples, r.last, 'bps'].map(cell).join(','));
  return [columns, ...lines, ''].join('\r\n');
}

export function downloadGaps(rows: readonly DailyGap[]) {
  const csv = gapCsv(rows);
  if (csv) downloadCsv(csv, 'kerb-gaps-' + rows[0].day + '-' + rows[0].side + '.csv');
}
