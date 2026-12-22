import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { sharesPerToken, pricePerShare, pricePerToken } from '../src/normalize/units';
import { setEnvForTests } from '../src/config/env';

// Install dependencies before importing the quote engine and builder so their pricing paths are exercised offline.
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
let active = false;
let gasReads = 0, feedReads = 0, markReads = 0;
let ethPrice: number | null = null;
let zeroOutput = false;
let conversionFailure: Error | null = null;
let probeMode: 'normal' | 'outage' | 'zero' | 'high' = 'normal';
let halt = false;
let wideReference = false;
let shareMarkMode: 'stale' | 'fresh' = 'stale';
let chainlinkBackup: 'fresh' | 'none' = 'fresh';
const providerFailure = new Error('ordinary provider timeout');

mock.module('../src/issuers/conversions', () => ({
  ...conversions,
  readConversion: (...args: Parameters<typeof conversions.readConversion>) => active
    ? conversionFailure ? Promise.reject(conversionFailure) : Promise.resolve({ sharesPerToken: sharesPerToken('1'), pending: null, paused: false, source: 'test', readAt: new Date().toISOString(), normalizationVersion: 'kerb-norm-1' })
    : realReadConversion(...args),
}));
mock.module('../src/marks/robinhood', () => ({
  ...marks,
  getAsset: (...args: Parameters<typeof marks.getAsset>) => active ? Promise.resolve(undefined) : realGetAsset(...args),
  getShareMark: (...args: Parameters<typeof marks.getShareMark>) => active
    ? (markReads++, Promise.resolve(shareMarkMode === 'fresh'
      ? { source: 'robinhood_rhj' as const, basis: 'per_share' as const, bid: pricePerShare(wideReference ? 372 : 384), ask: pricePerShare(wideReference ? 398 : 386), mid: pricePerShare(385), isTradingHalt: halt, generatedAt: new Date(Date.now() - 10_000).toISOString(), staleSeconds: 10 }
      : { source: 'robinhood_rhj' as const, basis: 'per_share' as const, bid: pricePerShare(100), ask: pricePerShare(100), mid: pricePerShare(100), isTradingHalt: false, generatedAt: new Date(Date.now() - 3_600_000).toISOString(), staleSeconds: 3600 }))
    : realGetShareMark(...args),
}));
mock.module('../src/marks/chainlink', () => ({
  ...feeds,
  ethUsd: () => active ? Promise.resolve(ethPrice) : realEthUsd(),
  readTokenMark: (...args: Parameters<typeof feeds.readTokenMark>) => active
    ? (feedReads++, Promise.resolve(chainlinkBackup === 'fresh'
      ? { source: 'chainlink_rhc' as const, basis: 'per_token' as const, price: pricePerToken(385), updatedAt: new Date(Date.now() - 60_000).toISOString(), staleSeconds: 60, schedule: 'us_equities_24/5' as const }
      : null))
    : realReadTokenMark(...args),
}));
mock.module('../src/venues/routes', () => ({
  ...routes,
  quotePlan: (...args: Parameters<typeof routes.quotePlan>) => {
    if (!active) return realQuotePlan(...args);
    const probe = args[0].side === 'buy' ? args[1] === 5_000_000n : args[1] < 1_000_000_000_000_000_000n;
    if (probe && probeMode === 'outage') return Promise.reject(providerFailure);
    const amountOut = zeroOutput || (probe && probeMode === 'zero') ? 0n
      : args[0].side === 'buy' ? args[1] * 2_600_000_000n : args[1] * 385n / 1_000_000_000_000n;
    return Promise.resolve({ amountOut: probe && probeMode === 'high' ? amountOut * 2n : amountOut, gasEstimate: 150_000n });
  },
}));
mock.module('../src/chain/clients', () => ({
  ...clients,
  rhcClient: () => active ? { getGasPrice: async () => { gasReads++; return 1_000_000_000n; } } : realRhcClient(),
}));

