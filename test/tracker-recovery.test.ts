import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { TransactionNotFoundError, TransactionReceiptNotFoundError, verifyMessage, type Hash, type Hex, type PublicClient } from 'viem';
import { db, connect, migrate, setDbForTests, type Db } from '../src/db/db';
import { SubmissionWake, submissionWake } from '../src/tracker/wake';
import { nextSubmissionDelayMs, getBuild, getReceipt, getSubmission, saveBuild, submissionsForBuild, updateSubmission, type SubmissionRow } from '../src/db/repo';
import { rhcClient, setRhcClientForTests } from '../src/chain/clients';
import { bodyHashOf, receiptSigner, setReceiptSignerForTests, type ReceiptSigner } from '../src/receipts/signer';
import { payloadHash } from '../src/build/encode';
import { runWorker, processPending, publicSubmissionDetail, reportSubmission } from '../src/tracker/tracker';
import { RHC_CHAIN_ID } from '../src/config/constants';
import type { BuildRecord } from '../src/build/builder';

const user = '0x1000000000000000000000000000000000000001';
const router = '0x2000000000000000000000000000000000000002';
const blockHash = `0x${'aa'.repeat(32)}` as Hash;
const otherBlockHash = `0x${'bb'.repeat(32)}` as Hash;
const inputs = new Map<Hash, Hex>();
let store: Db;
let previousDb: Db;
let previousClient: PublicClient;
let previousSigner: ReceiptSigner;
let serial = 0;
let mode: 'visible' | 'missing' | 'outage' = 'visible';
let receiptStatus: 'success' | 'reverted' = 'success';
let canonicalHash = blockHash;
let head = 101n;
let receiptMissing = false;

const fake = {
  async getTransaction({ hash }: { hash: Hash }) {
    if (mode === 'outage') throw new Error('RPC unavailable');
    if (mode === 'missing') throw new TransactionNotFoundError({ hash });
    return { hash, chainId: RHC_CHAIN_ID, from: user, to: router, value: 0n, input: inputs.get(hash) ?? '0x', nonce: 1 };
  },
  async getTransactionReceipt({ hash }: { hash: Hash }) {
    if (receiptMissing) throw new TransactionReceiptNotFoundError({ hash });
    return { status: receiptStatus, blockNumber: 100n, blockHash, gasUsed: 10n, effectiveGasPrice: 2n, transactionHash: hash, logs: [] };
  },
  async getBlock() { return { hash: canonicalHash }; },
  async getBlockNumber() { return head; },
  async getTransactionCount() { return 1; },
};

beforeAll(async () => {
  previousDb = await db();
  previousClient = rhcClient();
  previousSigner = receiptSigner();
  store = await connect('memory');
  await migrate(store);
  setDbForTests(store);
  // The offline client deliberately implements only the calls exercised by the tracker.
  setRhcClientForTests(fake as unknown as PublicClient);
});

afterAll(async () => {
  setReceiptSignerForTests(previousSigner);
  setRhcClientForTests(previousClient);
  setDbForTests(previousDb);
  await store.close();
});

async function fixture(minOut = '0') {
  const id = String(++serial);
  const quoteId = `q_tracker_${id}`;
  const buildId = `b_tracker_${id}`;
  const hash = `0x${id.padStart(64, '0')}` as Hash;
  const data = `0x${id.padStart(8, '0')}` as Hex;
  inputs.set(hash, data);
  await store.query(`INSERT INTO quotes (id,ticker,side,body,expires_at) VALUES ($1,'TEST','buy',$2::jsonb,now() + interval '1 hour')`, [quoteId, JSON.stringify({ routes: [] })]);
  const b: BuildRecord = {
    buildId, quoteId, routeId: 'route', user, side: 'buy', listingId: 'unknown', routeKey: 'route',
    tokenIn: user, tokenOut: router, totalIn: '100', swapIn: '100', minOut, feeBps: 0, feeRaw: '0', feeRecipient: null,
    permit: null, status: 'ready', tx: { to: router, data, value: '0', gas: null },
    payloadHash: payloadHash({ chainId: RHC_CHAIN_ID, from: user, to: router, value: 0n, data }),
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString(), eligibilitySnapshot: 'snapshot', normalizationVersion: '1',
  };
  await saveBuild(b);
  return { b, hash };
}

async function due() {
  await store.query(`UPDATE submissions SET next_check_at = now() - interval '1 second'`);
}

