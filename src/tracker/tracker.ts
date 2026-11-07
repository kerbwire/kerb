/**
 * Submission intake and settlement tracking.
 *  - The wallet broadcasts; the client reports the hash. Kerb fetches the transaction and accepts it only if
 *    (chainId, from, to, value, data) hash equals the approved build's payloadHash.
 *  - A worker polls pending submissions until included, reverted, or dropped. State lives in Postgres, so a
 *    restart resumes where it left off.
 *  - On inclusion Kerb reconciles actual token movements from the receipt logs against the quote and issues a
 *    signed receipt. Submission is never treated as completion, and nothing is retried automatically.
 */
import { decodeEventLog, getAddress, type Hash, type Hex } from 'viem';
import { rhcClient } from '../chain/clients';
import { erc20Abi } from '../chain/abis';
import { ADDR, RHC_CHAIN_ID } from '../config/constants';
import { findListing } from '../config/registry';
import { payloadHash } from '../build/encode';
import type { BuildRecord } from '../build/builder';
import { createSubmission, getBuild, duePendingSubmissions, updateSubmission, saveBuild, saveReceipt, submissionsForBuild, getReceipt, getQuoteById, type SubmissionRow } from '../db/repo';
import { bodyHashOf, receiptSigner } from '../receipts/signer';
import { Decimal, raw, toShares, sharesPerToken, toTokenAmount } from '../normalize/units';
import { randomUUID } from 'node:crypto';

export class SubmitError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

const DROP_AFTER_MS = 30 * 60_000;

export async function reportSubmission(buildId: string, txHash: Hash): Promise<SubmissionRow> {
  const b = await getBuild(buildId);
  if (!b) throw new SubmitError('BUILD_NOT_FOUND', 'unknown build', 404);
  if (!b.payloadHash || !b.tx) throw new SubmitError('BUILD_NOT_FINAL', 'build has no final transaction');
  const settled = (await submissionsForBuild(buildId)).find((s) => s.status === 'confirmed' || s.status === 'reverted');
  if (settled) throw new SubmitError('ALREADY_SETTLED', `this build already settled in ${settled.tx_hash}`, 409);

  // The tx may not be visible yet; accept the hash and verify in the worker. If visible now, verify immediately.
  const tx = await rhcClient().getTransaction({ hash: txHash }).catch(() => null);
  if (tx) verifyMatchesBuild(tx, b);
  const sub = await createSubmission(buildId, txHash);
  if (b.status !== 'submitted') { b.status = 'submitted'; await saveBuild(b); }
  return sub;
}

function verifyMatchesBuild(tx: { chainId?: number; from: string; to: string | null; value: bigint; input: Hex }, b: BuildRecord) {
  const h = payloadHash({ chainId: tx.chainId ?? RHC_CHAIN_ID, from: getAddress(tx.from), to: getAddress(tx.to ?? '0x0000000000000000000000000000000000000000'), value: tx.value, data: tx.input });
  if (h !== b.payloadHash) throw new SubmitError('PAYLOAD_MISMATCH', 'transaction does not match the approved build; not recorded as a Kerb trade', 422);
}

/** One worker pass. Returns how many submissions were examined. */
export async function processPending(): Promise<number> {
  const due = await duePendingSubmissions();
  for (const s of due) {
    try { await checkOne(s); } catch (err) {
      await updateSubmission(s.id, { detail: `check error: ${(err as Error).message}`.slice(0, 500), delayMs: 15_000 });
    }
  }
  return due.length;
}

async function checkOne(s: SubmissionRow) {
  const c = rhcClient();
  const b = await getBuild(s.build_id);
  if (!b) return updateSubmission(s.id, { status: 'rejected', detail: 'build missing' });
  const hash = s.tx_hash as Hash;
  const tx = await c.getTransaction({ hash }).catch(() => null);
  if (!tx) {
    // Same nonce already used by another transaction => this one was replaced (speed-up or cancel), not pending.
    if (s.tx_nonce !== null && s.wallet) {
      const used = await c.getTransactionCount({ address: s.wallet as `0x${string}`, blockTag: 'latest' }).catch(() => null);
      if (used !== null && used > Number(s.tx_nonce)) {
        return updateSubmission(s.id, { status: 'replaced', detail: 'the wallet replaced this transaction (speed-up or cancel). If the replacement carries the same swap, report its hash; otherwise nothing was traded.' });
      }
    }
    const age = Date.now() - Date.parse(s.created_at);
    if (age > DROP_AFTER_MS) return updateSubmission(s.id, { status: 'dropped', detail: 'transaction not found on chain after 30 minutes; nothing was traded' });
    return updateSubmission(s.id, { delayMs: 5_000 });
  }
  try { verifyMatchesBuild(tx, b); } catch (e) {
    return updateSubmission(s.id, { status: 'rejected', detail: (e as Error).message });
  }
  const rcpt = await c.getTransactionReceipt({ hash }).catch(() => null);
  if (!rcpt) return updateSubmission(s.id, { delayMs: 3_000, txNonce: tx.nonce, wallet: tx.from });

  if (rcpt.status !== 'success') {
    await updateSubmission(s.id, { status: 'reverted', block_number: rcpt.blockNumber, detail: 'transaction reverted on chain; no tokens moved except gas' });
    await issueReceipt(b, s, rcpt, null);
    return;
  }
  const rec = reconcile(b, rcpt.logs as any);
  await updateSubmission(s.id, { status: 'confirmed', block_number: rcpt.blockNumber, reconciliation: rec, detail: rec.ok ? 'settled' : `settled with discrepancy: ${rec.issues.join('; ')}` });
  await issueReceipt(b, s, rcpt, rec);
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

export function reconcile(b: BuildRecord, logs: { address: string; topics: Hex[]; data: Hex }[]): Reconciliation {
  const user = b.user.toLowerCase();
  let amountIn = 0n, amountOut = 0n, fee = 0n;
  for (const l of logs) {
    let ev: any;
    try { ev = decodeEventLog({ abi: erc20Abi, data: l.data, topics: l.topics as any }); } catch { continue; }
    if (ev.eventName !== 'Transfer') continue;
    const token = l.address.toLowerCase();
    const from = (ev.args.from as string).toLowerCase(), to = (ev.args.to as string).toLowerCase(), v = ev.args.value as bigint;
    if (token === b.tokenIn.toLowerCase() && from === user) amountIn += v;
    if (token === b.tokenOut.toLowerCase() && to === user) amountOut += v;
    if (b.feeRecipient && token === ADDR.usdg.toLowerCase() && to === b.feeRecipient.toLowerCase()) fee += v;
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

async function issueReceipt(b: BuildRecord, s: SubmissionRow, rcpt: { blockNumber: bigint; gasUsed: bigint; effectiveGasPrice: bigint; status: string; transactionHash: Hash }, rec: Reconciliation | null) {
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
  await saveReceipt({ id: body.receiptId, buildId: b.buildId, txHash: rcpt.transactionHash, body, bodyHash, signer: body.signer, signature });
}

export async function runWorker(signal?: AbortSignal) {
  while (!signal?.aborted) {
    const n = await processPending().catch((e) => { console.error('[worker]', e); return 0; });
    await new Promise((r) => setTimeout(r, n ? 500 : 2_000));
  }
}
