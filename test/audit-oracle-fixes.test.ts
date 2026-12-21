import { describe, expect, spyOn, test } from 'bun:test';
import { encodeAbiParameters, getAddress, keccak256, toHex, verifyMessage, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscClient, ethClient, rhcClient, setRhcClientForTests } from '../src/chain/clients';
import { ADDR, RHC_CHAIN_ID, USDG_DECIMALS } from '../src/config/constants';
import { setEnvForTests } from '../src/config/env';
import { getTicker, listingId, type OndoListing, type RobinhoodListing } from '../src/config/registry';
import { getCorporateActions, resetCorpActionsCache } from '../src/corpactions/corpactions';
import { readConversion } from '../src/issuers/conversions';
import { readFeed, readTokenMark } from '../src/marks/chainlink';
import { getAsset, getShareMark } from '../src/marks/robinhood';
import { Decimal, NormalizationError, raw, sharesPerToken, toTokenAmount } from '../src/normalize/units';
import { checkPriceImpact, getQuote, type RouteOption } from '../src/quote/engine';
import { planFromOption, requoteGuard } from '../src/build/builder';
import { enumerateRoutes, routeKey } from '../src/venues/plan';
import { verifyReceipt, type SignedReceipt } from '../src/client';
import { bodyHashOf } from '../src/receipts/signer';

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

const aaplTicker = getTicker('AAPL')!;
const aaplRh = aaplTicker.listings.find((l) => l.issuer === 'robinhood') as RobinhoodListing;
const tslaTicker = getTicker('TSLA')!;
const tslaOndo = tslaTicker.listings.find((l) => l.issuer === 'ondo') as OndoListing;

interface HarnessConfig {
  nowMs?: number;
  uiMultiplierWad?: bigint;
  shareMark?: { bid: string; ask: string; ageSeconds: number } | null;
  chainlink?: { roundId?: bigint; answer: bigint; decimals?: number; ageSeconds: number; answeredInRound?: bigint } | null;
  /** Pool USDG per 1 whole RH token (e.g. 200 -> 1 RH token trades for 200 USDG). */
  poolUsdPerToken?: number;
  /** Optional custom sell quote override (amountInRaw -> grossUsdgRaw). */
  sellOut?: (amountIn: bigint) => bigint;
  /** Optional custom buy quote override (amountInUsdgRaw -> tokenOutRaw). */
  buyOut?: (amountIn: bigint) => bigint;
}

let harnessClock = Math.floor(Date.now() / 1000) * 1000 + 10_000_000;

