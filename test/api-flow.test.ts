/**
 * Full API lifecycle with an in-memory Postgres and a fake chain client (offline):
 *   build -> approve step -> refresh -> permit step -> finalize (signed permit) -> swap tx -> report hash
 *   -> worker confirms + reconciles from logs -> signed receipt; plus the failure states.
 */
import { beforeAll, describe, expect, test } from 'bun:test';
import { decodeFunctionData, encodeAbiParameters, keccak256, pad, toHex, verifyMessage, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { connect, migrate, setDbForTests } from '../src/db/db';
import { addLegalGate, saveQuote } from '../src/db/repo';
import { setRhcClientForTests } from '../src/chain/clients';
import { createApp } from '../src/api/app';
import { attestationTypedData } from '../src/eligibility/attestation';
import { ADDR, RHC_CHAIN_ID } from '../src/config/constants';
import { getTicker, listingId } from '../src/config/registry';
import { enumerateRoutes, routeKey } from '../src/venues/routes';
import { processPending } from '../src/tracker/tracker';
import { setEnvForTests } from '../src/config/env';
import type { Quote } from '../src/quote/engine';

const user = privateKeyToAccount(generatePrivateKey());
const FEE_TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Address;
const TRANSFER = keccak256(toHex('Transfer(address,address,uint256)'));

// ---- fake chain state
const state = { usdg: 1_000_000_000n, erc20ToPermit2: 0n, permit2Amount: 0n, eth: 10n ** 16n, txs: new Map<string, any>(), receipts: new Map<string, any>(), quoteOut: 260_000_000_000_000_000n };
const fake: any = {
  async readContract({ functionName, address }: any) {
    if (functionName === 'balanceOf') return address.toLowerCase() === ADDR.usdg.toLowerCase() ? state.usdg : 0n;
    if (functionName === 'allowance' && address.toLowerCase() === ADDR.permit2.toLowerCase()) return [state.permit2Amount, 0, 0];
    if (functionName === 'allowance') return state.erc20ToPermit2;
    throw new Error(`unexpected read ${functionName}`);
  },
  async getBalance() { return state.eth; },
  async simulateContract() { return { result: [state.quoteOut, 0n, 0, 150_000n] }; },
  async call() { return { data: '0x' }; },
  async estimateGas() { return 260_000n; },
  async getTransaction({ hash }: any) { const t = state.txs.get(hash); if (!t) throw new Error('not found'); return t; },
  async getTransactionReceipt({ hash }: any) { const r = state.receipts.get(hash); if (!r) throw new Error('not found'); return r; },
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
    quoteId: `q_test_${now}`, ticker: 'TSLA', name: 'Tesla', side: 'buy', amount: '100', slippageBps: 50,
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

beforeAll(async () => {
  setEnvForTests({ ROUTING_ENABLED: 'true' });
  const d = await connect('memory');
  await migrate(d);
  setDbForTests(d);
  setRhcClientForTests(fake);
  await addLegalGate({ allowedRegions: ['DE'], opinionHash: 'b'.repeat(64), signedBy: 'counsel-of-record' });
});

const logOf = (token: string, from: string, to: string, v: bigint) => ({ address: token, topics: [TRANSFER, pad(from as Hex, { size: 32 }), pad(to as Hex, { size: 32 })], data: encodeAbiParameters([{ type: 'uint256' }], [v]) });

describe('trade lifecycle through the API', () => {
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
    r = await post(`/v1/build/${buildId}/refresh`, {});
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
    r = await post(`/v1/build/${buildId}/submission`, { txHash: hash });
    expect((await r.json()).status).toBe('pending');
    expect(await processPending()).toBe(1); // not visible yet -> stays pending
    state.txs.set(hash, { chainId: RHC_CHAIN_ID, from: user.address, to: ADDR.universalRouter, value: 0n, input: swap.tx.data });
    await new Promise((res) => setTimeout(res, 5));
    state.receipts.set(hash, {
      status: 'success', blockNumber: 123n, gasUsed: 250_000n, effectiveGasPrice: 10_000_000n, transactionHash: hash,
      logs: [logOf(ADDR.usdg, user.address, FEE_TO, 100_000n), logOf(ADDR.usdg, user.address, '0x3000000000000000000000000000000000000003', 99_900_000n), logOf(q.routes[0].token, '0x3000000000000000000000000000000000000003', user.address, 259_000_000_000_000_000n)],
    });
    // force due and process
    const { db } = await import('../src/db/db');
    await (await db()).query(`UPDATE submissions SET next_check_at = now() - interval '1 second'`);
    await processPending();

    r = await get(`/v1/build/${buildId}`);
    j = await r.json();
    const sub = j.submissions.find((s: any) => s.txHash === hash);
    expect(sub.status).toBe('confirmed');
    expect(j.receipt.body.status).toBe('settled');
    expect(j.receipt.body.actual.amountOut).toBe('259000000000000000');
    expect(j.receipt.body.fee.amount).toBe('100000');
    expect(j.receipt.body.underlyingShares).toBe('0.259');
    expect(await verifyMessage({ address: j.receipt.signer, message: { raw: j.receipt.bodyHash }, signature: j.receipt.signature })).toBe(true);

    // the build cannot settle twice
    r = await post(`/v1/build/${buildId}/submission`, { txHash: '0x' + 'cd'.repeat(32) });
    expect((await r.json()).error.code).toBe('ALREADY_SETTLED');
    r = await post(`/v1/build/${buildId}/finalize`, { permitSignature, attestation: att });
    expect((await r.json()).error.code).toBe('ALREADY_SUBMITTED');
  });

  test('a sped-up/cancelled transaction is marked replaced, not dropped; a restart resumes from the database', async () => {
    const { createSubmission, updateSubmission, getSubmission } = await import('../src/db/repo');
    const { db } = await import('../src/db/db');
    const rows = await (await db()).query(`SELECT id FROM builds LIMIT 1`);
    const sub = await createSubmission(rows[0].id, '0x' + '99'.repeat(32));
    await updateSubmission(sub.id, { txNonce: 7, wallet: user.address, delayMs: -1000 });
    fake.getTransactionCount = async () => 8; // nonce 7 already used by another tx
    await processPending(); // a fresh worker pass picks pending work straight from Postgres
    expect((await getSubmission(sub.id))!.status).toBe('replaced');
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
  });
});
