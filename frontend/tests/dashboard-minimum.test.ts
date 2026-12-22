import { expect, test } from 'bun:test';
import type { Quote } from '../../src/client';
import { checkMinimum } from '../src/dashboard/checkMinimum';

type Route = Quote['routes'][number];
const now = Date.parse('2026-12-01T12:00:00Z');
const at = (age: number) => new Date(now - age * 1000).toISOString();
const mark = { source: 'robinhood_rhj', basis: 'per_share' as const, generatedAt: at(3), staleSeconds: 3,
  bid: '199.99', mid: '200', ask: '200.01' };
function sample(overrides: Partial<Route> = {}, changes: Partial<Quote> = {}): Quote {
  const route = { listingId: 'a', issuer: 'robinhood', symbol: 'ABC', decimals: 6, flags: [],
    sharesPerToken: '1', totalInRaw: '1000000000', expectedOutRaw: '5000000', minOutRaw: '4975000',
    conversion: { pending: null }, ...overrides } as Route;
  return { routes: [route], reference: mark, chainlink: [], refusals: [], side: 'buy', ...changes } as Quote;
}
test('checks final buy output using exact conversion, leaving fees and gas alone', () => {
  const q = sample({ sharesPerToken: '2', minOutRaw: '2400000', expectedOutRaw: '2500000' });
  const before = structuredClone(q);
  expect(checkMinimum(q, now).refusals[0].code).toBe('UNSAFE_MINIMUM');
  expect(q).toEqual(before);
  const ok = sample({ minOutRaw: '4854369', gas: { units: '1', eth: '0.1', usd: '200' } });
  expect(checkMinimum(ok, now).routes[0]).toBe(ok.routes[0]);
  expect(checkMinimum(sample({ minOutRaw: '4854368' }), now).routes).toHaveLength(0);
});
test('retains the exact sell boundary and refuses one base unit below it', () => {
  const sell = (minOutRaw: string) => checkMinimum(sample({ minOutRaw, totalInRaw: '2500000',
    expectedOutRaw: '1000000000', sharesPerToken: '2' }, { side: 'sell' }), now);
  expect(sell('970000000').routes.length).toBe(1);
  expect(sell('969999999').refusals[0].code).toBe('UNSAFE_MINIMUM');
});
test('never revives refused routes and keeps safe alternatives with their original IDs', () => {
  const q = sample({ minOutRaw: '4800000' });
  const good = { ...q.routes[0], listingId: 'b', minOutRaw: '4999000', routeId: 'r2' };
  q.routes.push(good);
  q.refusals.push({ listingId: 'c', symbol: 'ABCon', issuer: 'ondo', code: 'NO_ROUTE', detail: 'No pool' });
  const checked = checkMinimum(q, now);
  expect(checked.routes).toEqual([good]);
  expect(checked.refusals.map(r => r.code)).toEqual(['NO_ROUTE', 'UNSAFE_MINIMUM']);
  expect(checkMinimum(checked, now)).toEqual(checked);
});
test('a missing, stale or future share reference cannot produce a fresh ranking', () => {
  for (const reference of [null, { ...mark, source: 'other' }, { ...mark, generatedAt: at(901) },
    { ...mark, generatedAt: at(-1) }, { ...mark, staleSeconds: 901 }]) {
    const q = checkMinimum(sample({ minOutRaw: '4800000' }, { reference }), now);
    expect(q.routes[0].flags[0]).toMatch(/^REFERENCE_(UNAVAILABLE|STALE)$/);
  }
});
test('only the matching fresh token feed with its own conversion can back a missing reference', () => {
  const token = { listingId: 'a', basis: 'per_token' as const, price: '400', updatedAt: at(10), staleSeconds: 10 };
  const fallback = (feed: typeof token, flags: string[] = []) => checkMinimum(sample({
    sharesPerToken: '2', expectedOutRaw: '2500000', minOutRaw: '2400000', flags,
  }, { reference: null, chainlink: [feed] }), now);
  expect(fallback(token).refusals[0].code).toBe('UNSAFE_MINIMUM');
  expect(fallback({ ...token, listingId: 'b' }).routes[0].flags).toContain('REFERENCE_UNAVAILABLE');
  expect(fallback({ ...token, updatedAt: at(3601) }).refusals).toEqual([]);
  expect(fallback(token, ['CORPORATE_ACTION_PENDING']).refusals).toEqual([]);
  expect(fallback(token, ['TRADING_HALT']).refusals[0].code).toBe('TRADING_HALT');
});
test('invalid conversion, crossed markets, wide spreads and halts cannot win', () => {
  for (const reference of [{ ...mark, bid: '205' }, { ...mark, ask: '207' }, { ...mark, mid: '0' }])
    expect(checkMinimum(sample({}, { reference }), now).refusals[0].code).toBe('REFERENCE_SPREAD');
  expect(checkMinimum(sample({ flags: ['REFERENCE_SPREAD'] }), now).routes).toEqual([]);
  expect(checkMinimum(sample({ flags: ['TRADING_HALT'] }), now).routes).toEqual([]);
  expect(checkMinimum(sample({ sharesPerToken: '0' }), now).refusals[0].code).toBe('NORMALIZATION_UNVERIFIED');
  expect(checkMinimum(sample({ minOutRaw: '5000001' }), now).routes).toEqual([]);
});
