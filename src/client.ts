import { getAddress, isAddress, keccak256, toHex, verifyMessage, type Address, type Hex } from 'viem';
import { marketsSchema, referenceCatalogSchema, type ReferenceCatalog, type Markets } from './markets/model';
export type { Markets, Offer, ReferenceCatalog, ReferencePrice } from './markets/model';
import { z } from 'zod';

const text = z.string();
const number = z.number().finite();
const tokenDecimals = z.number().int().min(0).max(255);
const nullableText = text.nullable();
const nullableNumber = number.nullable();
const address = z.custom<Address>((v) => typeof v === 'string' && isAddress(v));
const hex = z.custom<Hex>((v) => typeof v === 'string' && /^0x(?:[0-9a-fA-F]{2})*$/.test(v));
const hash = z.custom<Hex>((v) => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v));
const raw = text.regex(/^\d+$/);
const decimal = text.regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i);
const side = z.enum(['buy', 'sell']);
const pending = z.object({ next: decimal, effectiveAt: text }).nullable();
const reference = z.object({ source: text, basis: z.literal('per_share'), bid: decimal, ask: decimal, mid: decimal, generatedAt: text, staleSeconds: number });
const simpleReference = z.object({ mid: decimal, bid: decimal, ask: decimal, staleSeconds: number });

