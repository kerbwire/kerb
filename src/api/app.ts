import { Hono, type Context } from 'hono';
import { serveStatic } from 'hono/bun';
import { getAddress, isAddress, isHash, type Address, type Hex } from 'viem';
import { z } from 'zod';
import { env, effectiveFeeBps } from '../config/env';
import { getBoard } from '../quote/board';
import { getDepth } from '../quote/depth';
import { getPremiumHistory, getPremiumStats, HistoryError } from '../history/history';
import { createMcpApp } from '../mcp/server';
import { getPassport, getTickerPassports, PassportError } from '../passport/passport';
import { getCorporateActions, CorpActionsError } from '../corpactions/corpactions';
import { getShareMark } from '../marks/robinhood';
import { ADDR, RHC_CHAIN_ID } from '../config/constants';
import { enabledTickers, getRegistry, listingId } from '../config/registry';
import { getQuote, QuoteError, QUOTE_TTL_MS } from '../quote/engine';
import { BuildError, finalizeSwap, newBuild, prepareSteps } from '../build/builder';
import { checkExecutionGate, countryFromHeaders, GateError, isPaused } from '../eligibility/gate';
import { resolveCountry, testerMode, TesterError } from '../eligibility/testers';
import { attestationTypedData, type AttestationMessage } from '../eligibility/attestation';
import { excludedForBuild, RULES_VERSION, SANCTIONED, UNKNOWN_COUNTRIES } from '../eligibility/rules';
import { activeLegalGates, addLegalGate, audit, getBuild, getQuoteById, getReceipt, revokeLegalGate, saveBuild, saveQuote, setSetting, submissionsForBuild } from '../db/repo';
import { reportSubmission, SubmitError } from '../tracker/tracker';
import { receiptSigner } from '../receipts/signer';
import { rejectKeyMaterial } from './keyguard';

const replacer = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
const send = (c: Context, data: unknown, status = 200) =>
  c.body(JSON.stringify(data, replacer), status as any, { 'content-type': 'application/json; charset=utf-8' });

const addr = z.string().refine(isAddress).transform((a) => getAddress(a) as Address);
const hex = z.string().regex(/^0x[0-9a-fA-F]*$/).transform((h) => h as Hex);
const attestationSchema = z.object({
  message: z.object({
    wallet: addr, country: z.string().max(4), notUSPerson: z.boolean(), notInExcludedJurisdiction: z.boolean(),
    rulesVersion: z.string().max(64), issuedAt: z.union([z.string(), z.number()]).transform((v) => BigInt(v)),
    expiresAt: z.union([z.string(), z.number()]).transform((v) => BigInt(v)), nonce: z.string().max(64),
  }),
  signature: hex,
}).nullable().optional();

// --- tiny per-IP token bucket (quotes hit the chain several times each)
const buckets = new Map<string, { tokens: number; at: number }>();
function rateLimit(ip: string, perMin: number): boolean {
  const now = Date.now();
  const b = buckets.get(ip) ?? { tokens: perMin, at: now };
  b.tokens = Math.min(perMin, b.tokens + ((now - b.at) / 60_000) * perMin);
  b.at = now;
  if (b.tokens < 1) { buckets.set(ip, b); return false; }
  b.tokens -= 1; buckets.set(ip, b); return true;
}
const clientIp = (c: Context) => c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local';

