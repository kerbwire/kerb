import { expect, test } from 'bun:test';
import { checkNetworks, matchesTradeState, tradeSettings } from '../scripts/trade-preflight';
import { RULES_VERSION } from '../src/eligibility/rules';

const profile = {
  NODE_ENV: 'production', DATA_ONLY: 'false', TESTER_MODE: 'false', ROUTING_ENABLED: 'false',
  TRUST_GEO_HEADER: 'true', RECEIPT_SIGNER: 'kms', AWS_REGION: 'us-east-1', RECEIPT_KMS_KEY_ID: 'example',
  DATABASE_URL: 'postgresql://example.neon.tech/kerb?sslmode=verify-full', KERB_FEE_BPS: '0',
  EDGE_ORIGIN_TOKEN: 'e'.repeat(32), ADMIN_TOKEN: 'a'.repeat(32),
  RHC_RPC_URL: 'https://lb.drpc.org/ogrpc?network=robinhood&dkey=fixture',
  ETH_RPC_URL: 'https://lb.drpc.org/ogrpc?network=ethereum&dkey=fixture',
  BSC_RPC_URL: 'https://lb.drpc.org/ogrpc?network=bsc&dkey=fixture',
};

test('preflight accepts a locked profile, rejects unsafe or incomplete setups without logging secrets', () => {
  expect(tradeSettings(profile)).toEqual([]);
  for (const override of [
    { ROUTING_ENABLED: 'true' }, { DATA_ONLY: 'true' }, { TRUST_GEO_HEADER: 'false' }, { NODE_ENV: 'test' },
    { TESTER_MODE: 'true' }, { TESTER_WALLETS: 'private-marker' }, { RECEIPT_SIGNER_PRIVATE_KEY: 'private-marker' },
    { RECEIPT_SIGNER: 'env' }, { RECEIPT_KMS_KEY_ID: '' }, { AWS_REGION: '' }, { ADMIN_TOKEN: profile.EDGE_ORIGIN_TOKEN },
    { RHC_RPC_URL: 'https://robinhood.drpc.org' }, { DATABASE_URL: 'postgresql://example.neon.tech/db?sslmode=require' },
    { ETH_RPC_URL: 'https://lb.drpc.org.invalid/?dkey=private-marker' }, { KERB_FEE_BPS: '5' },
    { KERB_FEE_BPS: '' }, { ENABLED_TICKERS: 'INVALID' }, { SINGLE_PROCESS_TRACKING: 'true', RUN_WORKER: 'false' },
  ]) {
    const errors = tradeSettings({ ...profile, ...override });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join(' ')).not.toContain('private-marker');
  }
});

test('network check uses one chain ID per service with no wallet, retries or redirects', async () => {
  const calls: unknown[] = [];
  const mock = Object.assign(async (_: unknown, init?: RequestInit) => {
    calls.push([init?.redirect, JSON.parse(String(init?.body))]);
    return Response.json({ id: 1, result: '0x' + [4663, 56, 1][calls.length - 1].toString(16) });
  }, { preconnect: fetch.preconnect });
  expect(await checkNetworks(profile, mock)).toEqual([]);
  expect(calls).toHaveLength(3);
  for (const call of calls) expect(call).toEqual(['error', { id: 1, jsonrpc: '2.0', method: 'eth_chainId', params: [] }]);
});

test('wrong networks, missing providers and provider errors fail without disclosing endpoints', async () => {
  let calls = 0;
  const mock = Object.assign(async () => {
    if (++calls === 1) throw new Error(profile.RHC_RPC_URL);
    return Response.json({ id: 1, result: '0x1' });
  }, { preconnect: fetch.preconnect });
  const errors = await checkNetworks({ ...profile, ETH_RPC_URL: 'https://example.invalid' }, mock);
  expect(calls).toBe(2);
  expect(errors).toHaveLength(3);
  expect(errors.join(' ')).not.toContain('fixture');
});

const active = {
  country: 'DE', regionKnown: true, regionExcluded: false, routingEnabled: true, paused: false,
  legalSignOffCoversRegion: true, canTrade: true, testerMode: false, testerApproved: null, rulesVersion: RULES_VERSION,
};
test('an enabled switch alone cannot certify live trading', () => {
  expect(matchesTradeState(false, true, active)).toBe(true);
  expect(matchesTradeState(false, false, active)).toBe(false);
  for (const change of [
    { country: 'US' }, { country: 'CA' }, { country: 'XX' }, { country: null }, { testerMode: true },
    { regionExcluded: true }, { regionKnown: false }, { legalSignOffCoversRegion: false }, { paused: true },
    { canTrade: false }, { routingEnabled: false }, { rulesVersion: 'outdated' },
  ]) expect(matchesTradeState(false, true, { ...active, ...change })).toBe(false);
});

test('staging verifies a trade profile while routing is still locked', () => {
  const locked = { ...active, routingEnabled: false, legalSignOffCoversRegion: false, canTrade: false };
  expect(matchesTradeState(true, false, locked)).toBe(true);
  expect(matchesTradeState(true, true, locked)).toBe(false);
  expect(matchesTradeState(true, false, { ...locked, canTrade: true })).toBe(false);
  expect(matchesTradeState(true, false, { ...locked, routingEnabled: true })).toBe(false);
  expect(matchesTradeState(false, false, locked)).toBe(false);
});

test('dRPC dashboard endpoints allow only the intended network and exact provider host', async () => {
  const fake = 'synthetic-test-value';
  const base = 'https://lb.drpc.live';
  const current = { ...profile, RHC_RPC_URL: base + '/robinhood/' + fake, ETH_RPC_URL: base + '/ethereum/' + fake, BSC_RPC_URL: base + '/bsc/' + fake };
  expect(tradeSettings(current)).toEqual([]);
  for (const url of [
    current.ETH_RPC_URL, current.BSC_RPC_URL, base + '/robinhood/', base + '/robinhood/short',
    base + '.invalid/robinhood/' + fake, base + '/robinhood/' + fake + '/other',
    current.RHC_RPC_URL + '?network=other', 'https://lb.drpc.org/ogrpc?network=bsc&dkey=fixture',
    'https://lb.drpc.org/ogrpc?network=robinhood&network=bsc&dkey=fixture',
  ]) {
    const bad = { ...current, RHC_RPC_URL: url };
    expect(tradeSettings(bad)).toContain('Set a dedicated dRPC endpoint for RHC_RPC_URL');
    let requests = 0;
    const mock = Object.assign(async () => {
      requests++;
      return Response.json({ id: 1, result: requests === 1 ? '0x38' : '0x1' });
    }, { preconnect: fetch.preconnect });
    expect(await checkNetworks(bad, mock)).toEqual(['Invalid RHC_RPC_URL']);
    expect(requests).toBe(2);
  }
});
