import { alertProgress, closestTargets } from '../src/dashboard/alertDistance';
import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Asset, Board, ReferencePrice } from '../../src/client';
import { MarketAlerts } from '../src/dashboard/MarketAlerts';
import { alertValue, checkTargets, needsAlertBoard, parseAlerts, saveAlert, targetValue, toggleAlert, type PriceAlert } from '../src/dashboard/alertRules';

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

test('edits a paused alert in place at capacity without disturbing other rules or preferences', () => {
  const original = { ...gap, paused: true };
  const state = { desktop: true, rules: [original, ...Array.from({ length: 31 }, (_, i) =>
    ({ ...target, id: String(i), target: String(i + 1) }))] };
  expect(saveAlert(state, null, stock, 'gap', '5', now)).toContain('Remove');
  const result = saveAlert(state, original, stock, 'below', '005.00', now);
  if (typeof result === 'string') throw Error(result);
  expect(result.rules).toHaveLength(32);
  expect(result.rules[0]).toMatchObject({ ...original, target: '5', condition: 'below' });
  expect(result.desktop).toBeTrue();
  expect(result.rules.slice(1)).toEqual(state.rules.slice(1));
  expect(state.rules[0].condition).toBe('gap');
});

test('rejects stale edits after deletion, edits, pauses, hits or dismissals', () => {
  const hit = { value: '102', at, read: false };
  for (const rules of [[], [{ ...target, target: '50' }], [toggleAlert(target)], [{ ...target, hit }]]) {
    expect(saveAlert({ rules, desktop: false }, target, stock, 'above', '500', now)).toContain('changed');
  }
  expect(saveAlert({ rules: [{ ...gap, hit: { ...hit, read: true } }], desktop: false },
    { ...gap, hit }, stock, 'gap', '2', now)).toContain('changed');
});

test('validates edits and rejects normalized duplicates except the alert itself', () => {
  const state = { rules: [target, gap], desktop: false };
  expect(saveAlert(state, target, stock, 'gap', '01.250', now)).toContain('already exists');
  expect(saveAlert(state, gap, stock, 'gap', '0', now)).toContain('positive');
  expect(saveAlert(state, gap, stock, 'gap', '1.250', now)).toBe(state);
});

test('a changed target waits for a fresh sample even after reload, while no-op edits keep hits', () => {
  const hit = checkTargets([target], [stock], snapshot(), {}, now).hits[0];
  const state = { rules: [hit], desktop: true };
  expect(saveAlert(state, hit, stock, 'above', hit.target, now)).toBe(state);
  const result = saveAlert(state, hit, stock, 'gap', '1', now, at);
  const saved = parseAlerts(JSON.stringify(result));
  expect(saved.rules[0].hit).toBeUndefined();
  expect(checkTargets(saved.rules, [stock], snapshot(), {}, now).hits).toHaveLength(0);
  const fresh = { ...snapshot(), asOf: new Date(now + 5000).toISOString() };
  expect(checkTargets(saved.rules, [stock], fresh, {}, now + 5000).hits).toHaveLength(1);
});

test('edits preserve a later observed timestamp if the local clock is behind', () => {
  const state = { rules: [target], desktop: false };
  const later = new Date(now + 2000).toISOString();
  const result = saveAlert(state, target, stock, 'above', '10', now, later);
  expect(result).toMatchObject({ rules: [{ ...target, target: '10', after: later }] });
});

test('remaining moves use the eligible USD and percentage point readings without rounding first', () => {
  const board = snapshot();
  const priceReading = alertValue(stock, 'above', board, {}, now);
  const gapReading = alertValue(stock, 'gap', board, {}, now);
  expect(alertProgress({ ...target, target: '101' }, priceReading)?.remaining?.toFixed()).toBe('0.9999');
  expect(alertProgress({ ...target, condition: 'below', target: '99' }, priceReading)?.remaining?.toFixed()).toBe('1.0001');
  expect(alertProgress({ ...gap, target: '2' }, gapReading)?.remaining?.toFixed()).toBe('0.75');
  expect(alertProgress({ ...gap, target: '1.25000001' }, gapReading)?.remaining?.toFixed()).toBe('0.00000001');
  const reference = alertValue(priceOnly, 'below', null, { AAPL: price }, now);
  expect(alertProgress({ ...target, condition: 'below', target: '100.00009999' }, reference)?.remaining?.toFixed()).toBe('0.00000001');
});

