/**
 * Kerb MCP server: read-only, keyless, stateless. Speaks MCP over Streamable HTTP (JSON responses, no SSE) using the
 * SDK's web-standard transport, so it runs inside Hono on Bun. The main app mounts it at /mcp.
 *
 * Every tool is information only: no tool builds, signs or sends anything, and nothing returned is an offer or advice.
 * A fresh McpServer + transport is created per request (the SDK requires a new transport per request when stateless).
 */
import pkg from '../../package.json';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CatalogFilterError, catalogFilters, enabledTickers, filteredTickers, getTicker, listingId, type TickerEntry } from '../config/registry';
import { compareMarkets, comparisonInput } from '../markets/compare';
import { extraAssets, resolveMarket } from '../markets/model';
import { reviewPath } from '../markets/review';
import { getBoard } from '../quote/board';
import { getQuote, QuoteError, type Quote } from '../quote/engine';
import { getDepth } from '../quote/depth';
import { getPremiumHistory, getPremiumStats, HistoryError } from '../history/history';
import { getTickerPassports, PassportError } from '../passport/passport';
import { getCorporateActions, CorpActionsError } from '../corpactions/corpactions';
import { countryFromHeaders, originAuthenticated, trustedClientIp } from '../eligibility/gate';
import { SANCTIONED } from '../eligibility/rules';

const SERVER_NAME = 'kerb';
const SERVER_VERSION = pkg.version;
const TOOL_CALLS_PER_MIN = 60;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_BATCH_SIZE = 5;
const MAX_BUCKETS = 4096;

const NOT_ADVICE = 'Information only: not an offer, a solicitation or investment advice. Kerb does not execute trades.';

/** Instructions presented to MCP consumers describing the information-only service. */
export const MCP_INSTRUCTIONS = [
  'Kerb compares Robinhood Stock Tokens and Ondo tokens on Robinhood Chain by cost per underlying share. Kerb is independent of Robinhood Markets, Inc. No affiliation or endorsement is implied.',
  'Use kerb_compare_markets for cross-network comparisons including XAU, USDY and syrupUSDC. Only kerb_prepare_review creates a human review link for an explicitly chosen Robinhood Chain issuer. Never send a transaction.',
  'Stock prices are USD per underlying share, already converted with each issuer token\'s live shares-per-token, so issuers are directly comparable.',
  'Typical flow: kerb_list_assets or kerb_board for an overview, then kerb_best_price for a size-specific comparison, kerb_depth for liquidity, kerb_premium_history / kerb_premium_stats for how premiums behaved over time, kerb_passport for what each token actually is, and kerb_corporate_actions for dividends and splits.',
  'Different issuers grant different legal rights; a token is not a share. This MCP service provides information only. It cannot trade. Nothing it returns is an offer or investment advice.',
].join(' ');

// ---------------------------------------------------------------- helpers

const replacer = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
const jsonSafe = (data: unknown): unknown => JSON.parse(JSON.stringify(data, replacer) ?? 'null');

function ok(data: unknown): CallToolResult {
  const safe = jsonSafe(data);
  const result: CallToolResult = { content: [{ type: 'text', text: JSON.stringify(safe, null, 2) }] };
  if (safe && typeof safe === 'object' && !Array.isArray(safe)) result.structuredContent = safe as Record<string, unknown>;
  return result;
}

function fail(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: `${code}: ${message}` }] };
}

class ToolInputError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

/** Map any error to an MCP tool error. Known domain errors keep their message; anything else is generic. */
function toToolError(err: unknown): CallToolResult {
  if (err instanceof QuoteError || err instanceof ToolInputError) return fail(err.code, err.message);
  const e = err as { name?: string; message?: string };
  const name = e?.name ?? '';
  if (/HttpRequestError|TimeoutError|RpcRequestError|LimitExceeded|InternalRpcError|ResourceUnavailable/.test(name) || /fetch failed|ECONNRESET|429/.test(String(e?.message))) {
    console.error('[mcp] provider unavailable');
    return fail('PROVIDER_UNAVAILABLE', 'A blockchain data provider is not responding. Try again shortly.');
  }
  if (err instanceof HistoryError || err instanceof PassportError || err instanceof CorpActionsError || err instanceof CatalogFilterError) return fail(err.code, err.message);
  console.error('[mcp] internal error');
  return fail('INTERNAL', 'internal error');
}