async function withAaplHarness<T>(cfg: HarnessConfig, fn: (state: { cfg: HarnessConfig; advanceNow: (ms: number) => void }) => Promise<T>): Promise<T> {
  const prevClient = rhcClient();
  const prevFetch = globalThis.fetch;
  const bsc = bscClient() as unknown as { readContract: (...args: unknown[]) => Promise<unknown> };
  const eth = ethClient() as unknown as { readContract: (...args: unknown[]) => Promise<unknown> };
  harnessClock += 120_000;
  let nowMs = cfg.nowMs ?? harnessClock;
  const clock = spyOn(Date, 'now').mockImplementation(() => nowMs);
  const bscSpy = spyOn(bsc, 'readContract').mockImplementation(async () => [cfg.uiMultiplierWad ?? 10n ** 18n, false]);
  const ethSpy = spyOn(eth, 'readContract').mockImplementation(async () => [cfg.uiMultiplierWad ?? 10n ** 18n, false]);

  const quoteUsdToToken = (amountIn: bigint): bigint => {
    if (cfg.buyOut) return cfg.buyOut(amountIn);
    const usdPerToken = cfg.poolUsdPerToken ?? 200;
    const usd = toTokenAmount(raw(amountIn), USDG_DECIMALS);
    const tokens = usd.div(usdPerToken).mul('1e18').toDecimalPlaces(0, Decimal.ROUND_DOWN);
    return BigInt(tokens.toFixed(0));
  };
  const quoteTokenToUsd = (amountIn: bigint): bigint => {
    if (cfg.sellOut) return cfg.sellOut(amountIn);
    const usdPerToken = cfg.poolUsdPerToken ?? 200;
    const tokens = toTokenAmount(raw(amountIn), 18);
    const usdg = tokens.mul(usdPerToken).mul('1e6').toDecimalPlaces(0, Decimal.ROUND_DOWN);
    return BigInt(usdg.toFixed(0));
  };

  const fakeClient = {
    async getGasPrice() { return 1_000_000_000n; },
    async readContract({ address, functionName }: { address: Address; functionName: string }) {
      const addr = address.toLowerCase();
      if (addr === aaplRh.chainlinkFeed.toLowerCase()) {
        if (!cfg.chainlink) throw new Error('feed unavailable');
        if (functionName === 'decimals') return cfg.chainlink.decimals ?? 8;
        if (functionName === 'latestRoundData') {
          const rid = cfg.chainlink.roundId ?? 10n;
          const ansRid = cfg.chainlink.answeredInRound ?? rid;
          const updatedAt = BigInt(Math.floor(nowMs / 1000) - cfg.chainlink.ageSeconds);
          return [rid, cfg.chainlink.answer, updatedAt, updatedAt, ansRid];
        }
      }
      if (functionName === 'uiMultiplier') return cfg.uiMultiplierWad ?? 10n ** 18n;
      if (functionName === 'newUIMultiplier' || functionName === 'effectiveAt') return 0n;
      if (functionName === 'paused') return false;
      // ETH/USD feed (gas pricing) -> return null/unavailable so we stay focused on equity pricing
      if (functionName === 'decimals') return 8;
      if (functionName === 'latestRoundData') throw new Error('eth feed unavailable');
      throw new Error(`unexpected readContract ${address} ${functionName}`);
    },
    async simulateContract({ functionName, args }: { functionName: string; args: readonly [any] }) {
      if (functionName === 'quoteExactInputSingle') {
        const p = args[0] as { tokenIn: Address; tokenOut: Address; amountIn: bigint };
        const out = p.tokenIn.toLowerCase() === ADDR.usdg.toLowerCase()
          ? quoteUsdToToken(p.amountIn)
          : quoteTokenToUsd(p.amountIn);
        return { result: [out, 0n, 0, 150_000n] };
      }
      if (functionName === 'quoteExactInput') {
        const p = args[0] as { exactCurrency: Address; path: readonly { intermediateCurrency: Address }[]; exactAmount: bigint };
        const last = p.path[p.path.length - 1].intermediateCurrency.toLowerCase();
        let out: bigint;
        if (p.exactCurrency.toLowerCase() === ADDR.usdg.toLowerCase()) {
          out = quoteUsdToToken(p.exactAmount);
        } else if (last === ADDR.usdg.toLowerCase()) {
          out = quoteTokenToUsd(p.exactAmount);
        } else {
          // StablePair RH <-> Ondo 1:1 token hop
          out = p.exactAmount;
        }
        return { result: [out, 150_000n] };
      }
      throw new Error(`unexpected simulateContract ${functionName}`);
    },
  };

  setRhcClientForTests(fakeClient as unknown as PublicClient);
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/prices/')) {
      if (!cfg.shareMark) return Response.json({ quotes: [] });
      return Response.json({
        quotes: [{
          bid: cfg.shareMark.bid,
          ask: cfg.shareMark.ask,
          generatedAt: new Date(nowMs - cfg.shareMark.ageSeconds * 1000).toISOString(),
          isTradingHalt: false,
        }],
      });
    }
    if (url.includes('/assets')) {
      const mult = new Decimal((cfg.uiMultiplierWad ?? 10n ** 18n).toString()).div('1e18').toString();
      return Response.json({
        assets: [{
          tokenSymbol: 'AAPL', tokenName: 'Apple', isin: 'US0378331005', status: 'ASSET_STATUS_ACTIVE',
          currentMultiplier: mult, pendingMultiplier: '', tokenDecimals: 18, tradingCapabilities: {},
          deployments: [{ contractAddress: aaplRh.address, chainId: RHC_CHAIN_ID }],
        }],
      });
    }
    if (!url.includes('robinhood.com') && init?.body) {
      const encoded = encodeAbiParameters([{ type: 'uint128' }, { type: 'bool' }], [cfg.uiMultiplierWad ?? 10n ** 18n, false]);
      const payload = JSON.parse(String(init.body));
      const reply = (req: { id?: number }) => ({ jsonrpc: '2.0', id: req.id ?? 1, result: encoded });
      return Response.json(Array.isArray(payload) ? payload.map(reply) : reply(payload));
    }
    throw new Error(`unexpected fetch ${url}`);
  }, { preconnect: prevFetch.preconnect }) as typeof fetch;

  try {
    return await fn({ cfg, advanceNow: (ms) => { nowMs += ms; harnessClock = Math.max(harnessClock, nowMs); } });
  } finally {
    globalThis.fetch = prevFetch;
    setRhcClientForTests(prevClient);
    bscSpy.mockRestore();
    ethSpy.mockRestore();
    clock.mockRestore();
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
  }
}

