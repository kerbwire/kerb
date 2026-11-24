import { afterAll, describe, expect, mock, test } from 'bun:test';
import { getAddress } from 'viem';
import { setEnvForTests } from '../src/config/env';
import { enabledTickers } from '../src/config/registry';
import type { Quote } from '../src/quote/engine';

// Install the quote stub before importing the board; restore delegation after this test file.
const engine = await import('../src/quote/engine');
const realGetQuote = engine.getQuote;
let active = false;
let running = 0;
let peak = 0;
const calls: string[] = [];
mock.module('../src/quote/engine', () => ({
  ...engine,
  getQuote: async (...args: Parameters<typeof realGetQuote>): Promise<Quote> => {
    if (!active) return realGetQuote(...args);
    const request = args[0];
    calls.push(request.ticker);
    running++;
    peak = Math.max(peak, running);
    try {
      await Promise.resolve();
      if (request.ticker === 'TSLA' || request.ticker === 'AAPL') throw new Error('max 10 USD per trade');
      return {
        quoteId: request.ticker, ticker: request.ticker, name: request.ticker, side: request.side,
        amount: request.amount, slippageBps: 50, createdAt: '', expiresAt: '', routes: [], refusals: [],
        reference: null, chainlink: [], disclosures: [],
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
      expect(calls).toHaveLength(expected.length);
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
});