async function run(fn: () => Promise<unknown> | unknown): Promise<CallToolResult> {
  try { return ok(await fn()); } catch (err) { return toToolError(err); }
}

function requireTicker(ticker: string): TickerEntry {
  const t = getTicker(ticker);
  if (!t) {
    const known = enabledTickers().map((x) => x.ticker).join(', ');
    throw new ToolInputError('TICKER_NOT_ENABLED', `${ticker.toUpperCase()} is not an enabled ticker. Enabled: ${known}.`);
  }
  return t;
}

function listingView(l: TickerEntry['listings'][number]) {
  return { listingId: listingId(l), issuer: l.issuer, symbol: l.symbol, address: l.address, decimals: l.decimals, conversion: l.conversion, verified: l.verified };
}

/** Quote trimmed for agents: ranked routes, refusals, reference and disclosures. No calldata, raw amounts or fee wallet. */
export function trimQuote(q: Quote) {
  return {
    ticker: q.ticker,
    name: q.name,
    side: q.side,
    amount: q.amount,
    amountUnit: q.side === 'buy' ? 'USD' : 'underlying shares',
    slippageBps: q.slippageBps,
    createdAt: q.createdAt,
    expiresAt: q.expiresAt,
    priceBasis: 'USD per underlying share',
    routes: q.routes.map((r, i) => ({
      rank: i + 1,
      listingId: r.listingId,
      symbol: r.symbol,
      issuer: r.issuer,
      routeLabel: r.routeLabel,
      ...(q.side === 'buy'
        ? { expectedShares: r.expectedShares, minShares: r.minShares }
        : { expectedNetUsd: r.expectedNetUsd, minNetUsd: r.minNetUsd }),
      execPricePerShare: r.execPricePerShare,
      allInPricePerShare: r.allInPricePerShare,
      premiumBps: r.premiumBps,
      impactBps: r.impactBps,
      flags: r.flags,
      sharesPerToken: r.sharesPerToken,
    })),
    refusals: q.refusals,
    reference: q.reference,
    disclosures: q.disclosures,
  };
}

// ---------------------------------------------------------------- schemas

const tickerField = z.string().trim().min(1).max(10).regex(/^[A-Za-z0-9.]+$/, 'ticker must be letters/digits, e.g. TSLA')
  .describe('Underlying ticker, e.g. TSLA, AAPL, SPY');
const isoField = (what: string) => z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)), 'must be an ISO-8601 date/time')
  .describe(`${what} (ISO-8601, e.g. 2026-11-01T00:00:00Z)`);

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

// ---------------------------------------------------------------- server

