import { z } from 'zod';
import type { Address } from 'viem';
import { erc20Abi, ondoSharesOracleAbi } from '../chain/abis';
import { ethClient, bscClient, comparisonOracleClient } from '../chain/clients';
import { indicativeBsc, publicReadFailure, retryDelay } from '../issuers/indicative';
import { ethereumWindow, type ReadWindow } from './ethereum-window';
import { ADDR } from '../config/constants';
import { env } from '../config/env';
import { enabledTickers, getTicker } from '../config/registry';
import {
  Decimal,
  fromTokenAmount,
  raw,
  sharesPerToken,
  sharesPerTokenFromWad,
  toShares,
  toTokenAmount,
} from '../normalize/units';
import { extraAssets, resolveMarket, type Markets, type Offer } from './model';
import pins from './pins.json';

// Issuer lists pinned by underlying ISIN, not by ticker alone. See docs/MARKETS.md.
type Pin = { isin: string; mint: string; ethereum?: string; bsc?: string };
type Listing = Omit<Offer, 'result'> & { decimals: number; oracle?: Address };
const USDC = {
  Ethereum: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  Solana: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
};
const eth = (symbol: string, issuer: string, address: string, decimals: number, oracle?: Address): Listing => ({
  network: 'Ethereum',
  source: 'KyberSwap',
  comparisonOnly: true,
  symbol,
  issuer,
  address: address.toLowerCase(),
  decimals,
  oracle,
});
const other: Record<string, Listing[]> = {
  XAU: [
    eth('PAXG', 'Paxos Gold', '0x45804880de22913dafe09f4980848ece6ecbaf78', 18),
    eth('XAUt', 'Tether Gold', '0x68749665ff8d2d112fa859aa293f07a622782f38', 6),
  ],
  syrupUSDC: [eth('syrupUSDC', 'Maple', '0x80ac24aa929eaf5013f6436cda2a7ba190f5cc0b', 6)],
  USDY: [eth('USDY', 'Ondo GM', '0x96f6ef951840721adbf46ac996b59e0235cb985c', 18)],
};
export function listings(ticker: string): Listing[] {
  if (Object.hasOwn(other, ticker)) return other[ticker];
  const entry = getTicker(ticker);
  const pin = (pins as Record<string, Pin>)[ticker];
  if (!entry || !pin || entry.isin !== pin.isin) return [];
  const rows: Listing[] = [
    {
      network: 'Solana',
      source: 'Jupiter',
      issuer: 'xStocks',
      symbol: ticker + 'x',
      address: pin.mint,
      decimals: 8,
      comparisonOnly: true,
    },
  ];
  if (pin.ethereum && pin.bsc) rows.push(eth(ticker + 'on', 'Ondo GM', pin.ethereum, 18, pin.bsc as Address));
  return rows;
}

const integer = z.string().regex(/^[1-9]\d{0,77}$/);
const amount = z
  .string()
  .max(32)
  .regex(/^\d+(\.\d+)?$/);
export const comparisonInput = z
  .object({
    ticker: z.string().min(1).max(20),
    amount,
    side: z.enum(['buy', 'sell']),
  })
  .strict()
  .superRefine((q, ctx) => {
    if (!amount.safeParse(q.amount).success) return;
    const n = new Decimal(q.amount);
    if (!n.gt(0) || n.gt(env().MAX_TRADE_USD) || n.dp() > (q.side === 'buy' ? 6 : 18))
      ctx.addIssue({
        code: 'custom',
        message: 'Enter an amount within the comparison limit and token precision.',
      });
  });
const mintSchema = z.object({
  result: z.object({
    value: z.object({
      owner: z.literal('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'),
      data: z.object({
        parsed: z.object({
          type: z.literal('mint'),
          info: z.object({
            decimals: z.literal(8),
            isInitialized: z.literal(true),
            extensions: z.array(z.object({ extension: z.string(), state: z.unknown() })),
          }),
        }),
      }),
    }),
  }),
});
export function mintFactor(payload: unknown, mint: string, symbol: string, now: number) {
  const extensions = mintSchema.parse(payload).result.value.data.parsed.info.extensions;
  const state = (name: string) => extensions.find((e) => e.extension === name)?.state;
  z.object({ mint: z.literal(mint), symbol: z.literal(symbol) }).parse(state('tokenMetadata'));
  z.object({ paused: z.literal(false) }).parse(state('pausableConfig'));
  const s = z
    .object({ multiplier: amount, newMultiplier: amount, newMultiplierEffectiveTimestamp: z.number().int() })
    .parse(state('scaledUiAmountConfig'));
  return sharesPerToken(s.newMultiplierEffectiveTimestamp <= now / 1000 ? s.newMultiplier : s.multiplier);
}

