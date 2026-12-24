import { expect, test } from 'bun:test';
import { alertCsv } from '../src/dashboard/alertCsv';
import { filterAlerts } from '../src/dashboard/alertFilters';
import type { PriceAlert } from '../src/dashboard/alertRules';

const price: PriceAlert = {
  id: 'private', ticker: 'ZED.B', isin: 'US0378331005', condition: 'above', target: '9999999999.12345678',
  paused: false, after: '2026-12-20T16:00:00Z',
};
const below: PriceAlert = { ...price, ticker: 'ZED-A', condition: 'below', target: '0.00000001', paused: true };
const gap: PriceAlert = { ...price, ticker: 'NVDA', condition: 'gap', target: '1.25', paused: true,
  hit: { value: '1.250000000000000000000001', at: '2027-01-01T00:01:02.123+01:00', read: true } };
const columns = 'ticker,condition,target,unit,status,reached_value,reached_at_utc';

test('the alert snapshot keeps order, inclusive thresholds, units, exact decimals and UTC hit precedence', () => {
  const rules = [below, gap, price];
  const original = structuredClone(rules);
  expect(alertCsv(rules)).toBe([
    columns,
    '"ZED-A","reference_at_or_below",0.00000001,"USD_per_share","Paused",,',
    '"NVDA","buy_gap_at_or_above",1.25,"percent","Reached",1.250000000000000000000001,2026-12-31T23:01:02.123Z',
    '"ZED.B","reference_at_or_above",9999999999.12345678,"USD_per_share","Watching",,',
    '',
  ].join('\r\n'));
  expect(rules).toEqual(original);
  expect(alertCsv(filterAlerts(rules, 'Paused', 'zed', 'below').visible)).toBe(alertCsv([below]));
  expect(alertCsv([])).toBeNull();
});

test('hit values may be zero and never include read state, permissions, private identifiers or cutoffs', () => {
  const zero = { ...below, hit: { value: '0', at: '2024-02-29T00:00:00Z', read: false }, desktop: true };
  expect(alertCsv([zero])).toBe(columns + '\r\n"ZED-A","reference_at_or_below",0.00000001,"USD_per_share","Reached",0,2024-02-29T00:00:00.000Z\r\n');
});

test('quote text and reject unsafe labels, numbers and malformed or zone-less dates before download', () => {
  expect(alertCsv([{ ...price, ticker: 'A,"B' }])).toContain('"A,""B"');
  for (const ticker of ['-BAD', '＝1', '  +1', '@bad', 'A\nB', '\u200bA']) {
    expect(() => alertCsv([price, { ...below, ticker }])).toThrow();
  }
  for (const value of ['1,2', 'Infinity', '1e2', '-1', '0\r\n', '=1+2']) {
    expect(() => alertCsv([{ ...price, target: value }])).toThrow();
    expect(() => alertCsv([{ ...gap, hit: { ...gap.hit!, value } }])).toThrow();
  }
  for (const at of ['bad date', '2027-02-29T00:00:00Z', '2026-11-12T01:00:00', '2026-12-31T25:00:00Z']) {
    expect(() => alertCsv([{ ...gap, hit: { ...gap.hit!, at } }])).toThrow();
  }
});
