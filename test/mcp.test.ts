/**
 * MCP server tests. Offline: the quote engine, board, depth and history modules are stubbed with mock.module before
 * the MCP module is imported. Stubs delegate to the real implementation (when one exists) once this file finishes,
 * because mock.module is process-wide and other test files share the process.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { z } from 'zod';
import pkg from '../package.json';
import { setEnvForTests } from '../src/config/env';

let active = true;
const tryImport = async (p: string): Promise<Record<string, any>> => { try { return await import(p); } catch { return {}; } };

const realEngine = await tryImport('../src/quote/engine');
const realBoard = await tryImport('../src/quote/board');
const realDepth = await tryImport('../src/quote/depth');
const realHistory = await tryImport('../src/history/history');
const realGetQuote: typeof import('../src/quote/engine').getQuote = realEngine.getQuote;
const realGetBoard = realBoard.getBoard;
const realGetDepth = realDepth.getDepth;
const realGetHistory = realHistory.getPremiumHistory;
const realGetStats = realHistory.getPremiumStats;
const QuoteError = realEngine.QuoteError as new (code: string, message: string) => Error;

const notStubbed = (name: string) => () => { throw new Error(`${name} not available`); };

const stubQuote = (req: { ticker: string; side: 'buy' | 'sell'; amount: string; slippageBps?: number }) => {
  if (req.amount === '999999') throw new QuoteError('AMOUNT_TOO_LARGE', 'max 1000 USD per trade during the bounded MVP');
  return {
    quoteId: 'q_test', ticker: req.ticker, name: 'Tesla', side: req.side, amount: req.amount, slippageBps: req.slippageBps ?? 50,
    createdAt: '2026-11-04T00:00:00.000Z', expiresAt: '2026-11-04T00:00:30.000Z',
    routes: [{
      routeId: 'r_1', listingId: 'rhc:0xabab', issuer: 'robinhood', symbol: 'TSLA', token: '0x1111111111111111111111111111111111111111', decimals: 18,
      routeLabel: 'USDG -> TSLA (v3 0.3%)', routeKey: 'k', tokenIn: '0x01', tokenOut: '0xabab',
      totalInRaw: '250000000', swapInRaw: '250000000', expectedOutRaw: '1', minOutRaw: '1',
      kerbFee: { bps: 0, raw: '0', usd: '0', token: '0x01', recipient: null },
      sharesPerToken: '1', expectedShares: '0.5', minShares: '0.4975', expectedNetUsd: null, minNetUsd: null,
      execPricePerShare: '500', allInPricePerShare: '500.1', gas: { units: '200000', eth: '0.0001', usd: '0.3' },
      premiumBps: 12, impactBps: 3, score: '0.001', flags: [], conversion: { source: 'x', readAt: 'y', normalizationVersion: '1', pending: null },
      bigValue: 123n,
    }],
    refusals: [{ listingId: 'rhc:0xcdcd', symbol: 'TSLAon', issuer: 'ondo', code: 'NO_ROUTE', detail: 'No verified pool route for this listing.' }],
    reference: { source: 'robinhood', basis: 'per_share', bid: '499', ask: '501', mid: '500', generatedAt: '2026-11-04T00:00:00.000Z', staleSeconds: 1 },
    chainlink: [],
    disclosures: ['Information only.'],
  };
};

mock.module('../src/quote/engine', () => ({
  ...realEngine,
  getQuote: (...args: Parameters<typeof realGetQuote>) => (active ? Promise.resolve().then(() => stubQuote(args[0])) : realGetQuote(...args)),
}));
mock.module('../src/quote/board', () => ({
  ...realBoard,
  getBoard: () => (active ? Promise.resolve({
    asOf: '2026-01-05T15:00:00.000Z', probeUsd: '100', note: 'stub',
    rows: [{ ticker: 'TSLA', listings: [{ symbol: 'TSLA', issuer: 'robinhood', buyPerShare: '404', sellPerShare: '398' }] }],
  }) : realGetBoard()),
}));
mock.module('../src/quote/depth', () => ({
  ...realDepth,
  getDepth: (t: string) => (active ? Promise.resolve({ ticker: t, levels: [] }) : (realGetDepth ?? notStubbed('getDepth'))(t)),
}));
mock.module('../src/history/history', () => ({
  ...realHistory,
  getPremiumHistory: (q: { ticker: string; from?: string; to?: string; interval?: string }) => (active ? Promise.resolve({ ...q, points: [] }) : (realGetHistory ?? notStubbed('getPremiumHistory'))(q)),
  getPremiumStats: (t: string, d?: number) => (active ? Promise.resolve({ ticker: t, days: d ?? null, sessions: [] }) : (realGetStats ?? notStubbed('getPremiumStats'))(t, d)),
}));

const { createMcpApp, resetMcpRateLimitForTests } = await import('../src/mcp/server');
const app = createMcpApp();

let nextId = 1;
async function rpc(method: string, params: unknown = {}, country = 'DE') {
  return app.request('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'cf-ipcountry': country, 'mcp-protocol-version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
}
const call = async (name: string, args: unknown = {}) => {
  const r = await rpc('tools/call', { name, arguments: args });
  expect(r.status).toBe(200);
  return (await r.json()).result;
};

beforeAll(() => { active = true; });
beforeEach(() => resetMcpRateLimitForTests());
afterAll(() => { active = false; });

describe('mcp server', () => {
  test('initialize handshake', async () => {
    const r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-client', version: '1.0.0' } });
    expect(r.status).toBe(200);
    expect(r.headers.get('mcp-session-id')).toBeNull(); // stateless
    const j = await r.json();
    expect(j.result.serverInfo.name).toBe('kerb');
    expect(j.result.serverInfo.version).toBe(pkg.version);
    expect(j.result.instructions).toContain('Robinhood Stock Tokens');
    expect(j.result.instructions).toContain('No affiliation or endorsement is implied.');
    expect(j.result.capabilities.tools).toBeDefined();
    expect(j.result.instructions).toContain('per underlying share');
  });

  test('tools/list returns exactly the 11 read-only tools', async () => {
    const j = await (await rpc('tools/list')).json();
    const names = j.result.tools.map((t: any) => t.name).sort();
    expect(names).toEqual(['kerb_best_price', 'kerb_board', 'kerb_compare_markets', 'kerb_corporate_actions', 'kerb_depth', 'kerb_list_assets', 'kerb_passport', 'kerb_premium_history', 'kerb_premium_stats', 'kerb_prepare_review', 'kerb_resolve_ticker']);
    for (const t of j.result.tools) {
      expect(t.description).toContain('not an offer');
      expect(t.annotations.readOnlyHint).toBe(true);
    }
    const best = j.result.tools.find((t: any) => t.name === 'kerb_best_price');
    expect(best.inputSchema.required.sort()).toEqual(['amount', 'side', 'ticker']);
  });

  test('review links pin the exact requested issuer without any transaction identifiers', async () => {
    const args = { ticker: 'tsla', issuer: 'robinhood', side: 'buy', amount: '250' };
    const result = await call('kerb_prepare_review', args);
    expect(result.structuredContent.route.issuer).toBe('robinhood');
    expect(result.structuredContent.reviewPath).toBe('/dashboard/compare?review=1&ticker=TSLA&side=buy&amount=250&issuer=robinhood&token=0x1111111111111111111111111111111111111111');
    expect(result.content[0].text).not.toMatch(/routeId|quoteId|buildId|calldata|recipient/);
    expect((await call('kerb_prepare_review', { ...args, issuer: 'ondo' })).content[0].text).toContain('NO_ROUTE');
    expect((await call('kerb_prepare_review', { ...args, amount: '100.0000001' })).isError).toBe(true);
    expect((await call('kerb_prepare_review', { ...args, ticker: 'XAU' })).isError).toBe(true);
  });

  test('comparison rejects invalid amounts and unknown markets before provider calls', async () => {
    const args = { ticker: 'UNKNOWN', side: 'sell', amount: '1' };
    expect((await call('kerb_compare_markets', args)).isError).toBe(true);
    expect((await call('kerb_compare_markets', { ...args, ticker: 'NVDA', amount: '0' })).isError).toBe(true);
  });

  test('kerb_list_assets returns enabled tickers with listings', async () => {
    const res = await call('kerb_list_assets');
    expect(res.isError).toBeUndefined();
    const data = JSON.parse(res.content[0].text);
    const tickers = data.tickers.map((t: any) => t.ticker);
    expect(tickers).toContain('TSLA');
    const tsla = data.tickers.find((t: any) => t.ticker === 'TSLA');
    expect(tsla.listings[0].listingId).toMatch(/^rhc:0x/);
    expect(tsla.listings[0]).toHaveProperty('verified');
    expect(res.structuredContent.tickers.length).toBe(tickers.length);
  });

  test('kerb_list_assets applies catalog filters and validates unsupported values', async () => {
    const schema = z.object({ tickers: z.array(z.object({ ticker: z.string() })) });
    const etfs = await call('kerb_list_assets', { class: 'etf', chain: 'rhc', routeMode: 'dex_route', tier: 'T1' });
    expect(etfs.isError).toBeUndefined();
    expect(schema.parse(etfs.structuredContent).tickers.map((t) => t.ticker)).toEqual(['SPY', 'QQQ']);
    for (const filters of [{ class: 'gold' }, { class: 'credit' }, { chain: 'solana' }, { tier: 'T3' }]) {
      const result = await call('kerb_list_assets', filters);
      expect(schema.parse(result.structuredContent).tickers).toEqual([]);
    }
    expect((await call('kerb_list_assets', { chain: 'moon' })).isError).toBe(true);
    expect((await call('kerb_list_assets', { unknown: 'value' })).isError).toBe(true);
  });

  test('kerb_resolve_ticker: known and unknown', async () => {
    const res = await call('kerb_resolve_ticker', { ticker: 'tsla' });
    expect(JSON.parse(res.content[0].text).ticker).toBe('TSLA');
    const bad = await call('kerb_resolve_ticker', { ticker: 'ZZZZ' });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toContain('TICKER_NOT_ENABLED');
  });

  test('kerb_best_price returns a trimmed quote without calldata', async () => {
    const res = await call('kerb_best_price', { ticker: 'TSLA', side: 'buy', amount: '250' });
    expect(res.isError).toBeUndefined();
    const q = JSON.parse(res.content[0].text);
    expect(q.ticker).toBe('TSLA');
    expect(q.routes[0]).toMatchObject({ rank: 1, symbol: 'TSLA', issuer: 'robinhood', expectedShares: '0.5', minShares: '0.4975', execPricePerShare: '500', premiumBps: 12 });
    expect(q.routes[0].totalInRaw).toBeUndefined();
    expect(q.routes[0].routeKey).toBeUndefined();
    expect(q.routes[0].bigValue).toBeUndefined();
    expect(q.refusals[0].code).toBe('NO_ROUTE');
    expect(q.reference.mid).toBe('500');
    expect(q.disclosures.length).toBeGreaterThan(0);
  });

  test('QuoteError comes back as a tool error', async () => {
    const res = await call('kerb_best_price', { ticker: 'TSLA', side: 'buy', amount: '999999' });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('AMOUNT_TOO_LARGE');
  });

  test('invalid input -> isError', async () => {
    const res = await call('kerb_best_price', { ticker: 'TSLA', side: 'hold', amount: '-5' });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/validation/i);
  });

  test('depth and history tools pass through', async () => {
    expect(JSON.parse((await call('kerb_depth', { ticker: 'spy' })).content[0].text).ticker).toBe('SPY');
    expect(JSON.parse((await call('kerb_premium_history', { ticker: 'TSLA', interval: '1h' })).content[0].text).ticker).toBe('TSLA');
    expect(JSON.parse((await call('kerb_premium_stats', { ticker: 'TSLA', days: 7 })).content[0].text).days).toBe(7);
    expect((await call('kerb_board')).structuredContent.note).toBe('stub');
  });

  test('comparison tools preserve requested terms and reject unsupported requests', async () => {
    const board = await call('kerb_board');
    expect(board.isError).toBeUndefined();
    expect(board.structuredContent).toMatchObject({
      probeUsd: '100', rows: [{ ticker: 'TSLA', listings: [{ symbol: 'TSLA', issuer: 'robinhood', buyPerShare: '404', sellPerShare: '398' }] }],
    });
    const history = await call('kerb_premium_history', {
      ticker: 'tsla', from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z', interval: '5m',
    });
    expect(history.isError).toBeUndefined();
    expect(history.structuredContent).toMatchObject({
      ticker: 'TSLA', from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z', interval: '5m', points: [],
    });
    for (const name of ['kerb_depth', 'kerb_best_price', 'kerb_premium_history', 'kerb_premium_stats', 'kerb_passport', 'kerb_corporate_actions']) {
      const args = name === 'kerb_best_price' ? { ticker: 'ZZZZ', side: 'buy', amount: '1' } : { ticker: 'ZZZZ' };
      const result = await call(name, args);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('TICKER_NOT_ENABLED');
    }
    const reversed = await call('kerb_premium_history', {
      ticker: 'TSLA', from: '2026-01-02T00:00:00Z', to: '2026-01-01T00:00:00Z',
    });
    expect(reversed.isError).toBe(true);
    expect(reversed.content[0].text).toContain('BAD_REQUEST');
    for (const [name, args] of [
      ['kerb_premium_history', { ticker: 'TSLA', interval: '2m' }],
      ['kerb_premium_stats', { ticker: 'TSLA', days: 181 }],
      ['kerb_best_price', { ticker: 'TSLA', side: 'buy', amount: '1', slippageBps: 501 }],
    ] as const) {
      const result = await call(name, args);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/validation/i);
    }
  });

  test('sanctioned country -> 451', async () => {
    const r = await rpc('tools/list', {}, 'IR');
    expect(r.status).toBe(451);
    expect((await r.json()).error.code).toBe('REGION_BLOCKED');
  });

  test('GET is not allowed (stateless, no SSE)', async () => {
    const r = await app.request('/', { method: 'GET', headers: { accept: 'text/event-stream' } });
    expect(r.status).toBe(405);
  });

  test('request size limit counts UTF-8 bytes', async () => {
    const r = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', padding: 'é'.repeat(40_000) }),
    });
    expect(r.status).toBe(413);
  });

  test('tool calls are rate limited per IP', async () => {
    const now = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(now);
    try {
      for (let i = 0; i < 60; i++) expect((await rpc('tools/call', { name: 'kerb_list_assets', arguments: {} })).status).toBe(200);
      expect((await rpc('tools/call', { name: 'kerb_list_assets', arguments: {} })).status).toBe(429);
    } finally {
      clock.mockRestore();
    }
  });

  test('bounds IP buckets with /64 normalization and LRU eviction, retaining active budgets and reclaiming stale entries', async () => {
    const now = Date.now();
    const token = 'e'.repeat(32);
    setEnvForTests({ EDGE_ORIGIN_TOKEN: token });
    const clock = spyOn(Date, 'now').mockReturnValue(now);
    const tool = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'kerb_list_assets', arguments: {} } };
    const batch5 = Array.from({ length: 5 }, (_, idx) => ({ ...tool, id: idx + 1 }));
    const request = (ip: string, body: unknown) => app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-kerb-origin-token': token, 'cf-connecting-ip': ip, 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify(body),
    });
    try {
      // Oversized batches (>5) are rejected before consuming buckets.
      expect((await request('2001:db8:0:0::1', Array.from({ length: 6 }, () => tool))).status).toBe(400);

      // Fill 4096 distinct /64 prefixes (0..4095).
      for (let i = 0; i < 4096; i++) {
        const prefix = `2001:db8:${(i >> 8).toString(16)}:${(i & 0xff).toString(16)}::1`;
        expect((await request(prefix, tool)).status).toBe(200);
      }

      // Exhaust active prefix 2001:db8:0:0::/64 (already spent 1; 59 more via batches of 5 + 4 -> 60 total) across different host IDs in the same /64.
      for (let k = 0; k < 11; k++) {
        expect((await request(`2001:db8:0:0::${(k + 2).toString(16)}`, batch5)).status).toBe(200);
      }
      expect((await request('2001:db8:0:0::ff', Array.from({ length: 4 }, (_, idx) => ({ ...tool, id: idx + 1 })))).status).toBe(200);
      expect((await request('2001:db8:0:0::abcd', tool)).status).toBe(429);

      // A fresh honest IP is admitted via LRU eviction rather than globally rejected.
      expect((await request('2001:db8:ffff:1::1', tool)).status).toBe(200);
      expect((await app.request('/', { method: 'GET', headers: { 'x-kerb-origin-token': token, 'cf-connecting-ip': '2001:db8:ffff:2::1' } })).status).toBe(405);
      // Active depleted /64 was refreshed to MRU, so it remains throttled even after eviction of the oldest idle prefix.
      expect((await request('2001:db8:0:0::1', tool)).status).toBe(429);

      // After 60 seconds, stale entries reclaim and depleted bucket refills.
      clock.mockReturnValue(now + 60_000);
      expect((await request('2001:db8:0:0::1', tool)).status).toBe(200);
    } finally {
      setEnvForTests({});
      clock.mockRestore();
    }
  });
});