async function json(url: string, init: RequestInit = {}, window?: ReadWindow): Promise<unknown> {
  const signal = init.signal ?? AbortSignal.timeout(5000);
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal });
  } catch (error) {
    window?.unavailable('venue', signal.aborted ? 'timeout' : 'network');
    throw error;
  }
  if (!res.ok) {
    window?.unavailable('venue', res.status === 429 ? 'rate-limited' : 'service');
    if (window && (res.status === 429 || res.status === 503))
      window.limited(retryDelay(res.headers.get('retry-after'), Date.now()));
    throw Error('Market source unavailable');
  }
  try {
    return await res.json();
  } catch (error) {
    window?.unavailable('venue', signal.aborted ? 'timeout' : 'invalid');
    throw error;
  }
}

async function factor(row: Listing, window?: ReadWindow) {
  if (row.network === 'Solana') {
    const payload = await json(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getAccountInfo',
        params: [row.address, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      }),
    });
    return mintFactor(payload, row.address, row.symbol, Date.now());
  }
  const address = row.address as Address;
  if (env().DATA_ONLY) {
    if (!window) throw Error('Missing comparison context');
    // Never cache pause flags, oracle values or conversion decisions in the metadata window.
    const primary = row.oracle ? await indicativeBsc(row.oracle) : null;
    if (primary?.value[1]) throw Error('Instrument unavailable');
    await window.metadata([address, row.symbol, row.decimals].join('/'), async () => {
      try {
        const [symbol, decimals] = await comparisonOracleClient('ethereum').multicall({
          allowFailure: false, contracts: [
            { address, abi: erc20Abi, functionName: 'symbol' },
            { address, abi: erc20Abi, functionName: 'decimals' },
          ],
        });
        if (symbol !== row.symbol || decimals !== row.decimals) throw Error('Instrument unavailable');
      } catch (error) {
        const { reason, delay } = publicReadFailure(error, Date.now());
        window.unavailable('metadata', reason === 'rate-limited' || reason === 'timeout' || reason === 'network'
          ? reason : reason === 'contract' ? 'invalid' : 'service');
        if (delay > 0) window.limited(delay);
        throw error;
      }
    });
    return primary ? sharesPerTokenFromWad(primary.value[0]) : sharesPerToken('1');
  }
  const [symbol, decimals, oracle] = await Promise.all([
    ethClient().readContract({ address, abi: erc20Abi, functionName: 'symbol' }),
    ethClient().readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
    row.oracle
      ? bscClient().readContract({
          address: ADDR.ondoSharesOracleBsc,
          abi: ondoSharesOracleAbi,
          functionName: 'getSValue',
          args: [row.oracle],
        })
      : null,
  ]);
  if (symbol !== row.symbol || decimals !== row.decimals || oracle?.[1]) throw Error('Instrument unavailable');
  return oracle ? sharesPerTokenFromWad(oracle[0]) : sharesPerToken('1');
}

export function parseVenue(
  network: Listing['network'],
  payload: unknown,
  input: string,
  output: string,
  size: string,
) {
  if (network === 'Solana') {
    const r = z
      .object({
        inputMint: z.literal(input),
        outputMint: z.literal(output),
        inAmount: z.literal(size),
        outAmount: integer,
        swapMode: z.literal('ExactIn'),
        routePlan: z.array(z.unknown()).min(1),
      })
      .parse(payload);
    // Without a taker Jupiter returns a quote. Zero placeholder lamports are not a gas estimate.
    return { out: r.outAmount, gasUsd: null };
  }
  const {
    data: { routeSummary: r },
  } = z
    .object({
      code: z.literal(0),
      data: z.object({
        routeSummary: z.object({
          tokenIn: z.literal(input),
          tokenOut: z.literal(output),
          amountIn: z.literal(size),
          amountOut: integer,
          route: z.array(z.array(z.unknown()).min(1)).min(1),
          gasUsd: amount.nullish(),
        }),
      }),
    })
    .parse(payload);
  return { out: r.amountOut, gasUsd: r.gasUsd || null };
}

async function read(row: Listing, side: Markets['side'], size: Decimal, window?: ReadWindow): Promise<Offer['result']> {
  const buy = side === 'buy';
  const m = await factor(row, window);
  const currency = USDC[row.network];
  const [input, output] = buy ? [currency, row.address] : [row.address, currency];
  const units = fromTokenAmount(buy ? size : size.div(m), buy ? 6 : row.decimals);
  if (units <= 0n) return null;
  const qty = units.toString();
  const signal = await window?.beforeVenue();
  const observed = Date.now();
  const sol = row.network === 'Solana';
  const data = sol
    ? await json(
        'https://api.jup.ag/swap/v2/order?' +
          new URLSearchParams({ inputMint: input, outputMint: output, amount: qty }),
        { headers: process.env.JUPITER_API_KEY ? { 'x-api-key': process.env.JUPITER_API_KEY } : {} },
      )
    : await json(
        'https://aggregator-api.kyberswap.com/ethereum/api/v1/routes?' +
          new URLSearchParams({ tokenIn: input, tokenOut: output, amountIn: qty }),
        { headers: { 'x-client-id': 'kerb' }, signal },
        window,
      );
  let result: ReturnType<typeof parseVenue>;
  try {
    result = parseVenue(row.network, data, input, output, qty);
  } catch (error) {
    window?.unavailable('venue', 'invalid');
    throw error;
  }
  const out = raw(BigInt(result.out));
  const tokenRaw = buy ? out : units;
  const underlying = toShares(tokenRaw, row.decimals, m);
  const dollars = toTokenAmount(buy ? units : out, 6);
  return {
    output: (buy ? underlying : dollars).toFixed(),
    tokens: toTokenAmount(tokenRaw, row.decimals).toFixed(),
    multiplier: m.toFixed(),
    price: dollars.div(underlying).toSignificantDigits(14).toFixed(),
    gasUsd: result.gasUsd,
    observedAt: new Date(observed).toISOString(),
    expiresAt: new Date(observed + 30000).toISOString(),
  };
}