describe('F-01: fail-closed pricing & Chainlink backup reference', () => {
  test('refuses 100 AAPL -> $5.05 drained-pool sell in trade mode when no fresh reference exists', async () => {
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    await withAaplHarness({
      shareMark: { bid: '200', ask: '200', ageSeconds: 1800 }, // > 15m stale
      chainlink: null,
      sellOut: (amountIn) => (amountIn * 5_050_000n) / (100n * 10n ** 18n), // 100 AAPL -> $5.05
    }, async ({ cfg, advanceNow }) => {
      await expect(getQuote({ ticker: 'AAPL', side: 'sell', amount: '100' }))
        .rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE', status: 503 });
      await expect(getQuote({ ticker: 'AAPL', side: 'buy', amount: '100' }))
        .rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE', status: 503 });

      // Stale Chainlink (> 3600s) also fails closed
      cfg.shareMark = null;
      cfg.chainlink = { answer: 200_00000000n, decimals: 8, ageSeconds: 3601 };
      advanceNow(10_000);
      await expect(getQuote({ ticker: 'AAPL', side: 'sell', amount: '100' }))
        .rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE', status: 503 });
    });
  });

  test('enforces sell MAX_TRADE_USD and POOL_SANITY_BPS via fresh Chainlink backup on 100 AAPL -> $5.05 drained pool', async () => {
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    await withAaplHarness({
      shareMark: { bid: '100', ask: '100', ageSeconds: 3600 }, // stale
      chainlink: { answer: 200_00000000n, decimals: 8, ageSeconds: 300 }, // fresh $200/token
      sellOut: (amountIn) => (amountIn * 5_050_000n) / (100n * 10n ** 18n), // $0.0505/share drained pool
    }, async () => {
      // 100 AAPL * $200 = $20,000 > $5,000 MAX_TRADE_USD
      await expect(getQuote({ ticker: 'AAPL', side: 'sell', amount: '100' }))
        .rejects.toMatchObject({ code: 'AMOUNT_TOO_LARGE' });

      // 1 AAPL ($200 <= $5,000) still blocked by POOL_SANITY_BPS against $200 backup
      const smallSell = await getQuote({ ticker: 'AAPL', side: 'sell', amount: '1' });
      expect(smallSell.routes).toHaveLength(0);
      expect(smallSell.refusals.length).toBeGreaterThan(0);
      expect(smallSell.refusals.every((r) => r.code === 'PRICE_SANITY_FAILED')).toBe(true);
    });
  });

  test('divides Chainlink per-token backup mark by Robinhood sharesPerToken and accepts 3600s boundary', async () => {
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    // 2 shares per RH token -> $400/token == $200/share
    await withAaplHarness({
      uiMultiplierWad: 2n * 10n ** 18n,
      shareMark: null,
      chainlink: { answer: 400_00000000n, decimals: 8, ageSeconds: 3600 }, // exact 3600s boundary
      poolUsdPerToken: 400, // $400/token == $200/share -> 0 bps vs normalized backup
    }, async ({ cfg, advanceNow }) => {
      const buy = await getQuote({ ticker: 'AAPL', side: 'buy', amount: '100' });
      expect(buy.routes.length).toBeGreaterThan(0);
      expect(Math.abs(buy.routes[0].premiumBps!)).toBeLessThan(10);
      expect(buy.routes[0].flags).toContain('REFERENCE_UNAVAILABLE');

      const sell = await getQuote({ ticker: 'AAPL', side: 'sell', amount: '1' });
      expect(sell.routes.length).toBeGreaterThan(0);
      expect(Math.abs(sell.routes[0].premiumBps!)).toBeLessThan(10);

      // If pool trades at $800/token ($400/share, i.e. +100% vs $200/share), POOL_SANITY_BPS rejects it
      cfg.poolUsdPerToken = 800;
      advanceNow(10_000);
      const mispriced = await getQuote({ ticker: 'AAPL', side: 'buy', amount: '100' });
      expect(mispriced.routes).toHaveLength(0);
      expect(mispriced.refusals.every((r) => r.code === 'PRICE_SANITY_FAILED')).toBe(true);
    });
  });

  test('checkPriceImpact never falls back to execPx for sell probeIn in trade mode', async () => {
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    const sellPlan = enumerateRoutes(aaplTicker, aaplRh, 'sell')[0];
    await expect(
      checkPriceImpact(sellPlan, 100n * 10n ** 18n, 5_050_000n, aaplRh, sharesPerToken('1'), null, new Decimal('0.0505')),
    ).rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE', status: 503 });
  });

  test('DATA_ONLY=true comparison mode still displays pool routes when reference is missing or stale', async () => {
    setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
    await withAaplHarness({
      shareMark: null,
      chainlink: null,
      poolUsdPerToken: 200,
    }, async ({ cfg }) => {
      for (const side of ['buy', 'sell'] as const) {
        const quote = await getQuote({ ticker: 'AAPL', side, amount: side === 'buy' ? '100' : '1' });
        expect(quote.routes.length).toBeGreaterThan(0);
        for (const r of quote.routes) {
          expect(r.premiumBps).toBeNull();
          expect(r.flags).toContain('REFERENCE_UNAVAILABLE');
        }
      }
      cfg.shareMark = { bid: '100', ask: '100', ageSeconds: 3600 };
      const staleQuote = await getQuote({ ticker: 'AAPL', side: 'buy', amount: '100' });
      expect(staleQuote.routes.length).toBeGreaterThan(0);
      expect(staleQuote.routes[0].premiumBps).toBeNull();
      expect(staleQuote.routes[0].flags).toContain('REFERENCE_STALE');
    });
  });
});

