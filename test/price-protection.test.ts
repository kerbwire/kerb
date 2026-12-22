import { expect, test } from 'bun:test';
import { currentObservation, protectedMinimum } from '../src/quote/protection';
import { pricePerShare, sharesPerToken } from '../src/normalize/units';

test('checks the minimum in underlying shares exactly at the configured boundary', () => {
  const ref = pricePerShare('100'), multiplier = sharesPerToken('2');
  const buy = (usd: bigint) => protectedMinimum('buy', usd, 5n * 10n ** 17n, 18, multiplier, ref, 300);
  const sell = (usd: bigint) => protectedMinimum('sell', 5n * 10n ** 17n, usd, 18, multiplier, ref, 300);
  expect(buy(103000000n)).toBe(true);
  expect(buy(103000001n)).toBe(false);
  expect(sell(97000000n)).toBe(true);
  expect(sell(96999999n)).toBe(false);
  expect(buy(0n)).toBe(false);
  expect(sell(0n)).toBe(false);
});
test('observation timestamps cannot be invalid, in the future or beyond the age limit', () => {
  expect(currentObservation('bad', 15, 20000)).toBe(false);
  expect(currentObservation(new Date(20001).toISOString(), 15, 20000)).toBe(false);
  expect(currentObservation(new Date(4999).toISOString(), 15, 20000)).toBe(false);
  expect(currentObservation(new Date(5000).toISOString(), 15, 20000)).toBe(true);
});
