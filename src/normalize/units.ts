/**
 * The ONLY module allowed to apply a shares-per-token conversion. Branded types make it a compile error to
 * mix raw token amounts, share counts, per-token prices and per-share prices, which is how a multiplier
 * gets applied twice.
 *
 * Conventions
 *  - RawAmount: integer base units (bigint), as on-chain.
 *  - SharesPerToken: how many underlying shares ONE whole token (10^decimals raw) represents.
 *      Robinhood: uiMultiplier / 1e18.   Ondo: sValue / 1e18.
 *  - PricePerToken: USD per whole token (what pools and the RHC Chainlink feeds report).
 *  - PricePerShare: USD per underlying share (what the stock market and Robinhood's /prices bid/ask report).
 */
import Decimal from 'decimal.js';

Decimal.set({ precision: 50, rounding: Decimal.ROUND_DOWN });

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type RawAmount = Brand<bigint, 'RawAmount'>;
export type TokenAmount = Brand<Decimal, 'TokenAmount'>;
export type SharesPerToken = Brand<Decimal, 'SharesPerToken'>;
export type Shares = Brand<Decimal, 'Shares'>;
export type PricePerToken = Brand<Decimal, 'PricePerToken'>;
export type PricePerShare = Brand<Decimal, 'PricePerShare'>;
export type Usd = Brand<Decimal, 'Usd'>;

export class NormalizationError extends Error {
  constructor(public code: string, message?: string) { super(message ?? code); }
}

export const raw = (v: bigint) => v as RawAmount;
export const usd = (v: Decimal.Value) => new Decimal(v) as Usd;
export const pricePerShare = (v: Decimal.Value) => new Decimal(v) as PricePerShare;
export const pricePerToken = (v: Decimal.Value) => new Decimal(v) as PricePerToken;

export function sharesPerToken(v: Decimal.Value): SharesPerToken {
  const d = new Decimal(v);
  // Sanity band: corporate actions move this slowly; anything outside is a bad read, never a price.
  if (!d.isFinite() || d.lte(0.2) || d.gte(5)) throw new NormalizationError('SHARES_PER_TOKEN_OUT_OF_RANGE', `sharesPerToken ${d}`);
  return d as SharesPerToken;
}

/** 1e18-scaled on-chain value (uiMultiplier, sValue) -> SharesPerToken. */
export function sharesPerTokenFromWad(wad: bigint): SharesPerToken {
  return sharesPerToken(new Decimal(wad.toString()).div('1e18'));
}

export function toTokenAmount(r: RawAmount, decimals: number): TokenAmount {
  return new Decimal(r.toString()).div(new Decimal(10).pow(decimals)) as TokenAmount;
}

export function fromTokenAmount(t: Decimal.Value, decimals: number): RawAmount {
  const scaled = new Decimal(t).mul(new Decimal(10).pow(decimals)).toDecimalPlaces(0, Decimal.ROUND_DOWN);
  return BigInt(scaled.toFixed(0)) as RawAmount;
}

export function toShares(r: RawAmount, decimals: number, m: SharesPerToken): Shares {
  return toTokenAmount(r, decimals).mul(m) as Shares;
}

/** Shares -> raw token units (rounded down). */
export function sharesToRaw(s: Shares, decimals: number, m: SharesPerToken): RawAmount {
  return fromTokenAmount(s.div(m), decimals);
}

export function perTokenToPerShare(p: PricePerToken, m: SharesPerToken): PricePerShare {
  return p.div(m) as PricePerShare;
}

export function perShareToPerToken(p: PricePerShare, m: SharesPerToken): PricePerToken {
  return p.mul(m) as PricePerToken;
}

/** USD units of a 6-decimal stablecoin (USDG). */
export function usdFromRaw(r: RawAmount, decimals = 6): Usd {
  return toTokenAmount(r, decimals) as unknown as Usd;
}

/** Premium of an execution price vs a reference (bps, signed). Null when no reference — never a zero premium. */
export function premiumBps(exec: PricePerShare, ref: PricePerShare | null): number | null {
  if (!ref || ref.lte(0)) return null;
  return exec.div(ref).minus(1).mul(10_000).toDecimalPlaces(1).toNumber();
}

/** Fee on an amount in raw units, rounded down (the payer never pays more than disclosed). */
export function feeOf(amount: bigint, bps: number): bigint {
  if (bps < 0 || bps > 10_000 || !Number.isInteger(bps)) throw new NormalizationError('BAD_FEE_BPS');
  return (amount * BigInt(bps)) / 10_000n;
}

/** Minimum received after slippage tolerance, rounded down. */
export function applySlippage(amountOut: bigint, slippageBps: number): bigint {
  if (slippageBps < 0 || slippageBps >= 10_000) throw new NormalizationError('BAD_SLIPPAGE');
  return (amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
}

export { Decimal };
