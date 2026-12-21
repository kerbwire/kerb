import { ApiError, type KerbClient, type Quote } from '../../../src/client';
import { USDG_DECIMALS } from '../../../src/config/constants';
import { Decimal, raw, sharesPerToken, toShares, toTokenAmount } from '../../../src/normalize/units';
import { quoteFailure, quoteRefusalMessage } from './presentation';
import { secondsUntilExpiry } from './quoteRefresh';

// A uint256 balance can have 78 digits and an ABI-scaled multiplier up to 19.
const BalanceDecimal = Decimal.clone({ precision: 97 });
const AMOUNT_LENGTH = 32;
const CAP_BACKOFF = ['0.98', '0.9', '0.5', '0.1'];

export function availableSellShares(balanceRaw: bigint, decimals: number, sharesPerTokenValue: string): string {
  const sharesPerRaw = toShares(raw(1n), decimals, sharesPerToken(sharesPerTokenValue));
  return new BalanceDecimal(sharesPerRaw).mul(balanceRaw.toString()).toFixed();
}

function quoteAmount(value: Decimal): string {
  const plain = value.toFixed();
  if (plain.length <= AMOUNT_LENGTH) return plain;
  const point = plain.indexOf('.');
  if ((point < 0 ? plain.length : point) > AMOUNT_LENGTH) return '9'.repeat(AMOUNT_LENGTH);
  const clipped = plain.slice(0, AMOUNT_LENGTH);
  return clipped.includes('.') ? clipped.replace(/0+$/, '').replace(/\.$/, '') : clipped;
}

export async function quoteSellMax({ ticker, listingId, balanceRaw, shares, capUsd, pricePerShare, quote, signal }: {
  ticker: string;
  listingId: string;
  balanceRaw: bigint;
  shares: string;
  capUsd: number;
  pricePerShare: string | null;
  quote: Pick<KerbClient, 'quote'>['quote'];
  signal: AbortSignal;
}): Promise<{ amount: string; limited: boolean; quote: Quote }> {
  signal.throwIfAborted();
  if (balanceRaw <= 0n) throw new Error('There is no wallet balance to sell for this issuer.');
  const available = new Decimal(shares);
  const cap = new Decimal(capUsd);
  if (!cap.isFinite() || cap.lte(0)) throw new Error('The trade limit is unavailable. Refresh and try again.');
  const price = pricePerShare === null ? null : new Decimal(pricePerShare);
  const start = price?.isFinite() && price.gt(0) ? Decimal.min(available, cap.div(price)) : available;
  let amount = quoteAmount(start);
  if (amount === '0') throw new Error('The balance is too small to enter a sell amount for this issuer.');

  for (let attempt = 0; attempt <= CAP_BACKOFF.length; attempt++) {
    let fresh: Quote | undefined;
    try {
      fresh = await quote({ ticker, side: 'sell', amount }, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof ApiError && error.code === 'AMOUNT_TOO_LARGE')) {
        throw new Error(quoteFailure(error, 'sell').message, { cause: error });
      }
    }
    signal.throwIfAborted();

    let ceiling = new Decimal(amount);
    if (fresh) {
      if (!secondsUntilExpiry(fresh.expiresAt, Date.now())) throw new Error('The Sell Max quote expired. Try again.');
      const route = fresh.routes.find(candidate => candidate.listingId === listingId);
      if (route) {
        const totalIn = BigInt(route.totalInRaw);
        if (totalIn > balanceRaw) throw new Error('The Sell Max quote exceeds your wallet balance. Refresh the balance and try again.');
        if (totalIn <= 0n) throw new Error('The balance is too small for a sell quote from this issuer.');
        const grossUsd = toTokenAmount(raw(BigInt(route.expectedOutRaw)), USDG_DECIMALS);
        if (grossUsd.lte(cap)) return { amount, limited: attempt > 0 || start.lt(available), quote: fresh };
        ceiling = ceiling.mul(cap).div(grossUsd);
      } else {
        const refusal = fresh.refusals.find(candidate => candidate.listingId === listingId);
        if (refusal?.code === 'AMOUNT_TOO_SMALL') throw new Error('The balance is too small for a sell quote from this issuer.');
        if (refusal?.code !== 'AMOUNT_TOO_LARGE') {
          throw new Error(refusal
            ? `${quoteRefusalMessage(refusal.code)} Check the issuer before trying again.`
            : 'The selected issuer has no Sell Max route. Refresh the quote or enter an amount manually.');
        }
        const reference = fresh.reference && new Decimal(fresh.reference.mid);
        if (reference?.isFinite() && reference.gt(0)) ceiling = Decimal.min(ceiling, cap.div(reference));
      }
    }

    if (attempt === CAP_BACKOFF.length) break;
    // A small buffer handles price drift; later probes trade size for a better chance of quoting.
    amount = quoteAmount(ceiling.mul(CAP_BACKOFF[attempt]));
    if (amount === '0') break;
  }
  throw new Error('Sell Max could not find a quote within the trading limit for this issuer. Enter a smaller amount and try again.');
}
