/**
 * Submission intake and settlement tracking.
 *  - The wallet broadcasts; the client reports the hash. Kerb fetches the transaction and accepts it only if
 *    (chainId, from, to, value, data) hash equals the approved build's payloadHash.
 *  - A worker polls pending submissions until included, reverted, or dropped. State lives in Postgres, so a
 *    restart resumes where it left off.
 *  - On inclusion Kerb reconciles actual token movements from the receipt logs against the quote and issues a
 *    signed receipt. Submission is never treated as completion, and transactions are never rebroadcast.
 */
import { decodeEventLog, getAddress, TransactionNotFoundError, TransactionReceiptNotFoundError, type Hash, type Hex } from 'viem';
import { rhcClient } from '../chain/clients';
import { erc20Abi } from '../chain/abis';
import { ADDR, RHC_CHAIN_ID } from '../config/constants';
import { findListing } from '../config/registry';
import { payloadHash } from '../build/encode';
import type { BuildRecord } from '../build/builder';
import { submissionWake } from './wake';
import { nextSubmissionDelayMs, createSubmission, getBuild, duePendingSubmissions, updateSubmission, recheckSubmission, claimSubmissionLookup, claimSubmissionRecheck, saveReceipt, submissionsForBuild, getReceipt, getQuoteById, type SubmissionRow } from '../db/repo';
import { bodyHashOf, receiptSigner } from '../receipts/signer';
import { Decimal, raw, toShares, sharesPerToken, toTokenAmount } from '../normalize/units';
import { randomUUID } from 'node:crypto';

export class SubmitError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

const CONFIRMATIONS = 2n;
const PAUSED_DETAIL = 'automatic tracking paused; report the original hash for a recheck; settlement unknown';
const RECHECK_DETAIL = 'explicit original hash recheck requested; settlement unverified';
const MAX_TRACK_AGE_MS = 24 * 60 * 60 * 1000;
const DROPPED_GRACE_MS = 15 * 60_000;

function missingBackoffMs(attempts: number): number {
  return Math.min(300_000, 5_000 * 2 ** Math.min(Math.max(0, attempts), 6));
}

export function publicSubmissionDetail(detail: string | null): string | null {
  if (detail?.startsWith('check error; settlement unverified:')) return 'check error; settlement unverified';
  if (detail?.startsWith('receipt issuance failed; retrying:')) return 'receipt issuance failed; retrying';
  return detail;
}

async function enqueue(...args: Parameters<typeof createSubmission>) {
  // Wake after commit. A lost acknowledgement also warrants a fresh database read.
  try { return await createSubmission(...args); }
  finally { submissionWake.notify(); }
}

