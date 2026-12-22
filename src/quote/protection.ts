import type { ShareMark } from '../marks/robinhood';
import { raw, toShares, toTokenAmount, type Decimal, type SharesPerToken } from '../normalize/units';
import { USDG_DECIMALS } from '../config/constants';

export const minimumMessage = 'The minimum after fees and slippage is too far from the reference. Reduce the amount or tolerance.';

export function currentObservation(iso: string, limitSeconds: number, now = Date.now()) {
  const age = now - Date.parse(iso);
  return Number.isFinite(age) && age >= 0 && age <= limitSeconds * 1000;
}

// An explicit halt must not silently fall through to the secondary price feed.
export function blockedReference(ref: ShareMark | null, limitBps: number) {
  if (!ref) return null;
  if (ref.isTradingHalt) return { code: 'TRADING_HALT', message: 'The underlying share is halted. Wait for trading to resume.' };
  if (![ref.bid, ref.ask, ref.mid].every(d => d.isFinite() && d.gt(0)) ||
      ref.bid.gt(ref.mid) || ref.mid.gt(ref.ask) || ref.ask.minus(ref.bid).mul(10_000).gt(ref.mid.mul(limitBps))) {
    return { code: 'REFERENCE_SPREAD', message: 'The reference bid and ask are too far apart. Wait for a reliable price.' };
  }
  return null;
}

// Test the actual guaranteed output, including Kerb fees and slippage, in share units.
// Gas varies separately. Compare before rounding for display and never apply fees twice.
export function protectedMinimum(side: 'buy' | 'sell', totalIn: bigint, minOut: bigint, decimals: number,
  conversion: SharesPerToken, reference: Decimal, limitBps: number) {
  if (totalIn <= 0n || minOut <= 0n || !reference.isFinite() || reference.lte(0)) return false;
  const buy = side === 'buy';
  const cash = toTokenAmount(raw(buy ? totalIn : minOut), USDG_DECIMALS);
  const value = toShares(raw(buy ? minOut : totalIn), decimals, conversion).mul(reference);
  return buy ? cash.mul(10_000).lte(value.mul(10_000 + limitBps)) :
    cash.mul(10_000).gte(value.mul(10_000 - limitBps));
}
