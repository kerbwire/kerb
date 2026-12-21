import type { BuildStatusResponse, SignedReceipt } from '../../../src/client';
import { ADDR, RHC_CHAIN_ID } from '../../../src/config/constants';
import { feeOf } from '../../../src/normalize/units';

const sameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Consistency check only. The caller must also verify the receipt against the trusted signer. */
export function matchesReconciledReceipt(
  record: BuildStatusResponse, receipt: SignedReceipt, expectedHash?: string,
): boolean {
  const { build, submissions, receipt: linked } = record;
  const { body } = receipt;
  const { actual, quoted, fee } = body;
  if (body.status !== 'settled' || !actual || actual.issues.length || body.chainId !== RHC_CHAIN_ID ||
      !linked || linked.id !== receipt.id || receipt.id !== body.receiptId || !sameHex(linked.bodyHash, receipt.bodyHash) ||
      build.status !== 'submitted' || build.buildId !== body.buildId || build.side !== body.side ||
      build.listingId !== body.listing.id || !build.payloadHash || !body.payloadHash || !sameHex(build.payloadHash, body.payloadHash) ||
      build.totalIn !== quoted.totalIn || build.minOut !== quoted.minOut || build.feeBps !== fee.bps ||
      (expectedHash !== undefined && !sameHex(expectedHash, body.txHash))) return false;

  const buy = body.side === 'buy';
  if (!sameHex(fee.token, ADDR.usdg) || !sameHex(buy ? body.tokenIn : body.tokenOut, fee.token) ||
      !body.listing.address || !sameHex(buy ? body.tokenOut : body.tokenIn, body.listing.address) ||
      (fee.bps > 0 && !fee.recipient)) return false;

  // Replacements can coexist, but only one transaction can have settled this build.
  const final = submissions.filter(s => s.status === 'confirmed' || s.status === 'reverted');
  const [submission] = final;
  if (final.length !== 1 || submission.status !== 'confirmed' || submission.id !== body.submissionId ||
      !sameHex(submission.txHash, body.txHash) || submission.blockNumber !== body.blockNumber) return false;
  const rec = submission.reconciliation;
  // The tracker currently records quotedOut as null even when the original quote is available.
  if (!rec?.ok || rec.issues.length || rec.minOut !== quoted.minOut ||
      (rec.quotedOut !== null && rec.quotedOut !== quoted.expectedOut) ||
      rec.amountIn !== actual.amountIn || rec.amountOut !== actual.amountOut || rec.feeTransferred !== fee.amount) return false;

  try {
    const spent = BigInt(actual.amountIn), received = BigInt(actual.amountOut), paid = BigInt(fee.amount);
    const limit = BigInt(quoted.totalIn), minimum = BigInt(quoted.minOut);
    // Buy fees are fixed at quote time. Sell fees apply to actual gross USDG before payment to the user.
    return spent > 0n && spent <= limit && minimum > 0n && received >= minimum &&
      paid === feeOf(buy ? limit : received + paid, fee.bps);
  } catch {
    return false;
  }
}