export function createApp() {
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof QuoteError || err instanceof BuildError || err instanceof GateError || err instanceof SubmitError) {
      return send(c, { error: { code: err.code, message: err.message } }, (err as any).status ?? 400);
    }
    if (err instanceof PassportError || err instanceof CorpActionsError) {
      return send(c, { error: { code: err.code, message: err.message } }, /UNKNOWN/.test(err.code) ? 404 : 400);
    }
    if (err instanceof HistoryError) return send(c, { error: { code: err.code, message: err.message } }, err.code === 'UNKNOWN_TICKER' ? 404 : 400);
    if (err instanceof z.ZodError) return send(c, { error: { code: 'BAD_REQUEST', message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') } }, 400);
    const name = (err as any)?.name ?? '';
    if (/HttpRequestError|TimeoutError|RpcRequestError|LimitExceeded|InternalRpcError|ResourceUnavailable/.test(name) || /fetch failed|ECONNRESET|429/.test(String((err as any)?.message))) {
      console.error('[api] provider', name, (err as any)?.shortMessage ?? (err as Error).message);
      return send(c, { error: { code: 'PROVIDER_UNAVAILABLE', message: 'A blockchain data provider is not responding. Nothing was sent; try again shortly.' } }, 503);
    }
    console.error('[api]', err);
    return send(c, { error: { code: 'INTERNAL', message: 'internal error' } }, 500);
  });

  // Sanctioned regions are refused on every endpoint, data included.
  app.use('/v1/*', async (c, next) => {
    const country = countryFromHeaders(c.req.raw.headers);
    if (country && (SANCTIONED as readonly string[]).includes(country)) {
      return send(c, { error: { code: 'REGION_BLOCKED', message: 'This service is not available in your region.' } }, 451);
    }
    await next();
  });

  // Data-only mode: trading endpoints do not exist.
  const TRADING_PATHS = [/^\/v1\/build/, /^\/v1\/attestation/];
  app.use('/v1/*', async (c, next) => {
    if (env().DATA_ONLY && TRADING_PATHS.some((r) => r.test(c.req.path))) {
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

  app.get('/v1/health', async (c) => send(c, {
    ok: true, chainId: RHC_CHAIN_ID, registryGeneratedAt: getRegistry().generatedAt,
    mode: env().DATA_ONLY ? 'data' : 'trade',
    receiptSigner: env().DATA_ONLY ? null : await Promise.resolve().then(() => receiptSigner().address()).catch(() => null),
  }));

  app.get('/v1/config', async (c) => {
    const e = env();
    return send(c, {
      mode: e.DATA_ONLY ? 'data' : 'trade',
      chainId: RHC_CHAIN_ID, chainName: 'Robinhood Chain', rpcUrl: 'https://rpc.mainnet.chain.robinhood.com',
      paymentToken: { symbol: 'USDG', address: ADDR.usdg, decimals: 6 },
      router: ADDR.universalRouter, permit2: ADDR.permit2,
      fee: { bps: effectiveFeeBps(), recipient: e.DATA_ONLY ? null : e.KERB_FEE_RECIPIENT ?? null, token: 'USDG' },
      routingEnabled: e.ROUTING_ENABLED && !(await isPaused()),
      maxTradeUsd: e.MAX_TRADE_USD, defaultSlippageBps: e.DEFAULT_SLIPPAGE_BPS, quoteTtlMs: QUOTE_TTL_MS,
      rulesVersion: RULES_VERSION, testerMode: testerMode(),
    });
  });

  app.get('/v1/assets', (c) => send(c, {
    tickers: enabledTickers().map((t) => ({
      ticker: t.ticker, name: t.name, isin: t.isin,
      listings: t.listings.map((l) => ({ listingId: listingId(l), issuer: l.issuer, symbol: l.symbol, address: l.address, decimals: l.decimals, conversion: l.conversion, verified: l.verified })),
    })),
  }));

  app.get('/v1/quote', async (c) => {
    if (!rateLimit(clientIp(c), 30)) return send(c, { error: { code: 'RATE_LIMITED', message: 'too many quotes; slow down' } }, 429);
    const q = z.object({
      ticker: z.string().min(1).max(10), side: z.enum(['buy', 'sell']), amount: z.string().regex(/^\d+(\.\d+)?$/),
      slippageBps: z.coerce.number().int().optional(),
    }).parse(c.req.query());
    const quote = await getQuote(q);
    await saveQuote(quote, countryFromHeaders(c.req.raw.headers));
    return send(c, quote);
  });

  app.get('/v1/board', async (c) => {
    if (!rateLimit(`board:${clientIp(c)}`, 20)) return send(c, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, 429);
    return send(c, await getBoard());
  });

  app.get('/v1/depth/:ticker', async (c) => {
    if (!rateLimit(`depth:${clientIp(c)}`, 20)) return send(c, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, 429);
    return send(c, await getDepth(c.req.param('ticker')));
  });

  app.get('/v1/history/:ticker', async (c) => {
    const q = z.object({
      from: z.string().datetime().optional(), to: z.string().datetime().optional(),
      interval: z.enum(['1m', '5m', '1h', '1d']).optional(),
    }).parse(c.req.query());
    return send(c, await getPremiumHistory({ ticker: c.req.param('ticker').toUpperCase(), ...q }));
  });

  app.get('/v1/history/:ticker/stats', async (c) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(180).optional() }).parse(c.req.query());
    return send(c, await getPremiumStats(c.req.param('ticker').toUpperCase(), days));
  });

  app.get('/v1/tickers/:ticker/passports', async (c) => {
    const ticker = c.req.param('ticker').toUpperCase();
    const [passports, ref] = await Promise.all([getTickerPassports(ticker), getShareMark(ticker)]);
    return send(c, { ticker, reference: ref ? { mid: ref.mid.toString(), bid: ref.bid.toString(), ask: ref.ask.toString(), staleSeconds: ref.staleSeconds } : null, passports });
  });

  app.get('/v1/passports/:listingId', async (c) => send(c, await getPassport(c.req.param('listingId'))));

  app.get('/v1/corporate-actions', async (c) => {
    const q = z.object({ ticker: z.string().max(12).optional(), since: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(500).optional() }).parse(c.req.query());
    return send(c, await getCorporateActions(q));
  });

  app.route('/mcp', createMcpApp());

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
    const known = !!country && !UNKNOWN_COUNTRIES.has(country);
    const excluded = known && excludedForBuild().has(country!);
    const gates = await activeLegalGates();
    const regionOpen = known && gates.some((g) => g.allowed_regions.includes(country!));
    return send(c, {
      country, regionKnown: known, regionExcluded: excluded,
      routingEnabled: e.ROUTING_ENABLED, paused: await isPaused(), legalSignOffCoversRegion: regionOpen,
      canTrade: e.ROUTING_ENABLED && !(await isPaused()) && known && !excluded && regionOpen,
      testerMode: testerMode(), testerApproved,
      rulesVersion: RULES_VERSION,
    });
  });

  app.post('/v1/attestation/typed-data', async (c) => {
    const { wallet } = z.object({ wallet: addr }).parse(await c.req.json());
    let country: string | null;
    try { country = resolveCountry(countryFromHeaders(c.req.raw.headers), wallet as Address); }
    catch (err) { if (err instanceof TesterError) throw new GateError(err.code, err.message, err.status); throw err; }
    if (!country || UNKNOWN_COUNTRIES.has(country)) throw new GateError('ELIGIBILITY_GEO_UNKNOWN', 'Your region could not be determined.');
    if (excludedForBuild().has(country)) throw new GateError('ELIGIBILITY_GEO_EXCLUDED', 'This product is not offered in your region.');
    return send(c, attestationTypedData(wallet, country));
  });

  app.post('/v1/build', async (c) => {
    const body = z.object({ quoteId: z.string(), routeId: z.string(), wallet: addr, attestation: attestationSchema }).parse(await c.req.json());
    const gate = await checkExecutionGate({ country: countryFromHeaders(c.req.raw.headers), wallet: body.wallet, attestation: body.attestation as any });
    const quote = await getQuoteById(body.quoteId);
    if (!quote) throw new BuildError('QUOTE_NOT_FOUND', 'unknown quote', 404);
    if (Date.parse(quote.expiresAt) < Date.now()) throw new BuildError('QUOTE_EXPIRED', 'quote expired; request a fresh one', 409);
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
    return send(c, { buildId: build.buildId, status: build.status, steps: all, expiresAt: build.expiresAt });
  });

  /** Re-check after an approval confirms: returns the remaining steps. */
  app.post('/v1/build/:id/refresh', async (c) => {
    const b = await getBuild(c.req.param('id'));
    if (!b) throw new BuildError('BUILD_NOT_FOUND', 'unknown build', 404);
    if (Date.parse(b.expiresAt) < Date.now()) throw new BuildError('BUILD_EXPIRED', 'build expired; request a fresh quote', 409);
    const { build, steps } = await prepareSteps(b);
    let all = steps;
    if (build.status === 'ready') all = [(await finalizeSwap(build, null)).step];
    await saveBuild(build);
    return send(c, { buildId: build.buildId, status: build.status, steps: all });
  });

  app.post('/v1/build/:id/finalize', async (c) => {
    const body = z.object({ permitSignature: hex.nullable().optional(), attestation: attestationSchema }).parse(await c.req.json());
    const b = await getBuild(c.req.param('id'));
    if (!b) throw new BuildError('BUILD_NOT_FOUND', 'unknown build', 404);
    if (Date.parse(b.expiresAt) < Date.now()) throw new BuildError('BUILD_EXPIRED', 'build expired; request a fresh quote', 409);
    if (b.status === 'submitted') throw new BuildError('ALREADY_SUBMITTED', 'this build was already submitted', 409);
    await checkExecutionGate({ country: countryFromHeaders(c.req.raw.headers), wallet: b.user, attestation: body.attestation as any });
    const { build, step } = await finalizeSwap(b, body.permitSignature ?? null);
    await saveBuild(build);
    return send(c, { buildId: build.buildId, status: build.status, steps: [step] });
  });

  app.post('/v1/build/:id/submission', async (c) => {
    const { txHash } = z.object({ txHash: z.string().refine((h) => isHash(h)) }).parse(await c.req.json());
    const sub = await reportSubmission(c.req.param('id'), txHash as Hex);
    return send(c, { submissionId: sub.id, status: sub.status, txHash: sub.tx_hash });
  });

  app.get('/v1/build/:id', async (c) => {
    const b = await getBuild(c.req.param('id'));
    if (!b) throw new BuildError('BUILD_NOT_FOUND', 'unknown build', 404);
    const subs = await submissionsForBuild(b.buildId);
    const receipt = await getReceipt(b.buildId);
    return send(c, {
      build: { buildId: b.buildId, status: b.status, side: b.side, listingId: b.listingId, totalIn: b.totalIn, minOut: b.minOut, feeBps: b.feeBps, payloadHash: b.payloadHash, expiresAt: b.expiresAt },
      submissions: subs.map((s) => ({ id: s.id, txHash: s.tx_hash, status: s.status, detail: s.detail, blockNumber: s.block_number, reconciliation: s.reconciliation })),
      receipt: receipt ? { id: receipt.id, body: receipt.body, bodyHash: receipt.body_hash, signer: receipt.signer, signature: receipt.signature } : null,
    });
  });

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
    const token = env().ADMIN_TOKEN;
    const got = c.req.header('authorization')?.replace(/^Bearer /, '');
    if (!token || !got || got.length !== token.length || !timingSafeEq(got, token)) return send(c, { error: { code: 'UNAUTHORIZED', message: 'admin token required' } }, 401);
    await next();
  });
  admin.post('/pause', async (c) => {
    const { paused, reason } = z.object({ paused: z.boolean(), reason: z.string().max(200).optional() }).parse(await c.req.json());
    await setSetting('execution', { paused, reason: reason ?? null, at: new Date().toISOString() });
    await audit('admin', paused ? 'pause' : 'unpause', { reason });
    return send(c, { paused });
  });
  admin.get('/legal-gate', async (c) => send(c, { gates: await activeLegalGates() }));
  admin.post('/legal-gate', async (c) => {
    const g = z.object({
      allowedRegions: z.array(z.string().length(2).transform((s) => s.toUpperCase())).min(1),
      opinionHash: z.string().regex(/^[0-9a-f]{64}$/), signedBy: z.string().min(2).max(60),
    }).parse(await c.req.json());
    const excluded = excludedForBuild();
    const bad = g.allowedRegions.filter((r) => excluded.has(r));
    if (bad.length) throw new GateError('REGION_EXCLUDED', `cannot open excluded regions: ${bad.join(',')}`, 400);
    const id = await addLegalGate(g);
    await audit('admin', 'legal_gate_add', { id, ...g });
    return send(c, { id });
  });
  admin.delete('/legal-gate/:id', async (c) => {
    await revokeLegalGate(c.req.param('id'));
    await audit('admin', 'legal_gate_revoke', { id: c.req.param('id') });
    return send(c, { revoked: c.req.param('id') });
  });
  app.route('/admin', admin);

  app.use('/*', serveStatic({ root: './web/dist' }));
  app.get('*', serveStatic({ path: './web/dist/index.html' }));
  return app;
}

function timingSafeEq(a: string, b: string) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
