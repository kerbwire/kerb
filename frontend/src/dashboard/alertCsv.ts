import { alertStatus } from './alertFilters';
import type { PriceAlert } from './alertRules';
import { csvText, downloadCsv } from './csv';

const columns = 'ticker,condition,target,unit,status,reached_value,reached_at_utc';
const conditions = {
  above: 'reference_at_or_above',
  below: 'reference_at_or_below',
  gap: 'buy_gap_at_or_above',
};

// Keep saved decimals intact, including hits more precise than the display.
function decimal(value: string) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error('Invalid alert number');
  return value;
}

function reachedUtc(at: string) {
  // Never interpret a local timestamp in the exporting device's time zone.
  const match = /^(\d{4}-\d\d-\d\d)T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.exec(at);
  const date = new Date(at);
  if (!match || !Number.isFinite(date.getTime()) || !new Date(match[1]).toISOString().startsWith(match[1])) {
    throw new Error('Invalid alert time');
  }
  return date.toISOString();
}

export function alertCsv(rules: readonly PriceAlert[]) {
  if (!rules.length) return null;
  const lines = rules.map(rule => {
    const { ticker, condition, target, hit } = rule;
    const unit = condition === 'gap' ? 'percent' : 'USD_per_share';
    return [csvText(ticker), csvText(conditions[condition]), decimal(target), csvText(unit),
      csvText(alertStatus(rule)), hit ? decimal(hit.value) : '', hit ? reachedUtc(hit.at) : ''].join(',');
  });
  return [columns, ...lines, ''].join('\r\n');
}

export function downloadAlerts(rules: readonly PriceAlert[]) {
  const csv = alertCsv(rules);
  if (csv) downloadCsv(csv, 'kerb-alerts-' + new Date().toISOString().slice(0, 10) + '.csv');
}
