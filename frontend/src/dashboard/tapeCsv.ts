import { formatSignedBps, type AfterHoursTapeRow } from './afterHoursModel';
import { csvText, downloadCsv } from './csv';

const columns = 'board_as_of_utc,exported_at_utc,ticker,company,reference_usd_per_share,reference_time_utc,reference_status,best_buy_usd_per_share,best_issuer,best_symbol,buy_vs_reference_bps,issuer_gap_bps';

function price(value: string | null) {
  if (value === null) return '';
  if (!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(value)) || Number(value) <= 0) {
    throw new Error('Invalid price');
  }
  return value;
}

function bps(value: number | null, signed: boolean) {
  if (value === null) return '';
  if (!Number.isFinite(value) || (signed ? !Number.isFinite(value * 10) : value < 0)) throw new Error('Invalid basis points');
  return signed ? formatSignedBps(value).replace(/ bps$/, '') : value.toFixed(1);
}

export function tapeCsv(rows: readonly AfterHoursTapeRow[], boardTime: string, exported: Date) {
  if (!rows.length) return null;
  const times = [new Date(boardTime).toISOString(), exported.toISOString()];
  const lines = rows.map(row => {
    const at = row.referenceGeneratedAt;
    const ref = row.referenceStatus ? '' : price(row.referenceMid);
    const buy = price(row.bestBuyPerShare);
    return [...times, csvText(row.ticker), csvText(row.name), ref,
      at && Number.isFinite(Date.parse(at)) ? new Date(at).toISOString() : '',
      csvText(row.referenceStatus ?? (ref ? 'Available' : 'Unavailable')), buy,
      buy && row.bestIssuerName ? csvText(row.bestIssuerName) : '',
      buy && row.bestSymbol ? csvText(row.bestSymbol) : '',
      ref && buy ? bps(row.bestBuyVsRefBps, true) : '', bps(row.gapBps, false),
    ].join(',');
  });
  return [columns, ...lines, ''].join('\r\n');
}

export function downloadTape(rows: readonly AfterHoursTapeRow[], boardTime: string) {
  const now = new Date();
  const csv = tapeCsv(rows, boardTime, now);
  if (csv) downloadCsv(csv, 'kerb-tape-' + now.toISOString().replaceAll(':', '-') + '.csv');
}
