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
type Pin = { isin: string; mint: string; ethereum?: string; bsc?: string; ondoMint?: string; xstockEvm: string };
type Listing = Omit<Offer, 'result'> & { decimals: number; oracle?: Address };
const USDC = {
  Ethereum: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  'BNB Chain': '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', // Binance-Peg USDC, 18 decimals
  Base: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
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
const baseVault: Listing = { ...eth('syrupUSDC', 'Maple', '0x660975730059246a68521a3e2fbd4740173100f5', 6), network: 'Base' };
const other: Record<string, Listing[]> = {
  XAU: [
    eth('PAXG', 'Paxos Gold', '0x45804880de22913dafe09f4980848ece6ecbaf78', 18),
    eth('XAUt', 'Tether Gold', '0x68749665ff8d2d112fa859aa293f07a622782f38', 6),
  ],
  syrupUSDC: [eth('syrupUSDC', 'Maple', '0x80ac24aa929eaf5013f6436cda2a7ba190f5cc0b', 6), baseVault],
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
  if (pin.ethereum && pin.bsc) {
    rows.push(eth(ticker + 'on', 'Ondo GM', pin.ethereum, 18, pin.bsc as Address));
    rows.push({ ...eth(ticker + 'on', 'Ondo GM', pin.bsc, 18, pin.bsc as Address), network: 'BNB Chain' });
    if (pin.ondoMint) rows.push({ network: 'Solana', source: 'Jupiter', issuer: 'Ondo GM', symbol: ticker + 'on',
      address: pin.ondoMint, decimals: 9, comparisonOnly: true });
  }
  // xStocks rebase their ERC-20 balances on EVM chains. Their raw ERC-20
  // units already reflect splits and dividends. Never apply Solana scaling here.
  const rebasing = eth(ticker + 'x', 'xStocks', pin.xstockEvm, 18);
  rows.push(rebasing, { ...rebasing, network: 'BNB Chain' });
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
            decimals: z.union([z.literal(8), z.literal(9)]),
            isInitialized: z.literal(true),
            extensions: z.array(z.object({ extension: z.string(), state: z.unknown() })),
          }),
        }),
      }),
    }),
  }),
});
export function mintFactor(payload: unknown, mint: string, symbol: string, now: number, expectedDecimals = 8) {
  const { extensions, decimals } = mintSchema.parse(payload).result.value.data.parsed.info;
  if (decimals !== expectedDecimals) throw Error('Unexpected mint precision');
  const state = (name: string) => extensions.find((e) => e.extension === name)?.state;
  z.object({ mint: z.literal(mint), symbol: z.literal(symbol) }).parse(state('tokenMetadata'));
  z.object({ paused: z.literal(false) }).parse(state('pausableConfig'));
  const s = z
    .object({ multiplier: amount, newMultiplier: amount, newMultiplierEffectiveTimestamp: z.number().int() })
    .parse(state('scaledUiAmountConfig'));
  return sharesPerToken(s.newMultiplierEffectiveTimestamp <= now / 1000 ? s.newMultiplier : s.multiplier);
}

