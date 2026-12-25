import type { Condition, PriceAlert } from './alertRules';

export const alertFilters = ['All', 'Watching', 'Paused', 'Reached'] as const;
export type AlertFilter = typeof alertFilters[number];

export type AlertCondition = Condition | 'all';

export function alertStatus(rule: PriceAlert) {
  // Reading a notification does not rearm the alert.
  return rule.hit ? 'Reached' : rule.paused ? 'Paused' : 'Watching';
}

export function filterAlerts(rules: readonly PriceAlert[], filter: AlertFilter, ticker = '', condition: AlertCondition = 'all',
  watch?: readonly string[]) {
  const query = ticker.trim().toUpperCase();
  const counts = { All: 0, Watching: 0, Paused: 0, Reached: 0 };
  const visible = rules.filter(rule => {
    if (watch && !watch.includes(rule.ticker)) return false;
    if (!rule.ticker.includes(query) || (condition !== 'all' && rule.condition !== condition)) return false;
    const status = alertStatus(rule);
    counts.All++;
    counts[status]++;
    return filter === 'All' || filter === status;
  });
  return { counts, visible };
}
