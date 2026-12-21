import { expect, spyOn, test } from 'bun:test';
import { encodeFunctionResult, multicall3Abi } from 'viem';
import { erc20Abi } from '../src/chain/abis';
import { setEnvForTests } from '../src/config/env';
import { marketReader } from '../src/markets/compare';

function mockMarket() {
  const previous = globalThis.fetch;
  const log = spyOn(console, 'warn').mockImplementation(() => {});
  const stats = { rpc: 0, venue: 0, unexpected: 0 };
  const config = { rpcStatus: 200, symbol: 'USDY', venueStatus: 200, wrongSize: false };
  const read = marketReader();
  setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
  globalThis.fetch = Object.assign(async (url: unknown, init?: RequestInit) => {
    const endpoint = new URL(String(url));
    if (endpoint.hostname === 'aggregator-api.kyberswap.com' &&
        endpoint.pathname === '/ethereum/api/v1/routes' && (init?.method ?? 'GET') === 'GET') {
      stats.venue++;
      if (config.venueStatus !== 200)
        return Response.json({ message: 'private venue detail' }, { status: config.venueStatus, headers: { 'retry-after': '120' } });
      const q = endpoint.searchParams;
      return Response.json({ code: 0, data: { routeSummary: {
        tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'),
        amountIn: config.wrongSize ? '1' : q.get('amountIn'), amountOut: '100000000000000000000',
        route: [[{}]], gasUsd: '0.01',
      } } });
    }
    if (init?.method === 'POST' && init.body) {
      const { id, method } = JSON.parse(String(init.body));
      if (method === 'eth_call') {
        stats.rpc++;
        if (config.rpcStatus !== 200)
          return Response.json({ jsonrpc: '2.0', id, error: { code: 15, message: 'busy' } },
            { status: config.rpcStatus, headers: { 'retry-after': '120' } });
        const result = encodeFunctionResult({
          abi: multicall3Abi, functionName: 'aggregate3', result: [
            { success: true, returnData: encodeFunctionResult({ abi: erc20Abi, functionName: 'symbol', result: config.symbol }) },
            { success: true, returnData: encodeFunctionResult({ abi: erc20Abi, functionName: 'decimals', result: 18 }) },
          ],
        });
        return Response.json({ jsonrpc: '2.0', id, result });
      }
    }
    stats.unexpected++;
    throw Error('Unexpected mock request');
  }, { preconnect: previous.preconnect });
  return {
    stats, config, warnings: log.mock.calls,
    async quote(amount: string, ticker = 'USDY') {
      const market = await read({ ticker, side: 'buy', amount });
      expect(market?.ticker).toBe(ticker);
      expect(market?.amount).toBe(amount);
      expect(market?.offers[0].comparisonOnly).toBeTrue();
      return market!.offers[0].result;
    },
    restore() {
      log.mockRestore();
      globalThis.fetch = previous;
      setEnvForTests({});
      expect(stats.unexpected).toBe(0);
    },
  };
}

test('equivalent amounts reuse one validated comparison and a later throttle invalidates it across markets', async () => {
  const m = mockMarket();
  try {
    const first = await m.quote('100');
    expect(first?.price).toBe('1');
    for (let i = 0; i < 9; i++) expect(await m.quote(i % 2 ? '100.00' : '100')).toEqual(first);
    expect(m.stats).toMatchObject({ rpc: 1, venue: 1 });
    m.config.venueStatus = 429;
    for (let i = 101; i <= 110; i++) expect(await m.quote(String(i))).toBeNull();
    m.config.venueStatus = 200;
    expect(await m.quote('100')).toBeNull();
    expect(await m.quote('100', 'syrupUSDC')).toBeNull();
    expect(m.stats).toMatchObject({ rpc: 1, venue: 2 });
    expect(m.warnings).toEqual([['[markets] Ethereum comparison unavailable', 'venue', 'rate-limited']]);
  } finally { m.restore(); }
});

test('the first dRPC rate limit suppresses both queued work and transport retries', async () => {
  const m = mockMarket();
  try {
    m.config.rpcStatus = 429;
    expect(await Promise.all([m.quote('1'), m.quote('2'), m.quote('3')])).toEqual([null,null,null]);
    expect(m.stats).toMatchObject({ rpc: 1, venue: 0 });
    expect(m.warnings).toEqual([['[markets] Ethereum comparison unavailable', 'metadata', 'rate-limited']]);
  } finally { m.restore(); }
});

test('mismatched metadata and mismatched venue size cannot enter the price cache', async () => {
  const m = mockMarket();
  try {
    m.config.symbol = 'different';
    expect(await m.quote('100')).toBeNull();
    m.config.symbol = 'USDY';
    m.config.wrongSize = true;
    expect(await m.quote('100')).toBeNull();
    m.config.wrongSize = false;
    expect((await m.quote('100'))?.price).toBe('1');
    expect(m.stats).toMatchObject({ rpc: 2, venue: 2 });
    expect(m.warnings).toEqual([
      ['[markets] Ethereum comparison unavailable', 'metadata', 'invalid'],
      ['[markets] Ethereum comparison unavailable', 'venue', 'invalid'],
    ]);
  } finally { m.restore(); }
});

test('a venue outage leaves only fixed, rate-limited diagnostic categories', async () => {
  const m = mockMarket();
  try {
    m.config.venueStatus = 502;
    await m.quote('123.123');
    await m.quote('12.345');
    m.config.venueStatus = 503;
    await m.quote('9');
    expect(await m.quote('17')).toBeNull();
    expect(m.stats).toMatchObject({ rpc: 1, venue: 3 });
    expect(m.warnings).toEqual([['[markets] Ethereum comparison unavailable', 'venue', 'service']]);
  } finally { m.restore(); }
});
