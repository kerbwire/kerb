import { askSchema } from '../ai/contract';
import { askOpus, requestBudget } from '../ai/provider';
import { readMark } from '../markets/mark';
import { markSchema, markTickers } from '../markets/mark-model';
import { recentMarks } from '../history/mark-snapshots';
import { customerOrigin } from './customer-origin';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { activityHint, monitorAuthorized } from '../db/activity';
import { serveStatic } from 'hono/bun';
import { getAddress, HttpRequestError, InternalRpcError, isAddress, isHash, LimitExceededRpcError, ResourceUnavailableRpcError, TimeoutError, type Address, type Hex } from 'viem';
import { z } from 'zod';
import { env, effectiveFeeBps } from '../config/env';
import { compareMarkets, comparisonInput } from '../markets/compare';
import { getBoard } from '../quote/board';
import { readReferenceCatalog } from '../markets/reference-catalog';
import { getDepth } from '../quote/depth';
import { gapIndexReader } from '../history/gap-index';
import { getPremiumHistory, getPremiumStats, HistoryError } from '../history/history';
import { createMcpApp } from '../mcp/server';
import { getPassport, getTickerPassports, PassportError } from '../passport/passport';
import { getCorporateActions, CorpActionsError } from '../corpactions/corpactions';
import { getShareMark } from '../marks/robinhood';
import { ADDR, RHC_CHAIN_ID, RHC_PUBLIC_RPC_URL } from '../config/constants';
import { CatalogFilterError, catalogFilters, filteredTickers, getRegistry, getTicker, listingId } from '../config/registry';
import { getQuote, QuoteError, QUOTE_TTL_MS } from '../quote/engine';
import { BuildError, finalizeSwap, newBuild, prepareSteps } from '../build/builder';
import { checkExecutionGate, configuredReceiptSigner, countryFromHeaders, GateError, isPaused, originAuthenticated, trustedClientIp } from '../eligibility/gate';
import { resolveCountry, testerMode, TesterError } from '../eligibility/testers';
import { attestationTypedData } from '../eligibility/attestation';
import { excludedForBuild, RULES_VERSION, SANCTIONED, knownRegion } from '../eligibility/rules';
import { activeLegalGates, addLegalGate, audit, getBuild, getQuoteById, getReceipt, getTradeStats, revokeLegalGate, saveBuild, saveQuote, setSetting, submissionsForBuild } from '../db/repo';
import { publicSubmissionDetail, reportSubmission, SubmitError } from '../tracker/tracker';
import { rejectKeyMaterial } from './keyguard';
import { buildCommit, buildEvidence } from './release-commit';

const replacer = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
const send = (c: Context, data: unknown, status = 200) =>
  c.body(JSON.stringify(data, replacer), status as any, { 'content-type': 'application/json; charset=utf-8' });
const providerUnavailable = (c: Context) => {
  console.error('[api] provider unavailable');
  return send(c, { error: { code: 'PROVIDER_UNAVAILABLE', message: 'A blockchain data provider is unavailable. Please try again shortly.' } }, 503);
};

const addr = z.string().refine(isAddress).transform((a) => getAddress(a) as Address);
const hex = z.string().regex(/^0x[0-9a-fA-F]*$/).transform((h) => h as Hex);
const uint256 = z.union([z.string().max(78).regex(/^\d+$/), z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)])
  .transform((v) => BigInt(v)).refine((v) => v < (1n << 256n), 'must fit uint256');
const attestationSchema = z.object({
  message: z.object({
    wallet: addr, country: z.string().max(4), notUSPerson: z.boolean(), notInExcludedJurisdiction: z.boolean(),
    rulesVersion: z.string().max(64), issuedAt: uint256,
    expiresAt: uint256, nonce: z.string().max(64),
  }),
  signature: hex,
}).nullable().optional();

const CSP_HTML = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; media-src 'self'; font-src 'self' data:; connect-src 'self' https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const MAX_BUCKETS = 4096;

// --- tiny per-IP token bucket (quotes hit the chain several times each)
function rateLimit(buckets: Map<string, { tokens: number; at: number }>, ip: string, perMin: number): boolean {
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
  if (b.tokens < 1) { buckets.set(ip, b); return false; }
  b.tokens -= 1; buckets.set(ip, b); return true;
}
const clientIp = (c: Context) => trustedClientIp(c.req.raw.headers);

