import { expect, test } from 'bun:test';
import { loadEnv } from '../src/config/env';

const data = { DATA_ONLY: 'true', ROUTING_ENABLED: 'false' };
const limits = [
  ['PORT', '1', '65535', '0', '65536'],
  ['MAX_TRADE_USD', '0.000001', '5000', '0', '5000.000001'],
  ['POOL_SANITY_BPS', '0', '300', '-1', '301'],
  ['MAX_IMPACT_BPS', '0', '100', '-1', '101'],
  ['RECORDER_INTERVAL_S', '30', '86400', '29', '86401'],
  ['DEFAULT_SLIPPAGE_BPS', '1', '500', '0', '501'],
  ['KERB_FEE_BPS', '0', '100', '-1', '101'],
] as const;

for (const [name, min, max, low, high] of limits) {
  test(name + ' accepts both endpoints and refuses out-of-bounds settings in either profile', () => {
    for (const mode of [data, { DATA_ONLY: 'false', KERB_FEE_RECIPIENT: '0x' + '1'.repeat(40) }]) {
      for (const value of [min, max]) {
        expect(loadEnv({ ...mode, [name]: value })[name]).toBe(Number(value));
      }
      for (const value of [low, high, 'NaN', 'Infinity', '-1', ...(name === 'MAX_TRADE_USD' ? [] : ['1.5'])]) {
        expect(() => loadEnv({ ...mode, [name]: value })).toThrow(new RegExp(name));
      }
    }
  });
}

test('the information profile keeps its deployment values and cannot turn on trading', () => {
  const current = loadEnv({ ...data, RECORDER_INTERVAL_S: '600' });
  expect(current).toMatchObject({ MAX_TRADE_USD: 5000, POOL_SANITY_BPS: 300, MAX_IMPACT_BPS: 100,
    DEFAULT_SLIPPAGE_BPS: 50, RECORDER_INTERVAL_S: 600, ROUTING_ENABLED: false });
  expect(loadEnv(data).RECORDER_INTERVAL_S).toBeUndefined();
  expect(() => loadEnv({ ...data, ROUTING_ENABLED: 'true' })).toThrow(/DATA_ONLY/);
});
