import type { DailyGap } from '../../../src/history/gap-model';

const columns = 'day_utc,ticker,symbol,issuer,side,median,low,high,samples,last_observation_utc,units';

// Quote text, double embedded quotes and refuse suspicious labels rather than
// changing a financial identifier or relying on a spreadsheet's escape rules.
function cell(value: string | number) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Invalid gap');
    return String(value);
  }
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) || /^[=+@−-]/.test(value.normalize('NFKC').trimStart())) {
    throw new Error('Unsafe label');
  }
  return '"' + value.replaceAll('"', '""') + '"';
}

export function gapCsv(rows: readonly DailyGap[]) {
  if (!rows.length) return null;
  const lines = rows.map(r => [r.day, r.ticker, r.symbol, r.issuer, r.side,
    r.median, r.low, r.high, r.samples, r.last, 'bps'].map(cell).join(','));
  return [columns, ...lines, ''].join('\r\n');
}

export function downloadGaps(rows: readonly DailyGap[]) {
  const csv = gapCsv(rows);
  if (!csv) return;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = 'kerb-gaps-' + rows[0].day + '-' + rows[0].side + '.csv';
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // Allow the browser to start reading the blob before releasing it.
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
