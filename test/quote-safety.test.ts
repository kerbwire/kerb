import { afterAll, describe, expect, mock, test } from 'bun:test';
import { sharesPerToken, pricePerShare } from '../src/normalize/units';
import { setEnvForTests } from '../src/config/env';

// Install the dependencies before importing the quote engine so its real pricing path is exercised offline.
const conversions = await import('../src/issuers/conversions');
const marks = await import('../src/marks/robinhood');
const feeds = await import('../src/marks/chainlink');
const routes = await import('../src/venues/routes');
const clients = await import('../src/chain/clients');
const realReadConversion = conversions.readConversion;
const realGetAsset = marks.getAsset;
const realGetShareMark = marks.getShareMark;
const realEthUsd = feeds.ethUsd;
const realReadTokenMark = feeds.readTokenMark;
const realQuotePlan = routes.quotePlan;
const realRhcClient = clients.rhcClient;
let active = true;
let ethPrice: number | null = null;
let zeroOutput = false;

mock.module('../src/issuers/conversions', () => ({
  ...conversions,
  readConversion: (...args: Parameters<typeof conversions.readConversion>) => active
    ? Promise.resolve({ sharesPerToken: sharesPerToken('1'), pending: null, paused: false, source: 'test', readAt: new Date().toISOString(), normalizationVersion: 'kerb-norm-1' })
    : realReadConversion(...args),
}));
mock.module('../src/marks/robinhood', () => ({
  ...marks,
  getAsset: (...args: Parameters<typeof marks.getAsset>) => active ? Promise.resolve(undefined) : realGetAsset(...args),
  getShareMark: (...args: Parameters<typeof marks.getShareMark>) => active
    ? Promise.resolve({ source: 'robinhood_rhj' as const, basis: 'per_share' as const, bid: pricePerShare(100), ask: pricePerShare(100), mid: pricePerShare(100), isTradingHalt: false, generatedAt: new Date(Date.now() - 3_600_000).toISOString(), staleSeconds: 3600 })
    : realGetShareMark(...args),
}));
mock.module('../src/marks/chainlink', () => ({
  ...feeds,
  ethUsd: () => active ? Promise.resolve(ethPrice) : realEthUsd(),
  readTokenMark: (...args: Parameters<typeof feeds.readTokenMark>) => active ? Promise.resolve(null) : realReadTokenMark(...args),
}));
mock.module('../src/venues/routes', () => ({
  ...routes,
  quotePlan: (...args: Parameters<typeof routes.quotePlan>) => active
    ? Promise.resolve({ amountOut: zeroOutput ? 0n : args[0].side === 'buy' ? args[1] * 2_600_000_000n : args[1] * 385n / 1_000_000_000_000n, gasEstimate: 150_000n })
    : realQuotePlan(...args),
}));
mock.module('../src/chain/clients', () => ({
  ...clients,
  rhcClient: () => active ? { getGasPrice: async () => 1_000_000_000n } : realRhcClient(),
}));

const { getQuote } = await import('../src/quote/engine');
afterAll(() => { active = false; });

describe('quote cost and reference safety', () => {
  test('missing ETH/USD is unknown, and stale share marks cannot drive premiums or sanity refusal', async () => {
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    for (const side of ['buy', 'sell'] as const) {
      const quote = await getQuote({ ticker: 'TSLA', side, amount: side === 'buy' ? '100' : '1' });
      expect(quote.routes.length).toBeGreaterThan(0);
      expect(quote.disclosures.some((s) => s.includes('Gas cannot be priced'))).toBe(true);
      for (const route of quote.routes) {
        expect(route.gas.usd).toBeNull();
        expect(route.allInPricePerShare).toBeNull();
        expect(route.score).toBeNull();
        expect(route.premiumBps).toBeNull();
        expect(route.flags).toContain('REFERENCE_STALE');
      }
    }
  });

  test('available ETH/USD produces all-in prices and scores', async () => {
    ethPrice = 3000;
    try {
      const quote = await getQuote({ ticker: 'TSLA', side: 'buy', amount: '100' });
      expect(quote.routes.length).toBeGreaterThan(0);
      expect(quote.routes[0].gas.usd).not.toBeNull();
      expect(quote.routes[0].allInPricePerShare).not.toBeNull();
      expect(quote.routes[0].score).not.toBeNull();
    } finally {
      ethPrice = null;
    }
  });

  test('buy all-in prices use the rounded USDG actually spent', async () => {
    ethPrice = 3000;
    try {
      const exact = await getQuote({ ticker: 'TSLA', side: 'buy', amount: '100' });
      const fractional = await getQuote({ ticker: 'TSLA', side: 'buy', amount: '100.0000009' });
      expect(fractional.routes[0].totalInRaw).toBe(exact.routes[0].totalInRaw);
      expect(fractional.routes[0].score).toBe(exact.routes[0].score);
      expect(fractional.routes[0].allInPricePerShare).toBe(exact.routes[0].allInPricePerShare);
    } finally {
      ethPrice = null;
    }
  });

  test('stale reference cannot bypass the sell notional limit', async () => {
    const quote = await getQuote({ ticker: 'TSLA', side: 'sell', amount: '20' });
    expect(quote.routes).toHaveLength(0);
    expect(quote.refusals.some((r) => r.code === 'AMOUNT_TOO_LARGE')).toBe(true);
  });

  test('zero-output sell routes are refused instead of being offered with zero minimum', async () => {
    zeroOutput = true;
    try {
      const quote = await getQuote({ ticker: 'TSLA', side: 'sell', amount: '1' });
      expect(quote.routes).toHaveLength(0);
      expect(quote.refusals.every((r) => r.code === 'AMOUNT_TOO_SMALL')).toBe(true);
    } finally {
      zeroOutput = false;
    }
  });
});
