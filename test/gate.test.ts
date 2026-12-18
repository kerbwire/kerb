import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { connect, migrate, setDbForTests } from '../src/db/db';
import { addLegalGate, setSetting } from '../src/db/repo';
import { checkExecutionGate, GateError } from '../src/eligibility/gate';
import { resolveCountry } from '../src/eligibility/testers';
import { attestationTypedData } from '../src/eligibility/attestation';
import { setEnvForTests } from '../src/config/env';
import { rejectKeyMaterial } from '../src/api/keyguard';
import { receiptSigner, setReceiptSignerForTests } from '../src/receipts/signer';

// Ephemeral keys are generated only for offline tests.
const acct = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());

async function signed(country: string, a = acct) {
  const td = attestationTypedData(a.address, country);
  const signature = await a.signTypedData(td as any);
  return { message: td.message, signature };
}

const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { if (e instanceof GateError) return e.code; throw e; } };

beforeAll(async () => {
  const d = await connect('memory');
  await migrate(d);
  setDbForTests(d);
});

beforeEach(async () => {
  setEnvForTests({ ROUTING_ENABLED: 'true' });
  await setSetting('execution', { paused: false });
});

describe('execution gate', () => {
  test('routing switch off refuses everything', async () => {
    setEnvForTests({ ROUTING_ENABLED: 'false' });
    expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: await signed('DE') }))).toBe('ROUTING_DISABLED');
  });

  test('no legal sign-off on file refuses', async () => {
    expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: await signed('DE') }))).toBe('ROUTING_DISABLED');
  });

  test('legal sign-off covering the region + valid declaration passes; snapshot is returned', async () => {
    await addLegalGate({ allowedRegions: ['DE', 'FR'], opinionHash: 'a'.repeat(64), signedBy: 'counsel-of-record' });
    const r = await checkExecutionGate({ country: 'de', wallet: acct.address, attestation: await signed('DE') });
    expect(r.allowed).toBe(true);
    expect(r.snapshot).toMatch(/^0x[0-9a-f]{64}$/);
  });

  test('region outside the sign-off refuses', async () => {
    expect(await code(checkExecutionGate({ country: 'IT', wallet: acct.address, attestation: await signed('IT') }))).toBe('ROUTING_DISABLED');
  });

  test('excluded and unknown regions refuse before anything else', async () => {
    for (const c of ['US', 'AE', 'GB', 'CA', 'CH', 'RU', 'IR', 'KP']) {
      expect(await code(checkExecutionGate({ country: c, wallet: acct.address, attestation: await signed(c) }))).toBe('ELIGIBILITY_GEO_EXCLUDED');
    }
    for (const c of ['XX', 'T1', '', null]) {
      expect(await code(checkExecutionGate({ country: c as any, wallet: acct.address, attestation: await signed('DE') }))).toBe('ELIGIBILITY_GEO_UNKNOWN');
    }
  });

  test('declaration required, must match the wallet and the network region', async () => {
    expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: null }))).toBe('ATTESTATION_REQUIRED');
    expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: await signed('FR') }))).toBe('ELIGIBILITY_GEO_EXCLUDED');
    expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: await signed('DE', other) }))).toBe('ATTESTATION_WALLET_MISMATCH');
    const a = await signed('DE');
    const forged = { message: a.message, signature: (await other.signTypedData(attestationTypedData(acct.address, 'DE') as any)) };
    expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: forged }))).toBe('ATTESTATION_BAD_SIGNATURE');
    const expired = await signed('DE');
    expired.message.expiresAt = 1n;
    expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: expired }))).toBe('ATTESTATION_EXPIRED');
  });

  test('rejects a signed declaration whose expiry precedes its issue time', async () => {
    const td = attestationTypedData(acct.address, 'DE');
    const now = BigInt(Math.floor(Date.now() / 1000));
    td.message.issuedAt = now + 200n;
    td.message.expiresAt = now + 100n;
    const signature = await acct.signTypedData(td);
    expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: { message: td.message, signature } }))).toBe('ATTESTATION_INVALID');
  });

  test('operator pause refuses even with everything else in place', async () => {
    await setSetting('execution', { paused: true });
    expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: await signed('DE') }))).toBe('EXECUTION_PAUSED');
  });

  test('unavailable receipt signing refuses execution explicitly', async () => {
    const original = receiptSigner();
    setReceiptSignerForTests({ address: async () => { throw new Error('KMS unavailable'); }, signHash: original.signHash });
    try {
      expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: await signed('DE') }))).toBe('RECEIPT_SIGNER_UNAVAILABLE');
    } finally {
      setReceiptSignerForTests(original);
    }
  });
});