test('at and beyond every threshold, there is no remaining distance even before the hit is saved', () => {
  for (const rule of [target, { ...target, condition: 'below' as const }, gap]) {
    const reading = alertValue(stock, rule.condition, snapshot(), {}, now);
    expect(alertProgress(rule, reading)?.remaining).toBeNull();
    expect(alertProgress({ ...rule, target: rule.condition === 'below' ? '101' : '1' }, reading)?.remaining).toBeNull();
  }
});

test('only active alerts with eligible observations newer than the edit or rearm can show progress', () => {
  const rule = { ...gap, target: '2' };
  const reading = alertValue(stock, 'gap', snapshot(), {}, now);
  expect(alertProgress({ ...rule, paused: true }, reading)).toBeNull();
  expect(alertProgress({ ...rule, hit: { value: '2', at, read: true } }, reading)).toBeNull();
  expect(alertProgress(rule, undefined)).toBeNull();
  expect(alertProgress(rule, alertValue(stock, 'gap', snapshot(), {}, now + 100_000))).toBeNull();
  const board = snapshot();
  board.rows[0].listings.pop();
  expect(alertProgress(rule, alertValue(stock, 'gap', board, {}, now))).toBeNull();
  for (const after of [at, new Date(now).toISOString()]) expect(alertProgress({ ...rule, after }, reading)).toBeNull();
  expect(alertProgress({ ...rule, after: new Date(now - 1001).toISOString() }, reading)?.remaining?.gt(0)).toBeTrue();
});

function closest(rules: PriceAlert[], board = snapshot(), time = now) {
  return closestTargets(rules.map(rule => ({
    rule, progress: alertProgress(rule, alertValue(stock, rule.condition, board, {}, time)),
  })));
}

test('closest targets compare raw positive distances within each unit, breaking ties in visible order', () => {
  const rise = { ...target, target: '100.00010001' };
  const fall = { ...target, condition: 'below' as const, target: '100.00009999' };
  const spread = { ...gap, target: '1.25000001' };
  expect(closest([rise, fall, spread]).price?.rule).toBe(rise);
  expect(closest([fall, rise, spread]).price?.rule).toBe(fall);
  const rules = [{ ...gap, target: '1.25000002' }, { ...rise, target: '100.00010002' }, fall, spread];
  const result = closest(rules);
  expect(result.price?.remaining.toFixed()).toBe('0.00000001');
  expect(result.gap?.remaining.toFixed()).toBe('0.00000001');
  expect(result.gap?.rule).toBe(spread);
  expect(closest([spread]).price).toBeUndefined();
  expect(closest([rise]).gap).toBeUndefined();
  const near = { ...rise, target: '101.00010001' };
  expect(closest([{ ...rise, target: '101.00010002' }, near]).price?.rule).toBe(near);
});

test('closest targets follow reading eligibility, cutoff and changes to price or issuer coverage', () => {
  const rise = { ...target, target: '101' };
  const fall = { ...target, condition: 'below' as const, target: '99.5' };
  const spread = { ...gap, target: '2' };
  expect(closest([target, gap, { ...target, target: '99' }, { ...rise, paused: true },
    { ...rise, after: at }, { ...spread, hit: { at, value: '2', read: false } }])).toEqual({});
  expect(closest([rise, spread], snapshot(), now + 100_000)).toEqual({});
  const board = snapshot();
  expect(closest([rise, fall, spread], board).price?.rule).toBe(fall);
  board.rows[0].reference!.mid = '100.9';
  board.rows[0].listings.pop();
  expect(closest([rise, fall, spread], board).price?.rule).toBe(rise);
  expect(closest([rise, fall, spread], board).gap).toBeUndefined();
  expect(closest([])).toEqual({});
});