describe('F-02: Ondo Ethereum pause propagation', () => {
  test('propagates Ethereum paused=true while keeping BSC fallback when Ethereum RPC errors', async () => {
    const listing = {
      ...tslaOndo,
      address: getAddress('0x000000000000000000000000000000000000e001'),
      verified: true,
      ondoOracleAsset: getAddress('0x000000000000000000000000000000000000e002'),
    };
    type OracleClient = { readContract: (args: unknown) => Promise<readonly [bigint, boolean]> };
    const bsc = bscClient() as unknown as OracleClient;
    const eth = ethClient() as unknown as OracleClient;
    let ethResult: readonly [bigint, boolean] | null = [1_100_000_000_000_000_000n, true];
    const bscSpy = spyOn(bsc, 'readContract').mockImplementation(async () => [1_100_000_000_000_000_000n, false]);
    const ethSpy = spyOn(eth, 'readContract').mockImplementation(async () => {
      if (!ethResult) throw new Error('eth rpc unavailable');
      return ethResult;
    });
    try {
      const ethPaused = await readConversion(listing, true);
      expect(ethPaused.paused).toBe(true);
      expect(ethPaused.sharesPerToken.toString()).toBe('1.1');
      expect(ethPaused.source).toBe('bsc:SyntheticSharesOracle.getSValue() (matches Ethereum)');

      ethResult = [1_100_000_000_000_000_000n, false];
      const bothActive = await readConversion(listing, true);
      expect(bothActive.paused).toBe(false);

      ethResult = null;
      const bscFallback = await readConversion(listing, true);
      expect(bscFallback.paused).toBe(false);
      expect(bscFallback.source).toBe('bsc:SyntheticSharesOracle.getSValue()');
    } finally {
      bscSpy.mockRestore();
      ethSpy.mockRestore();
    }
  });
});