export async function reportSubmission(buildId: string, txHash: Hash): Promise<SubmissionRow> {
  const b = await getBuild(buildId);
  if (!b) throw new SubmitError('BUILD_NOT_FOUND', 'unknown build', 404);
  if (!b.payloadHash || !b.tx) throw new SubmitError('BUILD_NOT_FINAL', 'build has no final transaction');
  const submissions = await submissionsForBuild(buildId);
  const existing = submissions.find((s) => s.tx_hash.toLowerCase() === txHash.toLowerCase());
  if (existing) {
    if (existing.status !== 'pending') return existing;
    try {
      const rechecked = await recheckSubmission(existing.id);
      if (rechecked) submissionWake.notify();
      return rechecked ?? existing;
    } catch (e) {
      if ((e as Error).message !== 'submission capacity') { submissionWake.notify(); throw e; }
      if (!await claimSubmissionLookup(existing.id)) return existing;
      const capacity = new SubmitError('SUBMISSION_CAPACITY', 'too many unverified pending transactions; report the original hash again later', 429);
      let tx;
      try {
        tx = await rhcClient().getTransaction({ hash: txHash });
      } catch {
        throw capacity;
      }
      verifyMatchesBuild(tx, b, txHash);
      try {
        return await enqueue(buildId, txHash, b.payloadHash, 'transaction matches approved payload; awaiting confirmation', { nonce: tx.nonce, wallet: tx.from });
      } catch (err) {
        if ((err as Error).message === 'submission capacity') throw capacity;
        throw err;
      }
    }
  }
  const settled = submissions.find((s) => s.status === 'confirmed' || s.status === 'reverted');
  if (settled) throw new SubmitError('ALREADY_SETTLED', `this build already settled in ${settled.tx_hash}`, 409);

  let detail = 'transaction not yet visible; payload unverified';
  let observed: { nonce: number; wallet: string } | undefined;
  try {
    const tx = await rhcClient().getTransaction({ hash: txHash });
    verifyMatchesBuild(tx, b, txHash);
    observed = { nonce: tx.nonce, wallet: tx.from };
    detail = 'transaction matches approved payload; awaiting confirmation';
  } catch (e) {
    if (e instanceof SubmitError) throw e;
    if (!(e instanceof TransactionNotFoundError)) detail = 'transaction lookup unavailable; payload unverified';
  }
  try {
    return await enqueue(buildId, txHash, b.payloadHash, detail, observed);
  } catch (e) {
    if ((e as Error).message === 'submission capacity') throw new SubmitError('SUBMISSION_CAPACITY', 'too many pending transactions; report the original hash again later', 429);
    if ((e as Error).message !== 'submission conflict') throw e;
    const current = await getBuild(buildId);
    const submissions = await submissionsForBuild(buildId);
    const existing = submissions.find((s) => s.tx_hash.toLowerCase() === txHash.toLowerCase());
    if (existing) return existing;
    const settled = submissions.find((s) => s.status === 'confirmed' || s.status === 'reverted');
    if (settled) throw new SubmitError('ALREADY_SETTLED', `this build already settled in ${settled.tx_hash}`, 409);
    if (current?.payloadHash !== b.payloadHash) throw new SubmitError('BUILD_CHANGED', 'the approved build changed; review the transaction again', 409);
    throw new SubmitError('SUBMISSION_CONFLICT', 'transaction hash is already associated with another build', 409);
  }
}

function verifyMatchesBuild(tx: { hash: Hash; chainId?: number; from: string; to: string | null; value: bigint; input: Hex }, b: BuildRecord, hash: Hash) {
  const h = payloadHash({ chainId: tx.chainId ?? RHC_CHAIN_ID, from: getAddress(tx.from), to: getAddress(tx.to ?? '0x0000000000000000000000000000000000000000'), value: tx.value, data: tx.input });
  if (tx.hash.toLowerCase() !== hash.toLowerCase() || h !== b.payloadHash) throw new SubmitError('PAYLOAD_MISMATCH', 'transaction does not match the approved build; not recorded as a Kerb trade', 422);
}

/** One worker pass. Returns how many submissions were examined. */
export async function processPending(): Promise<number> {
  const due = await duePendingSubmissions();
  for (const s of due) {
    try { await checkOne(s); } catch {
      await updateSubmission(s.id, {
        status: s.status === 'pending' ? undefined : 'pending',
        detail: 'check error; settlement unverified',
        delayMs: 15_000,
        expectedAttempts: s.attempts,
        pause: s.status === 'pending' && s.detail === RECHECK_DETAIL,
      });
    }
  }
  return due.length;
}

