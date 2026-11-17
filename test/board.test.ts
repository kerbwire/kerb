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
      if (request.ticker === 'TSLA') throw new Error('test provider failure');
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
      expect(first.rows.find((r) => r.ticker === 'TSLA')?.error).toBe('test provider failure');
    } finally {
      active = false;
      clearBoardCache();
    }
  });
});
