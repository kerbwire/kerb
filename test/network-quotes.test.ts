import { expect, test } from 'bun:test';
import { decodeFunctionData, encodeFunctionResult, multicall3Abi, type Hex } from 'viem';
import { erc20Abi, ondoSharesOracleAbi } from '../src/chain/abis';
import { setEnvForTests } from '../src/config/env';
import { listings, marketReader, mintFactor } from '../src/markets/compare';
import { marketsSchema, offerKey } from '../src/markets/model';
import pins from '../src/markets/pins.json';

test('each issuer pin is distinct per network and linked to the underlying, including the COIN exception', () => {
  expect(listings('MSFT')).toEqual([]);
  setEnvForTests({ ENABLED_TICKERS: Object.keys(pins).join(',') });
  try {
    const stocks = Object.keys(pins).flatMap(listings);
    expect(stocks).toHaveLength(15 * 3 + 14 * 3);
    expect(new Set(stocks.map(offerKey)).size).toBe(stocks.length);
    expect(stocks.every(o => o.comparisonOnly && o.network !== 'Base')).toBeTrue();
    expect(listings('COIN').every(o => o.issuer === 'xStocks')).toBeTrue();
    expect(listings('syrupUSDC').map(o => o.network)).toEqual(['Ethereum','Base']);
    expect(listings('not-a-stock')).toEqual([]);
  } finally { setEnvForTests({}); }
});

function mint(mint: string, symbol: string, decimals: number) {
  const extensions = [
    { extension: 'tokenMetadata', state: { mint, symbol } },
    { extension: 'pausableConfig', state: { paused: false } },
    { extension: 'scaledUiAmountConfig', state: {
      multiplier: '1', newMultiplier: '1.25', newMultiplierEffectiveTimestamp: 10,
    } },
  ];
  return { result: { value: { owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
    data: { parsed: { type: 'mint', info: { isInitialized: true, decimals, extensions } } } } } };
}

test('the Ondo Solana listing rejects an xStocks precision or substituted symbol', () => {
  const { ondoMint: address } = pins.AAPL;
  const read = (symbol: string, decimals: number) =>
    mintFactor(mint(address, symbol, decimals), address, 'AAPLon', 100_000, 9);
  expect(read('AAPLon',9).toString()).toBe('1.25');
  expect(() => read('AAPLx',9)).toThrow();
  expect(() => read('AAPLon',8)).toThrow();
});

function mock() {
  const original = globalThis.fetch;
  const metadata: string[] = [], paths: string[] = [], unexpected: string[] = [];
  const read = marketReader();
  const control = { throttle: false, wrongBase: false };
  const stocks = listings('AAPL');
  const tokens = [...stocks, ...listings('syrupUSDC')];
  setEnvForTests({ DATA_ONLY:'true', ROUTING_ENABLED:'false',
    BSC_RPC_URL:'https://bsc.example', ETH_RPC_URL:'https://eth.example' });
  globalThis.fetch = Object.assign(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (init?.method === 'POST') {
      const { id, method, params } = JSON.parse(String(init.body));
      if (method === 'getAccountInfo') {
        const listing = stocks.find(o => o.network === 'Solana' && o.address === params[0])!;
        return Response.json(mint(listing.address, listing.symbol, listing.decimals));
      }
      if (method === 'eth_call') {
        const call = decodeFunctionData({ abi: multicall3Abi, data: params[0].data as Hex });
        if (call.functionName !== 'aggregate3') throw Error('Unexpected call');
        const network = url.hostname === 'bsc.example' ? 'BNB Chain' : 'Ethereum';
        const [requests] = call.args;
        const results = requests.map(({ target, callData }) => {
          const listing = tokens.find(o => o.network === network && o.address === target.toLowerCase());
          if (!listing) {
            return { success: true, returnData: encodeFunctionResult({ abi: ondoSharesOracleAbi,
              functionName: 'getSValue', result: [1250000000000000000n,false] }) };
          }
          const name = decodeFunctionData({ abi: erc20Abi, data: callData }).functionName;
          if (name === 'symbol') metadata.push(offerKey(listing));
          return { success: true, returnData: name === 'symbol'
            ? encodeFunctionResult({ abi: erc20Abi, functionName: 'symbol', result: listing.symbol })
            : encodeFunctionResult({ abi: erc20Abi, functionName: 'decimals', result: listing.decimals }) };
        });
        return Response.json({ jsonrpc:'2.0', id, result: encodeFunctionResult({
          abi: multicall3Abi, functionName: 'aggregate3', result: results }) });
      }
    }
    const q = url.searchParams;
    if (url.hostname === 'api.jup.ag' && url.pathname === '/swap/v2/order') {
      const inputMint = q.get('inputMint'), outputMint = q.get('outputMint');
      const listing = stocks.find(o => o.address === inputMint || o.address === outputMint)!;
      const buy = listing.address === outputMint;
      return Response.json({ inputMint, outputMint, swapMode: 'ExactIn', routePlan: [{}], inAmount: q.get('amount'),
        outAmount: buy ? String(8n * 10n ** BigInt(listing.decimals-1)) : '100000000',
        transaction: 'discard-me' });
    }
    if (url.hostname === 'aggregator-api.kyberswap.com' && (!init?.method || init.method === 'GET')) {
      const path = url.pathname;
      const tokenIn = q.get('tokenIn'), tokenOut = q.get('tokenOut'), amountIn = q.get('amountIn');
      const network = path === '/bsc/api/v1/routes' ? 'BNB Chain' : path === '/base/api/v1/routes' ? 'Base' : 'Ethereum';
      const listing = tokens.find(o => o.network === network && (o.address === tokenIn || o.address === tokenOut))!;
      const buy = listing.address === tokenOut;
      paths.push([path, listing.symbol, amountIn, buy ? tokenIn : tokenOut].join(':'));
      if (control.throttle) return Response.json({}, { status:429 });
      const output = buy ? (listing.symbol === 'syrupUSDC' ? '82000000' :
        listing.issuer === 'xStocks' ? '1000000000000000000' : '800000000000000000')
        : network === 'BNB Chain' ? '100000000000000000000' : '100000000';
      return Response.json({ code: 0, data: { routeSummary: { tokenIn, tokenOut, amountIn:
        network === 'Base' && control.wrongBase ? '1' : amountIn, amountOut: output, gasUsd: '0.02', route: [[{}]] },
        transaction: 'discard-me' } });
    }
    unexpected.push(url.pathname);
    throw Error('Unexpected mock request');
  }, { preconnect: original.preconnect });
  return { read, paths, control, metadata, restore() {
    globalThis.fetch = original;
    setEnvForTests({});
    expect(unexpected).toEqual([]);
  } };
}