async function json(url: string, init: RequestInit = {}, window?: ReadWindow, source: 'metadata' | 'venue' = 'venue'): Promise<unknown> {
  const signal = init.signal ?? AbortSignal.timeout(5000);
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal });
  } catch (error) {
    window?.unavailable(source, signal.aborted ? 'timeout' : 'network');
    throw error;
  }
  if (!res.ok) {
    window?.unavailable(source, res.status === 429 ? 'rate-limited' : 'service');
    if (window && (res.status === 429 || res.status === 503))
      window.limited(retryDelay(res.headers.get('retry-after'), Date.now()));
    throw Error('Market source unavailable');
  }
  try {
    return await res.json();
  } catch (error) {
    window?.unavailable(source, signal.aborted ? 'timeout' : 'invalid');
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
    }, window, 'metadata');
    return mintFactor(payload, row.address, row.symbol, Date.now(), row.decimals);
  }
  // Base has one pinned six-decimal Maple vault share. No stock conversion,
  // oracle, configurable RPC or assumption about the vault's redemption value.
  if (row.network === 'Base') {
    if (row.address !== baseVault.address || row.decimals !== 6 || row.symbol !== 'syrupUSDC')
      throw Error('Unsupported Base instrument');
    return sharesPerToken('1');
  }
  const address = row.address as Address;
  if (env().DATA_ONLY) {
    if (!window) throw Error('Missing comparison context');
    // Never cache pause flags, oracle values or conversion decisions in the metadata window.
    const primary = row.oracle ? await indicativeBsc(row.oracle) : null;
    if (primary?.value[1]) throw Error('Instrument unavailable');
    await window.metadata([row.network, address, row.symbol, row.decimals].join('/'), async () => {
      try {
        const [symbol, decimals] = await comparisonOracleClient(row.network === 'BNB Chain' ? 'bsc' : 'ethereum').multicall({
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
  const rpc = row.network === 'BNB Chain' ? bscClient() : ethClient();
  const [symbol, decimals, oracle] = await Promise.all([
    rpc.readContract({ address, abi: erc20Abi, functionName: 'symbol' }),
    rpc.readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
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
  // Base can charge a separate L1 data fee. Do not present L2 gas as the total.
  return { out: r.amountOut, gasUsd: network === 'Base' ? null : r.gasUsd || null };
}

async function read(row: Listing, side: Markets['side'], size: Decimal, window?: ReadWindow): Promise<Offer['result']> {
  const buy = side === 'buy';
  const m = await factor(row, window);
  const currency = USDC[row.network];
  const [input, output] = buy ? [currency, row.address] : [row.address, currency];
  const stableDecimals = row.network === 'BNB Chain' ? 18 : 6;
  const units = fromTokenAmount(buy ? size : size.div(m), buy ? stableDecimals : row.decimals);
  if (units <= 0n) return null;
  const qty = units.toString();
  const signal = await window?.beforeVenue();
  const observed = Date.now();
  const slugs = { Ethereum: 'ethereum', 'BNB Chain': 'bsc', Base: 'base' } as const;
  const data = row.network === 'Solana'
    ? await json(
        'https://api.jup.ag/swap/v2/order?' +
          new URLSearchParams({ inputMint: input, outputMint: output, amount: qty }),
        { headers: process.env.JUPITER_API_KEY ? { 'x-api-key': process.env.JUPITER_API_KEY } : {}, signal },
        window,
      )
    : await json(
        'https://aggregator-api.kyberswap.com/' + slugs[row.network] + '/api/v1/routes?' +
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
  const dollars = toTokenAmount(buy ? units : out, stableDecimals);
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
  venueWindow: ReturnType<typeof ethereumWindow>,
): Promise<Offer> {
  const { decimals: _decimals, oracle: _oracle, ...identity } = row;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      env().DATA_ONLY
        ? venueWindow(
            [row.network, row.address, row.symbol, row.decimals, row.oracle ?? '', side, size.toFixed()].join('/'),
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
  const publicEvm = ethereumWindow({ label: 'EVM' });
  const publicSolana = ethereumWindow({ label: 'Solana' });
  const pending = new Map<string, Promise<Markets>>();
  const cache = new Map<string, { value: Offer; expiresAt: number }>();

  async function readOffer(row: Listing, side: Markets['side'], size: Decimal, key: string, dataOnly: boolean) {
    // Share one venue budget across all KyberSwap networks. A throttle on
    // that service must neither block Jupiter nor reuse stale EVM results.
    const window = row.network === 'Solana' ? publicSolana : publicEvm;
    if (dataOnly) return offer(row, side, size, window);
    const id = [key, row.network, row.address].join('/');
    const cached = cache.get(id);
    if (cached) {
      cache.delete(id);
      if (cached.expiresAt > Date.now()) {
        cache.set(id, cached);
        return cached.value;
      }
    }
    const value = await offer(row, side, size, window);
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