describe('F-07: Chainlink round completeness, redirect rejection, and widened split band', () => {
  test('Chainlink rejects roundId === 0n and answeredInRound < roundId', async () => {
    const prevClient = rhcClient();
    const nowSec = Math.floor(Date.now() / 1000) - 30;
    let round: readonly [bigint, bigint, bigint, bigint, bigint] = [0n, 200_00000000n, BigInt(nowSec), BigInt(nowSec), 0n];
    setRhcClientForTests({
      async readContract({ functionName }: { functionName: string }) {
        if (functionName === 'decimals') return 8;
        if (functionName === 'latestRoundData') return round;
        throw new Error(`unexpected ${functionName}`);
      },
    } as unknown as PublicClient);
    try {
      expect(await readFeed(aaplRh.chainlinkFeed)).toBeNull();
      expect(await readTokenMark(aaplRh.chainlinkFeed)).toBeNull();

      round = [12n, 200_00000000n, BigInt(nowSec), BigInt(nowSec), 11n];
      expect(await readFeed(aaplRh.chainlinkFeed)).toBeNull();
      expect(await readTokenMark(aaplRh.chainlinkFeed)).toBeNull();

      round = [12n, 200_00000000n, BigInt(nowSec), BigInt(nowSec), 12n];
      const valid = await readTokenMark(aaplRh.chainlinkFeed);
      expect(valid).not.toBeNull();
      expect(valid!.price.toString()).toBe('200');
    } finally {
      setRhcClientForTests(prevClient);
    }
  });

  test('Robinhood marks and corporate-actions fetches disable redirects', async () => {
    const prevFetch = globalThis.fetch;
    const seenRedirects: (RequestRedirect | undefined)[] = [];
    resetCorpActionsCache();
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenRedirects.push(init?.redirect);
      const url = String(input);
      if (url.includes('/prices/')) {
        return Response.json({ quotes: [{ bid: '200', ask: '201', generatedAt: new Date(Date.now() - 5000).toISOString(), isTradingHalt: false }] });
      }
      if (url.includes('/corporate-actions')) return Response.json({ corpActions: [] });
      return Response.json({ assets: [] });
    }, { preconnect: prevFetch.preconnect }) as typeof fetch;
    try {
      await getShareMark('AAPL');
      await getAsset(aaplRh.address, true);
      await getCorporateActions({ ticker: 'AAPL' });
      expect(seenRedirects.length).toBe(4);
      expect(seenRedirects.every((r) => r === 'error')).toBe(true);
    } finally {
      globalThis.fetch = prevFetch;
      resetCorpActionsCache();
    }
  });

  test('sharesPerToken accepts 5:1–20:1 stock splits and rejects <= 0.01 or >= 100', () => {
    for (const ok of ['0.0100001', '0.05', '1', '5', '10', '20', '99.999999']) {
      expect(sharesPerToken(ok).toString()).toBe(ok);
    }
    for (const bad of ['0.01', '0.009', '0', '-1', '100', '100.1', '200']) {
      expect(() => sharesPerToken(bad)).toThrow(NormalizationError);
    }
  });
});

