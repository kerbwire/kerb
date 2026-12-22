import { expect, test } from 'bun:test';
import { type Address, type PublicClient } from 'viem';
import { rhcClient, setRhcClientForTests } from '../src/chain/clients';
import { ADDR } from '../src/config/constants';
import { env, setEnvForTests } from '../src/config/env';
import { getRegistry, type TickerEntry } from '../src/config/registry';
import { getDepth, markDepth } from '../src/quote/depth';
import { enumerateRoutes, routeKey, type RoutePlan } from '../src/venues/plan';
import { quotePlan } from '../src/venues/routes';

const rh: Address = '0x1000000000000000000000000000000000000001';
const ondo: Address = '0x2000000000000000000000000000000000000002';
const pool: Address = '0x3000000000000000000000000000000000000003';
const hook: Address = '0x0000000000000000000000000000000000000000';
const key = { currency0: ADDR.usdg, currency1: rh, fee: 3000, tickSpacing: 60, hooks: hook };
const stableKey = { currency0: rh, currency1: ondo, fee: 100, tickSpacing: 1, hooks: hook };
const ticker: TickerEntry = {
  ticker: 'DEPTHFIXTURE', name: 'Depth fixture', isin: 'fixture',
  listings: [
    { issuer: 'robinhood', symbol: 'RH', address: rh, decimals: 18, conversion: 'erc8056_ui_multiplier', verified: true, chainlinkFeed: pool },
    { issuer: 'ondo', symbol: 'ONDO', address: ondo, decimals: 18, conversion: 'ondo_svalue', verified: false, ondoOracleAssetBsc: ondo, ondoOracleAsset: null, compliance: null, stablePair: { key: stableKey, id: '0x01' } },
  ],
  usdgPools: [
    { venue: 'uniswap-v3', fee: 500, address: pool },
    { venue: 'uniswap-v4', key, id: '0x02' },
  ],
};

