import { afterAll, beforeAll, expect, test } from 'bun:test';
import { setEnvForTests } from '../src/config/env';
import { connect, migrate, setDbForTests, type Db } from '../src/db/db';
import { getPremiumHistory, recordBoardSnapshot } from '../src/history/history';
import { seriesKey, recordIssuerSample, issuerRecorder } from '../src/history/issuer-observations';
import { createApp } from '../src/api/app';
import { createKerbClient, type Board, type Markets } from '../src/client';
import { resetMarketsCacheForTests, xStockHistoryQuote } from '../src/markets/compare';
import pins from '../src/markets/pins.json';

let database: Db;
const enabled = { DATA_ONLY: 'true', ROUTING_ENABLED: 'false', ENABLED_TICKERS: 'AAPL,NVDA,TSLA,QQQ' };
beforeAll(async () => {
  setEnvForTests(enabled);
  database = await connect('memory');
  await migrate(database);
  setDbForTests(database);
});
afterAll(async () => { await database?.close(); });

const now = Date.parse('2026-07-05T13:09:10Z');
function market(ticker = 'AAPL', at = now): Markets {
  return { ticker, amount: '100', side: 'buy', currency: 'USDC', unit: 'share',
    offers: [{ network: 'Solana', issuer: 'xStocks', symbol: ticker + 'x', comparisonOnly: true,
      address: pins[ticker as keyof typeof pins].mint, source: 'Jupiter', result: {
        price: '200', output: '0.5', tokens: '0.25', gasUsd: null, multiplier: '2',
        observedAt: new Date(at).toISOString(), expiresAt: new Date(at + 30000).toISOString(),
      } }] };
}

test('one background sample checks only the xStocks mint without invoking other venues', async () => {
  const previous = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = Object.assign(async (_input: unknown, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body ?? '{}')).params?.[0] ?? 'unexpected');
    return Response.json({ result: { value: null } });
  }, { preconnect: previous.preconnect });
  try {
    const sample = await xStockHistoryQuote({ ticker: 'AAPL', side: 'buy', amount: '100' });
    expect(sample?.offers.map(o => o.issuer)).toEqual(['xStocks']);
    expect(sample?.offers[0].result).toBeNull();
    expect(calls).toEqual([pins.AAPL.mint]);
  } finally {
    globalThis.fetch = previous;
    resetMarketsCacheForTests();
  }
});

test('stores normalized Solana prices exactly once, with a separate opt-in overlay and no synthetic sell', async () => {
  expect(seriesKey('UNKNOWN')).toBeNull();
  expect(await recordIssuerSample('AAPL', '100', market(), now)).toBe(true);
  expect(await recordIssuerSample('AAPL', '100', market(), now)).toBe(false);
  const from = new Date(now - 60000).toISOString(), to = new Date(now + 60000).toISOString();
  const query = { ticker: 'AAPL', interval: '1m' as const, from, to };
  expect((await getPremiumHistory(query)).points).toHaveLength(0);
  await recordBoardSnapshot({ asOf: new Date(now).toISOString(), probeUsd: '100', note: '', rows: [
    { ticker: 'AAPL', name: 'Apple', reference: null, crossIssuerBuyGapBps: null, error: null, listings: [
      { symbol: 'AAPL', listingId: 'native', issuer: 'robinhood', buyPerShare: '201', sellPerShare: '199',
        sharesPerToken: '1', spreadBps: 99, buyVsRefBps: null, sellVsRefBps: null, flags: [], unavailable: null },
    ] },
  ] });
  const native = await getPremiumHistory(query);
  expect(native.points[0].listings).toHaveLength(1);
  const joined = await getPremiumHistory({ ...query, issuers: 'all' });
  expect(joined.points[0].listings).toHaveLength(2);
  expect(joined.points[0].listings[1]).toMatchObject({
    symbol: 'AAPLx', issuer: 'xstocks', buyPerShare: '200', sellPerShare: null, buyVsRefBps: null,
  });
  const app = createApp();
  const api = createKerbClient('', ((input: string) => app.request(input)) as unknown as typeof fetch);
  const result = await api.history('AAPL', { from, interval: '1d', issuers: 'all' });
  expect(result.points[0].listings).toHaveLength(2);
  expect((await app.request('/v1/history/AAPL?issuers=other')).status).toBe(400);
});

test('skips missing, stale, inconsistent or different instruments and never records in trade mode', async () => {
  const x = market('NVDA');
  expect(await recordIssuerSample('NVDA', '100', null, now)).toBe(false);
  expect(await recordIssuerSample('AAPL', '100', x, now)).toBe(false);
  expect(await recordIssuerSample('NVDA', '100', x, now + 30_000)).toBe(false);
  expect(await recordIssuerSample('NVDA', '100', x, now - 1)).toBe(false);
  const tampered = market('NVDA'); tampered.offers[0].address = pins.TSLA.mint;
  expect(await recordIssuerSample('NVDA', '100', tampered, now)).toBe(false);
  const broken = market('NVDA'); broken.offers[0].result!.price = '120';
  expect(await recordIssuerSample('NVDA', '100', broken, now)).toBe(false);
  setEnvForTests({ DATA_ONLY: 'false' });
  try { expect(await recordIssuerSample('NVDA', '100', x, now)).toBe(false); }
  finally { setEnvForTests(enabled); }
});

test('recorder rotates, paces, backs off and stops on shutdown', async () => {
  const board = { probeUsd: '100', rows: ['AAPL','TSLA','NVDA','QQQ'].map(ticker => ({ ticker })) } as Board;
  const seen: string[] = [];
  const record = issuerRecorder(async q => { seen.push(q.ticker); return null; });
  const wait = async () => { seen.push('wait'); };
  await record(board, 600_000, wait);
  await record(board, 600_000, wait);
  expect(seen).toEqual(['AAPL','wait','TSLA']);
  const abort = new AbortController();
  const ok = issuerRecorder(async q => { seen.push(q.ticker); return market(q.ticker, Date.now()); });
  await ok(board, 60_000, async () => abort.abort(), abort.signal);
  expect(seen).toEqual(['AAPL','wait','TSLA','AAPL']);
});