test('both sides use each stablecoin precision and each share multiplier exactly once', async () => {
  const m = mock();
  try {
    const buy = marketsSchema.parse(await m.read({ticker:'AAPL',side:'buy',amount:'100'}));
    const sell = marketsSchema.parse(await m.read({ticker:'AAPL',side:'sell',amount:'1'}));
    expect(buy.offers.map(o => o.result?.output)).toEqual(Array(6).fill('1'));
    expect(sell.offers.map(o => o.result?.output)).toEqual(Array(6).fill('100'));
    for (const o of [...buy.offers,...sell.offers]) {
      expect(o.result?.price).toBe('100');
      expect(o.comparisonOnly).toBeTrue();
    }
    expect(m.paths).toContain('/bsc/api/v1/routes:AAPLon:100000000000000000000:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d');
    expect(m.paths).toContain('/bsc/api/v1/routes:AAPLon:800000000000000000:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d');
    expect(m.paths).toContain('/ethereum/api/v1/routes:AAPLx:100000000:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48');
    expect(m.metadata).toContain('BNB Chain:' + pins.AAPL.xstockEvm);
    expect(m.metadata).toContain('Ethereum:' + pins.AAPL.xstockEvm);
    expect(m.metadata.length).toBe(4);
    expect(JSON.stringify(buy)).not.toContain('discard-me');
  } finally { m.restore(); }
}, 10_000);

test('Base quotes only the pinned six-decimal vault share, refuses another amount and omits incomplete gas', async () => {
  const m = mock();
  try {
    const buy = await m.read({ticker:'syrupUSDC',side:'buy',amount:'100'});
    expect(m.paths).toContain('/base/api/v1/routes:syrupUSDC:100000000:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
    expect(buy?.offers[1].result).toMatchObject({ gasUsd:null, output:'82', multiplier:'1' });
    m.control.wrongBase = true;
    const sell = await m.read({ticker:'syrupUSDC',side:'sell',amount:'82'});
    expect(sell?.offers[1].result).toBeNull();
    expect(sell?.offers[0].result?.output).toBe('100');
  } finally { m.restore(); }
});

test('one EVM throttle stops queued requests across networks without hiding Solana', async () => {
  const m = mock();
  try {
    m.control.throttle = true;
    const buy = await m.read({ticker:'AAPL',side:'buy',amount:'100'});
    expect(buy?.offers.filter(o=>o.result).map(o=>o.network)).toEqual(['Solana','Solana']);
    expect(m.paths.length).toBe(1);
  } finally { m.restore(); }
});