async function checkOne(s: SubmissionRow) {
  const update = (patch: Parameters<typeof updateSubmission>[1]) => updateSubmission(s.id, { ...patch, expectedAttempts: s.attempts });
  const c = rhcClient();
  const b = await getBuild(s.build_id);
  if (!b) return update({ status: 'rejected', detail: 'build missing' });
  const explicitRecheck = s.status === 'pending' && s.detail === RECHECK_DETAIL;
  const expiredAge = new Date(s.created_at).getTime() <= Date.now() - MAX_TRACK_AGE_MS;
  if (s.status === 'pending' && (s.tx_nonce === null || !s.wallet) && expiredAge && !explicitRecheck) {
    return update({ detail: PAUSED_DETAIL, pause: true });
  }
  if (explicitRecheck) {
    if (!await claimSubmissionRecheck(s.id, s.attempts)) return;
    s.attempts++;
  }
  if (s.status === 'pending' && s.tx_nonce !== null && s.wallet) {
    const receipt = await getReceipt(b.buildId);
    if (receipt) {
      const winner = (await submissionsForBuild(b.buildId)).find((other) =>
        other.id !== s.id && (other.status === 'confirmed' || other.status === 'reverted')
        && other.tx_hash.toLowerCase() === receipt.tx_hash.toLowerCase()
        && other.tx_nonce !== null && Number(other.tx_nonce) === Number(s.tx_nonce)
        && other.wallet?.toLowerCase() === s.wallet!.toLowerCase());
      if (winner) return update({ status: 'replaced', detail: `another transaction with this nonce settled the build: ${winner.tx_hash}` });
    }
  }
  const hash = s.tx_hash as Hash;
  let tx;
  try {
    tx = await c.getTransaction({ hash });
  } catch (e) {
    if (!(e instanceof TransactionNotFoundError)) throw e;
    const delayMs = missingBackoffMs(s.attempts);
    if (s.status !== 'pending') return update({ status: 'pending', detail: 'transaction not visible; settlement unverified', delayMs });
    if (s.tx_nonce !== null && s.wallet) {
      const used = await c.getTransactionCount({ address: s.wallet as `0x${string}`, blockTag: 'latest' });
      if (used > Number(s.tx_nonce)) {
        if (Date.now() > Date.parse(b.expiresAt) + DROPPED_GRACE_MS) {
          return update({ status: 'dropped', detail: 'wallet nonce advanced past transaction nonce after build expiry; transaction dropped' });
        }
        if (expiredAge) {
          return update({ detail: PAUSED_DETAIL, pause: true });
        }
        return update({ detail: 'wallet nonce advanced, but transaction is unavailable; inclusion or replacement remains unverified', delayMs });
      }
      if (expiredAge) {
        return update({ detail: PAUSED_DETAIL, pause: true });
      }
    }
    return update({ detail: 'transaction not visible; payload unverified', delayMs });
  }
  try { verifyMatchesBuild(tx, b, hash); } catch (e) {
    if (!(e instanceof SubmitError)) throw e;
    return update({ status: 'rejected', detail: (e as Error).message });
  }
  if (s.status === 'pending' && (s.tx_nonce === null || !s.wallet)) {
    if (!await update({ detail: 'transaction matches approved payload; awaiting confirmation', txNonce: tx.nonce, wallet: tx.from, delayMs: 0 })) return;
    s.attempts++;
    s.tx_nonce = String(tx.nonce);
    s.wallet = tx.from;
    s.detail = 'transaction matches approved payload; awaiting confirmation';
  }
  let rcpt;
  try {
    rcpt = await c.getTransactionReceipt({ hash });
  } catch (e) {
    if (!(e instanceof TransactionReceiptNotFoundError)) throw e;
    if (expiredAge) {
      return update({ status: 'pending', detail: PAUSED_DETAIL, pause: true, txNonce: tx.nonce, wallet: tx.from });
    }
    return update({ status: 'pending', detail: 'transaction matches approved payload; awaiting inclusion', delayMs: 3_000, txNonce: tx.nonce, wallet: tx.from });
  }
  const block = await c.getBlock({ blockNumber: rcpt.blockNumber });
  const head = await c.getBlockNumber();
  if (rcpt.transactionHash.toLowerCase() !== hash.toLowerCase() || !rcpt.blockHash || !block.hash || block.hash.toLowerCase() !== rcpt.blockHash.toLowerCase() || head < rcpt.blockNumber + CONFIRMATIONS - 1n) {
    return update({ status: 'pending', detail: 'inclusion is not yet canonical with sufficient confirmations', delayMs: 3_000, txNonce: tx.nonce, wallet: tx.from });
  }
  const settled = (await submissionsForBuild(b.buildId)).find((other) => other.id !== s.id && (other.status === 'confirmed' || other.status === 'reverted'));
  if (settled) {
    if (!await getReceipt(b.buildId)) {
      return update({ status: 'pending', detail: 'another transaction is awaiting settlement revalidation', delayMs: 5_000 });
    }
    const sameNonce = settled.tx_nonce !== null && Number(settled.tx_nonce) === tx.nonce && settled.wallet?.toLowerCase() === tx.from.toLowerCase();
    return update({
      status: sameNonce ? 'replaced' : 'rejected',
      detail: sameNonce ? `another transaction with this nonce settled the build: ${settled.tx_hash}` : `another transaction settled this build: ${settled.tx_hash}; this transaction may also have executed`,
    });
  }
  if (rcpt.status !== 'reverted' && rcpt.status !== 'success') throw new Error('unknown transaction receipt status');
  const rec = rcpt.status === 'success' ? reconcile(b, rcpt.logs) : null;
  const status = rcpt.status === 'success' ? 'confirmed' : 'reverted';
  const evidence = bodyHashOf({
    txHash: rcpt.transactionHash, blockHash: rcpt.blockHash, blockNumber: rcpt.blockNumber,
    status: rcpt.status, gasUsed: rcpt.gasUsed, effectiveGasPrice: rcpt.effectiveGasPrice,
    nonce: tx.nonce, wallet: tx.from.toLowerCase(), reconciliation: rec,
  });
  const attempts = s.attempts + (s.status === status && s.settlement_evidence === evidence ? 0 : 1);
  const detail = rec ? (rec.ok ? 'settled' : `settled with discrepancy: ${rec.issues.join('; ')}`) : 'transaction reverted on chain; no tokens moved except gas';
  if (await update({ status, block_number: rcpt.blockNumber, reconciliation: rec, detail, txNonce: tx.nonce, wallet: tx.from, settlementEvidence: evidence })) {
    try {
      await issueReceipt(b, s, rcpt, rec, attempts);
    } catch {
      await updateSubmission(s.id, {
        status, settlementEvidence: evidence, expectedAttempts: attempts, delayMs: 15_000,
        detail: 'receipt issuance failed; retrying',
      });
    }
  }
}