const configSchema = z.object({
  customerTrading: z.boolean().optional(),
  kerbAi: z.literal(true).optional(),
  tokenCa: text.optional(),
  mode: z.enum(['data', 'trade']), chainId: number, chainName: text, rpcUrl: text,
  paymentToken: z.object({ symbol: text, address, decimals: tokenDecimals }), router: address, permit2: address,
  fee: z.object({ bps: number, recipient: address.nullable(), token: text }), routingEnabled: z.boolean(),
  maxTradeUsd: number, defaultSlippageBps: number, quoteTtlMs: number, rulesVersion: text, testerMode: z.boolean(), receiptSigner: address.nullable(),
});
const healthSchema = z.object({
  ok: z.boolean(), chainId: number, registryGeneratedAt: text, mode: z.enum(['data', 'trade']),
  receiptSigner: address.nullable(), commit: text.regex(/^[0-9a-f]{40}$/).nullish(),
  version: text.regex(/^v\d+\.\d+\.\d+$/).nullish(), builtAt: text.datetime().nullish(),
  imageDigest: text.regex(/^sha256:[0-9a-f]{64}$/).nullish(), serverSha256: text.regex(/^[0-9a-f]{64}$/).nullish(),
  staticSha256: text.regex(/^[0-9a-f]{64}$/).nullish(), staticFileCount: number.int().positive().nullish(),
});
const assetListingSchema = z.object({ listingId: text, issuer: z.enum(['robinhood', 'ondo']), symbol: text, address, decimals: tokenDecimals, conversion: z.enum(['erc8056_ui_multiplier', 'ondo_svalue']), verified: z.boolean() });
const assetSchema = z.object({ ticker: text, name: text, isin: text, listings: z.array(assetListingSchema) });
const routeSchema = z.object({
  routeId: text, listingId: text, issuer: z.enum(['robinhood', 'ondo']), symbol: text, token: address, decimals: tokenDecimals,
  routeLabel: text, routeKey: text, tokenIn: address, tokenOut: address,
  totalInRaw: raw, swapInRaw: raw, expectedOutRaw: raw, minOutRaw: raw,
  kerbFee: z.object({ bps: number, raw, usd: decimal, token: address, recipient: address.nullable() }),
  sharesPerToken: decimal, expectedShares: decimal, minShares: decimal, expectedNetUsd: decimal.nullable(), minNetUsd: decimal.nullable(),
  execPricePerShare: decimal, allInPricePerShare: decimal.nullable(), gas: z.object({ units: raw, eth: decimal, usd: decimal.nullable() }),
  premiumBps: nullableNumber, impactBps: nullableNumber, score: decimal.nullable(), flags: z.array(text),
  conversion: z.object({ source: text, readAt: text, normalizationVersion: text, pending }),
});
const quoteSchema = z.object({
  quoteId: text, ticker: text, name: text, side, amount: decimal, slippageBps: number, createdAt: text, expiresAt: text,
  routes: z.array(routeSchema), refusals: z.array(z.object({ listingId: text, symbol: text, issuer: text, code: text, detail: text })),
  reference: reference.nullable(), chainlink: z.array(z.object({ listingId: text, basis: z.literal('per_token'), price: decimal, updatedAt: text, staleSeconds: number })), disclosures: z.array(text),
});
const boardListing = z.object({ listingId: text, symbol: text, issuer: text, sharesPerToken: decimal.nullable(), buyPerShare: decimal.nullable(), sellPerShare: decimal.nullable(), spreadBps: nullableNumber, buyVsRefBps: nullableNumber, sellVsRefBps: nullableNumber, flags: z.array(text), unavailable: nullableText });
const boardRow = z.object({ ticker: text, name: text, reference: reference.nullable(), listings: z.array(boardListing), crossIssuerBuyGapBps: nullableNumber, error: nullableText });
const boardSchema = z.object({ asOf: text, probeUsd: decimal, rows: z.array(boardRow), note: text });
const eligibilitySchema = z.object({ country: nullableText, regionKnown: z.boolean(), regionExcluded: z.boolean(), routingEnabled: z.boolean(), paused: z.boolean(), legalSignOffCoversRegion: z.boolean(), canTrade: z.boolean(), testerMode: z.boolean(), testerApproved: z.boolean().nullable(), rulesVersion: text });
const typedField = z.object({ name: text, type: text });
const attestationMessage = z.object({ wallet: address, country: text, notUSPerson: z.boolean(), notInExcludedJurisdiction: z.boolean(), rulesVersion: text, issuedAt: raw, expiresAt: raw, nonce: text });
const attestationTypedData = z.object({ domain: z.object({ name: text, version: text, chainId: number }), types: z.object({ KerbAttestation: z.array(typedField) }), primaryType: z.literal('KerbAttestation'), message: attestationMessage });
const permitTypedData = z.object({ domain: z.object({ name: text, chainId: number, verifyingContract: address }), types: z.object({ PermitSingle: z.array(typedField), PermitDetails: z.array(typedField) }), primaryType: z.literal('PermitSingle'), message: z.object({ details: z.object({ token: address, amount: raw, expiration: number, nonce: number }), spender: address, sigDeadline: raw }) });
const tx = z.object({ chainId: number, from: address, to: address, data: hex, value: z.literal('0') });
const step = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('approve'), description: text, tx }),
  z.object({ kind: z.literal('permit'), description: text, typedData: permitTypedData }),
  z.object({ kind: z.literal('swap'), description: text, tx: tx.extend({ gas: raw.nullable() }), payloadHash: hash }),
]);
const buildStatus = z.enum(['awaiting_approval', 'awaiting_permit', 'ready', 'submitted', 'expired']);
const buildResponse = z.object({ buildId: text, status: buildStatus, steps: z.array(step), expiresAt: text.optional(), recipientStatus: z.enum(['unknown', 'simulation_passed']) });
const reconciliation = z.object({ ok: z.boolean(), issues: z.array(text), amountIn: raw, amountOut: raw, feeTransferred: raw, minOut: raw, quotedOut: raw.nullable() });
const receiptBody = z.object({
  v: z.literal(1), receiptId: text, status: z.enum(['settled', 'settled_with_discrepancy', 'reverted']), chainId: number,
  txHash: hash, blockNumber: raw, quoteId: text, buildId: text, routeId: text, submissionId: text, wallet: address, side,
  ticker: nullableText, issuer: nullableText, listing: z.object({ id: text, symbol: nullableText, address: address.nullable() }).passthrough(), route: nullableText,
  payloadHash: hash.nullable(), tokenIn: address, tokenOut: address,
  quoted: z.object({ totalIn: raw, expectedOut: raw.nullable(), minOut: raw }).passthrough(),
  actual: z.object({ amountIn: raw, amountOut: raw, issues: z.array(text) }).passthrough().nullable(),
  underlyingShares: decimal.nullable(), usdg: decimal.nullable(), sharesPerToken: decimal.nullable(), normalizationVersion: text,
  fee: z.object({ bps: number, amount: raw, token: address, recipient: address.nullable() }).passthrough(),
  gas: z.object({ used: raw, effectiveGasPrice: raw, ethPaid: decimal }).passthrough(), eligibilitySnapshot: text, issuedAt: text, signer: address,
}).passthrough();
const signedReceipt = z.object({ id: text, body: receiptBody, bodyHash: hash, signer: address, signature: hex, verify: text.optional() }).passthrough();
const buildStatusResponse = z.object({
  build: z.object({ buildId: text, status: buildStatus, side, listingId: text, totalIn: raw, minOut: raw, feeBps: number, payloadHash: hash.nullable(), expiresAt: text }),
  submissions: z.array(z.object({ id: text, txHash: hash, status: text, detail: nullableText, blockNumber: z.union([raw, z.number().int().nonnegative().safe().transform(String)]).nullable(), reconciliation: reconciliation.nullable() })),
  receipt: signedReceipt.nullable(),
});
const submissionResponse = z.object({ submissionId: text, status: text, txHash: hash, detail: nullableText });
const linkedAddress = z.object({ address, explorer: text });
const fact = z.object({ topic: text, text, source: nullableText });
const issuerProfile = z.object({ issuer: z.enum(['robinhood', 'ondo']), name: text, tokenModel: fact, facts: z.array(fact), restrictedRegions: z.object({ countries: z.array(text), rulesVersion: text, note: text }), rightsNote: text, docs: z.array(z.object({ title: text, url: text })), verifiedOn: text });
const supply = z.object({ raw, tokens: decimal }).nullable();
const passport = z.object({
  listingId: text, ticker: text, underlying: z.object({ name: text, isin: text }), listing: assetListingSchema.omit({ listingId: true }).extend({ explorer: text }), issuer: issuerProfile,
  conversion: z.union([z.object({ sharesPerToken: decimal, source: text, readAt: text, pending, paused: z.boolean(), normalizationVersion: text }), z.object({ unavailable: text })]),
  controls: z.discriminatedUnion('issuer', [
    z.object({ issuer: z.literal('robinhood'), totalSupply: supply, issuerStatus: nullableText, tradingCapabilities: z.record(text, z.object({ fractional: text, whole: text })).nullable(), tradableNow: z.boolean().nullable(), chainlink: z.object({ feed: linkedAddress, basis: z.literal('per_token'), schedule: z.literal('us_equities_24/5'), latest: z.object({ feed: address, price: decimal, updatedAt: text, staleSeconds: number }).nullable() }) }),
    z.object({ issuer: z.literal('ondo'), totalSupply: supply, compliance: linkedAddress.nullable(), tokenPauseManager: linkedAddress.nullable(), sValuePaused: z.boolean().nullable() }),
  ]),
  restrictedRegions: z.object({ countries: z.array(text), rulesVersion: text }),
  routes: z.array(z.object({ label: text, side: z.literal('buy'), pools: z.array(z.object({ venue: z.enum(['uniswap-v3', 'uniswap-v4']), address: address.optional(), id: hash.optional(), hooks: address.optional(), feePips: nullableNumber, fee: text })), fee: text })),
  warnings: z.array(text), asOf: text,
});
const passportsSchema = z.object({ ticker: text, reference: simpleReference.nullable(), passports: z.array(passport) });
const historyListing = z.object({ symbol: text, issuer: text, buyPerShare: decimal.nullable(), sellPerShare: decimal.nullable(), buyVsRefBps: nullableNumber, sellVsRefBps: nullableNumber, maxAbsBuyVsRefBps: nullableNumber });
const historySchema = z.object({ ticker: text, interval: z.enum(['1m', '5m', '1h', '1d']), from: text, to: text, points: z.array(z.object({ t: text, session: text, reference: decimal.nullable(), listings: z.array(historyListing) })) });
const depthSchema = z.object({ ticker: text, name: text, asOf: text, reference: simpleReference.nullable(), sizesUsd: z.array(decimal), listings: z.array(z.object({ listingId: text, symbol: text, issuer: text, sharesPerToken: decimal.nullable(), unavailable: nullableText, levels: z.array(z.object({ usd: decimal, buyPerShare: decimal.nullable(), sellPerShare: decimal.nullable(), buyVsRefBps: nullableNumber, sellVsRefBps: nullableNumber, buyImpactBps: nullableNumber, sellImpactBps: nullableNumber, buyRoute: nullableText, sellRoute: nullableText })) })), note: text });
const corporateActionsSchema = z.object({ asOf: text, warnings: z.array(text), events: z.array(z.object({ id: text, ticker: text, symbol: nullableText, issuer: z.enum(['robinhood', 'ondo', 'underlying']), kind: text, status: text, date: nullableText, details: z.record(text, z.unknown()), explanation: text, source: text })) });