const { getQuote, boardReads } = await import('../src/quote/engine');
const { planFromOption, requoteGuard } = await import('../src/build/builder');
beforeAll(() => { active = true; });
afterAll(() => { active = false; });

describe('quote cost and reference safety', () => {
  test('missing ETH/USD is unknown, stale share marks fail closed without backup in trade mode, and stay visible in data-only mode', async () => {
    // Data-only comparison mode displays pool output with REFERENCE_STALE and null premium when no fresh mark exists.
    setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
    chainlinkBackup = 'none';
    try {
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
      // Trade mode fails closed when Robinhood share mark is stale and no fresh Chainlink backup exists.
      setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
      for (const side of ['buy', 'sell'] as const) {
        await expect(getQuote({ ticker: 'TSLA', side, amount: side === 'buy' ? '100' : '1' }))
          .rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE' });
      }
      // With a fresh Chainlink backup, trade quotes succeed against the backup (not the stale $100 share mark) while gas stays unknown.
      chainlinkBackup = 'fresh';
      for (const side of ['buy', 'sell'] as const) {
        const quote = await getQuote({ ticker: 'TSLA', side, amount: side === 'buy' ? '100' : '1' });
        expect(quote.routes.length).toBeGreaterThan(0);
        expect(quote.disclosures.some((s) => s.includes('Gas cannot be priced'))).toBe(true);
        for (const route of quote.routes) {
          expect(route.gas.usd).toBeNull();
          expect(route.allInPricePerShare).toBeNull();
          expect(route.score).toBeNull();
          expect(route.premiumBps).not.toBeNull();
          expect(Math.abs(route.premiumBps!)).toBeLessThan(50);
          expect(route.flags).toContain('REFERENCE_STALE');
        }
      }
    } finally {
      chainlinkBackup = 'fresh';
      setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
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
    // Trade mode with fresh Chainlink backup enforces MAX_TRADE_USD before routing.
    await expect(getQuote({ ticker: 'TSLA', side: 'sell', amount: '20' }))
      .rejects.toMatchObject({ code: 'AMOUNT_TOO_LARGE' });
    // Data-only mode without backup still enforces MAX_TRADE_USD on route output.
    setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
    chainlinkBackup = 'none';
    try {
      const quote = await getQuote({ ticker: 'TSLA', side: 'sell', amount: '20' });
      expect(quote.routes).toHaveLength(0);
      expect(quote.refusals.some((r) => r.code === 'AMOUNT_TOO_LARGE')).toBe(true);
    } finally {
      chainlinkBackup = 'fresh';
      setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    }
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

  test('conversion outages produce controlled public refusals', async () => {
    shareMarkMode = 'fresh';
    conversionFailure = providerFailure;
    try {
      const quote = await getQuote({ ticker: 'TSLA', side: 'buy', amount: '100' });
      expect(quote.routes).toHaveLength(0);
      expect(quote.refusals.length).toBeGreaterThan(0);
      expect(quote.refusals.every((r) => r.code === 'CONVERSION_READ_FAILED' && r.detail === 'Could not verify shares-per-token; try again later.')).toBe(true);
    } finally {
      conversionFailure = null;
      shareMarkMode = 'stale';
    }
  });

  test('applicable impact probes are mandatory on quotes and build re-quotes', async () => {
    for (const side of ['buy', 'sell'] as const) {
      const request = { ticker: 'TSLA', side, amount: side === 'buy' ? '100' : '1' };
      const quote = await getQuote(request);
      expect(quote.routes.length).toBeGreaterThan(0);
      const option = quote.routes[0];
      expect(option.impactBps).not.toBeNull();
      const plan = planFromOption(option, side);
      const guard = () => requoteGuard(plan, BigInt(option.swapInRaw), BigInt(option.minOutRaw), side, option.kerbFee.bps, option);
      await expect(guard()).resolves.toBeDefined();
      try {
        for (const mode of ['outage', 'zero', 'high'] as const) {
          probeMode = mode;
          const code = mode === 'high' ? 'IMPACT_TOO_HIGH' : 'IMPACT_CHECK_FAILED';
          const refused = await getQuote(request);
          expect(refused.routes).toHaveLength(0);
          expect(refused.refusals.length).toBeGreaterThan(0);
          expect(refused.refusals.every((r) => r.code === code)).toBe(true);
          if (mode === 'outage' || mode === 'zero') expect(refused.refusals.every((r) => r.detail === 'Could not verify price impact; try again later.')).toBe(true);
          await expect(guard()).rejects.toMatchObject({ code, status: 409 });
          if (mode === 'outage') {
            try {
              await guard();
              throw new Error('expected refusal');
            } catch (error) {
              expect((error as Error).cause).toMatchObject({ cause: providerFailure });
            }
          }
        }
      } finally {
        probeMode = 'normal';
      }
    }
  });

  test('a halt, an unreliable reference spread and a poor minimum stop quotes and wallet preparation', async () => {
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    shareMarkMode = 'fresh';
    try {
      for (const side of ['buy', 'sell'] as const) {
        const request = { ticker: 'TSLA', side, amount: side === 'buy' ? '100' : '1' };
        const normal = await getQuote(request);
        const option = normal.routes[0];
        const plan = planFromOption(option, side);
        const check = (floor = BigInt(option.minOutRaw)) =>
          requoteGuard(plan, BigInt(option.swapInRaw), floor, side, option.kerbFee.bps, option);
        const unsafe = await getQuote({ ...request, slippageBps: 500 });
        expect(unsafe.routes).toHaveLength(0);
        expect(unsafe.refusals.some(r => r.code === 'UNSAFE_MINIMUM')).toBe(true);
        await expect(check(1n)).rejects.toMatchObject({ code: 'UNSAFE_MINIMUM' });
        halt = true;
        await expect(getQuote(request)).rejects.toMatchObject({ code: 'TRADING_HALT' });
        await expect(check()).rejects.toMatchObject({ code: 'TRADING_HALT' });
        halt = false;
        wideReference = true;
        await expect(getQuote(request)).rejects.toMatchObject({ code: 'REFERENCE_SPREAD' });
        await expect(check()).rejects.toMatchObject({ code: 'REFERENCE_SPREAD' });
        wideReference = false;
      }
    } finally {
      halt = false; wideReference = false; shareMarkMode = 'stale';
    }
  });

  test('small buy and sell quotes remain available without a larger probe', async () => {
    for (const [side, amount] of [['buy', '1'], ['buy', '2'], ['sell', '0.0026'], ['sell', '0.0052']] as const) {
      const quote = await getQuote({ ticker: 'TSLA', side, amount });
      expect(quote.routes.length).toBeGreaterThan(0);
      expect(quote.routes.every((r) => r.impactBps === null)).toBe(true);
      const option = quote.routes[0];
      await expect(requoteGuard(planFromOption(option, side), BigInt(option.swapInRaw), BigInt(option.minOutRaw), side, option.kerbFee.bps, option)).resolves.toBeDefined();
    }
  });
});


test('information board shares gas and marks, while direct and trading quotes keep their own checks', async () => {
  setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
  const shared = boardReads();
  const buy = { ticker: 'TSLA', side: 'buy' as const, amount: '100' };
  gasReads = feedReads = markReads = 0;
  try {
    await expect(getQuote({ ...buy, amount: '0.01' }, shared)).rejects.toThrow('minimum');
    expect([gasReads, feedReads, markReads]).toEqual([0, 0, 0]);
    const values = await Promise.all([getQuote(buy, shared), getQuote({ ...buy, side: 'sell', amount: '1' }, shared)]);
    expect(values.every(q => q.routes.length > 0)).toBe(true);
    expect([gasReads, feedReads, markReads]).toEqual([1, 0, 1]);
    await getQuote(buy);
    expect([gasReads, feedReads, markReads]).toEqual([2, 1, 2]);
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    await getQuote(buy, shared);
    expect([gasReads, feedReads, markReads]).toEqual([3, 2, 3]);
  } finally { setEnvForTests({}); }
});
