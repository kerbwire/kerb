import type { PriceAlert } from './alertRules';

export const alertFilters = ['All', 'Watching', 'Paused', 'Reached'] as const;
export type AlertFilter = typeof alertFilters[number];

export function filterAlerts(rules: readonly PriceAlert[], filter: AlertFilter) {
  const counts = { All: rules.length, Watching: 0, Paused: 0, Reached: 0 };
  const visible = rules.filter(rule => {
    // Reading a notification does not rearm the alert.
    const status = rule.hit ? 'Reached' : rule.paused ? 'Paused' : 'Watching';
    counts[status]++;
    return filter === 'All' || filter === status;
  });
  return { counts, visible };
}