/** Register information-only tools; they may read chain or stored data but never build, sign or broadcast. */
export function buildMcpServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: MCP_INSTRUCTIONS });

  server.registerTool('kerb_list_assets', {
    title: 'List assets',
    description: `List the enabled underlying tickers and each issuer token that represents them (issuer, symbol, address, decimals, conversion model, verified). ${NOT_ADVICE}`,
    inputSchema: catalogFilters,
    annotations: { ...READ_ONLY, openWorldHint: false },
  }, async (filters) => run(() => ({
    tickers: filteredTickers(filters).map((t) => ({ ticker: t.ticker, name: t.name, isin: t.isin, listings: t.listings.map(listingView) })),
  })));

  server.registerTool('kerb_resolve_ticker', {
    title: 'Resolve ticker',
    description: `Resolve one underlying ticker to its issuer token listings: issuer, symbol, contract address, decimals, shares-per-token conversion model and whether the conversion is verified on-chain. ${NOT_ADVICE}`,
    inputSchema: { ticker: tickerField },
    annotations: { ...READ_ONLY, openWorldHint: false },
  }, async ({ ticker }) => run(() => {
    const t = requireTicker(ticker);
    return { ticker: t.ticker, name: t.name, isin: t.isin, listings: t.listings.map(listingView) };
  }));

  server.registerTool('kerb_board', {
    title: 'Cross-issuer board',
    description: `The live cross-issuer board: for every enabled ticker, each issuer token's buy and sell price per underlying share at the reported probeUsd size on Robinhood Chain pools, spread, premium vs the reference share price, flags and the cross-issuer buy gap. Cached ~30s. ${NOT_ADVICE}`,
    annotations: READ_ONLY,
  }, async () => run(() => getBoard()));

  server.registerTool('kerb_best_price', {
    title: 'Best price for a size',
    description: `Compare every issuer token for one ticker at a specific size and rank them in underlying-share terms. side=buy: amount is USD to spend; ranked by net shares per dollar. side=sell: amount is underlying shares to sell; ranked by net USD per share. Returns ranked routes (expected/minimum outcome, execution and all-in price per share, premium, impact, flags), refused issuers with reasons, the reference price and disclosures. Nothing is built or sent. ${NOT_ADVICE}`,
    inputSchema: {
      ticker: tickerField,
      side: z.enum(['buy', 'sell']).describe('buy: spend USD; sell: sell underlying shares'),
      amount: z.string().max(32).regex(/^\d+(\.\d+)?$/, 'amount must be a positive decimal string, e.g. "250" or "0.5"')
        .describe('buy: USD to spend; sell: underlying shares to sell. Decimal string.'),
      slippageBps: z.number().int().min(1).max(500).optional().describe('Slippage tolerance for the minimum outcome, 1-500 bps'),
    },
    annotations: READ_ONLY,
  }, async ({ ticker, side, amount, slippageBps }) => run(async () => {
    requireTicker(ticker);
    return trimQuote(await getQuote({ ticker: ticker.toUpperCase(), side, amount, slippageBps }));
  }));

  server.registerTool('kerb_compare_markets', {
    title: 'Compare live markets',
    description: `Compare an enabled stock or ETF, XAU (gold), USDY or syrupUSDC. Buy in dollars or sell in underlying units. Ethereum, BNB Chain (Binance-Peg USDC), Solana and Base (syrupUSDC) quotes are for comparison only. Check timestamps and missing results. ${NOT_ADVICE}`,
    inputSchema: comparisonInput.shape,
    annotations: READ_ONLY,
  }, async (args) => run(async () => {
    const parsed = comparisonInput.safeParse(args);
    if (!parsed.success) throw new ToolInputError('INVALID_COMPARISON', 'Check the amount, precision and market limit.');
    const ticker = resolveMarket(args.ticker, enabledTickers().map(t => t.ticker));
    if (!ticker) throw new ToolInputError('TICKER_NOT_ENABLED', 'Unsupported comparison asset.');
    const q = { ...parsed.data, ticker };
    const asset = extraAssets.find(a => a.ticker === ticker);
    const [native, other] = await Promise.allSettled([
      asset ? Promise.resolve(null) : getQuote(q).then(trimQuote),
      compareMarkets(q),
    ]);
    if (native.status === 'rejected' && (other.status === 'rejected' || !other.value)) throw native.reason;
    if (other.status === 'rejected' && asset) throw other.reason;
    return {
      ...q, unit: asset?.unit ?? 'share',
      robinhoodChain: native.status === 'fulfilled' ? native.value : null,
      otherMarkets: other.status === 'fulfilled' ? other.value : null,
      unavailable: [...(native.status === 'rejected' ? ['Robinhood Chain'] : []), ...(other.status === 'rejected' ? ['External markets'] : [])],
      basis: 'USDG on Robinhood Chain and USDC elsewhere at assumed dollar parity. Compare expected shares or net USD against output before gas. Null results are unavailable.',
      disclosure: NOT_ADVICE,
    };
  }));

  server.registerTool('kerb_prepare_review', {
    title: 'Prepare a Robinhood Chain comparison for review',
    description: `Fetch one issuer’s estimate and a relative link for a human to check fresh prices on this Kerb site. Use only the issuer the person requested. No transaction, access decision, wallet connection or signature. ${NOT_ADVICE}`,
    inputSchema: { ...comparisonInput.shape, ticker: tickerField, issuer: z.enum(['robinhood', 'ondo']) },
    annotations: READ_ONLY,
  }, async ({ ticker, side, amount, issuer }) => run(async () => {
    const request = { ticker: requireTicker(ticker).ticker, side, amount };
    if (!comparisonInput.safeParse(request).success || (amount.split('.')[1]?.length ?? 0) > (side === 'buy' ? 6 : 18))
      throw new ToolInputError('INVALID_AMOUNT', 'Check the amount, precision and market limit.');
    const q = await getQuote(request);
    const index = q.routes.findIndex(r => r.issuer === issuer);
    if (index < 0) throw new ToolInputError('NO_ROUTE', 'The requested issuer is unavailable. No substitute selected.');
    const route = q.routes[index];
    const { routes, ...summary } = trimQuote(q);
    return {
      ...summary, network: 'Robinhood Chain', payment: 'USDG', route: routes[index],
      token: route.token, estimatedGas: route.gas, kerbFeeUsd: route.kerbFee.usd,
      reviewPath: reviewPath({ ...request, issuer, token: route.token }),
      next: 'Review a fresh quote on the same Kerb origin. Check token, price, fees, minimum and eligibility. No trade has been sent.',
      disclosure: NOT_ADVICE,
    };
  }));

  server.registerTool('kerb_depth', {
    title: 'Liquidity depth',
    description: `Liquidity depth for one ticker: per issuer token, the price per underlying share and price impact at increasing trade sizes on Robinhood Chain pools. ${NOT_ADVICE}`,
    inputSchema: { ticker: tickerField },
    annotations: READ_ONLY,
  }, async ({ ticker }) => run(async () => {
    const t = requireTicker(ticker);
    return getDepth(t.ticker);
  }));

  server.registerTool('kerb_premium_history', {
    title: 'Premium history',
    description: `Historical premium/discount of each issuer token vs the underlying share price for one ticker, as a time series. Optional ISO from/to window and interval (1m, 5m, 1h, 1d). ${NOT_ADVICE}`,
    inputSchema: {
      ticker: tickerField,
      from: isoField('Start of the window').optional(),
      to: isoField('End of the window').optional(),
      interval: z.enum(['1m', '5m', '1h', '1d']).optional().describe('Bucket size'),
    },
    annotations: { ...READ_ONLY, openWorldHint: false },
  }, async ({ ticker, from, to, interval }) => run(async () => {
    const t = requireTicker(ticker);
    if (from && to && Date.parse(from) > Date.parse(to)) throw new ToolInputError('BAD_REQUEST', '"from" must be before "to"');
    return getPremiumHistory({ ticker: t.ticker, from, to, interval });
  }));

  server.registerTool('kerb_premium_stats', {
    title: 'Premium stats',
    description: `Summary statistics of each issuer token's premium/discount vs the underlying share price for one ticker, per trading session, over the last N days. ${NOT_ADVICE}`,
    inputSchema: {
      ticker: tickerField,
      days: z.number().int().min(1).max(180).optional().describe('Look-back window in days (1-180)'),
    },
    annotations: { ...READ_ONLY, openWorldHint: false },
  }, async ({ ticker, days }) => run(async () => {
    const t = requireTicker(ticker);
    return getPremiumStats(t.ticker, days);
  }));

  server.registerTool('kerb_passport', {
    title: 'Token passport',
    description: `Fact sheet for each issuer token of one ticker: issuer and token model (how dividends and splits reach holders), live shares-per-token, on-chain supply, issuer controls (status, transfer compliance contract, pause manager), restricted regions, the Chainlink feed (Robinhood) and the pool routes Kerb uses, with sources. ${NOT_ADVICE}`,
    inputSchema: { ticker: tickerField },
    annotations: READ_ONLY,
  }, async ({ ticker }) => run(async () => {
    const t = requireTicker(ticker);
    return { ticker: t.ticker, passports: await getTickerPassports(t.ticker) };
  }));

  server.registerTool('kerb_corporate_actions', {
    title: 'Corporate actions',
    description: `Dividends, splits and observed multiplier / shares-per-token changes for the covered tickers, each explained for the issuer's token model (Robinhood raises the token multiplier; Ondo raises shares-per-token). Optional ticker filter, ISO "since" and limit. ${NOT_ADVICE}`,
    inputSchema: {
      ticker: tickerField.optional(),
      since: isoField('Only events on or after this time').optional(),
      limit: z.number().int().min(1).max(200).optional().describe('Maximum events (default 50)'),
    },
    annotations: READ_ONLY,
  }, async ({ ticker, since, limit }) => run(async () => {
    if (ticker) requireTicker(ticker);
    return getCorporateActions({ ticker: ticker?.toUpperCase(), since, limit: limit ?? 50 });
  }));

  return server;
}