export interface Reconciliation {
  ok: boolean;
  issues: string[];
  amountIn: string;     // raw tokenIn that left the user
  amountOut: string;    // raw tokenOut the user received
  feeTransferred: string; // raw USDG received by the fee recipient
  minOut: string;
  quotedOut: string | null;
}

export type ReconciliationTerms = Pick<BuildRecord, 'user' | 'side' | 'tokenIn' | 'tokenOut' |
  'totalIn' | 'minOut' | 'feeBps' | 'feeRaw' | 'feeRecipient'>;

export function reconcile(b: ReconciliationTerms, logs: { address: string; topics: Hex[]; data: Hex }[]): Reconciliation {
  const user = b.user.toLowerCase();
  let amountIn = 0n, amountOut = 0n, fee = 0n;
  for (const l of logs) {
    let ev: any;
    try { ev = decodeEventLog({ abi: erc20Abi, data: l.data, topics: l.topics as any }); } catch { continue; }
    if (ev.eventName !== 'Transfer') continue;
    const token = l.address.toLowerCase();
    const from = (ev.args.from as string).toLowerCase(), to = (ev.args.to as string).toLowerCase(), v = ev.args.value as bigint;
    if (token === b.tokenIn.toLowerCase()) {
      if (from === user) amountIn += v;
      if (to === user) amountIn -= v;
    }
    if (token === b.tokenOut.toLowerCase()) {
      if (to === user) amountOut += v;
      if (from === user) amountOut -= v;
    }
    const feeSource = b.side === 'buy' ? user : ADDR.universalRouter.toLowerCase();
    if (b.feeRecipient && token === ADDR.usdg.toLowerCase() && from === feeSource && to === b.feeRecipient.toLowerCase()) fee += v;
  }
  const issues: string[] = [];
  if (amountOut < BigInt(b.minOut)) issues.push(`received ${amountOut} < signed minimum ${b.minOut}`);
  if (amountIn > BigInt(b.totalIn)) issues.push(`spent ${amountIn} > approved ${b.totalIn}`);
  if (b.side === 'buy' && b.feeRecipient && fee !== BigInt(b.feeRaw)) issues.push(`fee ${fee} != disclosed ${b.feeRaw}`);
  if (b.side === 'sell' && b.feeRecipient) {
    const gross = amountOut + fee;
    const expected = (gross * BigInt(b.feeBps)) / 10_000n;
    if (fee !== expected) issues.push(`fee ${fee} != ${b.feeBps} bps of ${gross}`);
  }
  return { ok: issues.length === 0, issues, amountIn: amountIn.toString(), amountOut: amountOut.toString(), feeTransferred: fee.toString(), minOut: b.minOut, quotedOut: null };
}

