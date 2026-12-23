import { expect, test } from 'bun:test';
import { alertFilters, filterAlerts } from '../src/dashboard/alertFilters';
import { toggleAlert, type PriceAlert } from '../src/dashboard/alertRules';

const price: PriceAlert = {
  id: 'price', ticker: 'AAPL', isin: 'US0378331005', condition: 'above', target: '900', paused: false,
};
const gap: PriceAlert = { ...price, id: 'gap', condition: 'gap', target: '3', paused: true };
const hit = { at: '2026-12-20T16:00:00Z', value: '4', read: true };
const reached = { ...gap, paused: false, hit };

test('status counts ignore the current selection and keep saved order and data', () => {
  const rules = [price, gap, reached, { ...price, id: 'waiting', after: hit.at }];
  const prior = structuredClone(rules);
  const sets = [rules, [price, rules[3]], [gap], [reached]];
  alertFilters.forEach((filter, i) => {
    expect(filterAlerts(rules, filter)).toEqual({
      counts: { All: 4, Watching: 2, Paused: 1, Reached: 1 }, visible: sets[i],
    });
  });
  expect(rules).toEqual(prior);
});

test('paused, resumed, read, unread and rearmed alerts each have one status', () => {
  expect(filterAlerts([toggleAlert(price)], 'Paused').counts.Paused).toBe(1);
  expect(filterAlerts([toggleAlert(gap)], 'Paused').visible).toEqual([]);
  for (const read of [true, false]) {
    const rule = { ...reached, hit: { ...hit, read } };
    expect(filterAlerts([rule], 'Reached').visible).toEqual([rule]);
    expect(filterAlerts([toggleAlert(rule)], 'Reached')).toEqual({
      counts: { All: 1, Watching: 1, Paused: 0, Reached: 0 }, visible: [],
    });
  }
});

test('no saved rules produces no matches or stale counts', () => {
  expect(filterAlerts([], 'Watching')).toEqual({
    counts: { All: 0, Watching: 0, Paused: 0, Reached: 0 }, visible: [],
  });
});