// ---------------------------------------------------------------- HTTP

// Per-IP token bucket for MCP POST requests (same pattern as the main API).
const buckets = new Map<string, { tokens: number; at: number }>();
function rateLimit(ip: string, perMin: number, cost = 1): boolean {
  const now = Date.now();
  const existing = buckets.get(ip);
  if (!existing && buckets.size >= MAX_BUCKETS) {
    for (const [key, bucket] of buckets) if (now - bucket.at >= 60_000) buckets.delete(key);
    while (buckets.size >= MAX_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }
  const b = existing ?? { tokens: perMin, at: now };
  b.tokens = Math.min(perMin, b.tokens + ((now - b.at) / 60_000) * perMin);
  b.at = now;
  if (existing) buckets.delete(ip);
  if (b.tokens < cost) { buckets.set(ip, b); return false; }
  b.tokens -= cost; buckets.set(ip, b); return true;
}
/** Test hook: reset rate-limit state. */
export function resetMcpRateLimitForTests() { buckets.clear(); }

const clientIp = (c: Context) => trustedClientIp(c.req.raw.headers);

const rpcError = (c: Context, status: number, code: number, message: string, headers: Record<string, string> = {}) =>
  c.body(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }), status as any, { 'content-type': 'application/json; charset=utf-8', ...headers });

