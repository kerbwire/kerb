import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Asset, Board, ReferencePrice } from '../../src/client';
import { MarketAlerts } from '../src/dashboard/MarketAlerts';
import { alertValue, checkTargets, needsAlertBoard, parseAlerts, targetValue, toggleAlert, type PriceAlert } from '../src/dashboard/alertRules';

const now = Date.UTC(2026, 0, 4);
const at = new Date(now - 1000).toISOString();
const ticker = 'AAPL', isin = 'US0378331005';
const stock = { ticker, isin, name: 'Apple', listings: ['robinhood', 'ondo'].map(issuer =>
  ({ issuer, listingId: issuer, verified: true })) } as Asset;
const priceOnly = { ...stock, referenceOnly: true, listings: [] };
const price = { ticker, mid: '100.0001', bid: '100', ask: '101', generatedAt: at, stale: false, halted: false } as ReferencePrice;
function snapshot() {
  return { asOf: at, rows: [{ ticker, reference: { ...price, staleSeconds: 1 },
    listings: stock.listings.map((l,i) => ({ ...l, flags: [], buyPerShare: i ? '101.25' : '100' })) }] } as unknown as Board;
}
const target: PriceAlert = { id: 'a', ticker, isin, condition: 'above', target: '100.0001', paused: false };
const gap: PriceAlert = { ...target, id: 'g', condition: 'gap', target: '1.25' };

test('above, below and issuer differences fire once at the exact target, including after reload', () => {
  const rules = [gap, target, { ...target, id: 'b', condition: 'below' as const }];
  const checked = checkTargets(rules, [stock], snapshot(), {}, now);
  expect(checked.hits).toHaveLength(3);
  expect(checked.hits[0].hit).toEqual({ value: '1.25', at, read: false });
  const saved = parseAlerts(JSON.stringify({ rules: checked.rules, desktop: true }));
  expect(saved.rules).toEqual(checked.rules);
  expect(checkTargets(saved.rules, [stock], snapshot(), {}, now).hits).toHaveLength(0);
  expect(needsAlertBoard([stock], saved.rules)).toBe(false);
  expect(needsAlertBoard([stock], [target])).toBe(true);
  expect(needsAlertBoard([stock], [{ ...target, paused: true }])).toBe(false);
  expect(needsAlertBoard([priceOnly], [target])).toBe(false);
});

test('rearming waits for a newer observation even across a tab reload', () => {
  const result = checkTargets([gap], [stock], snapshot(), {}, now);
  const reset = toggleAlert(result.hits[0]);
  const saved = parseAlerts(JSON.stringify({ rules: [reset] }));
  expect(saved.rules[0].after).toBe(at);
  expect(checkTargets(saved.rules, [stock], snapshot(), {}, now).hits).toHaveLength(0);
  expect(checkTargets(saved.rules, [stock], { ...snapshot(), asOf: new Date(now).toISOString() }, {}, now).hits).toHaveLength(1);
  expect(toggleAlert(reset).paused).toBeTrue();
  expect(toggleAlert(toggleAlert(reset)).after).toBe(at);
});
test('requires live, same-identity and comparable observations from distinct issuers', () => {
  expect(checkTargets([target, gap], [stock], snapshot(), {}, now + 90000).hits).toEqual([]);
  expect(checkTargets([{ ...gap, target: '1.25000001' }, { ...target, paused: true }], [stock], snapshot(), {}, now).hits).toEqual([]);
  expect(checkTargets([target], [{ ...stock, isin: 'changed' }], snapshot(), {}, now).hits).toEqual([]);
  for (const flag of ['TRADING_HALT','REFERENCE_STALE','IMPACT_HIGH','REFERENCE_SPREAD','CORPORATE_ACTION_PENDING']) {
    const board = snapshot(); board.rows[0].listings[1].flags = [flag];
    expect(alertValue(stock, 'gap', board, {}, now)).toBeNull();
  }
  const board = snapshot();
  board.rows[0].listings[1].issuer = 'robinhood';
  expect(alertValue(stock, 'gap', board, {}, now)).toBeNull();
  expect(alertValue(stock, 'gap', null, {}, now)).toBeNull();
});
test('reference listings get price targets only and require a healthy feed', () => {
  expect(checkTargets([gap,target], [priceOnly], null, { AAPL: price }, now).hits.map(r => r.id)).toEqual(['a']);
  for (const extra of [{ stale: true }, { halted: true }, { ticker: 'MSFT' }]) {
    expect(checkTargets([target], [priceOnly], null, { AAPL: { ...price, ...extra } }, now).hits).toHaveLength(0);
  }
});
test('local preferences are validated, deduplicated and capped before evaluation', () => {
  for (const value of ['0', '-1', 'NaN', '1e2', '1.000000009', '123456789012']) expect(targetValue(value)).toBeNull();
  expect(targetValue('001.2000')).toBe('1.2');
  expect(parseAlerts('[').rules).toEqual([]);
  expect(parseAlerts(JSON.stringify({ rules: [target, target, { ...gap, hit: 1 }] })).rules).toEqual([target]);
  expect(parseAlerts(JSON.stringify({ rules: Array(33).fill(target) })).rules).toEqual([]);
});
test('shows saved alerts in Watchlist and only new hits on other active dashboard pages', () => {
  const render = (rules: PriceAlert[], manage = false) => renderToStaticMarkup(<MarketAlerts assets={[stock]}
    manage={manage} board={snapshot()} watch={[]} store={{ state: { rules, desktop: false }, change: () => {}, temporary: false }}/>);
  expect(render([target])).toBe('');
  expect(render([], true)).toContain('Price and gap alerts');
  expect(render([{ ...gap, hit: { at, value: '1.3', read: false } }])).toContain('1.25% reached');
});
