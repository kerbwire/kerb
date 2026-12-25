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

test('ticker substrings and condition narrow counts before status without relying on the asset directory', () => {
  const dotted = { ...gap, ticker: 'BRK.B' };
  const dashed = { ...price, ticker: 'BRK-B', condition: 'below' as const };
  const rules = [dotted, price, dashed, { ...dotted, hit }, { ...dotted, paused: false }];
  const copy = structuredClone(rules);
  expect(filterAlerts(rules, 'All', '  rK ').visible).toEqual([dotted, dashed, rules[3], rules[4]]);
  expect(filterAlerts(rules, 'All', '-b', 'below').visible).toEqual([dashed]);
  expect(filterAlerts(rules, 'Reached', '.b', 'gap')).toEqual({
    counts: { All: 3, Watching: 1, Paused: 1, Reached: 1 }, visible: [rules[3]],
  });
  expect(filterAlerts(rules, 'All', '  ', 'above').visible).toEqual([price]);
  expect(filterAlerts(rules, 'All', '.*').counts.All).toBe(0);
  expect(filterAlerts(rules, 'All').visible).toEqual(copy);
  expect(rules).toEqual(copy);
});

test('a status with no matches still shows the other counts within the ticker and condition', () => {
  expect(filterAlerts([price, gap], 'Watching', 'aap', 'gap')).toEqual({
    counts: { All: 1, Watching: 0, Paused: 1, Reached: 0 }, visible: [],
  });
  expect(filterAlerts([price, gap], 'Paused', 'no match', 'gap').counts.All).toBe(0);
});

test('Watchlist only constrains search, status counts and rows without reordering or hiding unavailable stars', () => {
  const other = { ...price, ticker: 'NVDA' };
  const missing = { ...price, ticker: 'ZED.A' };
  const rules = [price, other, gap, missing, reached];
  const prior = structuredClone(rules);
  const stars = ['ZED.A', 'AAPL', 'AAPL'];
  expect(filterAlerts(rules, 'All', '', 'all', stars)).toEqual({
    visible: [price, gap, missing, reached], counts: { All: 4, Watching: 2, Paused: 1, Reached: 1 },
  });
  expect(filterAlerts(rules, 'Reached', ' aa ', 'gap', stars)).toEqual({
    visible: [reached], counts: { All: 2, Watching: 0, Paused: 1, Reached: 1 },
  });
  expect(filterAlerts(rules, 'Watching', '.a', 'all', ['ZED-A']).visible).toEqual([]);
  expect(filterAlerts(rules, 'All', '', 'all', [])).toEqual({
    visible: [], counts: { All: 0, Watching: 0, Paused: 0, Reached: 0 },
  });
  expect(filterAlerts(rules, 'All', '', 'all', ['NVDA']).visible).toEqual([other]);
  expect(filterAlerts(rules, 'All').visible).toEqual(prior);
  expect(rules).toEqual(prior);
});