describe('F-08: requoteGuard enforces POOL_SANITY_BPS and fresh reference on both buy and sell', () => {
  function makeOption(side: 'buy' | 'sell'): { option: RouteOption; plan: ReturnType<typeof planFromOption> } {
    const plan = enumerateRoutes(aaplTicker, aaplRh, side).find((p) => p.hops[0].kind === 'v3')!;
    const buy = side === 'buy';
    const option: RouteOption = {
      routeId: 'r_test',
      listingId: listingId(aaplRh),
      issuer: 'robinhood',
      symbol: 'AAPL',
      token: aaplRh.address,
      decimals: 18,
      routeLabel: plan.label,
      routeKey: routeKey(plan),
      tokenIn: buy ? ADDR.usdg : aaplRh.address,
      tokenOut: buy ? aaplRh.address : ADDR.usdg,
      totalInRaw: buy ? '100000000' : (10n ** 18n).toString(),
      swapInRaw: buy ? '99900000' : (10n ** 18n).toString(),
      expectedOutRaw: buy ? '499500000000000000' : '200000000',
      minOutRaw: buy ? '497000000000000000' : '198000000',
      kerbFee: { bps: 10, raw: buy ? '100000' : '200000', usd: buy ? '0.100000' : '0.200000', token: ADDR.usdg, recipient: null },
      sharesPerToken: '1',
      expectedShares: buy ? '0.4995' : '1',
      minShares: buy ? '0.497' : '1',
      expectedNetUsd: buy ? null : '199.800000',
      minNetUsd: buy ? null : '198.000000',
      execPricePerShare: '200',
      allInPricePerShare: null,
      gas: { units: '290000', eth: '0.00029', usd: null },
      premiumBps: 0,
      impactBps: 0,
      score: null,
      flags: [],
      conversion: { source: 'test', readAt: new Date().toISOString(), normalizationVersion: 'kerb-norm-1', pending: null },
    };
    return { option, plan: planFromOption(option, side) };
  }

  test('refuses buy and sell when underlying moves > POOL_SANITY_BPS during build TTL (even while pool still meets minOut)', async () => {
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true', POOL_SANITY_BPS: '300' });
    await withAaplHarness({
      shareMark: { bid: '200', ask: '200', ageSeconds: 10 },
      chainlink: null,
      poolUsdPerToken: 200,
    }, async ({ cfg }) => {
      const buy = makeOption('buy');
      const sell = makeOption('sell');

      // Sane at $200 ref -> both pass
      await expect(requoteGuard(buy.plan, BigInt(buy.option.swapInRaw), BigInt(buy.option.minOutRaw), 'buy', 10, buy.option)).resolves.toBeDefined();
      await expect(requoteGuard(sell.plan, BigInt(sell.option.swapInRaw), BigInt(sell.option.minOutRaw), 'sell', 10, sell.option)).resolves.toBeDefined();

      // Underlying drops to $190 (+526 bps on $200 buy) -> buy refused with PRICE_SANITY_FAILED
      cfg.shareMark = { bid: '190', ask: '190', ageSeconds: 10 };
      await expect(requoteGuard(buy.plan, BigInt(buy.option.swapInRaw), BigInt(buy.option.minOutRaw), 'buy', 10, buy.option))
        .rejects.toMatchObject({ code: 'PRICE_SANITY_FAILED', status: 409 });

      // Underlying rallies to $210 (-476 bps on $200 sell) -> sell refused with PRICE_SANITY_FAILED
      cfg.shareMark = { bid: '210', ask: '210', ageSeconds: 10 };
      await expect(requoteGuard(sell.plan, BigInt(sell.option.swapInRaw), BigInt(sell.option.minOutRaw), 'sell', 10, sell.option))
        .rejects.toMatchObject({ code: 'PRICE_SANITY_FAILED', status: 409 });

      // Stale Robinhood share mark falls back to fresh Chainlink backup and still enforces POOL_SANITY_BPS
      cfg.shareMark = { bid: '200', ask: '200', ageSeconds: 3600 }; // stale
      cfg.chainlink = { answer: 200_00000000n, decimals: 8, ageSeconds: 60 }; // fresh $200
      await expect(requoteGuard(buy.plan, BigInt(buy.option.swapInRaw), BigInt(buy.option.minOutRaw), 'buy', 10, buy.option)).resolves.toBeDefined();
      await expect(requoteGuard(sell.plan, BigInt(sell.option.swapInRaw), BigInt(sell.option.minOutRaw), 'sell', 10, sell.option)).resolves.toBeDefined();

      cfg.chainlink = { answer: 190_00000000n, decimals: 8, ageSeconds: 60 }; // >300 bps drift
      await expect(requoteGuard(buy.plan, BigInt(buy.option.swapInRaw), BigInt(buy.option.minOutRaw), 'buy', 10, buy.option))
        .rejects.toMatchObject({ code: 'PRICE_SANITY_FAILED', status: 409 });
      await expect(requoteGuard(sell.plan, BigInt(sell.option.swapInRaw), BigInt(sell.option.minOutRaw), 'sell', 10, sell.option))
        .rejects.toMatchObject({ code: 'PRICE_SANITY_FAILED', status: 409 });

      // Both Robinhood and Chainlink unavailable -> fails closed on BOTH buy and sell
      cfg.shareMark = null;
      cfg.chainlink = null;
      await expect(requoteGuard(buy.plan, BigInt(buy.option.swapInRaw), BigInt(buy.option.minOutRaw), 'buy', 10, buy.option))
        .rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE', status: 503 });
      await expect(requoteGuard(sell.plan, BigInt(sell.option.swapInRaw), BigInt(sell.option.minOutRaw), 'sell', 10, sell.option))
        .rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE', status: 503 });
    });
  });

  test('normalizes Chainlink backup by sharesPerToken inside requoteGuard for buy and sell', async () => {
    setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true', POOL_SANITY_BPS: '300' });
    // 2 shares/token -> $400/token == $200/share
    await withAaplHarness({
      uiMultiplierWad: 2n * 10n ** 18n,
      shareMark: null,
      chainlink: { answer: 400_00000000n, decimals: 8, ageSeconds: 60 },
      poolUsdPerToken: 400,
    }, async ({ cfg }) => {
      const buyQuote = await getQuote({ ticker: 'AAPL', side: 'buy', amount: '100' });
      const sellQuote = await getQuote({ ticker: 'AAPL', side: 'sell', amount: '1' });
      const buyOpt = buyQuote.routes.find((r) => r.issuer === 'robinhood')!;
      const sellOpt = sellQuote.routes.find((r) => r.issuer === 'robinhood')!;
      const buyPlan = planFromOption(buyOpt, 'buy');
      const sellPlan = planFromOption(sellOpt, 'sell');

      await expect(requoteGuard(buyPlan, BigInt(buyOpt.swapInRaw), BigInt(buyOpt.minOutRaw), 'buy', buyOpt.kerbFee.bps, buyOpt)).resolves.toBeDefined();
      await expect(requoteGuard(sellPlan, BigInt(sellOpt.swapInRaw), BigInt(sellOpt.minOutRaw), 'sell', sellOpt.kerbFee.bps, sellOpt)).resolves.toBeDefined();

      // Token feed drops to $370/token ($185/share) -> +8.1% premium on buy -> refused
      cfg.chainlink = { answer: 370_00000000n, decimals: 8, ageSeconds: 60 };
      await expect(requoteGuard(buyPlan, BigInt(buyOpt.swapInRaw), BigInt(buyOpt.minOutRaw), 'buy', buyOpt.kerbFee.bps, buyOpt))
        .rejects.toMatchObject({ code: 'PRICE_SANITY_FAILED', status: 409 });

      // Token feed rallies to $430/token ($215/share) -> -7.0% discount on sell -> refused
      cfg.chainlink = { answer: 430_00000000n, decimals: 8, ageSeconds: 60 };
      await expect(requoteGuard(sellPlan, BigInt(sellOpt.swapInRaw), BigInt(sellOpt.minOutRaw), 'sell', sellOpt.kerbFee.bps, sellOpt))
        .rejects.toMatchObject({ code: 'PRICE_SANITY_FAILED', status: 409 });
    });
  });
});

