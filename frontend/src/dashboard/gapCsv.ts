import { indexDays, type DailyGap } from '../../../src/history/gap-model';
import { Decimal } from '../../../src/normalize/units';
import type { gapTrend } from './GapTrend';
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

type TrendDays = ReturnType<typeof gapTrend>['days'];

function rawBps(value: number) {
  if (!Number.isFinite(value)) throw new Error('Invalid gap');
  return new Decimal(value).toFixed();
}

// Export the exact calendar used by the panel, including days excluded from rankings.
export function trendCsv(asOf: string, listing: DailyGap, days: TrendDays) {
  if (!listing.symbol.trim() || days.length !== indexDays) throw new Error('Invalid trend');
  const header = 'snapshot_utc,ticker,symbol,issuer,side,day_utc,partial,status,median_bps,low_bps,high_bps,samples,last_observation_utc';
  const identity = [asOf, listing.ticker, listing.symbol, listing.issuer, listing.side].map(csvText);
  const lines = days.map(({ day, partial, ambiguous, row }) => {
    const status = ambiguous ? 'conflicting' : row ? 'observed' : 'missing';
    const measurements = row && !ambiguous
      ? [rawBps(row.median), rawBps(row.low), rawBps(row.high), cell(row.samples), csvText(row.last)]
      : ['', '', '', '', ''];
    return [...identity, csvText(day), partial, csvText(status), ...measurements].join(',');
  });
  return [header, ...lines, ''].join('\r\n');
}

export function downloadTrend(asOf: string, listing: DailyGap, days: TrendDays) {
  const date = asOf.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid snapshot');
  const side = listing.side === 'buy' ? 'buy' : 'sell';
  downloadCsv(trendCsv(asOf, listing, days), 'kerb-gap-trend-' + date + '-' + side + '.csv');
}