export type ApiConfig = z.infer<typeof configSchema>;
export type Health = z.infer<typeof healthSchema>;
export type Asset = z.infer<typeof assetSchema>;
export type AssetListing = z.infer<typeof assetListingSchema>;
export type Quote = z.infer<typeof quoteSchema>;
export type RouteOption = z.infer<typeof routeSchema>;
export type QuoteRequest = { ticker: string; side: 'buy' | 'sell'; amount: string; slippageBps?: number };
export type Board = z.infer<typeof boardSchema>;
export type BoardRow = z.infer<typeof boardRow>;
export type BoardListing = z.infer<typeof boardListing>;
export type Eligibility = z.infer<typeof eligibilitySchema>;
export type AttestationTypedData = z.infer<typeof attestationTypedData>;
export type Attestation = { message: AttestationTypedData['message']; signature: Hex };
export type Step = z.infer<typeof step>;
export type BuildResponse = z.infer<typeof buildResponse>;
export type BuildStatusResponse = z.infer<typeof buildStatusResponse>;
export type SignedReceipt = z.infer<typeof signedReceipt>;
export type ReceiptBody = z.infer<typeof receiptBody>;
export type SubmissionResponse = z.infer<typeof submissionResponse>;
export type Passport = z.infer<typeof passport>;
export type PassportsResponse = z.infer<typeof passportsSchema>;
export type PremiumHistory = z.infer<typeof historySchema>;
export type Depth = z.infer<typeof depthSchema>;
export type CorporateActionsResult = z.infer<typeof corporateActionsSchema>;