describe('durable transaction tracking', () => {
  test('a wake during a database read is remembered and shutdown cancels an idle wait', async () => {
    const wake = new SubmissionWake();
    const version = wake.snapshot();
    wake.notify();
    await wake.wait(version, 900_000);
    const ac = new AbortController();
    const waiting = wake.wait(wake.snapshot(), 900_000, ac.signal);
    ac.abort();
    await waiting;
    await wake.wait(wake.snapshot(), 900_000, ac.signal);
    await wake.wait(wake.snapshot(), 1);
  });

  test('an idle in-process worker wakes on commit and returns to idle after a signed receipt', async () => {
    expect(await nextSubmissionDelayMs()).toBe(900_000);
    const { b, hash } = await fixture();
    const ac = new AbortController();
    const worker = runWorker(ac.signal, true);
    try {
      await Bun.sleep(40);
      const version = submissionWake.snapshot();
      await reportSubmission(b.buildId, hash);
      expect(submissionWake.snapshot()).toBeGreaterThan(version);
      for (let i = 0; i < 80 && !await getReceipt(b.buildId); i++) await Bun.sleep(10);
      expect(await getReceipt(b.buildId)).not.toBeNull();
      expect(await nextSubmissionDelayMs()).toBe(900_000);
    } finally { ac.abort(); await worker; }
  });

  test('the next wake follows durable retries, including terminal rows missing their receipt', async () => {
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    expect(await nextSubmissionDelayMs()).toBe(0);
    for (const status of ['pending', 'confirmed', 'reverted']) {
      await store.query(`UPDATE submissions SET status = $1, next_check_at = now() + interval '15 seconds' WHERE id = $2`, [status, sub.id]);
      const delay = await nextSubmissionDelayMs();
      expect(delay).toBeGreaterThan(0);
      expect(delay).toBeLessThanOrEqual(15_000);
    }
    await store.query(`UPDATE submissions SET status = 'pending', next_check_at = now() WHERE id = $1`, [sub.id]);
    await processPending();
    expect(await getReceipt(b.buildId)).not.toBeNull();
  });

  test('public details remove legacy error suffixes while preserving status details', () => {
    expect(publicSubmissionDetail(null)).toBeNull();
    expect(publicSubmissionDetail('check error; settlement unverified: synthetic provider marker')).toBe('check error; settlement unverified');
    expect(publicSubmissionDetail('receipt issuance failed; retrying: synthetic signer marker')).toBe('receipt issuance failed; retrying');
    expect(publicSubmissionDetail('transaction matches approved payload; awaiting inclusion')).toBe('transaction matches approved payload; awaiting inclusion');
    expect(publicSubmissionDetail('settled with discrepancy: received 0 < signed minimum 1')).toBe('settled with discrepancy: received 0 < signed minimum 1');
  });

  for (const outcome of ['success', 'reverted'] as const) {
    test(`${outcome} receipt recovers after signer failure and reprocessing is idempotent`, async () => {
      mode = 'visible'; receiptMissing = false; receiptStatus = outcome; canonicalHash = blockHash; head = 101n;
      const { b, hash } = await fixture();
      const sub = await reportSubmission(b.buildId, hash);
      setReceiptSignerForTests({ address: () => previousSigner.address(), async signHash() { throw new Error('signer unavailable'); } });
      await processPending();
      expect((await getSubmission(sub.id))?.status).toBe(outcome === 'success' ? 'confirmed' : 'reverted');
      expect((await getSubmission(sub.id))?.detail).toBe('receipt issuance failed; retrying');
      expect(await getReceipt(b.buildId)).toBeNull();
      setReceiptSignerForTests(previousSigner);
      mode = 'outage';
      await due(); await processPending();
      expect((await getSubmission(sub.id))?.status).toBe('pending');
      expect(await getReceipt(b.buildId)).toBeNull();
      mode = 'visible'; canonicalHash = otherBlockHash;
      await due(); await processPending();
      expect((await getSubmission(sub.id))?.status).toBe('pending');
      expect(await getReceipt(b.buildId)).toBeNull();
      canonicalHash = blockHash;
      await due();
      await processPending();
      const receipt = await getReceipt(b.buildId);
      expect(receipt?.body.status).toBe(outcome === 'success' ? 'settled' : 'reverted');
      expect(bodyHashOf(receipt?.body)).toBe(receipt?.body_hash);
      expect(await verifyMessage({ address: await previousSigner.address(), message: { raw: receipt!.body_hash as Hex }, signature: receipt!.signature as Hex })).toBe(true);
      await due();
      await processPending();
      expect((await getReceipt(b.buildId))?.id).toBe(receipt?.id);
      expect((await store.query('SELECT id FROM receipts WHERE build_id = $1', [b.buildId])).length).toBe(1);
    });
  }

  test('old terminal rows without receipts are retried', async () => {
    mode = 'visible'; receiptMissing = false; receiptStatus = 'reverted'; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    await store.query(`UPDATE submissions SET status = 'reverted', next_check_at = now() - interval '1 second' WHERE id = $1`, [sub.id]);
    await processPending();
    expect((await getReceipt(b.buildId))?.body.status).toBe('reverted');
  });

  test('outages and genuine absence remain pending without falsely claiming a trade outcome', async () => {
    mode = 'outage';
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    expect(sub.detail).toContain('unverified');
    await store.query(`UPDATE submissions SET created_at = now() - interval '2 hours' WHERE id = $1`, [sub.id]);
    await processPending();
    expect((await getSubmission(sub.id))?.status).toBe('pending');
    expect((await getSubmission(sub.id))?.detail).toBe('check error; settlement unverified');
    mode = 'missing';
    await due();
    await processPending();
    expect((await getSubmission(sub.id))?.status).toBe('pending');
    expect((await getSubmission(sub.id))?.detail).toContain('not visible');
    mode = 'visible'; receiptMissing = false; receiptStatus = 'success'; canonicalHash = blockHash; head = 101n;
    await due(); await processPending();
    expect((await getSubmission(sub.id))?.status).toBe('confirmed');
    expect((await getReceipt(b.buildId))?.tx_hash).toBe(hash);
  });

  test('an advanced nonce does not prove a temporarily missing transaction was replaced', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = false; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    await updateSubmission(sub.id, { txNonce: 0, wallet: user, delayMs: -1000 });
    mode = 'missing';
    await processPending();
    expect((await getSubmission(sub.id))?.status).toBe('pending');
    expect((await getSubmission(sub.id))?.detail).toContain('nonce');
    mode = 'visible';
    await due(); await processPending();
    expect((await getSubmission(sub.id))?.status).toBe('confirmed');
    expect((await getReceipt(b.buildId))?.tx_hash).toBe(hash);
  });

  test('an unverified hash is rejected if its eventual payload differs from the build', async () => {
    mode = 'outage';
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    inputs.set(hash, '0xdeadbeef');
    mode = 'visible';
    await processPending();
    expect((await getSubmission(sub.id))?.status).toBe('rejected');
    expect(await getReceipt(b.buildId)).toBeNull();
  });

  test('malformed RPC transaction data stays retryable rather than becoming a payload rejection', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = false; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    setRhcClientForTests({
      ...fake,
      async getTransaction(args: { hash: Hash }) {
        const tx = await fake.getTransaction(args);
        return args.hash === hash ? { ...tx, from: '0x1234' } : tx;
      },
    } as unknown as PublicClient);
    try {
      await processPending();
      expect((await getSubmission(sub.id))?.status).toBe('pending');
      expect(await getReceipt(b.buildId)).toBeNull();
      setRhcClientForTests(fake as unknown as PublicClient);
      await due(); await processPending();
      expect((await getSubmission(sub.id))?.status).toBe('confirmed');
      expect((await getReceipt(b.buildId))?.tx_hash).toBe(hash);
    } finally {
      setRhcClientForTests(fake as unknown as PublicClient);
    }
  });

  test('requires canonical inclusion and two confirmations before issuing a receipt', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = true; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    await processPending();
    expect((await getSubmission(sub.id))?.detail).toContain('awaiting inclusion');
    receiptMissing = false; canonicalHash = otherBlockHash;
    await due(); await processPending();
    expect((await getSubmission(sub.id))?.status).toBe('pending');
    expect(await getReceipt(b.buildId)).toBeNull();
    canonicalHash = blockHash; head = 100n;
    await due(); await processPending();
    expect((await getSubmission(sub.id))?.status).toBe('pending');
    expect(await getReceipt(b.buildId)).toBeNull();
    head = 101n;
    await due(); await processPending();
    expect((await getReceipt(b.buildId))?.body.status).toBe('settled');
  });

  test('a reconciliation discrepancy is not reported as clean settlement', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = false; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture('1');
    const sub = await reportSubmission(b.buildId, hash);
    await processPending();
    expect((await getSubmission(sub.id))?.detail).toContain('discrepancy');
    expect((await getReceipt(b.buildId))?.body.status).toBe('settled_with_discrepancy');
  });

  for (const outcome of ['success', 'reverted'] as const) {
    test(`a lost report response can be retried after ${outcome}`, async () => {
      mode = 'visible'; receiptStatus = outcome; receiptMissing = false; canonicalHash = blockHash; head = 101n;
      const { b, hash } = await fixture();
      const original = await reportSubmission(b.buildId, hash);
      await processPending();
      const expectedStatus = outcome === 'success' ? 'confirmed' : 'reverted';
      expect((await getSubmission(original.id))?.status).toBe(expectedStatus);
      const receipt = await getReceipt(b.buildId);
      expect(receipt?.body.status).toBe(outcome === 'success' ? 'settled' : 'reverted');

      mode = 'outage';
      const retried = await reportSubmission(b.buildId, hash);
      expect(retried.id).toBe(original.id);
      expect(retried.status).toBe(expectedStatus);
      expect((await getReceipt(b.buildId))?.id).toBe(receipt?.id);
      await expect(reportSubmission(b.buildId, `0x${'ee'.repeat(32)}` as Hash)).rejects.toMatchObject({ code: 'ALREADY_SETTLED' });
    });
  }

  test('duplicate hashes are idempotent and the submitted build cannot be overwritten', async () => {
    mode = 'outage'; receiptMissing = false;
    const first = await fixture();
    const second = await fixture();
    const [sub, duplicate] = await Promise.all([
      reportSubmission(first.b.buildId, first.hash), reportSubmission(first.b.buildId, first.hash),
    ]);
    expect(duplicate.id).toBe(sub.id);
    await expect(reportSubmission(second.b.buildId, first.hash)).rejects.toMatchObject({ code: 'SUBMISSION_CONFLICT' });
    expect(await submissionsForBuild(second.b.buildId)).toHaveLength(0);
    await expect(saveBuild({ ...first.b, tx: { ...first.b.tx!, data: '0xbeef' } })).rejects.toThrow('submitted build is immutable');
    expect((await getBuild(first.b.buildId))?.payloadHash).toBe(first.b.payloadHash);
  });
  test('submission block numbers preserve full bigint precision on reads', async () => {
    mode = 'visible';
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    await updateSubmission(sub.id, { block_number: 9007199254740993n });
    expect((await getSubmission(sub.id))?.block_number).toBe('9007199254740993');
    expect((await submissionsForBuild(b.buildId))[0].block_number).toBe('9007199254740993');
  });
  test('a payload already assigned to another build reports a conflict without changing either build', async () => {
    const first = await fixture();
    const second = await fixture();
    await expect(saveBuild({ ...second.b, tx: first.b.tx, payloadHash: first.b.payloadHash }, second.b))
      .rejects.toThrow('payload already assigned to another build');
    expect((await getBuild(first.b.buildId))?.payloadHash).toBe(first.b.payloadHash);
    expect((await getBuild(second.b.buildId))?.payloadHash).toBe(second.b.payloadHash);
  });
  test('stale concurrent build revisions cannot overwrite the first finalized payload', async () => {
    const { b } = await fixture();
    const first = structuredClone(b);
    const second = structuredClone(b);
    const data = '0x12345678' as Hex;
    first.tx!.data = data;
    first.payloadHash = payloadHash({ chainId: RHC_CHAIN_ID, from: user, to: router, value: 0n, data });
    await saveBuild(first, b);
    await expect(saveBuild(second, b)).rejects.toThrow('build changed');
    expect((await getBuild(b.buildId))?.payloadHash).toBe(first.payloadHash);
  });

  test('a stale worker outage cannot undo another worker’s signed settlement', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = false; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    const { promise: paused, resolve: entered } = Promise.withResolvers<void>();
    const { promise: release, resolve: unblock } = Promise.withResolvers<void>();
    let first = true;
    setRhcClientForTests({
      ...fake,
      async getTransaction(args: { hash: Hash }) {
        if (args.hash === hash && first) {
          first = false; entered(); await release;
          throw new Error('stale RPC outage');
        }
        return fake.getTransaction(args);
      },
    } as unknown as PublicClient);
    try {
      const slow = processPending();
      await paused;
      await processPending();
      expect((await getSubmission(sub.id))?.status).toBe('confirmed');
      const receipt = await getReceipt(b.buildId);
      expect(receipt).not.toBeNull();
      unblock();
      await slow;
      expect((await getSubmission(sub.id))?.status).toBe('confirmed');
      expect((await getReceipt(b.buildId))?.id).toBe(receipt?.id);
    } finally {
      unblock();
      setRhcClientForTests(fake as unknown as PublicClient);
    }
  });
  test('an in-flight signature cannot publish a receipt after revalidation fails', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = false; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    const { promise: paused, resolve: entered } = Promise.withResolvers<void>();
    const { promise: release, resolve: unblock } = Promise.withResolvers<void>();
    setReceiptSignerForTests({
      address: () => previousSigner.address(),
      async signHash(bodyHash) { entered(); await release; return previousSigner.signHash(bodyHash); },
    });
    try {
      const slow = processPending();
      await paused;
      mode = 'outage';
      await due(); await processPending();
      expect((await getSubmission(sub.id))?.status).toBe('pending');
      unblock();
      await slow;
      expect(await getReceipt(b.buildId)).toBeNull();
      mode = 'visible'; setReceiptSignerForTests(previousSigner);
      await due(); await processPending();
      expect((await getReceipt(b.buildId))?.body.status).toBe('settled');
    } finally {
      unblock();
      mode = 'visible';
      setReceiptSignerForTests(previousSigner);
    }
  });
  for (const secondFails of [false, true]) test(`unchanged rechecks cannot starve a slow signer${secondFails ? ' when a concurrent signer fails' : ''}`, async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = false; canonicalHash = blockHash; head = 101n;
    await store.query(`UPDATE submissions SET next_check_at = now() + interval '1 day'`);
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    const firstStarted = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    const firstRelease = Promise.withResolvers<void>();
    const secondRelease = Promise.withResolvers<void>();
    let calls = 0;
    setReceiptSignerForTests({
      address: () => previousSigner.address(),
      async signHash(bodyHash) {
        const first = ++calls === 1;
        (first ? firstStarted : secondStarted).resolve();
        await (first ? firstRelease.promise : secondRelease.promise);
        if (!first && secondFails) throw new Error('signer temporarily unavailable');
        return previousSigner.signHash(bodyHash);
      },
    });
    let slow: Promise<number> | undefined;
    let retry: Promise<number> | undefined;
    try {
      slow = processPending();
      await firstStarted.promise;
      await store.query(`UPDATE submissions SET next_check_at = now() - interval '1 second' WHERE id = $1`, [sub.id]);
      retry = processPending();
      await secondStarted.promise;
      if (secondFails) {
        secondRelease.resolve();
        await retry;
        expect((await getSubmission(sub.id))?.status).toBe('confirmed');
        firstRelease.resolve();
        await slow;
      } else {
        firstRelease.resolve();
        await slow;
        secondRelease.resolve();
        await retry;
      }
      expect((await getReceipt(b.buildId))?.tx_hash).toBe(hash);
    } finally {
      firstRelease.resolve(); secondRelease.resolve();
      if (slow) await slow;
      if (retry) await retry;
      setReceiptSignerForTests(previousSigner);
    }
  });

  test('changed canonical evidence invalidates an earlier in-flight signature', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = false; canonicalHash = blockHash; head = 101n;
    await store.query(`UPDATE submissions SET next_check_at = now() + interval '1 day'`);
    const { b, hash } = await fixture();
    const sub = await reportSubmission(b.buildId, hash);
    const firstStarted = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    const firstRelease = Promise.withResolvers<void>();
    const secondRelease = Promise.withResolvers<void>();
    let calls = 0;
    let changed = false;
    setRhcClientForTests({
      ...fake,
      async getTransactionReceipt(args: { hash: Hash }) {
        const receipt = await fake.getTransactionReceipt(args);
        return args.hash === hash && changed ? { ...receipt, blockHash: otherBlockHash, effectiveGasPrice: 3n } : receipt;
      },
    } as unknown as PublicClient);
    setReceiptSignerForTests({
      address: () => previousSigner.address(),
      async signHash(bodyHash) {
        const first = ++calls === 1;
        (first ? firstStarted : secondStarted).resolve();
        await (first ? firstRelease.promise : secondRelease.promise);
        return previousSigner.signHash(bodyHash);
      },
    });
    let slow: Promise<number> | undefined;
    let retry: Promise<number> | undefined;
    try {
      slow = processPending();
      await firstStarted.promise;
      changed = true; canonicalHash = otherBlockHash;
      await store.query(`UPDATE submissions SET next_check_at = now() - interval '1 second' WHERE id = $1`, [sub.id]);
      retry = processPending();
      await secondStarted.promise;
      firstRelease.resolve(); await slow;
      expect(await getReceipt(b.buildId)).toBeNull();
      secondRelease.resolve(); await retry;
      expect((await getReceipt(b.buildId))?.body.gas.effectiveGasPrice).toBe('3');
    } finally {
      firstRelease.resolve(); secondRelease.resolve();
      if (slow) await slow;
      if (retry) await retry;
      canonicalHash = blockHash;
      setRhcClientForTests(fake as unknown as PublicClient);
      setReceiptSignerForTests(previousSigner);
    }
  });

  test('a missing original is marked replaced after its same-nonce replacement is signed', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = true; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const original = await reportSubmission(b.buildId, hash);
    await processPending();
    expect((await getSubmission(original.id))?.tx_nonce).not.toBeNull();
    const replacement = `0x${'bb'.repeat(32)}` as Hash;
    inputs.set(replacement, b.tx!.data);
    await reportSubmission(b.buildId, replacement);
    receiptMissing = false;
    setRhcClientForTests({
      ...fake,
      async getTransaction(args: { hash: Hash }) {
        if (args.hash === hash) throw new TransactionNotFoundError({ hash });
        return fake.getTransaction(args);
      },
    } as unknown as PublicClient);
    try {
      await due(); await processPending();
      expect((await getReceipt(b.buildId))?.tx_hash).toBe(replacement);
      await due(); await processPending();
      expect((await getSubmission(original.id))?.status).toBe('replaced');
    } finally {
      setRhcClientForTests(fake as unknown as PublicClient);
    }
  });
  test('replacement remains trackable when an unsigned settlement is reorganized out', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = false; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const replacement = `0x${'dd'.repeat(32)}` as Hash;
    inputs.set(replacement, b.tx!.data);
    const original = await reportSubmission(b.buildId, hash);
    const next = await reportSubmission(b.buildId, replacement);
    setReceiptSignerForTests({ address: () => previousSigner.address(), async signHash() { throw new Error('signer unavailable'); } });
    try {
      await processPending();
      expect((await getSubmission(original.id))?.status).toBe('confirmed');
      expect((await getSubmission(next.id))?.status).toBe('pending');
      expect(await getReceipt(b.buildId)).toBeNull();
      setReceiptSignerForTests(previousSigner);
      setRhcClientForTests({
        ...fake,
        async getTransaction(args: { hash: Hash }) {
          if (args.hash === hash) throw new TransactionNotFoundError({ hash });
          return fake.getTransaction(args);
        },
      } as unknown as PublicClient);
      await due();
      await store.query(`UPDATE submissions SET next_check_at = now() - interval '2 seconds' WHERE id = $1`, [original.id]);
      await processPending();
      expect((await getSubmission(original.id))?.status).toBe('pending');
      expect((await getSubmission(next.id))?.status).toBe('confirmed');
      expect((await getReceipt(b.buildId))?.tx_hash).toBe(replacement);
    } finally {
      setReceiptSignerForTests(previousSigner);
      setRhcClientForTests(fake as unknown as PublicClient);
    }
  });

  test('concurrent settlement attempts for different hashes select only one winner', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = false; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const replacement = `0x${'cc'.repeat(32)}` as Hash;
    inputs.set(replacement, b.tx!.data);
    const a = await reportSubmission(b.buildId, hash);
    const z = await reportSubmission(b.buildId, replacement);
    const results = await Promise.all([
      updateSubmission(a.id, { status: 'confirmed', expectedAttempts: a.attempts }),
      updateSubmission(z.id, { status: 'confirmed', expectedAttempts: z.attempts }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await submissionsForBuild(b.buildId)).filter((s) => s.status === 'confirmed')).toHaveLength(1);
    await due(); await processPending();
  });

  test('replacement hashes can produce only one terminal submission and receipt', async () => {
    mode = 'visible'; receiptStatus = 'success'; receiptMissing = false; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const replacement = `0x${'ff'.repeat(32)}` as Hash;
    inputs.set(replacement, b.tx!.data);
    await reportSubmission(b.buildId, hash);
    await reportSubmission(b.buildId, replacement);
    await processPending();
    const rows = await submissionsForBuild(b.buildId);
    expect(rows.filter((s) => s.status === 'confirmed')).toHaveLength(1);
    expect(rows.filter((s) => s.status === 'replaced')).toHaveLength(1);
    expect((await store.query('SELECT id FROM receipts WHERE build_id = $1', [b.buildId])).length).toBe(1);
  });
  test('concurrent unknown hashes are capped per build while duplicates and a verified settlement remain available', async () => {
    await store.query(`UPDATE submissions SET created_at = now() - interval '2 days', next_check_at = now() + interval '1 day' WHERE status = 'pending' AND tx_nonce IS NULL`);
    mode = 'missing'; receiptMissing = false; receiptStatus = 'success'; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const hashes = Array.from({ length: 8 }, (_, i) => `0x${(2000000 + serial * 10 + i).toString(16).padStart(64, '0')}` as Hash);
    const results = await Promise.allSettled(hashes.map((h) => reportSubmission(b.buildId, h)));
    const accepted = results.filter((r): r is PromiseFulfilledResult<SubmissionRow> => r.status === 'fulfilled');
    expect(accepted).toHaveLength(4);
    expect(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'SUBMISSION_CAPACITY' && r.reason.status === 429)).toBe(true);
    const duplicate = await reportSubmission(b.buildId, accepted[0].value.tx_hash as Hash);
    expect(duplicate.id).toBe(accepted[0].value.id);
    mode = 'visible';
    setRhcClientForTests({
      ...fake,
      async getTransaction(args: { hash: Hash }) {
        if (args.hash !== hash) throw new TransactionNotFoundError(args);
        return fake.getTransaction(args);
      },
    } as unknown as PublicClient);
    try {
      const genuine = await reportSubmission(b.buildId, hash);
      expect(genuine.tx_nonce).not.toBeNull();
      await processPending();
      expect((await getReceipt(b.buildId))?.tx_hash).toBe(hash);
    } finally {
      setRhcClientForTests(fake as unknown as PublicClient);
    }
  });

  test('unverified admission is limited across builds for one wallet', async () => {
    await store.query(`UPDATE submissions SET created_at = now() - interval '2 days', next_check_at = now() + interval '1 day' WHERE status = 'pending' AND tx_nonce IS NULL`);
    mode = 'missing';
    const builds = await Promise.all(Array.from({ length: 5 }, () => fixture()));
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        const hash = `0x${(3000000 + serial * 100 + i * 4 + j).toString(16).padStart(64, '0')}` as Hash;
        await reportSubmission(builds[i].b.buildId, hash);
      }
    }
    await expect(reportSubmission(builds[4].b.buildId, builds[4].hash)).rejects.toMatchObject({ code: 'SUBMISSION_CAPACITY', status: 429 });
  });

  test('global unknown admission budget applies across wallets without blocking verified transactions', async () => {
    await store.query(`UPDATE submissions SET created_at = now() - interval '2 days', next_check_at = now() + interval '1 day' WHERE status = 'pending' AND tx_nonce IS NULL`);
    mode = 'missing';
    const { b, hash } = await fixture();
    await store.query(`INSERT INTO builds (id, quote_id, wallet, status, body, expires_at)
      SELECT 'quota_global_' || n, $1, 'wallet_' || n, 'submitted', '{}'::jsonb, now() + interval '1 hour'
      FROM generate_series(1, 256) n`, [b.quoteId]);
    await store.query(`INSERT INTO submissions (id, build_id, tx_hash, status)
      SELECT 'quota_global_' || n, 'quota_global_' || n, '0x' || lpad(to_hex(n + 4000000), 64, '0'), 'pending'
      FROM generate_series(1, 256) n`);
    try {
      await expect(reportSubmission(b.buildId, hash)).rejects.toMatchObject({ code: 'SUBMISSION_CAPACITY', status: 429 });
      mode = 'visible';
      const verified = await reportSubmission(b.buildId, hash);
      expect(verified.tx_nonce).not.toBeNull();
    } finally {
      await store.query(`DELETE FROM submissions WHERE id LIKE 'quota_global_%'`);
      await store.query(`DELETE FROM builds WHERE id LIKE 'quota_global_%'`);
    }
  });
  test('expired rechecks and fresh reports share the global admission budget atomically', async () => {
    await store.query(`UPDATE submissions SET created_at = now() - interval '2 days', next_check_at = now() + interval '1 day' WHERE status = 'pending' AND tx_nonce IS NULL`);
    mode = 'missing';
    const old = await fixture();
    const original = await reportSubmission(old.b.buildId, old.hash);
    await store.query(`UPDATE submissions SET created_at = now() - interval '25 hours', updated_at = now() - interval '2 minutes',
      detail = 'automatic tracking paused; report the original hash for a recheck; settlement unknown'
      WHERE id = $1`, [original.id]);
    const fresh = await fixture();
    const genuine = await fixture();
    await store.query(`INSERT INTO builds (id, quote_id, wallet, status, body, expires_at)
      SELECT 'quota_recheck_' || n, $1, 'other_wallet_' || n, 'submitted', '{}'::jsonb, now() + interval '1 hour'
      FROM generate_series(1, 255) n`, [old.b.quoteId]);
    await store.query(`INSERT INTO submissions (id, build_id, tx_hash, status)
      SELECT 'quota_recheck_' || n, 'quota_recheck_' || n, '0x' || lpad(to_hex(n + 5000000), 64, '0'), 'pending'
      FROM generate_series(1, 255) n`);
    try {
      const results = await Promise.allSettled([
        reportSubmission(old.b.buildId, old.hash),
        reportSubmission(fresh.b.buildId, fresh.hash),
      ]);
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      const failures = results.filter(r => r.status === 'rejected');
      expect(failures).toHaveLength(1);
      expect(failures[0].reason).toMatchObject({ code: 'SUBMISSION_CAPACITY', status: 429 });
      await store.query(`DELETE FROM submissions WHERE build_id = $1`, [fresh.b.buildId]);
      await store.query(`UPDATE submissions SET updated_at = now() - interval '2 minutes' WHERE id = $1 AND detail NOT LIKE '%recheck requested%'`, [original.id]);
      const queued = await reportSubmission(old.b.buildId, old.hash);
      expect(queued.id).toBe(original.id);
      expect(queued.detail).toContain('recheck requested');
      expect((await reportSubmission(old.b.buildId, old.hash)).id).toBe(original.id);
      await expect(reportSubmission(fresh.b.buildId, fresh.hash)).rejects.toMatchObject({ code: 'SUBMISSION_CAPACITY', status: 429 });
      mode = 'visible';
      expect((await reportSubmission(genuine.b.buildId, genuine.hash)).tx_nonce).not.toBeNull();
    } finally {
      await store.query(`DELETE FROM submissions WHERE id LIKE 'quota_recheck_%' OR build_id IN ($1, $2, $3)`, [old.b.buildId, fresh.b.buildId, genuine.b.buildId]);
      await store.query(`DELETE FROM builds WHERE id LIKE 'quota_recheck_%'`);
    }
  });
  test('a visible expired original recovers at full capacity without duplicate lookups or receipts', async () => {
    await store.query(`UPDATE submissions SET next_check_at = now() + interval '1 day'`);
    await store.query(`UPDATE submissions SET created_at = now() - interval '2 days' WHERE status = 'pending' AND tx_nonce IS NULL`);
    mode = 'missing'; receiptMissing = false; receiptStatus = 'success'; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const original = await reportSubmission(b.buildId, hash);
    await store.query(`UPDATE submissions SET created_at = now() - interval '25 hours', updated_at = now() - interval '2 minutes',
      detail = 'automatic tracking paused; report the original hash for a recheck; settlement unknown',
      next_check_at = now() + interval '1 day' WHERE id = $1`, [original.id]);
    await store.query(`INSERT INTO builds (id, quote_id, wallet, status, body, expires_at)
      SELECT 'quota_original_' || n, $1, 'wallet_original_' || n, 'submitted', '{}'::jsonb, now() + interval '1 hour'
      FROM generate_series(1, 256) n`, [b.quoteId]);
    await store.query(`INSERT INTO submissions (id, build_id, tx_hash, status, next_check_at)
      SELECT 'quota_original_' || n, 'quota_original_' || n, '0x' || lpad(to_hex(n + 6000000), 64, '0'), 'pending', now() + interval '1 day'
      FROM generate_series(1, 256) n`);
    let lookups = 0;
    let wrongPayload = false;
    setRhcClientForTests({
      ...fake,
      async getTransaction(args: { hash: Hash }) {
        lookups++;
        const tx = await fake.getTransaction(args);
        return wrongPayload ? { ...tx, input: '0xdeadbeef' as Hex } : tx;
      },
    } as unknown as PublicClient);
    try {
      await expect(reportSubmission(b.buildId, hash)).rejects.toMatchObject({ code: 'SUBMISSION_CAPACITY', status: 429 });
      expect(lookups).toBe(1);
      expect((await reportSubmission(b.buildId, hash)).id).toBe(original.id);
      expect(lookups).toBe(1);
      await store.query(`UPDATE submissions SET updated_at = now() - interval '2 minutes' WHERE id = $1`, [original.id]);
      mode = 'visible'; wrongPayload = true;
      await expect(reportSubmission(b.buildId, hash)).rejects.toMatchObject({ code: 'PAYLOAD_MISMATCH', status: 422 });
      expect(lookups).toBe(2);
      expect((await getSubmission(original.id))?.tx_nonce).toBeNull();
      await store.query(`UPDATE submissions SET updated_at = now() - interval '2 minutes' WHERE id = $1`, [original.id]);
      wrongPayload = false;
      const [first, second] = await Promise.all([reportSubmission(b.buildId, hash), reportSubmission(b.buildId, hash)]);
      expect(first.id).toBe(original.id);
      expect(second.id).toBe(original.id);
      expect(lookups).toBe(3);
      expect((await getSubmission(original.id))?.tx_nonce).not.toBeNull();
      await Promise.all([processPending(), processPending()]);
      expect((await getReceipt(b.buildId))?.tx_hash).toBe(hash);
      expect((await store.query('SELECT id FROM receipts WHERE build_id = $1', [b.buildId])).length).toBe(1);
    } finally {
      setRhcClientForTests(fake as unknown as PublicClient);
      await store.query(`DELETE FROM submissions WHERE id LIKE 'quota_original_%'`);
      await store.query(`DELETE FROM builds WHERE id LIKE 'quota_original_%'`);
    }
  });


  test('an RPC transaction with the wrong hash cannot bypass the unknown budget', async () => {
    mode = 'visible';
    const { b, hash } = await fixture();
    setRhcClientForTests({
      ...fake,
      async getTransaction(args: { hash: Hash }) {
        return { ...await fake.getTransaction(args), hash: otherBlockHash };
      },
    } as unknown as PublicClient);
    try {
      await expect(reportSubmission(b.buildId, hash)).rejects.toMatchObject({ code: 'PAYLOAD_MISMATCH' });
      expect(await submissionsForBuild(b.buildId)).toHaveLength(0);
    } finally {
      setRhcClientForTests(fake as unknown as PublicClient);
    }
  });


  test('expired unknown hashes pause and accept one original-hash recheck per cooldown', async () => {
    await store.query(`UPDATE submissions SET next_check_at = now() + interval '1 day'`);
    mode = 'missing'; receiptMissing = false; receiptStatus = 'success'; canonicalHash = blockHash; head = 101n;
    const { b, hash } = await fixture();
    const original = await reportSubmission(b.buildId, hash);
    await store.query(`UPDATE submissions SET created_at = now() - interval '25 hours', updated_at = now() - interval '2 minutes' WHERE id = $1`, [original.id]);
    let lookups = 0;
    let receiptUnavailable = false;
    setRhcClientForTests({
      ...fake,
      async getTransaction(args: { hash: Hash }) { lookups++; return fake.getTransaction(args); },
      async getTransactionReceipt(args: { hash: Hash }) {
        if (receiptUnavailable) throw new Error('receipt RPC unavailable');
        return fake.getTransactionReceipt(args);
      },
    } as unknown as PublicClient);
    try {
      await processPending();
      expect(lookups).toBe(0);
      const paused = await getSubmission(original.id);
      expect(paused?.status).toBe('pending');
      expect(paused?.detail).toContain('automatic tracking paused');
      expect(paused?.detail).toContain('original hash');
      expect(await processPending()).toBe(0);
      expect((await reportSubmission(b.buildId, hash)).id).toBe(original.id);
      expect(await processPending()).toBe(0);
      await store.query(`UPDATE submissions SET updated_at = now() - interval '2 minutes' WHERE id = $1`, [original.id]);
      mode = 'outage';
      const [first, duplicate] = await Promise.all([reportSubmission(b.buildId, hash), reportSubmission(b.buildId, hash)]);
      expect(first.id).toBe(original.id);
      expect(duplicate.id).toBe(original.id);
      await Promise.all([processPending(), processPending()]);
      expect(lookups).toBe(1);
      expect((await getSubmission(original.id))?.detail).toContain('automatic tracking paused');
      expect(await processPending()).toBe(0);
      await store.query(`UPDATE submissions SET updated_at = now() - interval '2 minutes' WHERE id = $1`, [original.id]);
      mode = 'visible'; receiptUnavailable = true;
      await reportSubmission(b.buildId, hash);
      await processPending();
      expect(lookups).toBe(2);
      expect((await getSubmission(original.id))?.tx_nonce).not.toBeNull();
      expect(await getReceipt(b.buildId)).toBeNull();
      receiptUnavailable = false;
      await store.query(`UPDATE submissions SET next_check_at = now() - interval '1 second' WHERE id = $1`, [original.id]);
      await processPending();
      expect(lookups).toBe(3);
      expect((await getReceipt(b.buildId))?.tx_hash).toBe(hash);
    } finally {
      setRhcClientForTests(fake as unknown as PublicClient);
    }
  });
});
