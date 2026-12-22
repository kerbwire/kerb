import { afterAll, beforeAll, expect, setSystemTime, test } from 'bun:test';
import { setEnvForTests } from '../src/config/env';
import { getTicker, listingId } from '../src/config/registry';
import { createApp } from '../src/api/app';
import { informationEdge } from '../src/api/information-edge';
import { connect, migrate, setDbForTests, type Db } from '../src/db/db';
import { sessionAt } from '../src/history/session';
import { markRecorder, recentMarks, storeEstimate } from '../src/history/mark-snapshots';
import { getPremiumHistory } from '../src/history/history';
import { estimateMark, markSchema, unavailable, type MarkSource } from '../src/markets/mark-model';
import { externalSources, markReader, nativeSources } from '../src/markets/mark';
import { listings } from '../src/markets/compare';

const weekend = Date.parse('2026-12-20T15:00:00Z');
const enabled = { ROUTING_ENABLED: 'false', DATA_ONLY: 'true' };
let storage: Db;
beforeAll(async () => {
  setEnvForTests(enabled);
  storage = await connect('memory'); await migrate(storage); setDbForTests(storage);
});
afterAll(async () => { await storage?.close(); });
function sample(issuer: MarkSource['issuer'], price: number, depth: 1000 | 10000 = 1000): MarkSource {
  return { issuer, network: issuer === 'xStocks' ? 'Solana' : 'Robinhood Chain', depth, bid: String(price - 0.2), ask: String(price + 0.2),
    asOf: new Date(weekend - 1000).toISOString(), expiresAt: new Date(weekend + 29000).toISOString() };
}
const rh = sample('Robinhood', 100);
const ondo = sample('Ondo GM', 101);
const xstock = sample('xStocks', 101.5);
const estimate = (items: MarkSource[]) => estimateMark('AAPL', items, weekend);