async function issueReceipt(b: BuildRecord, s: SubmissionRow, rcpt: { blockNumber: bigint; gasUsed: bigint; effectiveGasPrice: bigint; status: string; transactionHash: Hash }, rec: Reconciliation | null, attempts: number) {
  if (await getReceipt(b.buildId)) return;
  const q = await getQuoteById(b.quoteId);
  const opt = q?.routes.find((r) => r.routeId === b.routeId);
  const found = findListing(b.listingId);
  const m = opt ? sharesPerToken(opt.sharesPerToken) : null;
  const dec = found?.listing.decimals ?? 18;
  const stockRaw = rec ? (b.side === 'buy' ? BigInt(rec.amountOut) : BigInt(rec.amountIn)) : null;
  const usdgRaw = rec ? (b.side === 'buy' ? BigInt(rec.amountIn) : BigInt(rec.amountOut)) : null;
  const signer = receiptSigner();
  const body = {
    v: 1,
    receiptId: `rc_${randomUUID()}`,
    status: rcpt.status === 'success' ? (rec?.ok ? 'settled' : 'settled_with_discrepancy') : 'reverted',
    chainId: RHC_CHAIN_ID,
    txHash: rcpt.transactionHash,
    blockNumber: rcpt.blockNumber.toString(),
    quoteId: b.quoteId,
    buildId: b.buildId,
    routeId: b.routeId,
    submissionId: s.id,
    wallet: b.user,
    side: b.side,
    ticker: found?.ticker.ticker ?? null,
    issuer: found?.listing.issuer ?? null,
    listing: { id: b.listingId, symbol: found?.listing.symbol ?? null, address: found?.listing.address ?? null },
    route: opt?.routeLabel ?? null,
    payloadHash: b.payloadHash,
    tokenIn: b.tokenIn,
    tokenOut: b.tokenOut,
    quoted: { totalIn: b.totalIn, expectedOut: opt?.expectedOutRaw ?? null, minOut: b.minOut },
    actual: rec ? { amountIn: rec.amountIn, amountOut: rec.amountOut, issues: rec.issues } : null,
    underlyingShares: stockRaw !== null && m ? toShares(raw(stockRaw), dec, m).toSignificantDigits(15).toString() : null,
    usdg: usdgRaw !== null ? toTokenAmount(raw(usdgRaw), 6).toFixed(6) : null,
    sharesPerToken: opt?.sharesPerToken ?? null,
    normalizationVersion: b.normalizationVersion,
    fee: { bps: b.feeBps, amount: rec?.feeTransferred ?? '0', token: ADDR.usdg, recipient: b.feeRecipient },
    gas: { used: rcpt.gasUsed.toString(), effectiveGasPrice: rcpt.effectiveGasPrice.toString(), ethPaid: new Decimal((rcpt.gasUsed * rcpt.effectiveGasPrice).toString()).div('1e18').toString() },
    eligibilitySnapshot: b.eligibilitySnapshot,
    issuedAt: new Date().toISOString(),
    signer: await signer.address(),
  };
  const bodyHash = bodyHashOf(body);
  const signature = await signer.signHash(bodyHash);
  await saveReceipt({ id: body.receiptId, buildId: b.buildId, txHash: rcpt.transactionHash, body, bodyHash, signer: body.signer, signature, submissionId: s.id, attempts, status: rcpt.status === 'success' ? 'confirmed' : 'reverted' });
}

export async function runWorker(signal?: AbortSignal, singleProcess = false) {
  while (!signal?.aborted) {
    const version = submissionWake.snapshot();
    let delay = 2_000;
    try {
      if (await processPending()) delay = 500;
      else if (singleProcess) delay = Math.max(500, await nextSubmissionDelayMs());
    } catch { console.error('[worker] processing failed'); }
    await submissionWake.wait(version, delay, signal);
  }
}
