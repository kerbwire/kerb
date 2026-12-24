import type { DailyGap } from '../../../src/history/gap-model';
import type { GapComparison } from './gapChange';
import { csvText, downloadCsv } from './csv';

const columns = 'day_utc,ticker,symbol,issuer,side,median,low,high,samples,last_observation_utc,units';

function cell(value: string | number) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Invalid gap');
    return String(value);
  }
  return csvText(value);
}

function currentFields(r: DailyGap) {
  return [r.day, r.ticker, r.symbol, r.issuer, r.side,
    r.median, r.low, r.high, r.samples, r.last, 'bps'].map(cell).join(',');
}

export function gapCsv(rows: readonly DailyGap[]) {
  if (!rows.length) return null;
  const lines = rows.map(currentFields);
  return [columns, ...lines, ''].join('\r\n');
}

export function downloadGaps(rows: readonly DailyGap[]) {
  const csv = gapCsv(rows);
  if (csv) downloadCsv(csv, 'kerb-gaps-' + rows[0].day + '-' + rows[0].side + '.csv');
}

export function comparisonCsv(rows: readonly GapComparison[]) {
  if (!rows.length) return null;
  const header = columns + ',prior_day_utc,prior_median_bps,prior_samples,change_bps,comparison_status';
  const lines = rows.map(({ current, priorDay, prior, change, status }) => {
    if (change && !change.isFinite()) throw new Error('Invalid gap change');
    const signed = change ? (change.gt(0) ? '+' : '') + change.toFixed() : '';
    return [currentFields(current), csvText(priorDay), prior ? cell(prior.median) : '',
      prior ? cell(prior.samples) : '', signed, csvText(status)].join(',');
  });
  return [header, ...lines, ''].join('\r\n');
}

export function downloadComparisons(rows: readonly GapComparison[]) {
  const csv = comparisonCsv(rows);
  if (csv) downloadCsv(csv, 'kerb-gaps-comparison-' + rows[0].current.day + '-' + rows[0].current.side + '.csv');
}
