import { afterAll, describe, expect, mock, test } from 'bun:test';
import { getAddress } from 'viem';
import { env, setEnvForTests } from '../src/config/env';
import { enabledTickers } from '../src/config/registry';
import type { Quote } from '../src/quote/engine';

// Install the quote stub before importing the board; restore delegation after this test file.
const engine = await import('../src/quote/engine');
const realGetQuote = engine.getQuote;
let active = false;
let running = 0;
let peak = 0;
const calls: Parameters<typeof realGetQuote>[0][] = [];
mock.module('../src/quote/engine', () => ({
  ...engine,
  getQuote: async (...args: Parameters<typeof realGetQuote>): Promise<Quote> => {
    if (!active) return realGetQuote(...args);
    const request = args[0];
    running++;
    peak = Math.max(peak, running);
    try {
      await Promise.resolve();
      const notional = Number(request.amount) * (request.side === 'buy' ? 1 : 103);
      if (notional > env().MAX_TRADE_USD) throw new Error('trade cap exceeded');
      calls.push(request);
      if (request.ticker === 'TSLA' || request.ticker === 'AAPL') throw new Error('quote unavailable');
      return {
        quoteId: request.ticker, ticker: request.ticker, name: request.ticker, side: request.side,
        amount: request.amount, slippageBps: 50, createdAt: '', expiresAt: '', routes: [], refusals: [],
        reference: request.ticker === 'NVDA' ? { source: 'fixture', basis: 'per_share', bid: '99', ask: '101', mid: '100', generatedAt: '', staleSeconds: 1 } : null,
        chainlink: [], disclosures: [],
      };
    } finally {
      running--;
    }
  },
}));
const { getBoard, clearBoardCache } = await import('../src/quote/board');
afterAll(() => { active = false; clearBoardCache(); });

describe('board cold build', () => {
  test('shares in-flight work, bounds ticker concurrency, preserves order and reports individual failures', async () => {
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    clearBoardCache();
    const originalFetch = globalThis.fetch;
    const generatedAt = new Date(Date.now() - 10_000).toISOString();
    globalThis.fetch = Object.assign(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/TSLA')) return Response.json({ quotes: [{ bid: '100', ask: '102', generatedAt, isTradingHalt: false }] });
      if (url.endsWith('/AAPL')) return Response.json({ quotes: [{ bid: 'NaN', ask: '102', generatedAt }] });
      throw new Error(`Unexpected fetch: ${url}`);
    }, { preconnect: originalFetch.preconnect });
    active = true;
    try {
      const expected = enabledTickers().map((t) => t.ticker);
      const [first, second] = await Promise.all([getBoard(), getBoard()]);
      expect(first).toBe(second);
      expect(first.rows.map((r) => r.ticker)).toEqual(expected);
      expect(first.probeUsd).toBe('100');
      expect(calls.filter(c => c.side === 'buy').map(c => c.ticker)).toEqual(expected);
      expect(peak).toBe(3);
      const available = first.rows.find((r) => !r.error)!;
      const entry = enabledTickers().find((t) => t.ticker === available.ticker)!;
      expect(available.listings.map((l) => l.listingId)).toEqual(entry.listings.map((l) => `rhc:${getAddress(l.address)}`));
      const failed = first.rows.find((r) => r.ticker === 'TSLA')!;
      expect(failed.error).toBe('Quote unavailable; try again later.');
      expect(failed.reference).toEqual({ source: 'robinhood_rhj', basis: 'per_share', bid: '100', ask: '102', mid: '101', generatedAt, staleSeconds: expect.any(Number) });
      expect(failed.listings).toEqual([]);
      expect(failed.crossIssuerBuyGapBps).toBeNull();
      const unavailable = first.rows.find((r) => r.ticker === 'AAPL')!;
      expect(unavailable.error).toBe('Quote unavailable; try again later.');
      expect(unavailable.reference).toBeNull();
      expect(unavailable.listings).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
      active = false;
      clearBoardCache();
    }
  });

  test('a $10 limit permits both board quotes even when the sell pays 3% above reference', async () => {
    setEnvForTests({ ENABLED_TICKERS: 'NVDA', MAX_TRADE_USD: '10' });
    clearBoardCache();
    calls.length = 0;
    active = true;
    try {
      const board = await getBoard();
      expect(board.rows[0].error).toBeNull();
      const usd = Number(board.probeUsd);
      expect(usd).toBeGreaterThanOrEqual(1);
      expect(calls.map(c => c.side)).toEqual(['buy', 'sell']);
      expect(Number(calls[0].amount)).toBe(usd);
      expect(Number(calls[1].amount) * 100).toBeCloseTo(usd);
      expect(board.note).toContain(`$${board.probeUsd} trade`);
    } finally {
      active = false;
      calls.length = 0;
      clearBoardCache();
      setEnvForTests({});
    }
  });
});