/** Validated HTTP access to Kerb; wallet signing and broadcasting remain the owner's responsibility. */
export interface KerbClient {
  /** Read chain, fee, routing and profile configuration. */
  config(): Promise<ApiConfig>;
  /** Read service health and active data or trade mode. */
  health(): Promise<Health>;
  /** List enabled underlying assets and issuer listings. */
  assets(): Promise<{ tickers: Asset[] }>;
  /** Public comparison deployments only. Additional underlying shares without issuer routes. */
  referenceCatalog(signal?: AbortSignal): Promise<ReferenceCatalog>;
  /** Read the cross-issuer comparison board. */
  board(): Promise<Board>;
  /** Non-executable comparisons on other networks. Use the canonical ticker. */
  markets(request: Pick<QuoteRequest, 'ticker' | 'side' | 'amount'>, signal?: AbortSignal): Promise<Markets>;
  /** Request a quote: buy amount is USD; sell amount is underlying shares. Trade mode may persist it. */
  quote(request: QuoteRequest, signal?: AbortSignal): Promise<Quote>;
  /** Read geographic and routing eligibility, optionally for a wallet. */
  eligibility(wallet?: string, signal?: AbortSignal): Promise<Eligibility>;
  /** Request typed data for the wallet owner to sign; this method does not sign it. */
  attestation(wallet: string): Promise<AttestationTypedData>;
  /** Persist a gated build and return wallet-owner approval, permit or transaction steps; does not broadcast. */
  build(body: { quoteId: string; routeId: string; wallet: string; attestation: Attestation | null }): Promise<BuildResponse>;
  /** Recheck and persist a build after owner approval, returning its remaining steps. */
  refresh(id: string, attestation: Attestation | null): Promise<BuildResponse>;
  /** Persist a simulated swap step using an owner-supplied permit signature; does not sign or broadcast. */
  finalize(id: string, permitSignature: Hex | null, attestation: Attestation | null): Promise<BuildResponse>;
  /** Record an owner-broadcast transaction hash for tracking; reporting is not chain finality. */
  report(id: string, txHash: Hex, attestation?: Attestation | null): Promise<SubmissionResponse>;
  /** Read build and submission status and any signed receipt; independently verify the receipt. */
  buildStatus(id: string): Promise<BuildStatusResponse>;
  /** Fetch a signed receipt by ID; use verifyReceipt with a trusted signer before relying on it. */
  receipt(id: string): Promise<SignedReceipt>;
  /** Read issuer token passports and the reference share price for a ticker. */
  passports(ticker: string): Promise<PassportsResponse>;
  /** Read stored premium history for a ticker. */
  history(ticker: string, options?: { interval: PremiumHistory['interval']; from: string; issuers?: 'all' }, signal?: AbortSignal): Promise<PremiumHistory>;
  /** Read estimated liquidity depth at USD sizes for a ticker. */
  depth(ticker: string): Promise<Depth>;
  /** Read corporate actions, optionally filtered by ticker. */
  corporateActions(ticker?: string): Promise<CorporateActionsResult>;
}

