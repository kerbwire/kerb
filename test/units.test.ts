import { describe, expect, test } from 'bun:test';
import {
  Decimal, applySlippage, feeOf, fromTokenAmount, perShareToPerToken, perTokenToPerShare, premiumBps, pricePerShare, pricePerToken, raw,
  sharesPerToken, sharesPerTokenFromWad, sharesToRaw, toShares, toTokenAmount, NormalizationError,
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
    expect(() => sharesPerToken('0.01')).toThrow(expect.objectContaining({ code: 'SHARES_PER_TOKEN_OUT_OF_RANGE' }));
    expect(() => sharesPerToken('100')).toThrow(NormalizationError);
    expect(() => sharesPerToken('NaN')).toThrow(NormalizationError);
    expect(sharesPerToken('0.010000000000000001').toString()).toBe('0.010000000000000001');
    expect(sharesPerToken('20').toString()).toBe('20');
    expect(sharesPerToken('99.999999999999999999').toString()).toBe('99.999999999999999999');
  });

  test('fractional USDG is never rounded up to collect one extra raw unit', () => {
    const amount = fromTokenAmount('123.00099999', 6);
    expect(amount).toBe(raw(123_000_999n));
    expect(toTokenAmount(amount, 6).toString()).toBe('123.000999');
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
    expect(() => feeOf(1n, 10_001)).toThrow(expect.objectContaining({ code: 'BAD_FEE_BPS' }));
  });
  test('minimum received rounds down', () => {
    expect(applySlippage(1_000_000n, 50)).toBe(995_000n);
    expect(applySlippage(1n, 50)).toBe(0n);
    expect(() => applySlippage(1n, 10_000)).toThrow();
    expect(() => applySlippage(1n, -1)).toThrow(expect.objectContaining({ code: 'BAD_SLIPPAGE' }));
  });
  test('raw fee and minimum are the largest permitted integers, including beyond safe JS numbers', () => {
    for (const amount of [0n, 1n, 9_999n, 10_000n, 123_456_789_012_345_679_891n]) {
      for (const bps of [0, 1, 49, 50, 5_000, 9_999, 10_000]) {
        const fee = feeOf(amount, bps);
        const exactFeeNumerator = amount * BigInt(bps);
        expect(fee).toBeGreaterThanOrEqual(0n);
        expect(fee).toBeLessThanOrEqual(amount);
        expect(fee * 10_000n).toBeLessThanOrEqual(exactFeeNumerator);
        expect((fee + 1n) * 10_000n).toBeGreaterThan(exactFeeNumerator);
        if (bps === 10_000) continue;
        // A sale protects net proceeds, not the amount before the disclosed fee.
        const net = amount - fee;
        const min = applySlippage(net, bps);
        const exactMinNumerator = net * (10_000n - BigInt(bps));
        expect(min).toBeGreaterThanOrEqual(0n);
        expect(min).toBeLessThanOrEqual(net);
        expect(min * 10_000n).toBeLessThanOrEqual(exactMinNumerator);
        expect((min + 1n) * 10_000n).toBeGreaterThan(exactMinNumerator);
      }
    }
  });
  test('premium is null without a reference, never zero', () => {
    expect(premiumBps(pricePerShare(100), null)).toBeNull();
    expect(premiumBps(pricePerShare(100), pricePerShare(0))).toBeNull();
    expect(premiumBps(pricePerShare(100), pricePerShare(-1))).toBeNull();
    expect(premiumBps(pricePerShare('100.0019'), pricePerShare(100))).toBe(0.1);
    expect(premiumBps(pricePerShare(101), pricePerShare(100))).toBe(100);
    expect(premiumBps(pricePerShare(99.5), pricePerShare(100))).toBe(-50);
  });
});