test('two-sided depth weights are capped, one vote per issuer, independent of input ordering', () => {
  expect(estimate([rh, ondo]).value).toBe('100.5');
  expect(estimate([rh, { ...ondo, depth: 10000 }]).value).toBe('101');
  expect(estimate([xstock, rh, ondo]).value).toBe('101');
  expect(estimate([rh, ondo, { ...ondo, network: 'Ethereum' }]).value).toBe('100.5');
  expect(estimate([ondo, { ...ondo, network: 'Ethereum' }]).value).toBeNull();
  expect(estimate([xstock, ondo, rh]).sources.map(s => s.issuer)).toEqual(['Robinhood','Ondo GM','xStocks']);
});
test('trims a lone outlier and withholds inconsistent, stale, future, crossed, empty or wide quotes', () => {
  const high = sample('xStocks', 300, 10000);
  expect(estimate([rh, ondo, high])).toMatchObject({ value: '100.5', excluded: 1, low: '99.8', high: '101.2' });
  expect(estimate([rh, high]).status).toBe('divergent');
  for (const change of [{ bid: '0' }, { bid: '200' }, { ask: '105' }, { ask: 'bad' }, { asOf: 'bad' },
    { expiresAt: new Date(weekend).toISOString() }, { asOf: new Date(weekend + 1).toISOString() },
    { asOf: new Date(weekend - 60_000).toISOString() }]) {
    expect(estimate([rh, { ...ondo, ...change }])).toMatchObject({ status: 'insufficient', value: null, sources: [] });
  }
});
test('only registered, liquid listings qualify for the $1k and $10k weights', () => {
  const levels = ['100','1000','10000'].map(usd => ({ usd, buyPerShare: '101', sellPerShare: '100',
    buyImpactBps: 10, sellImpactBps: 8, buyVsRefBps: null, sellVsRefBps: null, buyRoute: 'a', sellRoute: 'b' }));
  const l = getTicker('AAPL')!.listings[0];
  const listing = { listingId: listingId(l), issuer: l.issuer, symbol: l.symbol, sharesPerToken: '1', unavailable: null, levels };
  const sources = () => nativeSources('AAPL', { asOf: rh.asOf, rows: [listing] });
  expect(sources()[0].depth).toBe(10000);
  levels[2].sellImpactBps = 101; expect(sources()[0].depth).toBe(1000);
  levels[1].buyImpactBps = 101; expect(sources()).toHaveLength(0);
  levels[1].buyImpactBps = 2; listing.listingId = 'unlisted'; expect(sources()).toHaveLength(0);
});
test('matches external legs by registered contract, multiplier, side and verified units', async () => {
  const legit = listings('AAPL').find(o => o.issuer === 'xStocks')!;
  async function collect(address: string, factor: string) {
    return externalSources('AAPL', async q => ({ ...q, unit: 'share', currency: 'USDC',
      offers: [{ ...legit, address, result: { price: '100', output: q.side === 'buy' ? '10' : '1000', tokens: '10',
        multiplier: q.side === 'buy' ? '1' : factor, gasUsd: null, observedAt: rh.asOf, expiresAt: rh.expiresAt } }] }));
  }
  expect(await collect(legit.address, '1')).toHaveLength(1);
  expect(await collect('wrong', '1')).toHaveLength(0);
  expect(await collect(legit.address, '2')).toHaveLength(0);
});
test('cache shares work, expires on the earliest observation and respects regular sessions', async () => {
  let time = weekend, calls = 0;
  const read = markReader(async ticker => { ++calls; return estimateMark(ticker, [rh,ondo], time); }, () => time);
  const pair = await Promise.all([read('TSLA'),read('TSLA')]);
  expect(pair[0].value).toBe('100.5'); expect(calls).toBe(1);
  time += 28_000; await read('TSLA'); expect(calls).toBe(1);
  time += 1000; expect((await read('TSLA')).value).toBeNull(); expect(calls).toBe(2);
  time = Date.parse('2026-12-21T15:00:00Z');
  expect((await read('TSLA')).status).toBe('regular'); expect(calls).toBe(2);
  expect(sessionAt(new Date('2026-12-24T18:00:00Z'))).toBe('off_hours');
  expect(sessionAt(new Date('2026-12-25T16:00:00Z'))).toBe('off_hours');
});
test('recorder archives one off-hours observation at a time without entering native histories', async () => {
  let now = weekend;
  const history = markRecorder(async t => estimateMark(t,[rh,ondo],weekend), storeEstimate, () => now);
  await history(); await history();
  const recent = await recentMarks('AAPL', now);
  expect(recent).toEqual([{ time: '2026-12-20T14:59:00.000Z', value: '100.5', sources: 2 }]);
  expect(await recentMarks('NVDA', now)).toHaveLength(0);
  await storeEstimate(unavailable('TSLA','divergent', now), now);
  expect(await recentMarks('TSLA', now)).toHaveLength(0);
  expect((await getPremiumHistory({ ticker: 'AAPL', from: new Date(now-100000).toISOString(),
    to: new Date(now).toISOString() })).points).toHaveLength(0);
  now += 8 * 86400000; expect(await recentMarks('AAPL',now)).toHaveLength(0);
});
test('HTTP endpoint is fixed-universe, read only, separate from trading and inactive in regular hours', async () => {
  setSystemTime(new Date('2026-12-21T15:00:00Z'));
  try {
    const app = createApp();
    const edge = informationEdge(req => app.fetch(req), 'unused', false);
    const url = 'https://example.org/v1/marks/';
    const res = await edge(new Request(url + 'AAPL'));
    expect(res.status).toBe(200);
    expect(markSchema.parse(await res.json()).estimate.status).toBe('regular');
    expect((await edge(new Request(url + 'COIN'))).status).toBe(400);
    expect((await edge(new Request(url + 'AAPL?amount=100'))).status).toBe(400);
    expect((await edge(new Request(url + 'AAPL', { method: 'POST' }))).status).toBe(404);
    setEnvForTests({ DATA_ONLY: 'false' });
    expect((await edge(new Request(url + 'AAPL'))).status).toBe(404);
  } finally { setEnvForTests(enabled); setSystemTime(); }
});
