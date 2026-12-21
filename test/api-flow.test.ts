/**
 * Full API lifecycle with an in-memory Postgres and a fake chain client (offline):
 *   build -> approve step -> refresh -> permit step -> finalize (signed permit) -> swap tx -> report hash
 *   -> worker confirms + reconciles from logs -> signed receipt; plus the failure states.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createPublicClient, custom, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, keccak256, pad, TimeoutError, toHex, TransactionNotFoundError, TransactionReceiptNotFoundError, verifyMessage, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { connect, db, migrate, setDbForTests } from '../src/db/db';
import { activeLegalGates, addLegalGate, createSubmission, getBuild, getSubmission, revokeLegalGate, saveQuote, setSetting, updateSubmission } from '../src/db/repo';
import { setRhcClientForTests } from '../src/chain/clients';
import { erc20Abi, universalRouterAbi, v3QuoterV2Abi } from '../src/chain/abis';
import { createApp } from '../src/api/app';
import { attestationTypedData } from '../src/eligibility/attestation';
import { ADDR, CMD, RHC_CHAIN_ID } from '../src/config/constants';
import { getTicker, listingId } from '../src/config/registry';
import { enumerateRoutes, routeKey } from '../src/venues/plan';
import { processPending } from '../src/tracker/tracker';
import { setEnvForTests } from '../src/config/env';
import type { Quote } from '../src/quote/engine';
import { readConversion } from '../src/issuers/conversions';

const user = privateKeyToAccount(generatePrivateKey());
const FEE_TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Address;
const TRANSFER = keccak256(toHex('Transfer(address,address,uint256)'));

// ---- fake chain state
const state = { usdg: 1_000_000_000n, erc20ToPermit2: 0n, permit2Amount: 0n, permitNonce: 0, eth: 10n ** 16n, txs: new Map<string, any>(), receipts: new Map<string, any>(), quoteOut: 260_000_000_000_000_000n, multiplier: 10n ** 18n, next: 0n, effectiveAt: 0n, paused: false, failRead: '', failSimulation: false };
const fake: any = {
  async readContract({ functionName, address }: any) {
    if (functionName === 'implementation') return '0xb35490d6f9163DE4F80d88dc75c3516eb64C5aE2';
    if (functionName === 'symbol') return 'TSLA';
    if (functionName === 'decimals') return 18;
    if (functionName === state.failRead) throw new Error('issuer RPC unavailable');
    if (functionName === 'uiMultiplier') return state.multiplier;
    if (functionName === 'newUIMultiplier') return state.next;
    if (functionName === 'effectiveAt') return state.effectiveAt;
    if (functionName === 'paused') return state.paused;
    if (functionName === 'balanceOf') return address.toLowerCase() === ADDR.usdg.toLowerCase() ? state.usdg : 0n;
    if (functionName === 'allowance' && address.toLowerCase() === ADDR.permit2.toLowerCase()) return [state.permit2Amount, 0, state.permitNonce];
    if (functionName === 'allowance') return state.erc20ToPermit2;
    throw new Error(`unexpected read ${functionName}`);
  },
  async getBalance() { return state.eth; },
  async simulateContract({ args }: { args: [{ amountIn: bigint }] }) {
    const amount = args[0].amountIn;
    return { result: [amount === 5_000_000n ? state.quoteOut * amount / 99_900_000n : state.quoteOut, 0n, 0, 150_000n] };
  },
  async call() { if (state.failSimulation) throw new Error('recipient blocked'); return { data: '0x' }; },
  async estimateGas() { return 260_000n; },
  async getTransaction({ hash }: { hash: Hex }) { const t = state.txs.get(hash); if (!t) throw new TransactionNotFoundError({ hash }); return { ...t, hash, nonce: t.nonce ?? 1 }; },
  async getTransactionReceipt({ hash }: { hash: Hex }) { const r = state.receipts.get(hash); if (!r) throw new TransactionReceiptNotFoundError({ hash }); return r; },
  async getChainId() { return RHC_CHAIN_ID; },
  async getCode() { return '0x01'; },
  async getStorageAt() { return pad('0xe10b6f6B275de231345c20D14Ab812db62151b00', { size: 32 }); },
  async getBlock() { return { hash: `0x${'cc'.repeat(32)}` }; },
  async getBlockNumber() { return 124n; },
  async verifyTypedData() { return false; },
};

const app = createApp();
const h = { 'content-type': 'application/json', 'cf-ipcountry': 'DE' };
const post = (p: string, body: unknown, headers: Record<string, string> = h) => app.request(p, { method: 'POST', headers, body: JSON.stringify(body) });
const get = (p: string) => app.request(p, { headers: h });

async function attestation() {
  const td = attestationTypedData(user.address, 'DE');
  return { message: { ...td.message, issuedAt: td.message.issuedAt.toString(), expiresAt: td.message.expiresAt.toString() }, signature: await user.signTypedData(td as any) };
}

function fixtureQuote(): Quote {
  const t = getTicker('TSLA')!;
  const l = t.listings.find((x) => x.issuer === 'robinhood')!;
  const plan = enumerateRoutes(t, l, 'buy').find((p) => p.hops[0].kind === 'v3')!;
  const now = Date.now();
  return {
    quoteId: `q_test_${crypto.randomUUID()}`, ticker: 'TSLA', name: 'Tesla', side: 'buy', amount: '100', slippageBps: 50,
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 30_000).toISOString(),
    routes: [{
      routeId: 'r_1', listingId: listingId(l), issuer: 'robinhood', symbol: 'TSLA', token: l.address, decimals: 18,
      routeLabel: plan.label, routeKey: routeKey(plan), tokenIn: ADDR.usdg, tokenOut: l.address,
      totalInRaw: '100000000', swapInRaw: '99900000', expectedOutRaw: state.quoteOut.toString(), minOutRaw: '258700000000000000',
      kerbFee: { bps: 10, raw: '100000', usd: '0.100000', token: ADDR.usdg, recipient: FEE_TO },
      sharesPerToken: '1', expectedShares: '0.26', minShares: '0.2587', expectedNetUsd: null, minNetUsd: null,
      execPricePerShare: '384.2', allInPricePerShare: '384.6', gas: { units: '260000', eth: '0.00001', usd: '0.01' },
      premiumBps: 10, impactBps: 1, score: '0.0026', flags: [],
      conversion: { source: 'test', readAt: new Date(now).toISOString(), normalizationVersion: 'kerb-norm-1', pending: null },
    }],
    refusals: [], reference: null, chainlink: [], disclosures: [],
  };
}

const originalFetch = globalThis.fetch;
beforeAll(async () => {
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    if (String(input).includes('/prices/')) {
      return Response.json({ quotes: [{ bid: '384', ask: '385', generatedAt: new Date(Date.now() - 5_000).toISOString(), isTradingHalt: false }] });
    }
    return Response.json({ assets: [{
      tokenSymbol: 'TSLA', tokenName: 'Tesla', isin: 'US88160R1014', status: 'ASSET_STATUS_ACTIVE',
      currentMultiplier: (Number(state.multiplier) / 1e18).toString(), pendingMultiplier: '', tokenDecimals: 18,
      tradingCapabilities: {}, deployments: [{ contractAddress: getTicker('TSLA')!.listings.find((l) => l.issuer === 'robinhood')!.address, chainId: RHC_CHAIN_ID }],
    }] });
  }, { preconnect: originalFetch.preconnect }) as typeof fetch;
  setEnvForTests({ ROUTING_ENABLED: 'true' });
  const d = await connect('memory');
  await migrate(d);
  setDbForTests(d);
  setRhcClientForTests(fake);
  await addLegalGate({ allowedRegions: ['DE'], opinionHash: 'b'.repeat(64), signedBy: 'counsel-of-record' });
});
beforeEach(() => { state.permitNonce++; });
afterAll(() => { globalThis.fetch = originalFetch; });

const logOf = (token: string, from: string, to: string, v: bigint) => ({ address: token, topics: [TRANSFER, pad(from as Hex, { size: 32 }), pad(to as Hex, { size: 32 })], data: encodeAbiParameters([{ type: 'uint256' }], [v]) });

describe('trade lifecycle through the API', () => {
  test('typed declaration is for the requested wallet and resolved region', async () => {
    const response = await post('/v1/attestation/typed-data', { wallet: user.address.toLowerCase() });
    expect(response.status).toBe(200);
    const typed = await response.json();
    expect(typed).toMatchObject({
      domain: { name: 'Kerb', version: '1', chainId: RHC_CHAIN_ID },
      primaryType: 'KerbAttestation',
      message: { wallet: user.address, country: 'DE', notUSPerson: true, notInExcludedJurisdiction: true },
    });
    expect(BigInt(typed.message.expiresAt) - BigInt(typed.message.issuedAt)).toBe(30n * 24n * 3600n);
    expect(typed.message.nonce).toBeTruthy();

    for (const [country, code] of [['XX', 'ELIGIBILITY_GEO_UNKNOWN'], ['US', 'ELIGIBILITY_GEO_EXCLUDED'], ['IT', 'ROUTING_DISABLED'], ['AF', 'ELIGIBILITY_GEO_EXCLUDED']]) {
      const refused = await post('/v1/attestation/typed-data', { wallet: user.address }, { ...h, 'cf-ipcountry': country });
      expect(refused.status).toBe(403);
      expect((await refused.json()).error.code).toBe(code);
    }
    const invalid = await post('/v1/attestation/typed-data', { wallet: 'not-a-wallet' });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe('BAD_REQUEST');

    setEnvForTests({ ROUTING_ENABLED: 'true', TESTER_MODE: 'true', TESTER_WALLETS: `${user.address}:DE` });
    try {
      const other = await post('/v1/attestation/typed-data', { wallet: FEE_TO });
      expect(other.status).toBe(403);
      expect((await other.json()).error.code).toBe('TESTER_ONLY');
      const mismatch = await post('/v1/attestation/typed-data', { wallet: user.address }, { ...h, 'cf-ipcountry': 'FR' });
      expect(mismatch.status).toBe(403);
      expect((await mismatch.json()).error.code).toBe('ELIGIBILITY_GEO_EXCLUDED');
    } finally {
      setEnvForTests({ ROUTING_ENABLED: 'true' });
    }
  });

  test('history route returns stored comparison values and refuses unsupported queries', async () => {
    await (await db()).query(
      `INSERT INTO premium_obs (ts, ticker, symbol, issuer, reference_mid, buy_per_share, sell_per_share, buy_vs_ref_bps, sell_vs_ref_bps, session)
       VALUES ($1, 'TSLA', 'TSLA', 'robinhood', 400, 404, 398, 100, -50, 'regular')`,
      ['2026-01-05T15:00:00.000Z'],
    );
    const response = await get('/v1/history/tsla?from=2026-01-05T14:59:00.000Z&to=2026-01-05T15:01:00.000Z&interval=1m');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ticker: 'TSLA', interval: '1m',
      points: [{ t: '2026-01-05T15:00:00.000Z', reference: '400', listings: [{
        symbol: 'TSLA', issuer: 'robinhood', buyPerShare: '404', sellPerShare: '398', buyVsRefBps: 100, sellVsRefBps: -50,
      }] }],
    });
    for (const [path, status, code] of [
      ['/v1/history/ZZZZ', 404, 'UNKNOWN_TICKER'],
      ['/v1/history/TSLA?interval=2m', 400, 'BAD_REQUEST'],
      ['/v1/history/TSLA?from=2026-01-06T00:00:00.000Z&to=2026-01-05T00:00:00.000Z', 400, 'BAD_RANGE'],
      ['/v1/history/TSLA/stats?days=181', 400, 'BAD_REQUEST'],
    ] as const) {
      const refused = await get(path);
      expect(refused.status).toBe(status);
      expect((await refused.json()).error.code).toBe(code);
    }
  });

  test('limits POST bodies before parsing on data, unknown and trading routes', async () => {
    setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
    try {
      for (const path of ['/v1/assets', '/v1/no-such-route', '/v1/build']) {
        const oversized = JSON.stringify({ privateKey: 'x'.repeat(64 * 1024) });
        const response = await app.request(path, { method: 'POST', headers: h, body: oversized });
        expect(response.status).toBe(413);
        expect((await response.json()).error.code).toBe('REQUEST_TOO_LARGE');
      }
      for (const contentLength of [undefined, '1']) {
        const chunks = [new TextEncoder().encode('{"privateKey":"'), new Uint8Array(64 * 1024).fill(120), new TextEncoder().encode('"}')];
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            const chunk = chunks.shift();
            if (chunk) controller.enqueue(chunk);
            else controller.close();
          },
        });
        const headers = { ...h, ...(contentLength ? { 'content-length': contentLength } : {}) };
        const response = await app.request('/v1/no-such-route', { method: 'POST', headers, body, duplex: 'half' } as RequestInit);
        expect(response.status).toBe(413);
        expect((await response.json()).error.code).toBe('REQUEST_TOO_LARGE');
      }
      const boundary = await app.request('/v1/no-such-route', { method: 'POST', headers: h, body: ' '.repeat(64 * 1024) });
      expect(boundary.status).toBe(404);
    } finally {
      setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    }
  });

  test('trading admission has a separate bounded budget from submission recovery', async () => {
    const isolated = createApp();
    const token = 'e'.repeat(32);
    setEnvForTests({ ROUTING_ENABLED: 'true', EDGE_ORIGIN_TOKEN: token });
    const headers = { ...h, 'x-kerb-origin-token': token, 'cf-connecting-ip': '192.0.2.1' };
    const clock = spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      for (let i = 0; i < 120; i++) {
        const path = i % 3 === 0 ? '/v1/build' : `/v1/build/example/${i % 3 === 1 ? 'refresh' : 'finalize'}`;
        const response = await isolated.request(path, { method: 'POST', headers, body: '{}' });
        expect(response.status).not.toBe(429);
      }
      const limited = await isolated.request('/v1/build', { method: 'POST', headers, body: '{}' });
      expect(limited.status).toBe(429);
      expect((await limited.json()).error.code).toBe('RATE_LIMITED');
      expect((await isolated.request('/v1/build', { method: 'POST', headers: { ...headers, 'cf-connecting-ip': '192.0.2.2' }, body: '{}' })).status).not.toBe(429);
      const submission = await isolated.request('/v1/build/example/submission', { method: 'POST', headers, body: '{}' });
      expect(submission.status).toBe(400);
    } finally {
      setEnvForTests({ ROUTING_ENABLED: 'true' });
      clock.mockRestore();
    }
  });

  test('concurrent trading admission is released when requests finish', async () => {
    const isolated = createApp();
    const q = fixtureQuote();
    await saveQuote(q, 'DE');
    const att = await attestation();
    const originalReadContract = fake.readContract;
    let enteredCount = 0;
    const allEntered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    fake.readContract = async (args: { functionName: string }) => {
      if (args.functionName === 'balanceOf') {
        enteredCount++;
        if (enteredCount === 8) allEntered.resolve();
        await release.promise;
      }
      return originalReadContract(args);
    };
    const body = JSON.stringify({ quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att });
    const pending = Array.from({ length: 8 }, () =>
      isolated.request('/v1/build', { method: 'POST', headers: h, body }),
    );
    try {
      await allEntered.promise;
      const limited = await isolated.request('/v1/build', { method: 'POST', headers: h, body: '{}' });
      expect(limited.status).toBe(429);
    } finally {
      release.resolve();
      fake.readContract = originalReadContract;
      await Promise.all(pending);
    }
    expect((await isolated.request('/v1/build', { method: 'POST', headers: h, body: '{}' })).status).not.toBe(429);
  });

  test('submission reports have an independent per-IP rate limit', async () => {
    const headers = { ...h };
    const isolated = createApp();
    const report = () => isolated.request('/v1/build/not-a-build/submission', { method: 'POST', headers, body: JSON.stringify({ txHash: 'invalid' }) });
    for (let i = 0; i < 30; i++) {
      const response = await report();
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('BAD_REQUEST');
    }
    const limited = await report();
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('2');
    expect((await limited.json()).error.code).toBe('RATE_LIMITED');
    const quote = await isolated.request('/v1/quote', { headers });
    expect(quote.status).toBe(400);
  });

  test('refuses without a declaration, from excluded regions, and when routing is off', async () => {
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    let r = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address });
    expect((await r.json()).error.code).toBe('ATTESTATION_REQUIRED');
    r = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: await attestation() }, { ...h, 'cf-ipcountry': 'US' });
    expect((await r.json()).error.code).toBe('ELIGIBILITY_GEO_EXCLUDED');
    setEnvForTests({ ROUTING_ENABLED: 'false' });
    r = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: await attestation() });
    expect((await r.json()).error.code).toBe('ROUTING_DISABLED');
    setEnvForTests({ ROUTING_ENABLED: 'true' });
  });

  test('refuses an expired quote and a private key in the body', async () => {
    const q = fixtureQuote(); q.expiresAt = new Date(Date.now() - 1000).toISOString(); await saveQuote(q, 'DE');
    let r = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: await attestation() });
    expect((await r.json()).error.code).toBe('QUOTE_EXPIRED');
    r = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, privateKey: `0x${'ab'.repeat(32)}` });
    expect((await r.json()).error.code).toBe('KEY_MATERIAL_REJECTED');
  });

  test('malformed attestation timestamps are rejected as bad input', async () => {
    const att = await attestation();
    for (const issuedAt of ['not-a-number', '-1', '1.5', '9'.repeat(79)]) {
      const r = await post('/v1/build', { quoteId: 'q_unknown', routeId: 'r_1', wallet: user.address, attestation: { ...att, message: { ...att.message, issuedAt } } });
      expect(r.status).toBe(400);
      expect((await r.json()).error.code).toBe('BAD_REQUEST');
    }
  });

  test('quote rejects oversized decimal input before contacting providers', async () => {
    const r = await get(`/v1/quote?ticker=TSLA&side=buy&amount=${'9'.repeat(33)}`);
    expect(r.status).toBe(400);
    expect((await r.json()).error.code).toBe('BAD_REQUEST');
  });

  test('build and finalized fee retain the quoted recipient across configuration changes', async () => {
    state.erc20ToPermit2 = 100_000_000n;
    try {
      for (const [bps, recipient, quotedFee] of [
        ['10', user.address, true],
        ['0', undefined, true],
        ['10', user.address, false],
      ] as const) {
        const q = fixtureQuote();
        if (!quotedFee) {
          q.routes[0].kerbFee.bps = 0;
          q.routes[0].kerbFee.raw = '0';
          q.routes[0].swapInRaw = q.routes[0].totalInRaw;
        }
        await saveQuote(q, 'DE');
        setEnvForTests({ ROUTING_ENABLED: 'true', KERB_FEE_BPS: bps, KERB_FEE_RECIPIENT: recipient });
        const att = await attestation();
        state.permitNonce++;
        const response = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att });
        expect(response.status).toBe(200);
        const built = await response.json();
        expect((await getBuild(built.buildId))!.feeRecipient).toBe(quotedFee ? FEE_TO : null);
        const td = built.steps[0].typedData;
        const signature = await user.signTypedData({ ...td, message: { ...td.message, details: { ...td.message.details, amount: BigInt(td.message.details.amount) }, sigDeadline: BigInt(td.message.sigDeadline) } });
        const finalized = await post(`/v1/build/${built.buildId}/finalize`, { permitSignature: signature, attestation: att });
        expect(finalized.status).toBe(200);
        const { steps } = await finalized.json();
        const decoded = decodeFunctionData({ abi: universalRouterAbi, data: steps[0].tx.data });
        const [commands, inputs] = decoded.args;
        const feeIndex = Array.from(Buffer.from(commands.slice(2), 'hex')).indexOf(CMD.PERMIT2_TRANSFER_FROM);
        if (quotedFee) {
          expect(feeIndex).toBeGreaterThanOrEqual(0);
          const [token, feeRecipient, amount] = decodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint160' }], inputs[feeIndex]);
          expect([token, feeRecipient, amount]).toEqual([ADDR.usdg, FEE_TO, 100_000n]);
        } else {
          expect(feeIndex).toBe(-1);
        }
      }
    } finally {
      setEnvForTests({ ROUTING_ENABLED: 'true' });
      state.erc20ToPermit2 = 0n;
    }
  });

  test('finalize distinguishes quoter provider failures from route reverts', async () => {
    state.erc20ToPermit2 = 100_000_000n;
    const simulateContract = fake.simulateContract;
    try {
      const q = fixtureQuote(); await saveQuote(q, 'DE');
      const att = await attestation();
      const response = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att });
      expect(response.status).toBe(200);
      const built = await response.json();
      const td = built.steps[0].typedData;
      const signature = await user.signTypedData({ ...td, message: { ...td.message, details: { ...td.message.details, amount: BigInt(td.message.details.amount) }, sigDeadline: BigInt(td.message.sigDeadline) } });
      for (const [error, status, code] of [
        [Object.assign(new Error('historical state is not available'), { code: -32603 }), 503, 'PROVIDER_UNAVAILABLE'],
        [new TimeoutError({ url: 'https://example.invalid', body: {} }), 503, 'PROVIDER_UNAVAILABLE'],
        [Object.assign(new Error('execution reverted'), { code: -32603, data: '0x08c379a0' }), 409, 'NO_ROUTE'],
      ] as const) {
        const client = createPublicClient({ transport: custom({ async request() { throw error; } }, { retryCount: 0 }) });
        fake.simulateContract = (args: { address: Address; args: readonly [{ tokenIn: Address; tokenOut: Address; amountIn: bigint; fee: number; sqrtPriceLimitX96: bigint }] }) =>
          client.simulateContract({ ...args, abi: v3QuoterV2Abi, functionName: 'quoteExactInputSingle' });
        const finalized = await post(`/v1/build/${built.buildId}/finalize`, { permitSignature: signature, attestation: att });
        expect(finalized.status).toBe(status);
        expect((await finalized.json()).error.code).toBe(code);
      }
    } finally {
      fake.simulateContract = simulateContract;
      state.erc20ToPermit2 = 0n;
    }
  });

  test('reports wrapped provider failures without treating contract reverts as outages', async () => {
    const original = fake.readContract;
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    const att = await attestation();
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const [error, expected] of [
        [Object.assign(new Error('historical state is not available'), { code: -32603 }), 503],
        [new TimeoutError({ url: 'https://example.invalid', body: {} }), 503],
        [Object.assign(new Error('execution reverted'), { code: -32603 }), 500],
        [Object.assign(new Error('execution reverted'), { code: -32603, data: '0x08c379a0' }), 500],
      ] as const) {
        const client = createPublicClient({ transport: custom({
          async request() { throw error; },
        }, { retryCount: 0 }) });
        fake.readContract = (args: { functionName: string }) =>
          args.functionName === 'allowance'
            ? client.readContract({ address: ADDR.usdg, abi: erc20Abi, functionName: 'allowance', args: [user.address, ADDR.permit2] })
            : original(args);
        const response = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att });
        expect(response.status).toBe(expected);
        const body = await response.json();
        expect(body.error.code).toBe(expected === 503 ? 'PROVIDER_UNAVAILABLE' : 'INTERNAL');
        expect(log.mock.calls.at(-1)).toEqual([expected === 503 ? '[api] provider unavailable' : '[api] internal error']);
      }
    } finally {
      log.mockRestore();
      fake.readContract = original;
    }
  });

  test('finalize reports simulation provider failures as retryable without sending a swap', async () => {
    state.erc20ToPermit2 = 100_000_000n;
    const call = fake.call;
    try {
      const q = fixtureQuote(); await saveQuote(q, 'DE');
      const att = await attestation();
      const built = await (await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att })).json();
      const td = built.steps[0].typedData;
      const signature = await user.signTypedData({ ...td, message: { ...td.message, details: { ...td.message.details, amount: BigInt(td.message.details.amount) }, sigDeadline: BigInt(td.message.sigDeadline) } });
      for (const error of [
        Object.assign(new Error('historical state is not available'), { code: -32603 }),
        new TimeoutError({ url: 'https://example.invalid', body: {} }),
      ]) {
        const client = createPublicClient({ transport: custom({ async request() { throw error; } }, { retryCount: 0 }) });
        fake.call = (args: { account: Address; to: Address; data: Hex; value: bigint }) => client.call(args);
        const response = await post(`/v1/build/${built.buildId}/finalize`, { permitSignature: signature, attestation: att });
        expect(response.status).toBe(503);
        expect((await response.json()).error.code).toBe('PROVIDER_UNAVAILABLE');
      }
    } finally {
      fake.call = call;
      state.erc20ToPermit2 = 0n;
    }
  });

  test('malformed permit signature is a client error', async () => {
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    const att = await attestation();
    const built = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att });
    const { buildId } = await built.json();
    const r = await post(`/v1/build/${buildId}/finalize`, { permitSignature: '0x12', attestation: att });
    expect(r.status).toBe(400);
    expect((await r.json()).error.code).toBe('BAD_PERMIT_SIGNATURE');
  });

  test('contract-wallet Permit2 signatures are checked through ERC-1271', async () => {
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    const att = await attestation();
    const built = await (await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att })).json();
    const verify = fake.verifyTypedData;
    fake.verifyTypedData = async () => true;
    try {
      const r = await post(`/v1/build/${built.buildId}/finalize`, { permitSignature: '0x12', attestation: att });
      expect(r.status).toBe(200);
      expect((await r.json()).steps[0].kind).toBe('swap');
    } finally {
      fake.verifyTypedData = verify;
    }
  });

  test('identical finalized payloads cannot be assigned to two builds', async () => {
    const clock = Date.now;
    const now = clock();
    Date.now = () => now;
    state.erc20ToPermit2 = 100_000_000n;
    try {
      const att = await attestation();
      for (let attempt = 0; attempt < 2; attempt++) {
        const q = fixtureQuote(); await saveQuote(q, 'DE');
        const built = await (await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att })).json();
        const td = built.steps[0].typedData;
        const signature = await user.signTypedData({ ...td, message: { ...td.message, details: { ...td.message.details, amount: BigInt(td.message.details.amount) }, sigDeadline: BigInt(td.message.sigDeadline) } });
        const response = await post(`/v1/build/${built.buildId}/finalize`, { permitSignature: signature, attestation: att });
        expect(response.status).toBe(attempt === 0 ? 200 : 409);
        if (attempt === 1) expect((await response.json()).error.code).toBe('PAYLOAD_ALREADY_ASSIGNED');
      }
    } finally {
      Date.now = clock;
      state.erc20ToPermit2 = 0n;
    }
  });

  test('a submission racing a finalize cannot replace the submitted payload', async () => {
    state.erc20ToPermit2 = 100_000_000n;
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    const att = await attestation();
    const built = await (await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att })).json();
    const td = built.steps[0].typedData;
    const signature = await user.signTypedData({ ...td, message: { ...td.message, details: { ...td.message.details, amount: BigInt(td.message.details.amount) }, sigDeadline: BigInt(td.message.sigDeadline) } });
    const first = await post(`/v1/build/${built.buildId}/finalize`, { permitSignature: signature, attestation: att });
    expect(first.status).toBe(200);
    const original = await first.json();
    const call = fake.call;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let submissionId: string | undefined;
    fake.call = async () => { entered.resolve(); await release.promise; return { data: '0x' }; };
    try {
      const pending = post(`/v1/build/${built.buildId}/finalize`, { permitSignature: signature, attestation: att });
      await entered.promise;
      const reported = await post(`/v1/build/${built.buildId}/submission`, { txHash: `0x${'ef'.repeat(32)}` });
      expect(reported.status).toBe(200);
      submissionId = (await reported.json()).submissionId;
      release.resolve();
      const response = await pending;
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe('ALREADY_SUBMITTED');
      const saved = await (await get(`/v1/build/${built.buildId}`)).json();
      expect(saved.build.payloadHash).toBe(original.steps[0].payloadHash);
    } finally {
      release.resolve();
      if (submissionId) await (await db()).query('DELETE FROM submissions WHERE id = $1', [submissionId]);
      fake.call = call;
      state.erc20ToPermit2 = 0n;
    }
  });

  test('refresh invalidates an old swap when approval is needed again', async () => {
    state.erc20ToPermit2 = 100_000_000n;
    try {
      const q = fixtureQuote(); await saveQuote(q, 'DE');
      const att = await attestation();
      const built = await (await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att })).json();
      const td = built.steps[0].typedData;
      const signature = await user.signTypedData({ ...td, message: { ...td.message, details: { ...td.message.details, amount: BigInt(td.message.details.amount) }, sigDeadline: BigInt(td.message.sigDeadline) } });
      expect((await post(`/v1/build/${built.buildId}/finalize`, { permitSignature: signature, attestation: att })).status).toBe(200);
      state.erc20ToPermit2 = 0n;
      const refreshed = await (await post(`/v1/build/${built.buildId}/refresh`, { attestation: att })).json();
      expect(refreshed.status).toBe('awaiting_approval');
      const reported = await post(`/v1/build/${built.buildId}/submission`, { txHash: `0x${'ed'.repeat(32)}` });
      expect((await reported.json()).error.code).toBe('BUILD_NOT_FINAL');
    } finally {
      state.erc20ToPermit2 = 0n;
    }
  });

  test('insufficient funds is a clear refusal', async () => {
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    state.usdg = 1n;
    const r = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: await attestation() });
    expect((await r.json()).error.code).toBe('INSUFFICIENT_BALANCE');
    state.usdg = 1_000_000_000n;
  });

  test('happy path: approve -> permit -> swap -> confirm -> signed receipt; duplicates refused', async () => {
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    const att = await attestation();
    let r = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att });
    let j = await r.json();
    expect(r.status).toBe(200);
    expect(j.steps.map((s: any) => s.kind)).toEqual(['approve', 'permit']);
    const approve = j.steps[0];
    const dec = decodeFunctionData({ abi: [{ type: 'function', name: 'approve', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }], stateMutability: 'nonpayable' }], data: approve.tx.data });
    expect(dec.args[0]).toBe(ADDR.permit2);
    expect(dec.args[1]).toBe(100_000_000n); // exact cap, never unlimited
    const buildId = j.buildId;

    // wallet sends the approval; it confirms
    state.erc20ToPermit2 = 100_000_000n;
    r = await post(`/v1/build/${buildId}/refresh`, { attestation: att });
    j = await r.json();
    expect(j.steps.map((s: any) => s.kind)).toEqual(['permit']);
    const td = j.steps[0].typedData;
    const permitSignature = await user.signTypedData({ ...td, message: { ...td.message, details: { ...td.message.details, amount: BigInt(td.message.details.amount) }, sigDeadline: BigInt(td.message.sigDeadline) } });

    // a permit signed by someone else is refused
    const other = privateKeyToAccount(generatePrivateKey());
    const badSig = await other.signTypedData({ ...td, message: { ...td.message, details: { ...td.message.details, amount: BigInt(td.message.details.amount) }, sigDeadline: BigInt(td.message.sigDeadline) } });
    r = await post(`/v1/build/${buildId}/finalize`, { permitSignature: badSig, attestation: att });
    expect((await r.json()).error.code).toBe('BAD_PERMIT_SIGNATURE');

    r = await post(`/v1/build/${buildId}/finalize`, { permitSignature, attestation: att });
    j = await r.json();
    expect(r.status).toBe(200);
    const swap = j.steps[0];
    expect(swap.kind).toBe('swap');
    expect(swap.tx.to).toBe(ADDR.universalRouter);

    // a different transaction reported against this build is not accepted as a Kerb trade
    const evil = '0x' + 'ee'.repeat(32);
    state.txs.set(evil, { chainId: RHC_CHAIN_ID, from: user.address, to: ADDR.universalRouter, value: 0n, input: '0xdeadbeef' });
    r = await post(`/v1/build/${buildId}/submission`, { txHash: evil });
    expect((await r.json()).error.code).toBe('PAYLOAD_MISMATCH');

    // the real one: reported before it is visible, then mined
    const hash = '0x' + 'ab'.repeat(32);
    await setSetting('execution', { paused: true });
    r = await post(`/v1/build/${buildId}/submission`, { txHash: hash });
    const submitted = await r.json();
    expect(submitted.status).toBe('pending');
    await setSetting('execution', { paused: false });
    expect(await processPending()).toBe(1); // not visible yet -> stays pending
    state.txs.set(hash, { chainId: RHC_CHAIN_ID, from: user.address, to: ADDR.universalRouter, value: 0n, input: swap.tx.data });
    await new Promise((res) => setTimeout(res, 5));
    state.receipts.set(hash, {
      status: 'success', blockNumber: 123n, blockHash: `0x${'cc'.repeat(32)}`, gasUsed: 250_000n, effectiveGasPrice: 10_000_000n, transactionHash: hash,
      logs: [logOf(ADDR.usdg, user.address, FEE_TO, 100_000n), logOf(ADDR.usdg, user.address, '0x3000000000000000000000000000000000000003', 99_900_000n), logOf(q.routes[0].token, '0x3000000000000000000000000000000000000003', user.address, 259_000_000_000_000_000n)],
    });
    // force due and process
    await (await db()).query(`UPDATE submissions SET next_check_at = now() - interval '1 second'`);
    await processPending();
    await (await db()).query('UPDATE submissions SET detail = $1 WHERE id = $2', ['check error; settlement unverified: provider diagnostic', submitted.submissionId]);
    const repeated = await post(`/v1/build/${buildId}/submission`, { txHash: hash });
    expect((await repeated.json()).detail).toBe('check error; settlement unverified');

    r = await get(`/v1/build/${buildId}`);
    j = await r.json();
    const sub = j.submissions.find((s: any) => s.txHash === hash);
    expect(sub.detail).toBe('check error; settlement unverified');
    expect(sub.status).toBe('confirmed');
    expect(j.receipt.body.status).toBe('settled');
    expect(j.receipt.body.actual.amountOut).toBe('259000000000000000');
    expect(j.receipt.body.fee.amount).toBe('100000');
    expect(j.receipt.body.underlyingShares).toBe('0.259');
    expect(await verifyMessage({ address: j.receipt.signer, message: { raw: j.receipt.bodyHash }, signature: j.receipt.signature })).toBe(true);

    setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
    try {
      const history = await get(`/v1/build/${buildId}`);
      expect(history.status).toBe(200);
      const saved = await history.json();
      expect(saved.receipt.id).toBe(j.receipt.id);
      expect(saved.submissions.find((s: { txHash: string }) => s.txHash === hash).status).toBe('confirmed');
      const receipt = await get(`/v1/receipts/${saved.receipt.id}`);
      expect(receipt.status).toBe(200);
      expect((await receipt.json()).bodyHash).toBe(j.receipt.bodyHash);
      for (const path of ['/v1/build', `/v1/build/${buildId}/refresh`, `/v1/build/${buildId}/finalize`, `/v1/build/${buildId}/submission`]) {
        expect((await (await post(path, {})).json()).error.code).toBe('DATA_ONLY');
      }
    } finally {
      setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    }

    // the build cannot settle twice
    r = await post(`/v1/build/${buildId}/submission`, { txHash: '0x' + 'cd'.repeat(32) });
    expect((await r.json()).error.code).toBe('ALREADY_SETTLED');
    r = await post(`/v1/build/${buildId}/finalize`, { permitSignature, attestation: att });
    expect((await r.json()).error.code).toBe('ALREADY_SUBMITTED');
    r = await post(`/v1/build/${buildId}/refresh`, { attestation: att });
    expect((await r.json()).error.code).toBe('ALREADY_SUBMITTED');
  });

  test('a missing transaction with a consumed nonce remains pending after a restart', async () => {
    state.erc20ToPermit2 = 0n;
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    const built = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: await attestation() });
    const { buildId } = await built.json();
    expect(buildId).toBeDefined();
    const sub = await createSubmission(buildId, '0x' + '99'.repeat(32));
    await updateSubmission(sub.id, { txNonce: 7, wallet: user.address, delayMs: -1000 });
    fake.getTransactionCount = async () => 8;
    await processPending(); // a fresh worker pass picks pending work straight from Postgres
    const pending = await getSubmission(sub.id);
    expect(pending!.status).toBe('pending');
    expect(pending!.detail).toMatch(/nonce.*(unavailable|not visible)/i);
  });

  test('refresh rechecks declaration, pause, routing and legal revocation', async () => {
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    const att = await attestation();
    const built = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att });
    const { buildId, recipientStatus } = await built.json();
    expect(recipientStatus).toBe('unknown');
    const refresh = (a: unknown = att) => post(`/v1/build/${buildId}/refresh`, { attestation: a });
    expect((await (await refresh(null)).json()).error.code).toBe('ATTESTATION_REQUIRED');
    expect((await (await refresh({ ...att, message: { ...att.message, expiresAt: '1' } })).json()).error.code).toBe('ATTESTATION_EXPIRED');
    await setSetting('execution', { paused: true });
    expect((await (await refresh()).json()).error.code).toBe('EXECUTION_PAUSED');
    await setSetting('execution', { paused: false });
    setEnvForTests({ ROUTING_ENABLED: 'false' });
    expect((await (await refresh()).json()).error.code).toBe('ROUTING_DISABLED');
    setEnvForTests({ ROUTING_ENABLED: 'true' });
    for (const gate of await activeLegalGates()) await revokeLegalGate(gate.id);
    expect((await (await refresh()).json()).error.code).toBe('ROUTING_DISABLED');
    await addLegalGate({ allowedRegions: ['DE'], opinionHash: 'b'.repeat(64), signedBy: 'counsel-of-record' });
  });

  test('live issuer changes and failed control reads stop refresh and finalize', async () => {
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    const att = await attestation();
    const built = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att });
    const { buildId } = await built.json();
    const refresh = () => post(`/v1/build/${buildId}/refresh`, { attestation: att });
    state.paused = true;
    expect((await (await refresh()).json()).error.code).toBe('TOKEN_PAUSED');
    state.paused = false;
    state.next = 2n * 10n ** 18n; state.effectiveAt = BigInt(Math.floor(Date.now() / 1000) + 3600);
    expect((await (await refresh()).json()).error.code).toBe('CORPORATE_ACTION_PENDING');
    state.next = 0n; state.effectiveAt = 0n;
    state.multiplier = 2n * 10n ** 18n;
    expect((await (await refresh()).json()).error.code).toBe('CONVERSION_CHANGED');
    expect((await (await post(`/v1/build/${buildId}/finalize`, { attestation: att })).json()).error.code).toBe('CONVERSION_CHANGED');
    state.multiplier = 10n ** 18n;
    for (const control of ['paused', 'newUIMultiplier', 'effectiveAt']) {
      state.failRead = control;
      expect((await refresh()).status).toBeGreaterThanOrEqual(400);
    }
    state.failRead = '';
    state.quoteOut = 1n;
    expect((await (await refresh()).json()).error.code).toBe('PRICE_MOVED');
    state.quoteOut = 260_000_000_000_000_000n;
    state.erc20ToPermit2 = 100_000_000n;
    const step = await (await refresh()).json();
    const td = step.steps[0].typedData;
    const permitSignature = await user.signTypedData({ ...td, message: { ...td.message, details: { ...td.message.details, amount: BigInt(td.message.details.amount) }, sigDeadline: BigInt(td.message.sigDeadline) } });
    state.failSimulation = true;
    const failedSimulation = await post(`/v1/build/${buildId}/finalize`, { permitSignature, attestation: att });
    expect(failedSimulation.status).toBe(422);
    const failure = await failedSimulation.json();
    expect(failure.error.code).toBe('SIMULATION_FAILED');
    expect(failure.error.message).toBe('swap simulation failed: recipient restrictions or current chain state could not be verified');
    expect(failure.error.message).not.toContain('recipient blocked');
    state.failSimulation = false;
    state.erc20ToPermit2 = 0n;
  });

  test('unknown API routes return JSON instead of the SPA', async () => {
    for (const path of ['/v1/no-such-route', '/admin/no-such-route']) {
      const r = await get(path);
      expect(r.status).toBe(404);
      expect(r.headers.get('content-type')).toContain('application/json');
    }
  });

  test('data-only config and eligibility never advertise trading', async () => {
    setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
    try {
      const config = await (await get('/v1/config')).json();
      const eligibility = await (await get(`/v1/eligibility?wallet=${user.address}`)).json();
      expect(config.routingEnabled).toBe(false);
      expect(config.receiptSigner).toBeNull();
      expect(eligibility.canTrade).toBe(false);
    } finally {
      setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' });
    }
  });

  test('admin endpoints need the token; pause blocks builds', async () => {
    let r = await post('/admin/pause', { paused: true });
    expect(r.status).toBe(401);
    r = await post('/admin/pause', { paused: true }, { ...h, authorization: 'Bearer test-admin-token-0123456789abcdef' });
    expect(r.status).toBe(200);
    const q = fixtureQuote(); await saveQuote(q, 'DE');
    r = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: await attestation() });
    expect((await r.json()).error.code).toBe('EXECUTION_PAUSED');
    await post('/admin/pause', { paused: false }, { ...h, authorization: 'Bearer test-admin-token-0123456789abcdef' });
    r = await post('/admin/legal-gate', { allowedRegions: ['US'], opinionHash: 'c'.repeat(64), signedBy: 'counsel-of-record' }, { ...h, authorization: 'Bearer test-admin-token-0123456789abcdef' });
    expect((await r.json()).error.code).toBe('REGION_EXCLUDED');
    r = await post('/admin/legal-gate', { allowedRegions: ['ZZ'], opinionHash: 'c'.repeat(64), signedBy: 'counsel-of-record' }, { ...h, authorization: 'Bearer test-admin-token-0123456789abcdef' });
    expect(r.status).toBe(400);
    expect((await r.json()).error.code).toBe('BAD_REQUEST');
  });

  test('only admins can revoke an active approval and no repeat can overwrite it', async () => {
    const id = await addLegalGate({ allowedRegions: ['DE'], opinionHash: 'd'.repeat(64), signedBy: 'test-counsel' });
    const path = `/admin/legal-gate/${id}`;
    expect((await app.request(path, { method: 'DELETE' })).status).toBe(401);
    expect((await activeLegalGates()).some((gate) => gate.id === id)).toBe(true);
    const revoke = () => app.request(path, { method: 'DELETE', headers: { authorization: 'Bearer test-admin-token-0123456789abcdef' } });
    const response = await revoke();
    expect(response.status).toBe(200);
    expect((await activeLegalGates()).some((gate) => gate.id === id)).toBe(false);
    const repeated = await revoke();
    expect(repeated.status).toBe(404);
    expect((await repeated.json()).error.code).toBe('LEGAL_GATE_NOT_FOUND');
  });

  test('equal issuer API pending multiplier is not a change; unequal or malformed values fail closed', async () => {
    const listing = getTicker('TSLA')!.listings.find((l) => l.issuer === 'robinhood')!;
    const previousFetch = globalThis.fetch;
    const previousNext = state.next;
    const asset = {
      tokenSymbol: 'TSLA', tokenName: 'Tesla', isin: 'US88160R1014', status: 'ASSET_STATUS_ACTIVE',
      currentMultiplier: '1', pendingMultiplier: '1.000000000000000000', tokenDecimals: 18,
      tradingCapabilities: {}, deployments: [{ contractAddress: listing.address, chainId: RHC_CHAIN_ID }],
    };
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
      if (String(input).includes('/prices/')) {
        return Response.json({ quotes: [{ bid: '384', ask: '385', generatedAt: new Date(Date.now() - 5_000).toISOString(), isTradingHalt: false }] });
      }
      return Response.json({ assets: [asset] });
    }, { preconnect: originalFetch.preconnect }) as typeof fetch;
    try {
      asset.currentMultiplier = '1';
      asset.pendingMultiplier = '1.000000000000000000';
      asset.status = 'ASSET_STATUS_ACTIVE';
      state.next = 10n ** 18n;
      expect((await readConversion(listing, true)).pending).toBeNull();
      const q = fixtureQuote(); await saveQuote(q, 'DE');
      const att = await attestation();
      const built = await post('/v1/build', { quoteId: q.quoteId, routeId: 'r_1', wallet: user.address, attestation: att });
      expect(built.status).toBe(200);
      const { buildId } = await built.json();

      asset.pendingMultiplier = '2';
      expect((await readConversion(listing, true)).pending?.next).toBe('2');
      expect((await (await post(`/v1/build/${buildId}/refresh`, { attestation: att })).json()).error.code).toBe('CORPORATE_ACTION_PENDING');
      for (const invalid of ['invalid', 'NaN', 'Infinity', '0', '-1']) {
        asset.pendingMultiplier = invalid;
        asset.currentMultiplier = invalid;
        await expect(readConversion(listing, true)).rejects.toMatchObject({ code: 'CURRENT_MULTIPLIER_INVALID' });
        asset.currentMultiplier = '1';
        await expect(readConversion(listing, true)).rejects.toMatchObject({ code: 'PENDING_MULTIPLIER_INVALID' });
      }
      const failed = await post(`/v1/build/${buildId}/refresh`, { attestation: att });
      expect(failed.status).toBe(503);
      expect((await failed.json()).error.code).toBe('CONVERSION_READ_FAILED');
      globalThis.fetch = Object.assign(async () => new Response(null, { status: 503 }), { preconnect: originalFetch.preconnect }) as typeof fetch;
      const unavailable = await post(`/v1/build/${buildId}/refresh`, { attestation: att });
      expect(unavailable.status).toBe(503);
      expect((await unavailable.json()).error.code).toBe('CONVERSION_READ_FAILED');
    } finally {
      state.next = previousNext;
      globalThis.fetch = previousFetch;
    }
  });
});