const CACHE_TTL_MS = 5_000;
const CACHE_MAX = 256;

async function offer(
  row: Listing,
  side: Markets['side'],
  size: Decimal,
  publicEthereum: ReturnType<typeof ethereumWindow>,
): Promise<Offer> {
  const { decimals: _decimals, oracle: _oracle, ...identity } = row;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      env().DATA_ONLY && row.network === 'Ethereum'
        ? publicEthereum(
            [row.address, row.symbol, row.decimals, row.oracle ?? '', side, size.toFixed()].join('/'),
            window => read(row, side, size, window),
          )
        : read(row, side, size),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 8000);
      }),
    ]);
    return { ...identity, result };
  } catch {
    return { ...identity, result: null };
  } finally {
    clearTimeout(timer);
  }
}

// HTTP and MCP share one reader. Tests can isolate their clocks and mock providers.
export function marketReader() {
  const publicEthereum = ethereumWindow();
  const pending = new Map<string, Promise<Markets>>();
  const cache = new Map<string, { value: Offer; expiresAt: number }>();

  async function readOffer(row: Listing, side: Markets['side'], size: Decimal, key: string, dataOnly: boolean) {
    // An Ethereum throttle must take effect even when the same ticker has a
    // cached Solana quote. Only the Ethereum window can reuse those estimates.
    if (dataOnly && row.network === 'Ethereum') return offer(row, side, size, publicEthereum);
    const id = [key, row.network, row.address].join('/');
    const cached = cache.get(id);
    if (cached) {
      cache.delete(id);
      if (cached.expiresAt > Date.now()) {
        cache.set(id, cached);
        return cached.value;
      }
    }
    const value = await offer(row, side, size, publicEthereum);
    const now = Date.now();
    if (cache.size >= CACHE_MAX) {
      for (const [k, entry] of cache) {
        if (entry.expiresAt <= now) cache.delete(k);
      }
      const oldest = cache.keys().next().value;
      if (cache.size >= CACHE_MAX && oldest !== undefined) cache.delete(oldest);
    }
    cache.set(id, { value, expiresAt: now + CACHE_TTL_MS });
    return value;
  }

  return async function compareMarkets(request: z.input<typeof comparisonInput>, scope?: 'solana-xstocks'): Promise<Markets | null> {
    const q = comparisonInput.parse(request);
    const ticker = resolveMarket(
      q.ticker,
      enabledTickers().map((t) => t.ticker),
    );
    if (!ticker) return null;
    const rows = listings(ticker).filter(row => !scope || (row.network === 'Solana' && row.issuer === 'xStocks'));
    if (!rows.length) return null;
    const size = new Decimal(q.amount);
    const canonicalAmount = size.toString();
    const dataOnly = env().DATA_ONLY;
    const key = [dataOnly ? 'data' : 'trade', scope ?? 'all', ticker, q.side, canonicalAmount].join('/');
    const prior = pending.get(key);
    if (prior) return prior.then((res) => ({ ...res, amount: q.amount }));
    if (pending.size >= 32) throw Error('Market capacity reached');
    const unit = extraAssets.find((a) => a.ticker === ticker)?.unit ?? 'share';
    const job = Promise.all(rows.map((row) => readOffer(row, q.side, size, key, dataOnly)))
      .then((offers): Markets => ({ ...q, amount: canonicalAmount, ticker, unit, currency: 'USDC', offers }))
      .finally(() => pending.delete(key));
    pending.set(key, job);
    return job.then((res) => ({ ...res, amount: q.amount }));
  };
}

let sharedReader = marketReader();

export function compareMarkets(request: z.input<typeof comparisonInput>) {
  return sharedReader(request);
}

// Recorder reads share the public provider cooldown. Never trigger an
// unrelated venue or let a partial set of offers replace a dashboard response.
export function xStockHistoryQuote(request: z.input<typeof comparisonInput>) {
  return sharedReader(request, 'solana-xstocks');
}

export function resetMarketsCacheForTests() {
  sharedReader = marketReader();
}
