import { expect, test } from 'bun:test';
import { comparisonInput, listings, mintFactor, parseVenue } from '../src/markets/compare';
import { resolveMarket } from '../src/markets/model';
import { excludedForBuild, knownRegion } from '../src/eligibility/rules';
import { countryFromHeaders } from '../src/eligibility/gate';
import { setEnvForTests } from '../src/config/env';

test('only known markets and pinned issuer deployments resolve', () => {
  expect(resolveMarket(' $nVdA ', ['NVDA'])).toBe('NVDA');
  expect(resolveMarket('NVDAx', [])).toBeUndefined();
  expect(resolveMarket('PAXG', [])).toBe('XAU');
  expect(resolveMarket('SYRUP', [])).toBeUndefined();
  expect(listings('NVDA').map((row) => row.network)).toEqual(['Solana', 'Ethereum', 'BNB Chain', 'Solana', 'Ethereum', 'BNB Chain']);
  expect(listings('XAU').every((row) => row.comparisonOnly)).toBeTrue();
  for (const amount of ['', 'oops', '1e5', '0', '-1', '5001', '0.0000001'])
    expect(comparisonInput.safeParse({ ticker: 'XAU', amount, side: 'buy' }).success).toBeFalse();
});
test('scaled UI changes only at activation, verified on the correct mint', () => {
  const ext = [
    { extension: 'tokenMetadata', state: { mint: 'pinned', symbol: 'NVDAx' } },
    { extension: 'pausableConfig', state: { paused: false } },
    {
      extension: 'scaledUiAmountConfig',
      state: { multiplier: '1.05', newMultiplier: '1.12', newMultiplierEffectiveTimestamp: 100 },
    },
  ];
  const info = { isInitialized: true, decimals: 8, extensions: ext };
  const payload = {
    result: {
      value: { owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', data: { parsed: { type: 'mint', info } } },
    },
  };
  expect(mintFactor(payload, 'pinned', 'NVDAx', 99999).toString()).toBe('1.05');
  expect(mintFactor(payload, 'pinned', 'NVDAx', 100000).toString()).toBe('1.12');
  expect(() => mintFactor(payload, 'fake', 'NVDAx', 100000)).toThrow();
  ext[1].state.paused = true;
  expect(() => mintFactor(payload, 'pinned', 'NVDAx', 100000)).toThrow();
});
test('bind vendor replies to exact pair, size and side, discard any transaction', () => {
  const payload = {
    inputMint: 'a',
    outputMint: 'b',
    inAmount: '1000',
    outAmount: '9007199254740993',
    swapMode: 'ExactIn',
    routePlan: [{}],
    transaction: 'do not forward',
  };
  expect(parseVenue('Solana', payload, 'a', 'b', '1000')).toEqual({ out: payload.outAmount, gasUsd: null });
  expect(() => parseVenue('Solana', payload, 'b', 'a', '1000')).toThrow();
  const eth = {
    code: 0,
    data: {
      routeSummary: {
        tokenIn: 'a',
        tokenOut: 'b',
        amountIn: '1000',
        amountOut: '101',
        gasUsd: '0.02',
        route: [[{}]],
      },
    },
  };
  expect(parseVenue('Ethereum', eth, 'a', 'b', '1000').gasUsd).toBe('0.02');
  expect(() => parseVenue('Ethereum', eth, 'a', 'b', '999')).toThrow();
});
test('unrecognized and excluded regions cannot qualify, spoofed headers have no authority', () => {
  for (const code of ['AF', 'SO', 'LY', 'US', 'CA', 'GB', 'UA']) expect(excludedForBuild().has(code)).toBeTrue();
  for (const code of ['AA', 'XK', 'T1', 'XX', 'ZZ', 'DE,US', '']) expect(knownRegion(code)).toBeFalse();
  setEnvForTests({ TRUST_GEO_HEADER: 'true', EDGE_ORIGIN_TOKEN: 'x'.repeat(32) });
  try {
    expect(countryFromHeaders(new Headers({ 'cf-ipcountry': 'DE' }))).toBeNull();
    expect(
      countryFromHeaders(new Headers({ 'cf-ipcountry': 'US, DE', 'x-kerb-origin-token': 'x'.repeat(32) })),
    ).toBeNull();
  } finally {
    setEnvForTests({});
  }
});