function isProviderError(error: Error): boolean {
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < 16; depth++, current = current.cause) {
    if (current instanceof HttpRequestError || current instanceof TimeoutError ||
        current instanceof LimitExceededRpcError || current instanceof ResourceUnavailableRpcError) return true;
    if (current instanceof InternalRpcError) {
      const cause = current.cause;
      let data: unknown = cause && typeof cause === 'object' && 'data' in cause ? cause.data : undefined;
      if (data && typeof data === 'object' && 'data' in data) data = data.data;
      if (!/execution reverted/i.test(current.details) && !(typeof data === 'string' && /^0x[0-9a-f]*$/i.test(data))) return true;
    }
    if (current.message === 'fetch failed' || ('code' in current && current.code === 'ECONNRESET')) return true;
  }
  return false;
}

/**
 * Create the REST, operator and MCP application. Except unauthenticated health, requests require
 * origin authentication; admin routes additionally require the operator bearer token. Data-only
 * mode disables trading actions. Wallet owners sign and broadcast; these routes do neither.
 */
export function createApp(references = readReferenceCatalog, assistant = askOpus) {
  const aiBuckets = new Map<string, { tokens: number; at: number }>();
  const acquire = requestBudget();
  const app = new Hono();
  const buckets = new Map<string, { tokens: number; at: number }>();
  const marketBuckets = new Map<string, { tokens: number; at: number }>();
  const tradingBuckets = new Map<string, { tokens: number; at: number }>();
  const submissionBuckets = new Map<string, { tokens: number; at: number }>();
  const adminBuckets = new Map<string, { tokens: number; at: number }>();
  let tradingInFlight = 0;

  app.onError((err, c) => {
    if (err instanceof Error && err.message === 'submitted build is immutable') {
      return send(c, { error: { code: 'ALREADY_SUBMITTED', message: 'this build was already submitted' } }, 409);
    }
    if (err instanceof Error && err.message === 'build changed') {
      return send(c, { error: { code: 'BUILD_CHANGED', message: 'this build changed; review the latest steps' } }, 409);
    }
    if (err instanceof Error && err.message === 'payload already assigned to another build') {
      return send(c, { error: { code: 'PAYLOAD_ALREADY_ASSIGNED', message: 'This transaction is already associated with another build; use that build to track it.' } }, 409);
    }
    if (err instanceof BuildError && (err.code === 'SIMULATION_FAILED' || err.code === 'NO_ROUTE' || err.code === 'IMPACT_CHECK_FAILED') && isProviderError(err)) return providerUnavailable(c);
    if (err instanceof QuoteError || err instanceof BuildError || err instanceof GateError || err instanceof SubmitError) {
      return send(c, { error: { code: err.code, message: err.message } }, (err as any).status ?? 400);
    }
    if (err instanceof PassportError || err instanceof CorpActionsError) {
      return send(c, { error: { code: err.code, message: err.message } }, /UNKNOWN/.test(err.code) ? 404 : 400);
    }
    if (err instanceof HistoryError) return send(c, { error: { code: err.code, message: err.message } }, err.code === 'UNKNOWN_TICKER' ? 404 : 400);
    if (err instanceof CatalogFilterError) return send(c, { error: { code: err.code, message: err.message } }, 503);
    if (err instanceof z.ZodError) return send(c, { error: { code: 'BAD_REQUEST', message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') } }, 400);
    if (isProviderError(err)) return providerUnavailable(c);
    console.error('[api] internal error');
    return send(c, { error: { code: 'INTERNAL', message: 'internal error' } }, 500);
  });

  app.use('*', async (c, next) => {
    const isApi = /^\/(?:v1|mcp|admin)(?:\/|$)/.test(c.req.path);
    const isProd = env().NODE_ENV === 'production';
    c.header('x-content-type-options', 'nosniff');
    c.header('x-frame-options', 'DENY');
    c.header('referrer-policy', 'no-referrer');
    c.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (isProd) c.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    if (!isApi) c.header('content-security-policy', CSP_HTML);
    await next();
    if (c.res) {
      const h = c.res.headers;
      if (!h.has('x-content-type-options')) h.set('x-content-type-options', 'nosniff');
      if (!h.has('x-frame-options')) h.set('x-frame-options', 'DENY');
      if (!h.has('referrer-policy')) h.set('referrer-policy', 'no-referrer');
      if (!h.has('permissions-policy')) h.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
      if (isProd && !h.has('strict-transport-security')) h.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
      if ((!isApi || (h.get('content-type') ?? '').includes('text/html')) && !h.has('content-security-policy')) {
        h.set('content-security-policy', CSP_HTML);
      }
    }
  });

  app.use('*', async (c, next) => {
    if (/^\/(?:v1|mcp|admin)(?:\/|$)/.test(c.req.path)) c.header('cache-control', 'no-store');
    if (!(c.req.method === 'GET' && c.req.path === '/v1/health') && !originAuthenticated(c.req.raw.headers)) {
      return send(c, { error: { code: 'UNAUTHORIZED', message: 'Origin authentication required.' } }, 401);
    }
    await next();
  });

  // Sanctioned regions are refused on data endpoints; unauthenticated health ignores forwarded headers.
  app.use('/v1/*', async (c, next) => {
    const country = c.req.method === 'GET' && c.req.path === '/v1/health' && !originAuthenticated(c.req.raw.headers)
      ? null : countryFromHeaders(c.req.raw.headers);
    if (country && (SANCTIONED as readonly string[]).includes(country)) {
      return send(c, { error: { code: 'REGION_BLOCKED', message: 'This service is not available in your region.' } }, 451);
    }
    await next();
  });

  app.use('/v1/*', customerOrigin(env));

  app.use('/v1/*', async (c, next) => {
    if (c.req.method === 'POST' && c.req.raw.body) {
      const reader = c.req.raw.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      let bytes = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 64 * 1024) {
          void reader.cancel().catch(() => {});
          return send(c, { error: { code: 'REQUEST_TOO_LARGE', message: 'Request body exceeds 64 KiB.' } }, 413);
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
      c.req.raw = new Request(c.req.raw, { method: 'POST', body: text });
    }
    await next();
  });

  app.use('/v1/*', async (c, next) => {
    if (env().DATA_ONLY || c.req.method !== 'POST' || !(/^\/v1\/build$|^\/v1\/build\/[^/]+\/(?:refresh|finalize)$/.test(c.req.path))) return next();
    if (tradingInFlight >= 8 || !rateLimit(tradingBuckets, clientIp(c), 120)) {
      c.header('retry-after', '2');
      return send(c, { error: { code: 'RATE_LIMITED', message: 'Too many trading requests; try again shortly.' } }, 429);
    }
    tradingInFlight++;
    try { await next(); } finally { tradingInFlight--; }
  });

  // Data-only mode retains read-only build history, but no trading actions.
  const TRADING_PATHS = [/^\/v1\/build/, /^\/v1\/attestation/];
  app.use('/v1/*', async (c, next) => {
    const buildStatus = c.req.method === 'GET' && /^\/v1\/build\/[^/]+$/.test(c.req.path);
    if (env().DATA_ONLY && !buildStatus && TRADING_PATHS.some((r) => r.test(c.req.path))) {
      return send(c, { error: { code: 'DATA_ONLY', message: 'Kerb is running as an information service; trading is not available.' } }, 404);
    }
    await next();
  });

  app.use('/v1/*', async (c, next) => {
    c.header('cache-control', 'no-store');
    if (c.req.method === 'POST') {
      const text = await c.req.raw.clone().text();
      rejectKeyMaterial(text);
    }
    await next();
  });

  // No tools or streaming proxy. Only a validated intent or short explanation leaves the API.
  app.post('/v1/ai', async (c) => {
    const e = env();
    if (!e.DATA_ONLY || !e.KERB_AI_ENABLED || !e.PPQ_API_KEY) {
      return send(c, { error: { code: 'NOT_FOUND', message: 'Unknown endpoint.' } }, 404);
    }
    const request = c.req.raw;
    const url = new URL(request.url);
    if (url.search || request.headers.get('origin') !== url.origin ||
        !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '')) {
      return send(c, { error: { code: 'ORIGIN_DENIED', message: 'Use the Kerb dashboard.' } }, 403);
    }
    const parsed = askSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return send(c, { error: { code: 'INVALID_QUESTION', message: 'Ask a short question without private details.' } }, 400);
    const release = rateLimit(aiBuckets, clientIp(c), 6) && acquire(e.KERB_AI_DAILY_LIMIT);
    if (!release) {
      c.header('retry-after', '60');
      return send(c, { error: { code: 'AI_LIMIT', message: 'Kerb AI has reached a request limit. Try later.' } }, 429);
    }
    try {
      return send(c, await assistant(parsed.data, e.PPQ_API_KEY, e.MAX_TRADE_USD, request.signal));
    } catch {
      return send(c, { error: { code: 'AI_UNAVAILABLE', message: 'Kerb AI could not verify a reply. Try again.' } }, 503);
    } finally { release(); }
  });

  /** GET /v1/health: read service mode and chain health; origin authentication is not required. */
  app.get('/v1/health', async (c) => {
    const hasAuth = c.req.raw.headers.has('authorization');
    const monitor = hasAuth && rateLimit(buckets, `monitor-health:${clientIp(c)}`, 30)
      ? activityHint(c.req.raw.headers, env().KERB_MONITOR_ACTIVITY_TOKEN)
      : undefined;
    if (monitor) {
      c.header('cache-control', 'private, no-store');
      c.header('vary', 'Authorization, X-Kerb-Probe');
    }
    return send(c, {
      ok: true, chainId: RHC_CHAIN_ID, registryGeneratedAt: getRegistry().generatedAt,
      mode: env().DATA_ONLY ? 'data' : 'trade', commit: buildCommit, ...buildEvidence,
      receiptSigner: null, monitor,
    });
  });

  // The monitor needs one timestamp. Avoid loading either issuer's passport or querying contracts.
  app.get('/v1/tickers/TSLA/reference', async (c) => {
    if (!rateLimit(buckets, `monitor-ref-ip:${clientIp(c)}`, 30)) {
      return send(c, { error: { code: 'RATE_LIMITED', message: 'Slow down' } }, 429);
    }
    if (!monitorAuthorized(c.req.raw.headers, env().KERB_MONITOR_ACTIVITY_TOKEN)) {
      return send(c, { error: { code: 'NOT_FOUND', message: 'Unknown endpoint.' } }, 404);
    }
    if (!rateLimit(buckets, 'monitor-reference', 6)) return send(c, { error: { code: 'RATE_LIMITED', message: 'Slow down' } }, 429);
    const ref = await getShareMark('TSLA');
    return send(c, { ticker: 'TSLA', reference: ref ? { staleSeconds: ref.staleSeconds } : null });
  });

  /** GET /v1/config: read chain, fee, routing, limit and profile configuration. */
  app.get('/v1/config', async (c) => {
    const e = env();
    return send(c, {
      mode: e.DATA_ONLY ? 'data' : 'trade',
      chainId: RHC_CHAIN_ID, chainName: 'Robinhood Chain', rpcUrl: RHC_PUBLIC_RPC_URL,
      paymentToken: { symbol: 'USDG', address: ADDR.usdg, decimals: 6 },
      router: ADDR.universalRouter, permit2: ADDR.permit2,
      fee: { bps: effectiveFeeBps(), recipient: e.DATA_ONLY ? null : e.KERB_FEE_RECIPIENT ?? null, token: 'USDG' },
      routingEnabled: !e.DATA_ONLY && e.ROUTING_ENABLED && !(await isPaused()),
      ...(e.DATA_ONLY && e.KERB_AI_ENABLED && e.PPQ_API_KEY ? { kerbAi: true } : {}),
      ...(e.DATA_ONLY && e.CUSTOMER_ORIGIN_ENABLED ? { customerTrading: true } : {}),
      ...(e.KERB_TOKEN_CA ? { tokenCa: e.KERB_TOKEN_CA } : {}),
      maxTradeUsd: e.MAX_TRADE_USD, defaultSlippageBps: e.DEFAULT_SLIPPAGE_BPS, quoteTtlMs: QUOTE_TTL_MS,
      receiptSigner: e.DATA_ONLY ? null : await configuredReceiptSigner(),
      rulesVersion: RULES_VERSION, testerMode: testerMode(),
    });
  });

  /** GET /v1/stats: reproducible live trade counters backed by settled on-chain receipts. */
  app.get('/v1/stats', async (c) => {
    if (!rateLimit(buckets, `stats:${clientIp(c)}`, 30)) return send(c, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, 429);
    const e = env();
    const stats = e.DATA_ONLY
      ? { settledTrades: 0, distinctWallets: 0, volumeUsdg: '0', firstBlock: null, latestBlock: null, latestReceiptAt: null, recentTxHashes: [], recentReceipts: [] }
      : await getTradeStats();
    return send(c, {
      chainId: RHC_CHAIN_ID,
      router: ADDR.universalRouter,
      usdg: ADDR.usdg,
      mode: e.DATA_ONLY ? 'data' : 'trade',
      routingEnabled: !e.DATA_ONLY && e.ROUTING_ENABLED && !(await isPaused()),
      ...stats,
      verification: {
        explorerBaseUrl: 'https://robin.etherscan.io/tx/',
        query: 'Filter Robinhood Chain 4663 transactions matching recentTxHashes against Universal Router and verify each signed receipt via /v1/receipts/:id (accepting receipt id, build id, or tx hash).',
      },
    });
  });

  app.get('/v1/marks/:ticker', async (c) => {
    if (!env().DATA_ONLY) return send(c, { error: { code: 'NOT_FOUND', message: 'Unknown endpoint.' } }, 404);
    if (!rateLimit(buckets, 'mark:' + clientIp(c), 10))
      return send(c, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, 429);
    z.object({}).strict().parse(c.req.query());
    const ticker = z.enum(markTickers).parse(c.req.param('ticker').toUpperCase());
    if (!getTicker(ticker)) return send(c, { error: { code: 'TICKER_NOT_ENABLED', message: 'Unavailable' } }, 404);
    const [estimate, recent] = await Promise.all([readMark(ticker), recentMarks(ticker)]);
    return send(c, markSchema.parse({ estimate, recent }));
  });

  /** GET /v1/assets: list enabled assets, optionally filtered by catalog query parameters. */
  app.get('/v1/assets', (c) => {
    const query = c.req.queries();
    if (Object.values(query).some((values) => values.length !== 1)) {
      return send(c, { error: { code: 'BAD_REQUEST', message: 'Catalog filters must not be repeated' } }, 400);
    }
    const filters = catalogFilters.parse(Object.fromEntries(Object.entries(query).map(([key, values]) => [key, values[0] || undefined])));
    return send(c, {
      tickers: filteredTickers(filters).map((t) => ({
        ticker: t.ticker, name: t.name, isin: t.isin,
        listings: t.listings.map((l) => ({ listingId: listingId(l), issuer: l.issuer, symbol: l.symbol, address: l.address, decimals: l.decimals, conversion: l.conversion, verified: l.verified })),
      })),
    });
  });

  /** Prices only. Never extend the issuer, approval or execution catalogs with these rows. */
  app.get('/v1/reference-catalog', async (c) => {
    if (!env().DATA_ONLY) return send(c, { error: { code: 'NOT_FOUND', message: 'Unknown endpoint.' } }, 404);
    if (Object.keys(c.req.query()).length) return send(c, { error: { code: 'BAD_REQUEST', message: 'No parameters accepted.' } }, 400);
    if (!rateLimit(buckets, 'references:' + clientIp(c), 25)) {
      return send(c, { error: { code: 'RATE_LIMITED', message: 'Please try again shortly.' } }, 429);
    }
    const data = await references();
    return data ? send(c, data) : send(c, { error: { code: 'REFERENCE_UNAVAILABLE', message: 'Reference directory unavailable.' } }, 503);
  });

  /** GET /v1/quote: compare routes; amount is USD for buys and underlying shares for sells.
   * Quotes with routes are stored in trade mode; chain reads and per-IP rate limits apply. */
  app.get('/v1/quote', async (c) => {
    if (!rateLimit(buckets, clientIp(c), 30)) return send(c, { error: { code: 'RATE_LIMITED', message: 'too many quotes; slow down' } }, 429);
    const q = z.object({
      ticker: z.string().min(1).max(10), side: z.enum(['buy', 'sell']), amount: z.string().max(32).regex(/^\d+(\.\d+)?$/),
      slippageBps: z.coerce.number().int().optional(),
    }).parse(c.req.query());
    const quote = await getQuote(q);
    if (!env().DATA_ONLY && quote.routes.length > 0) await saveQuote(quote, countryFromHeaders(c.req.raw.headers));
    return send(c, quote);
  });

  // No quote persistence, wallet, transaction, route ID or user-supplied provider URL.
  app.get('/v1/markets', async (c) => {
    if (!rateLimit(marketBuckets, clientIp(c), 30)) return send(c, { error: { code: 'RATE_LIMITED', message: 'Slow down' } }, 429);
    const result = await compareMarkets(comparisonInput.parse(c.req.query()));
    return result ? send(c, result) : send(c, { error: { code: 'TICKER_NOT_ENABLED', message: 'Market unavailable' } }, 404);
  });

  /** GET /v1/board: read the rate-limited cross-issuer comparison board. */
  app.get('/v1/board', async (c) => {
    if (!rateLimit(buckets, `board:${clientIp(c)}`, 20)) return send(c, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, 429);
    return send(c, await getBoard());
  });

  /** GET /v1/depth/:ticker: read rate-limited liquidity estimates at USD trade sizes. */
  app.get('/v1/depth/:ticker', async (c) => {
    if (!rateLimit(buckets, `depth:${clientIp(c)}`, 20)) return send(c, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, 429);
    return send(c, await getDepth(c.req.param('ticker')));
  });

  const gapIndex = gapIndexReader();
  app.get('/v1/history/gap-index', async (c) => {
    if (!rateLimit(buckets, 'gap-index:' + clientIp(c), 12))
      return send(c, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, 429);
    z.object({}).strict().parse(c.req.query());
    return send(c, await gapIndex());
  });

  /** GET /v1/history/:ticker: read stored premium history with optional time window and interval. */
  app.get('/v1/history/:ticker', async (c) => {
    const q = z.object({
      from: z.string().datetime().optional(), to: z.string().datetime().optional(),
      interval: z.enum(['1m', '5m', '1h', '1d']).optional(), issuers: z.literal('all').optional(),
    }).parse(c.req.query());
    return send(c, await getPremiumHistory({ ticker: c.req.param('ticker').toUpperCase(), ...q }));
  });

  /** GET /v1/history/:ticker/stats: read premium statistics for an optional 1–180 day window. */
  app.get('/v1/history/:ticker/stats', async (c) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(180).optional() }).parse(c.req.query());
    return send(c, await getPremiumStats(c.req.param('ticker').toUpperCase(), days));
  });

  /** GET /v1/tickers/:ticker/passports: read issuer token profiles and reference share price. */
  app.get('/v1/tickers/:ticker/passports', async (c) => {
    const ticker = c.req.param('ticker').toUpperCase();
    const [passports, ref] = await Promise.all([getTickerPassports(ticker), getShareMark(ticker)]);
    return send(c, { ticker, reference: ref ? { mid: ref.mid.toString(), bid: ref.bid.toString(), ask: ref.ask.toString(), staleSeconds: ref.staleSeconds } : null, passports });
  });

  /** GET /v1/passports/:listingId: read one issuer token profile. */
  app.get('/v1/passports/:listingId', async (c) => send(c, await getPassport(c.req.param('listingId'))));

  /** GET /v1/corporate-actions: read events with optional ticker, since and limit filters. */
  app.get('/v1/corporate-actions', async (c) => {
    const q = z.object({ ticker: z.string().max(12).optional(), since: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(500).optional() }).parse(c.req.query());
    return send(c, await getCorporateActions(q));
  });

  /** /mcp: mount the authenticated, read-only MCP information service. */
  app.route('/mcp', createMcpApp());

  /** GET /v1/eligibility: read region, routing, legal-gate and optional wallet tester status. */
  app.get('/v1/eligibility', async (c) => {
    const e = env();
    const w = c.req.query('wallet');
    const wallet = w && isAddress(w) ? (getAddress(w) as Address) : null;
    let country: string | null;
    let testerApproved: boolean | null = null;
    try {
      country = resolveCountry(countryFromHeaders(c.req.raw.headers), wallet);
      if (testerMode()) testerApproved = !!wallet;
    } catch (err) {
      if (!(err instanceof TesterError)) throw err;
      country = null; testerApproved = false;
    }
    const known = !!country && knownRegion(country);
    const excluded = known && excludedForBuild().has(country!);
    const gates = await activeLegalGates();
    const regionOpen = known && gates.some((g) => g.allowed_regions.map((r) => r.toUpperCase()).includes(country!));
    const paused = await isPaused();
    return send(c, {
      country, regionKnown: known, regionExcluded: excluded,
      routingEnabled: !e.DATA_ONLY && e.ROUTING_ENABLED, paused, legalSignOffCoversRegion: regionOpen,
      canTrade: !e.DATA_ONLY && e.ROUTING_ENABLED && !paused && known && !excluded && regionOpen,
      testerMode: testerMode(), testerApproved,
      rulesVersion: RULES_VERSION,
    });
  });

  /** POST /v1/attestation/typed-data: prepare eligible wallet attestation data for owner signing. */
  app.post('/v1/attestation/typed-data', async (c) => {
    const { wallet } = z.object({ wallet: addr }).parse(await c.req.json());
    let country: string | null;
    try { country = resolveCountry(countryFromHeaders(c.req.raw.headers), wallet as Address); }
    catch (err) { if (err instanceof TesterError) throw new GateError(err.code, err.message, err.status); throw err; }
    if (!country || !knownRegion(country)) throw new GateError('ELIGIBILITY_GEO_UNKNOWN', 'Your region could not be determined.');
    if (excludedForBuild().has(country)) throw new GateError('ELIGIBILITY_GEO_EXCLUDED', 'This product is not offered in your region.');
    if (!env().ROUTING_ENABLED || await isPaused() || !(await activeLegalGates()).some(g => g.allowed_regions.some(r => r.toUpperCase() === country))) {
      throw new GateError('ROUTING_DISABLED', 'Trading is not enabled for this region.');
    }
    return send(c, attestationTypedData(wallet, country));
  });

  /** POST /v1/build: gate and persist a build and audit record; return owner action steps, not a broadcast. */
  app.post('/v1/build', async (c) => {
    const body = z.object({ quoteId: z.string(), routeId: z.string(), wallet: addr, attestation: attestationSchema }).parse(await c.req.json());
    const gate = await checkExecutionGate({ country: countryFromHeaders(c.req.raw.headers), wallet: body.wallet, attestation: body.attestation });
    const quote = await getQuoteById(body.quoteId);
    if (!quote) throw new BuildError('QUOTE_NOT_FOUND', 'unknown quote', 404);
    if (!(Date.parse(quote.expiresAt) > Date.now())) throw new BuildError('QUOTE_EXPIRED', 'quote expired; request a fresh one', 409);
    const opt = quote.routes.find((r) => r.routeId === body.routeId);
    if (!opt) throw new BuildError('ROUTE_NOT_FOUND', 'route not in this quote', 404);
    const b = newBuild({ quoteId: quote.quoteId, opt, side: quote.side, user: body.wallet, eligibilitySnapshot: gate.snapshot, ttlMs: 30 * 60_000 });
    const { build, steps } = await prepareSteps(b);
    let all = steps;
    if (build.status === 'ready') {
      const fin = await finalizeSwap(build, null);
      all = [fin.step];
    }
    await saveBuild(build);
    await audit(`wallet:${body.wallet}`, 'build', { buildId: build.buildId, quoteId: quote.quoteId, country: gate.country });
    return send(c, { buildId: build.buildId, status: build.status, steps: all, expiresAt: build.expiresAt, recipientStatus: build.status === 'ready' ? 'simulation_passed' : 'unknown' });
  });

  /** POST /v1/build/:id/refresh: recheck and persist steps after owner approval; does not broadcast. */
  app.post('/v1/build/:id/refresh', async (c) => {
    const body = z.object({ attestation: attestationSchema }).parse(await c.req.json());
    const b = await getBuild(c.req.param('id'));
    if (!b) throw new BuildError('BUILD_NOT_FOUND', 'unknown build', 404);
    if (Date.parse(b.expiresAt) < Date.now()) throw new BuildError('BUILD_EXPIRED', 'build expired; request a fresh quote', 409);
    if (b.status === 'submitted') throw new BuildError('ALREADY_SUBMITTED', 'this build was already submitted', 409);
    const previous = structuredClone(b);
    await checkExecutionGate({ country: countryFromHeaders(c.req.raw.headers), wallet: b.user, attestation: body.attestation });
    const { build, steps } = await prepareSteps(b);
    let all = steps;
    if (build.status === 'ready') all = [(await finalizeSwap(build, null)).step];
    await saveBuild(build, previous);
    return send(c, { buildId: build.buildId, status: build.status, steps: all, recipientStatus: build.status === 'ready' ? 'simulation_passed' : 'unknown' });
  });

  /** POST /v1/build/:id/finalize: persist a simulated swap step using an optional owner permit signature. */
  app.post('/v1/build/:id/finalize', async (c) => {
    const body = z.object({ permitSignature: hex.nullable().optional(), attestation: attestationSchema }).parse(await c.req.json());
    const b = await getBuild(c.req.param('id'));
    if (!b) throw new BuildError('BUILD_NOT_FOUND', 'unknown build', 404);
    if (Date.parse(b.expiresAt) < Date.now()) throw new BuildError('BUILD_EXPIRED', 'build expired; request a fresh quote', 409);
    if (b.status === 'submitted') throw new BuildError('ALREADY_SUBMITTED', 'this build was already submitted', 409);
    const previous = structuredClone(b);
    await checkExecutionGate({ country: countryFromHeaders(c.req.raw.headers), wallet: b.user, attestation: body.attestation });
    const { build, step } = await finalizeSwap(b, body.permitSignature ?? null);
    await saveBuild(build, previous);
    return send(c, { buildId: build.buildId, status: build.status, steps: [step], recipientStatus: 'simulation_passed' });
  });

  /** POST /v1/build/:id/submission: record an already-broadcast transaction hash for tracking, not finality. */
  app.post('/v1/build/:id/submission', async (c) => {
    if (!rateLimit(submissionBuckets, clientIp(c), 30)) {
      c.header('retry-after', '2');
      return send(c, { error: { code: 'RATE_LIMITED', message: 'Too many submission reports; try again shortly.' } }, 429);
    }
    const { txHash } = z.object({ txHash: z.string().refine((h) => isHash(h)) }).parse(await c.req.json());
    const sub = await reportSubmission(c.req.param('id'), txHash as Hex);
    return send(c, { submissionId: sub.id, status: sub.status, txHash: sub.tx_hash, detail: publicSubmissionDetail(sub.detail) });
  });

  /** GET /v1/build/:id: read build, tracked submissions and any signed receipt; verify receipts independently. */
  app.get('/v1/build/:id', async (c) => {
    const b = await getBuild(c.req.param('id'));
    if (!b) throw new BuildError('BUILD_NOT_FOUND', 'unknown build', 404);
    const subs = await submissionsForBuild(b.buildId);
    const receipt = await getReceipt(b.buildId);
    return send(c, {
      build: { buildId: b.buildId, status: b.status, side: b.side, listingId: b.listingId, totalIn: b.totalIn, minOut: b.minOut, feeBps: b.feeBps, payloadHash: b.payloadHash, expiresAt: b.expiresAt },
      submissions: subs.map((s) => ({ id: s.id, txHash: s.tx_hash, status: s.status, detail: publicSubmissionDetail(s.detail), blockNumber: s.block_number, reconciliation: s.reconciliation })),
      receipt: receipt ? { id: receipt.id, body: receipt.body, bodyHash: receipt.body_hash, signer: receipt.signer, signature: receipt.signature } : null,
    });
  });

  /** GET /v1/receipts/:id: read a signed receipt; signature verification alone does not establish chain finality. */
  app.get('/v1/receipts/:id', async (c) => {
    const r = await getReceipt(c.req.param('id'));
    if (!r) return send(c, { error: { code: 'NOT_FOUND', message: 'unknown receipt' } }, 404);
    return send(c, {
      id: r.id, body: r.body, bodyHash: r.body_hash, signer: r.signer, signature: r.signature,
      verify: 'viem.verifyMessage({ address: signer, message: { raw: bodyHash }, signature }) and bodyHash == keccak256(canonicalJson(body))',
    });
  });

  // ---- admin (operator only)
  const admin = new Hono();
  admin.use('*', async (c, next) => {
    if (!rateLimit(adminBuckets, clientIp(c), 20)) {
      c.header('retry-after', '3');
      return send(c, { error: { code: 'RATE_LIMITED', message: 'Too many admin requests; try again shortly.' } }, 429);
    }
    const path = c.req.path;
    const known = (c.req.method === 'POST' && (path === '/admin/pause' || path === '/admin/legal-gate'))
      || (c.req.method === 'GET' && path === '/admin/legal-gate')
      || (c.req.method === 'DELETE' && /^\/admin\/legal-gate\/[^/]+$/.test(path));
    if (!known) return send(c, { error: { code: 'NOT_FOUND', message: 'unknown API endpoint' } }, 404);
    const token = env().ADMIN_TOKEN;
    const auth = c.req.header('authorization') ?? '';
    const got = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token || !got || !timingSafeEq(got, token)) return send(c, { error: { code: 'UNAUTHORIZED', message: 'admin token required' } }, 401);
    await next();
  });
  /** POST /admin/pause: operator writes the execution pause setting and audit record. */
  admin.post('/pause', async (c) => {
    const { paused, reason } = z.object({ paused: z.boolean(), reason: z.string().max(200).optional() }).parse(await c.req.json());
    await setSetting('execution', { paused, reason: reason ?? null, at: new Date().toISOString() });
    await audit('admin', paused ? 'pause' : 'unpause', { reason });
    return send(c, { paused });
  });
  /** GET /admin/legal-gate: operator reads active legal approvals. */
  admin.get('/legal-gate', async (c) => send(c, { gates: await activeLegalGates() }));
  /** POST /admin/legal-gate: operator records an approval for non-excluded regions. */
  admin.post('/legal-gate', async (c) => {
    const g = z.object({
      allowedRegions: z.array(z.string().regex(/^[a-z]{2}$/i).transform((s) => s.toUpperCase()).refine((s) => knownRegion(s))).min(1),
      opinionHash: z.string().regex(/^[0-9a-f]{64}$/), signedBy: z.string().min(2).max(60),
    }).parse(await c.req.json());
    const excluded = excludedForBuild();
    const bad = g.allowedRegions.filter((r) => excluded.has(r));
    if (bad.length) throw new GateError('REGION_EXCLUDED', `cannot open excluded regions: ${bad.join(',')}`, 400);
    const id = await addLegalGate(g);
    return send(c, { id });
  });
  /** DELETE /admin/legal-gate/:id: operator revokes an active approval. */
  admin.delete('/legal-gate/:id', async (c) => {
    const id = c.req.param('id');
    if (!await revokeLegalGate(id)) throw new GateError('LEGAL_GATE_NOT_FOUND', 'No active approval with that ID.', 404);
    return send(c, { revoked: id });
  });
  app.route('/admin', admin);

  app.all('/v1', (c) => send(c, { error: { code: 'NOT_FOUND', message: 'unknown API endpoint' } }, 404));
  app.all('/admin', (c) => send(c, { error: { code: 'NOT_FOUND', message: 'unknown API endpoint' } }, 404));
  app.all('/v1/*', (c) => send(c, { error: { code: 'NOT_FOUND', message: 'unknown API endpoint' } }, 404));
  app.all('/admin/*', (c) => send(c, { error: { code: 'NOT_FOUND', message: 'unknown API endpoint' } }, 404));
  app.use('/*', serveStatic({ root: './frontend/dist' }));
  app.get('*', serveStatic({ path: './frontend/dist/index.html' }));
  return app;
}

function timingSafeEq(a: string, b: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}