test('depth compares both sides in share units and reports bounded liquidity and unavailable issuers', async () => {
  const originalClient = rhcClient();
  const originalFetch = globalThis.fetch;
  const originalTickers = env().ENABLED_TICKERS;
  const registry = getRegistry().tickers;
  const stale = { ...ticker, ticker: 'DEPTHSTALE', listings: [{ ...ticker.listings[0], address: '0x4000000000000000000000000000000000000004' as Address }] };
  const paused = { ...ticker, ticker: 'DEPTHPAUSED', listings: [{ ...ticker.listings[0], address: '0x5000000000000000000000000000000000000005' as Address }] };
  const failed = { ...ticker, ticker: 'DEPTHFAILED', listings: [{ ...ticker.listings[0], address: '0x6000000000000000000000000000000000000006' as Address }] };
  const noPool = { ...ticker, ticker: 'DEPTHNOPOOL', listings: [{ ...ticker.listings[0], address: '0x7000000000000000000000000000000000000007' as Address }], usdgPools: [] };
  registry.push(ticker, stale, paused, failed, noPool);
  setEnvForTests({ ENABLED_TICKERS: `${originalTickers},DEPTHFIXTURE,DEPTHSTALE,DEPTHPAUSED,DEPTHFAILED,DEPTHNOPOOL` });
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/assets')) return Response.json({ assets: [] });
    return Response.json({ quotes: [{ bid: '99', ask: '101', generatedAt: new Date(Date.now() - (url.endsWith('DEPTHSTALE') ? 1_000_000 : 0)).toISOString() }] });
  }, { preconnect: originalFetch.preconnect }) as typeof fetch;
  const fake = {
    async readContract({ address, functionName }: { address: Address; functionName: string }) {
      if (address === failed.listings[0].address) throw new Error('issuer unavailable');
      if (functionName === 'uiMultiplier') return 2n * 10n ** 18n;
      if (functionName === 'paused') return address === paused.listings[0].address;
      return 0n;
    },
    async simulateContract({ functionName, args }: { functionName: string; args: readonly [any] }) {
      const q = args[0];
      const v3 = functionName === 'quoteExactInputSingle';
      const buy = (v3 ? q.tokenIn : q.exactCurrency).toLowerCase() === ADDR.usdg.toLowerCase();
      const amount: bigint = v3 ? q.amountIn : q.exactAmount;
      const large = buy ? amount >= 1_000_000_000n : amount >= 5n * 10n ** 18n;
      const tooLarge = buy ? amount >= 10_000_000_000n : amount >= 50n * 10n ** 18n;
      if (tooLarge) throw new Error('insufficient liquidity');
      const out = buy
        ? amount * (v3 ? (large ? 4_000_000_000n : 5_000_000_000n) : (large ? 3_000_000_000n : 4_000_000_000n))
        : amount * (v3 ? (large ? 150_000_000n : 180_000_000n) : (large ? 160_000_000n : 190_000_000n)) / 10n ** 18n;
      return { result: v3 ? [out, 0n, 0, 100n] : [out, 200n] };
    },
  };
  setRhcClientForTests(fake as unknown as PublicClient);
  try {
    const depth = await getDepth('depthfixture');
    expect(depth.reference?.mid).toBe('100');
    expect(depth.sizesUsd).toEqual(['100', '1000', '10000']);
    expect(depth.listings[0].sharesPerToken).toBe('2');
    expect(depth.listings[0].levels).toEqual([
      { usd: '100', buyPerShare: '100', sellPerShare: '95', buyVsRefBps: 0, sellVsRefBps: -500, buyImpactBps: 0, sellImpactBps: 0, buyRoute: 'Uniswap v3 0.05%', sellRoute: 'Uniswap v4 0.30%' },
      { usd: '1000', buyPerShare: '125', sellPerShare: '80', buyVsRefBps: 2500, sellVsRefBps: -2000, buyImpactBps: 2500, sellImpactBps: 1875, buyRoute: 'Uniswap v3 0.05%', sellRoute: 'Uniswap v4 0.30%' },
      { usd: '10000', buyPerShare: null, sellPerShare: null, buyVsRefBps: null, sellVsRefBps: null, buyImpactBps: null, sellImpactBps: null, buyRoute: null, sellRoute: null },
    ]);
    expect(depth.listings[1]).toMatchObject({ issuer: 'ondo', sharesPerToken: null, levels: [], unavailable: 'shares-per-token could not be verified; try again later' });
    const staleDepth = await getDepth('DEPTHSTALE');
    expect(staleDepth.reference?.mid).toBe('100');
    expect(staleDepth.listings[0].levels[0]).toMatchObject({ buyPerShare: '100', buyVsRefBps: null, sellPerShare: null, sellRoute: null });
    expect((await getDepth('DEPTHPAUSED')).listings[0]).toMatchObject({ sharesPerToken: null, levels: [], unavailable: 'paused by the issuer' });
    expect((await getDepth('DEPTHFAILED')).listings[0]).toMatchObject({ sharesPerToken: null, levels: [], unavailable: 'shares-per-token could not be verified; try again later' });
    expect((await getDepth('DEPTHNOPOOL')).listings[0]).toMatchObject({ sharesPerToken: '2', levels: [], unavailable: 'no verified pool' });
    // The off-hours probe must independently size its sell side, exclude
    // unverified issuers and leave the ordinary reference-based depth intact.
    const offHours = await markDepth(ticker);
    expect(offHours.rows.map(r => r.issuer)).toEqual(['robinhood']);
    expect(offHours.rows[0].levels[0]).toMatchObject({
      buyPerShare: '100', sellPerShare: '95', buyVsRefBps: null, sellVsRefBps: null,
    });
    expect(offHours.rows[0].levels[1].sellImpactBps).toBe(1875);
    expect((await markDepth(paused)).rows[0].unavailable).toBe('paused by the issuer');
    expect((await markDepth(noPool)).rows[0].levels).toHaveLength(0);
    expect((await getDepth('DEPTHSTALE')).listings[0].levels[0].sellPerShare).toBeNull();
    await expect(getDepth('NOT_ENABLED')).rejects.toMatchObject({ code: 'TICKER_NOT_ENABLED' });
  } finally {
    setRhcClientForTests(originalClient);
    globalThis.fetch = originalFetch;
    setEnvForTests({ ENABLED_TICKERS: originalTickers });
    registry.splice(registry.indexOf(ticker), 5);
  }
});