describe('key-material firewall', () => {
  test('refuses private keys and seed phrases anywhere in a body', () => {
    expect(() => rejectKeyMaterial(JSON.stringify({ privateKey: '0x' + 'ab'.repeat(32) }))).toThrow(/never accepts private keys/);
    expect(() => rejectKeyMaterial(JSON.stringify({ wallet: '0x' + 'ab'.repeat(20), note: 'ab'.repeat(32) }))).toThrow();
    expect(() => rejectKeyMaterial(JSON.stringify({ x: 'abandon ability able about above absent absorb abstract absurd abuse access accident' }))).toThrow();
    expect(() => rejectKeyMaterial(JSON.stringify({ seed: 'anything' }))).toThrow();
  });
  test('allows normal requests', () => {
    expect(() => rejectKeyMaterial(JSON.stringify({ txHash: '0x' + 'ab'.repeat(32) }))).not.toThrow();
    expect(() => rejectKeyMaterial(JSON.stringify({ quoteId: 'q_123', routeId: 'r_1', wallet: '0x' + 'ab'.repeat(20), permitSignature: '0x' + '11'.repeat(65) }))).not.toThrow();
  });
});

describe('private operator wallets', () => {
  const local = { NODE_ENV: 'development', TRUST_GEO_HEADER: 'false', LOCAL_OPERATOR_COUNTRY: 'DE', ROUTING_ENABLED: 'true' };

  test('each connected account must sign for itself and the registered region', async () => {
    setEnvForTests(local);
    await addLegalGate({ allowedRegions: ['DE'], opinionHash: 'c'.repeat(64), signedBy: 'local-operator' });
    expect(resolveCountry(null, null)).toBeNull();
    for (const account of [acct, other]) {
      const input = { country: null, wallet: account.address, attestation: await signed('DE', account) };
      expect(await code(checkExecutionGate(input))).toBe('OK');
      expect(await code(checkExecutionGate({ ...input, country: 'FR' }))).toBe('ELIGIBILITY_GEO_EXCLUDED');
    }
    const switched = { country: null, wallet: other.address };
    expect(await code(checkExecutionGate(switched))).toBe('ATTESTATION_REQUIRED');
    expect(await code(checkExecutionGate({ ...switched, attestation: await signed('DE') }))).toBe('ATTESTATION_WALLET_MISMATCH');
    expect(await code(checkExecutionGate({ ...switched, attestation: await signed('FR', other) }))).toBe('ELIGIBILITY_GEO_EXCLUDED');
    setEnvForTests({ ...local, LOCAL_OPERATOR_COUNTRY: 'IT' });
    expect(await code(checkExecutionGate({ ...switched, attestation: await signed('IT', other) }))).toBe('ROUTING_DISABLED');
  });

  test('cannot override production, edge, closed access or regional restrictions', () => {
    for (const override of [{ NODE_ENV: 'production' }, { TRUST_GEO_HEADER: 'true' }, { EDGE_ORIGIN_TOKEN: 'x'.repeat(32) },
    { TESTER_MODE: 'true' }, { TESTER_WALLETS: `${acct.address}:DE` }, { LOCAL_OPERATOR_COUNTRY: 'US' }, { LOCAL_OPERATOR_COUNTRY: 'XX' }]) {
      expect(() => setEnvForTests({ ...local, ...override })).toThrow('LOCAL_OPERATOR_COUNTRY');
    }
  });
});