function countToolCalls(body: unknown): number {
  const msgs = Array.isArray(body) ? body : [body];
  return msgs.filter((m) => m && typeof m === 'object' && (m as { method?: unknown }).method === 'tools/call').length;
}

/** Create the authenticated, region-gated stateless JSON-RPC POST endpoint with per-IP tool-call limits. */
export function createMcpApp(): Hono {
  const app = new Hono();

  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    if (!originAuthenticated(c.req.raw.headers)) return rpcError(c, 401, -32000, 'Origin authentication required.');
    await next();
  });

  // Sanctioned regions are refused on every endpoint, data included (mirrors the main app).
  app.use('*', async (c, next) => {
    const country = countryFromHeaders(c.req.raw.headers);
    if (country && (SANCTIONED as readonly string[]).includes(country)) {
      return c.body(JSON.stringify({ error: { code: 'REGION_BLOCKED', message: 'This service is not available in your region.' } }), 451, { 'content-type': 'application/json; charset=utf-8' });
    }
    await next();
  });

  app.all('*', async (c) => {
    // Stateless server: no SSE stream to open (GET) and no session to end (DELETE).
    if (c.req.method !== 'POST') return rpcError(c, 405, -32000, 'Method not allowed. Send JSON-RPC requests with POST.', { allow: 'POST' });

    const originHeader = c.req.header('origin');
    if (originHeader !== undefined) {
      let originUrl: URL;
      try {
        originUrl = new URL(originHeader);
      } catch {
        return rpcError(c, 403, -32000, 'Forbidden origin.');
      }
      const reqHost = (c.req.header('host') || new URL(c.req.url).host).toLowerCase();
      if ((originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') || !reqHost || originUrl.host.toLowerCase() !== reqHost) {
        return rpcError(c, 403, -32000, 'Forbidden origin.');
      }
    }

    const contentType = c.req.header('content-type') ?? '';
    const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
    if (mediaType !== 'application/json') {
      return rpcError(c, 415, -32600, 'Unsupported Media Type: Content-Type must be application/json.');
    }

    const reader = c.req.raw.body?.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    if (reader) {
      for (; ;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > MAX_BODY_BYTES) {
          await reader.cancel();
          return rpcError(c, 413, -32600, 'Request body too large.');
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    }
    let body: unknown;
    try { body = JSON.parse(text); } catch { return rpcError(c, 400, -32700, 'Parse error: invalid JSON.'); }

    if (Array.isArray(body) && body.length > MAX_BATCH_SIZE) {
      return rpcError(c, 400, -32600, `Batch size exceeds maximum of ${MAX_BATCH_SIZE} requests.`);
    }

    const calls = countToolCalls(body);
    const cost = Math.max(1, calls);
    if (!rateLimit(`mcp:${clientIp(c)}`, TOOL_CALLS_PER_MIN, cost)) {
      return rpcError(c, 429, -32000, `Rate limited: at most ${TOOL_CALLS_PER_MIN} requests per minute. Slow down.`, { 'retry-after': '5' });
    }

    const server = buildMcpServer();
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await server.connect(transport);
      return await transport.handleRequest(c.req.raw, { parsedBody: body });
    } catch {
      console.error('[mcp] transport failure');
      return rpcError(c, 500, -32603, 'Internal error.');
    } finally {
      await server.close().catch(() => { });
    }
  });

  return app;
}