test('route quotes preserve fee, path, direction, intermediate amounts and gas across issuers', async () => {
  const originalClient = rhcClient();
  const calls: { functionName: string; args: readonly [any] }[] = [];
  let zero = false;
  const fake = {
    async simulateContract(request: { functionName: string; args: readonly [any] }) {
      calls.push(request);
      const q = request.args[0];
      const v3 = request.functionName === 'quoteExactInputSingle';
      const amount: bigint = v3 ? q.amountIn : q.exactAmount;
      const out = zero ? 0n : amount * (v3 ? 2n : 3n);
      return { result: v3 ? [out, 0n, 0, 11n] : [out, 17n] };
    },
  };
  setRhcClientForTests(fake as unknown as PublicClient);
  try {
    const [robinhood, ondolisting] = ticker.listings;
    const rhBuy = enumerateRoutes(ticker, robinhood, 'buy');
    const ondoBuy = enumerateRoutes(ticker, ondolisting, 'buy');
    const ondoSell = enumerateRoutes(ticker, ondolisting, 'sell');
    expect(new Set([...rhBuy, ...ondoBuy, ...ondoSell].map(routeKey)).size).toBe(6);
    expect(await quotePlan(rhBuy[0], 10n)).toEqual({ amountOut: 20n, gasEstimate: 11n });
    expect(calls.pop()?.args[0]).toMatchObject({ tokenIn: ADDR.usdg, tokenOut: rh, amountIn: 10n, fee: 500 });
    expect(await quotePlan(ondoBuy[1], 10n)).toEqual({ amountOut: 30n, gasEstimate: 17n });
    expect(calls.pop()?.args[0]).toMatchObject({ exactCurrency: ADDR.usdg, exactAmount: 10n, path: [{ intermediateCurrency: rh, fee: 3000 }, { intermediateCurrency: ondo, fee: 100 }] });
    expect(await quotePlan(ondoSell[1], 10n)).toEqual({ amountOut: 30n, gasEstimate: 17n });
    expect(calls.pop()?.args[0]).toMatchObject({ exactCurrency: ondo, exactAmount: 10n, path: [{ intermediateCurrency: rh, fee: 100 }, { intermediateCurrency: ADDR.usdg, fee: 3000 }] });
    expect(await quotePlan(ondoBuy[0], 10n)).toEqual({ amountOut: 60n, gasEstimate: 28n });
    expect(calls.map((c) => c.args[0])).toMatchObject([{ tokenIn: ADDR.usdg, tokenOut: rh, amountIn: 10n, fee: 500 }, { exactCurrency: rh, exactAmount: 20n, path: [{ intermediateCurrency: ondo, fee: 100 }] }]);
    calls.length = 0;
    expect(await quotePlan(ondoSell[0], 10n)).toEqual({ amountOut: 60n, gasEstimate: 28n });
    expect(calls.map((c) => c.args[0])).toMatchObject([{ exactCurrency: ondo, exactAmount: 10n, path: [{ intermediateCurrency: rh, fee: 100 }] }, { tokenIn: rh, tokenOut: ADDR.usdg, amountIn: 30n, fee: 500 }]);
    calls.length = 0;
    zero = true;
    expect(await quotePlan(ondoBuy[0], 10n)).toEqual({ amountOut: 0n, gasEstimate: 11n });
    expect(calls).toHaveLength(1);
    const invalid: RoutePlan = { ...rhBuy[0], hops: [rhBuy[0].hops[0], rhBuy[0].hops[0]] };
    await expect(quotePlan(invalid, 10n)).rejects.toThrow('multi-hop v3 not supported');
  } finally {
    setRhcClientForTests(originalClient);
  }
});
