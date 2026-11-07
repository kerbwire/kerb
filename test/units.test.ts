import { describe, expect, test } from 'bun:test';
import {
  Decimal, applySlippage, feeOf, perShareToPerToken, perTokenToPerShare, premiumBps, pricePerShare, pricePerToken, raw,
  sharesPerToken, sharesPerTokenFromWad, sharesToRaw, toShares, NormalizationError,
} from '../src/normalize/units';

describe('shares-per-token conversion', () => {
  test('Robinhood uiMultiplier and Ondo sValue read as 1e18-scaled values', () => {
    expect(sharesPerTokenFromWad(1000566080061092436n).toString()).toBe('1.000566080061092436');
    expect(sharesPerTokenFromWad(10n ** 18n).toString()).toBe('1');
  });

  test('raw tokens -> shares applies the multiplier exactly once', () => {
    const m = sharesPerToken('1.001717991187472003'); // SPY on 4 Nov 2026
    const shares = toShares(raw(2n * 10n ** 18n), 18, m);
    expect(shares.toString()).toBe('2.003435982374944006');
  });

  test('shares -> raw rounds down so a sell never exceeds the requested shares', () => {
    const m = sharesPerToken('1.0009');
    const r = sharesToRaw(new Decimal('0.5') as any, 18, m);
    expect(toShares(r, 18, m).lte('0.5')).toBe(true);
    expect(toShares(raw(r + 1n), 18, m).gt('0.5')).toBe(true);
  });

  test('out-of-range multipliers are bad reads, never prices', () => {
    expect(() => sharesPerToken('0')).toThrow(NormalizationError);
    expect(() => sharesPerToken('12')).toThrow(NormalizationError);
    expect(() => sharesPerToken('NaN')).toThrow(NormalizationError);
  });

  // Property test: per-token and per-share views agree when inputs are consistent, and a double application is
  // off by exactly the multiplier, so it cannot hide.
  test('property: round-trips agree and double-application is detectable', () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let i = 0; i < 500; i++) {
      const m = sharesPerToken(new Decimal(0.5 + rnd() * 2.5).toDecimalPlaces(18));
      const share = pricePerShare(new Decimal(1 + rnd() * 2000).toDecimalPlaces(8));
      const token = perShareToPerToken(share, m);
      expect(perTokenToPerShare(token, m).minus(share).abs().lt('1e-30')).toBe(true);
      const doubled = perTokenToPerShare(pricePerToken(token.mul(m)), m); // mistakenly embedding twice
      if (!m.eq(1)) expect(doubled.div(share).minus(m).abs().lt('1e-30')).toBe(true);
    }
  });
});

describe('fees and slippage', () => {
  test('fee rounds down (user never pays more than disclosed)', () => {
    expect(feeOf(1_000_000n, 10)).toBe(1_000n);
    expect(feeOf(9_999n, 10)).toBe(9n);
    expect(feeOf(5n, 10)).toBe(0n);
    expect(() => feeOf(1n, -1)).toThrow();
    expect(() => feeOf(1n, 1.5)).toThrow();
  });
  test('minimum received rounds down', () => {
    expect(applySlippage(1_000_000n, 50)).toBe(995_000n);
    expect(applySlippage(1n, 50)).toBe(0n);
    expect(() => applySlippage(1n, 10_000)).toThrow();
  });
  test('premium is null without a reference, never zero', () => {
    expect(premiumBps(pricePerShare(100), null)).toBeNull();
    expect(premiumBps(pricePerShare(101), pricePerShare(100))).toBe(100);
    expect(premiumBps(pricePerShare(99.5), pricePerShare(100))).toBe(-50);
  });
});