describe('I-01: verifyReceipt hardening', () => {
  const account = privateKeyToAccount(`0x${'02'.repeat(32)}`);
  const wallet = '0x1000000000000000000000000000000000000001' as Address;
  const token = '0x3000000000000000000000000000000000000003' as Address;
  const txHash = `0x${'ab'.repeat(32)}` as Hex;

  function sampleBody(signer: Address, extra?: Record<string, unknown>): SignedReceipt['body'] {
    return {
      v: 1, receiptId: 'rc_audit_1', status: 'settled', chainId: 4663, txHash, blockNumber: '123',
      quoteId: 'q_1', buildId: 'b_1', routeId: 'r_1', submissionId: 's_1', wallet, side: 'buy',
      ticker: 'AAPL', issuer: 'robinhood', listing: { id: 'listing', symbol: 'AAPL', address: token }, route: 'route',
      payloadHash: txHash, tokenIn: wallet, tokenOut: token, quoted: { totalIn: '100', expectedOut: '99', minOut: '90' },
      actual: { amountIn: '100', amountOut: '99', issues: [] }, underlyingShares: '0.99', usdg: '0.000100', sharesPerToken: '1',
      normalizationVersion: 'v1', fee: { bps: 10, amount: '1', token: wallet, recipient: null },
      gas: { used: '100', effectiveGasPrice: '200', ethPaid: '0.00000000000002' }, eligibilitySnapshot: 'snapshot',
      issuedAt: '2026-12-01T00:00:00.000Z', signer, ...extra,
    };
  }

  test('rejects ZERO_ADDRESS as trustedSigner', async () => {
    const body = sampleBody(ZERO_ADDRESS);
    const bodyHash = bodyHashOf(body);
    const sig = await account.signMessage({ message: { raw: bodyHash } });
    const receipt: SignedReceipt = { id: body.receiptId, body, bodyHash, signer: ZERO_ADDRESS, signature: sig };
    expect(await verifyReceipt(receipt, ZERO_ADDRESS)).toBe(false);
  });

  test('rejects high-s malleable signatures and non-65-byte signatures while accepting canonical low-s', async () => {
    const body = sampleBody(account.address);
    const bodyHash = bodyHashOf(body);
    const validSig = await account.signMessage({ message: { raw: bodyHash } });
    const receipt: SignedReceipt = { id: body.receiptId, body, bodyHash, signer: account.address, signature: validSig };
    expect(await verifyReceipt(receipt, account.address)).toBe(true);

    // Construct malleable high-s twin signature (r, N - s, v flipped 27 <-> 28)
    const rHex = validSig.slice(2, 66);
    const sVal = BigInt(`0x${validSig.slice(66, 130)}`);
    const vVal = parseInt(validSig.slice(130, 132), 16);
    const highS = (SECP256K1_N - sVal).toString(16).padStart(64, '0');
    const flippedV = (vVal === 27 ? 28 : 27).toString(16).padStart(2, '0');
    const malleableSig = `0x${rHex}${highS}${flippedV}` as Hex;

    // Sanity: raw viem verifyMessage accepts the malleable twin, while verifyReceipt rejects it
    expect(await verifyMessage({ address: account.address, message: { raw: bodyHash }, signature: malleableSig })).toBe(true);
    expect(await verifyReceipt({ ...receipt, signature: malleableSig }, account.address)).toBe(false);

    // Zero s
    const zeroSSig = `0x${rHex}${'0'.repeat(64)}${validSig.slice(130, 132)}` as Hex;
    expect(await verifyReceipt({ ...receipt, signature: zeroSSig }, account.address)).toBe(false);

    // Non-65-byte signatures (64-byte compact, 66-byte, empty)
    expect(await verifyReceipt({ ...receipt, signature: validSig.slice(0, 130) as Hex }, account.address)).toBe(false);
    expect(await verifyReceipt({ ...receipt, signature: `${validSig}00` as Hex }, account.address)).toBe(false);
    expect(await verifyReceipt({ ...receipt, signature: '0x' }, account.address)).toBe(false);
  });

  test('canonicalJson encodes undefined array elements as null consistently with JSON.stringify', async () => {
    const bodyNull = sampleBody(account.address, { extension: { items: [1, null, 'ok'] } });
    const bodyHash = keccak256(toHex(JSON.stringify({
      actual: bodyNull.actual, blockNumber: bodyNull.blockNumber, buildId: bodyNull.buildId, chainId: bodyNull.chainId,
      eligibilitySnapshot: bodyNull.eligibilitySnapshot, extension: { items: [1, null, 'ok'] },
      fee: { amount: '1', bps: 10, recipient: null, token: wallet },
      gas: { effectiveGasPrice: '200', ethPaid: '0.00000000000002', used: '100' },
      issuedAt: bodyNull.issuedAt, issuer: bodyNull.issuer,
      listing: { address: token, id: 'listing', symbol: 'AAPL' },
      normalizationVersion: bodyNull.normalizationVersion, payloadHash: txHash,
      quoteId: bodyNull.quoteId, quoted: { expectedOut: '99', minOut: '90', totalIn: '100' },
      receiptId: bodyNull.receiptId, route: bodyNull.route, routeId: bodyNull.routeId,
      sharesPerToken: bodyNull.sharesPerToken, side: bodyNull.side, signer: account.address,
      status: bodyNull.status, submissionId: bodyNull.submissionId, ticker: bodyNull.ticker,
      tokenIn: wallet, tokenOut: token, txHash, underlyingShares: bodyNull.underlyingShares, usdg: bodyNull.usdg, v: 1, wallet,
    })));
    const sig = await account.signMessage({ message: { raw: bodyHash } });
    const bodyWithUndefined = sampleBody(account.address, { extension: { items: [1, undefined, 'ok'] } });
    const receipt: SignedReceipt = { id: bodyWithUndefined.receiptId, body: bodyWithUndefined, bodyHash, signer: account.address, signature: sig };
    expect(await verifyReceipt(receipt, account.address)).toBe(true);
  });
});