/** HTTP or response-validation error, with API code and HTTP status. */
export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number) {
    super(message);
    this.name = 'ApiError';
  }
}
function normalizedAmount(value: string): string | null {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!match) return null;
  const digits = (match[1] + (match[2] ?? '')).replace(/^0+/, '');
  if (!digits) return '0';
  const trimmed = digits.replace(/0+$/, '');
  return `${trimmed}e${BigInt(match[3] ?? '0') - BigInt((match[2] ?? '').length) + BigInt(digits.length - trimmed.length)}`;
}


/** Create a schema-validating client; invalid or mismatched responses raise ApiError. */
export function createKerbClient(baseUrl = '', fetchImpl: typeof fetch = fetch): KerbClient {
  const root = baseUrl.replace(/\/+$/, '');
  async function request<T>(path: string, schema: z.ZodType<T>, options?: { body?: unknown; signal?: AbortSignal }): Promise<T> {
    const response = await fetchImpl(`${root}${path}`, {
      method: options?.body === undefined ? 'GET' : 'POST', signal: options?.signal,
      ...(options?.body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) }),
    });
    const contentType = response.headers.get('content-type') ?? '';
    if (!/^application\/(?:[\w.+-]+\+)?json(?:\s*;|\s*$)/i.test(contentType)) throw new ApiError('INVALID_RESPONSE', 'Server returned a non-JSON response', response.status);
    let payload: unknown;
    try { payload = await response.json(); } catch (error) {
      if (options?.signal?.aborted) throw error;
      throw new ApiError('INVALID_RESPONSE', 'Server returned invalid JSON', response.status);
    }
    const apiError = z.object({ error: z.object({ code: text, message: text }) }).safeParse(payload);
    if (apiError.success) throw new ApiError(apiError.data.error.code, apiError.data.error.message, response.status);
    if (payload !== null && typeof payload === 'object' && 'error' in payload) throw new ApiError('INVALID_RESPONSE', 'Server returned a malformed error', response.status);
    if (!response.ok) throw new ApiError('HTTP_ERROR', `Server returned HTTP ${response.status}`, response.status);
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new ApiError('INVALID_RESPONSE', `Server returned an invalid response for ${path}`, response.status);
    return parsed.data;
  }
  const path = encodeURIComponent;
  return {
    config: () => request('/v1/config', configSchema),
    health: () => request('/v1/health', healthSchema),
    assets: () => request('/v1/assets', z.object({ tickers: z.array(assetSchema) })),
    referenceCatalog: (signal) => request('/v1/reference-catalog', referenceCatalogSchema, { signal }),
    markets: async ({ ticker, amount, side }, signal) => {
      const result = await request('/v1/markets?' + new URLSearchParams({ ticker, amount, side }), marketsSchema, { signal });
      if (result.ticker.toUpperCase() !== ticker.toUpperCase() || result.amount !== amount || result.side !== side)
        throw new ApiError('INVALID_RESPONSE', 'Market comparison does not match the request', 200);
      return result;
    },
    board: () => request('/v1/board', boardSchema),
    quote: async (q: QuoteRequest, signal?: AbortSignal) => {
      const params = new URLSearchParams({ ticker: q.ticker, side: q.side, amount: q.amount });
      if (q.slippageBps !== undefined) params.set('slippageBps', String(q.slippageBps));
      const result = await request(`/v1/quote?${params}`, quoteSchema, { signal });
      const amount = normalizedAmount(q.amount);
      if (result.ticker.toUpperCase() !== q.ticker.toUpperCase() || result.side !== q.side || amount === null || normalizedAmount(result.amount) !== amount || (q.slippageBps !== undefined && result.slippageBps !== q.slippageBps)) {
        throw new ApiError('INVALID_RESPONSE', 'Server returned a quote for a different request', 200);
      }
      return result;
    },
    eligibility: (wallet?: string, signal?: AbortSignal) => request(`/v1/eligibility${wallet ? `?${new URLSearchParams({ wallet })}` : ''}`, eligibilitySchema, { signal }),
    attestation: (wallet: string) => request('/v1/attestation/typed-data', attestationTypedData, { body: { wallet } }),
    build: (body: { quoteId: string; routeId: string; wallet: string; attestation: Attestation | null }) => request('/v1/build', buildResponse, { body }),
    refresh: (id: string, attestation: Attestation | null) => request(`/v1/build/${path(id)}/refresh`, buildResponse, { body: { attestation } }),
    finalize: (id: string, permitSignature: Hex | null, attestation: Attestation | null) => request(`/v1/build/${path(id)}/finalize`, buildResponse, { body: { permitSignature, attestation } }),
    report: async (id: string, txHash: Hex, attestation?: Attestation | null) => {
      const result = await request(`/v1/build/${path(id)}/submission`, submissionResponse, { body: { txHash, attestation } });
      if (result.txHash.toLowerCase() !== txHash.toLowerCase()) throw new ApiError('INVALID_RESPONSE', 'Server returned a different transaction hash', 200);
      return result;
    },
    buildStatus: async (id: string) => {
      const result = await request(`/v1/build/${path(id)}`, buildStatusResponse);
      if (result.build.buildId !== id || (result.receipt && result.receipt.body.buildId !== id)) throw new ApiError('INVALID_RESPONSE', 'Server returned status for a different build', 200);
      return result;
    },
    receipt: async (id: string) => {
      const result = await request(`/v1/receipts/${path(id)}`, signedReceipt);
      if (result.id !== id || result.body.receiptId !== id) throw new ApiError('INVALID_RESPONSE', 'Server returned a different receipt', 200);
      return result;
    },
    passports: (ticker: string) => request(`/v1/tickers/${path(ticker)}/passports`, passportsSchema),
    history: (ticker, options, signal) => request(`/v1/history/${path(ticker)}${options ? `?${new URLSearchParams(options)}` : ''}`, historySchema, { signal }),
    depth: (ticker: string) => request(`/v1/depth/${path(ticker)}`, depthSchema),
    corporateActions: (ticker?: string) => request(`/v1/corporate-actions${ticker ? `?${new URLSearchParams({ ticker })}` : ''}`, corporateActionsSchema),
  };
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SECP256K1_HALF_N = SECP256K1_N / 2n;
const SIGNATURE_65_RE = /^0x[0-9a-fA-F]{130}$/;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(typeof value === 'bigint' ? value.toString() : value);
  if (Array.isArray(value)) return `[${Array.from(value, (v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).filter((key) => object[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
}

/** Verify receipt shape, IDs, trusted signer, canonical body hash and signature; does not verify chain finality. */
export async function verifyReceipt(receipt: SignedReceipt, trustedSigner: string): Promise<boolean> {
  const parsed = signedReceipt.safeParse(receipt);
  if (!parsed.success || !isAddress(trustedSigner)) return false;
  const expectedSigner = getAddress(trustedSigner);
  if (expectedSigner === ZERO_ADDRESS) return false;
  const r = parsed.data;
  if (!SIGNATURE_65_RE.test(r.signature)) return false;
  const s = BigInt(`0x${r.signature.slice(66, 130)}`);
  if (s === 0n || s > SECP256K1_HALF_N) return false;
  if (r.id !== r.body.receiptId || getAddress(r.signer) !== expectedSigner || getAddress(r.body.signer) !== expectedSigner) return false;
  const bodyHash = keccak256(toHex(canonicalJson(r.body)));
  if (bodyHash.toLowerCase() !== r.bodyHash.toLowerCase()) return false;
  try { return await verifyMessage({ address: expectedSigner, message: { raw: bodyHash }, signature: r.signature }); }
  catch { return false; }
}