describe('tester mode (closed trading test)', () => {
  const testers = () => setEnvForTests({ ROUTING_ENABLED: 'true', TESTER_MODE: 'true', TESTER_WALLETS: `${acct.address}:TJ` });
  test('an approved wallet trades under its registered region, with no edge header', async () => {
    testers();
    await addLegalGate({ allowedRegions: ['TJ'], opinionHash: 'b'.repeat(64), signedBy: 'operator-closed-test' });
    const r = await checkExecutionGate({ country: null, wallet: acct.address, attestation: await signed('TJ') });
    expect(r.country).toBe('TJ');
  });
  test('production testers need a known edge country matching their registered country', async () => {
    setEnvForTests({
      NODE_ENV: 'production', DATABASE_URL: 'postgres://localhost/kerb_test', EDGE_ORIGIN_TOKEN: 'e'.repeat(32),
      TRUST_GEO_HEADER: 'true', KERB_FEE_BPS: '0', ROUTING_ENABLED: 'true', TESTER_MODE: 'true',
      RECEIPT_SIGNER_PRIVATE_KEY: `0x${'1'.repeat(64)}`, TESTER_WALLETS: `${acct.address}:TJ`,
    });
    try {
      for (const country of [null, '', 'XX', 'T1', 'ZZ', 'invalid']) {
        expect(await code(checkExecutionGate({ country, wallet: acct.address }))).toBe('ELIGIBILITY_GEO_UNKNOWN');
        expect(resolveCountry(country, acct.address)).toBeNull();
      }
      expect(resolveCountry('TJ', acct.address)).toBe('TJ');
    } finally {
      setEnvForTests({ ROUTING_ENABLED: 'true' });
    }
  });
  test('an unlisted wallet is refused', async () => {
    testers();
    expect(await code(checkExecutionGate({ country: 'TJ', wallet: other.address, attestation: await signed('TJ', other) }))).toBe('TESTER_ONLY');
  });
  test('a header naming another region is refused, so the header cannot widen access', async () => {
    testers();
    expect(await code(checkExecutionGate({ country: 'DE', wallet: acct.address, attestation: await signed('DE') }))).toBe('ELIGIBILITY_GEO_EXCLUDED');
  });
  test('a declaration for a different region than registered is refused', async () => {
    testers();
    expect(await code(checkExecutionGate({ country: null, wallet: acct.address, attestation: await signed('DE') }))).toBe('ELIGIBILITY_GEO_EXCLUDED');
  });
  test('env rejects excluded or malformed tester entries, and data-only + tester', async () => {
    const { loadEnv } = await import('../src/config/env');
    expect(() => loadEnv({ KERB_FEE_BPS: '0', TESTER_MODE: 'true', TESTER_WALLETS: `${acct.address}:US` })).toThrow(/excluded/);
    expect(() => loadEnv({ KERB_FEE_BPS: '0', TESTER_MODE: 'true', TESTER_WALLETS: 'nope:TJ' })).toThrow();
    expect(() => loadEnv({ KERB_FEE_BPS: '0', TESTER_MODE: 'true', TESTER_WALLETS: 'nope:TJ' })).toThrow('TESTER_WALLETS: expected address:COUNTRY');
    expect(() => loadEnv({ TESTER_MODE: 'true', DATA_ONLY: 'true' })).toThrow();
    const prod = { NODE_ENV: 'production', DATABASE_URL: 'postgres://localhost/kerb_test', EDGE_ORIGIN_TOKEN: 'e'.repeat(32), TRUST_GEO_HEADER: 'true', ADMIN_TOKEN: 'x'.repeat(24), KERB_FEE_BPS: '0', ROUTING_ENABLED: 'true' };
    expect(() => loadEnv(prod)).toThrow(/kms/);
    expect(() => loadEnv({ ...prod, RECEIPT_SIGNER: 'kms' })).toThrow(/RECEIPT_KMS_KEY_ID/);
    expect(() => loadEnv({ ...prod, RECEIPT_SIGNER: 'kms', RECEIPT_KMS_KEY_ID: 'test-key', AWS_REGION: 'eu-central-1' })).not.toThrow();
    expect(() => loadEnv({ ...prod, TESTER_MODE: 'true' })).toThrow(/RECEIPT_SIGNER_PRIVATE_KEY/);
    expect(() => loadEnv({ ...prod, TESTER_MODE: 'true', RECEIPT_SIGNER_PRIVATE_KEY: `0x${'1'.repeat(64)}` })).not.toThrow();
  });
});
