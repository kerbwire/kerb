import { expect, test } from 'bun:test';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { verifyMessage, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { circleSigner } from '../src/receipts/circle';
import { bodyHashOf } from '../src/receipts/signer';
import { loadEnv } from '../src/config/env';
import { tradeSettings } from '../scripts/trade-preflight';
import { checkSigner } from '../scripts/check-receipt-signer';

const account = privateKeyToAccount(generatePrivateKey());
const second = privateKeyToAccount(generatePrivateKey());
const config = {
  apiKey: ['TEST_API_KEY', 'synthetic', randomUUID()].join(':'),
  entitySecret: randomBytes(32).toString('hex'), walletId: randomUUID(), address: account.address,
};
const publicKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'pem', type: 'spki' });
const hash = bodyHashOf({ type: 'test', count: 1 });

function provider() {
  let time = 100_000, gets = 0;
  const messages: { message: Hex; walletId: string; encodedByHex: boolean; entitySecretCiphertext: string }[] = [];
  const replies = { mode: 'ok', key: publicKey };
  const request = Object.assign(async (url: unknown, init?: RequestInit) => {
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + config.apiKey);
    if (init?.method === 'GET') {
      expect(url).toBe('https://api.circle.com/v1/w3s/config/entity/publicKey');
      gets++;
      return Response.json({data:{ publicKey: replies.key }});
    }
    expect(url).toBe('https://api.circle.com/v1/w3s/developer/sign/message');
    expect(init?.method).toBe('POST');
    const payload = JSON.parse(String(init?.body));
    messages.push(payload);
    if (replies.mode === 'error') throw new Error(config.apiKey);
    if (replies.mode === 'limit') return new Response(config.entitySecret, { status: 429 });
    if (replies.mode === 'too big') return new Response('a'.repeat(17000));
    if (replies.mode === 'invalid') return Response.json({ data: {signature: '0x0123'} });
    const signer = replies.mode === 'wrong' ? second : account;
    const signature = await signer.signMessage({message:{raw:replies.mode === 'replay' ? hash : payload.message}});
    return Response.json({data:{signature: signature.slice(2)}});
  }, { preconnect: fetch.preconnect });
  return { signer: circleSigner(config, request, () => time), replies, messages, gets: () => gets, advance(ms: number) { time += ms; } };
}

test('the isolated EOA signs raw receipt hashes and never receives a transaction, wallet address or body', async () => {
  const p = provider();
  expect(await p.signer.address()).toBe(config.address);
  expect(p.gets()).toBe(0);
  await expect(checkSigner(p.signer, second.address)).rejects.toThrow('Unexpected signer');
  expect(p.gets()).toBe(0);
  await checkSigner(p.signer, account.address);
  const signature = await p.signer.signHash(hash);
  expect(await verifyMessage({message:{raw:hash},signature,address:account.address})).toBe(true);
  expect(p.gets()).toBe(1);
  expect(p.messages).toHaveLength(2);
  const [first, last] = p.messages;
  expect(last.message).toBe(hash);
  expect(last.walletId).toBe(config.walletId);
  expect(last.encodedByHex).toBe(true);
  expect(Object.keys(last).sort()).toEqual(['encodedByHex','entitySecretCiphertext','message','walletId']);
  expect(last.entitySecretCiphertext).not.toBe(first.entitySecretCiphertext);
  expect(JSON.stringify(last)).not.toContain(config.entitySecret);
  expect(JSON.stringify(last)).not.toContain(config.address);
});

test('concurrent checks share one challenge while every receipt still gets its own signature', async () => {
  const p = provider();
  await Promise.all(Array.from({length:10}, () => p.signer.ensureAvailable!()));
  expect(p.messages).toHaveLength(1);
  p.advance(59_999);
  await p.signer.ensureAvailable!();
  expect(p.messages).toHaveLength(1);
  p.advance(1);
  await p.signer.ensureAvailable!();
  expect(p.messages).toHaveLength(2);
  expect(p.messages[0].message).not.toBe(p.messages[1].message);
  await p.signer.signHash(hash);
  expect(p.messages).toHaveLength(3);
});

for (const mode of ['error','limit','too big','invalid','wrong','replay']) {
  test('receipt signer rejects ' + mode + ' without provider details or a local fallback', async () => {
    const p = provider();
    p.replies.mode = mode;
    await expect(p.signer.ensureAvailable!()).rejects.toThrow(/^Receipt signing unavailable$/);
    p.replies.mode = 'ok';
    await expect(p.signer.signHash(hash)).rejects.toThrow(/^Receipt signing unavailable$/);
    expect(p.messages).toHaveLength(1);
    p.advance(15_000);
    await p.signer.ensureAvailable!();
    expect(p.messages).toHaveLength(2);
    expect(p.gets()).toBe(2);
  });
}

test('invalid digests and invalid public keys never reach the message endpoint', async () => {
  const p = provider();
  await expect(p.signer.signHash('0x01')).rejects.toThrow();
  expect(p.gets()).toBe(0);
  p.replies.key = 'invalid';
  await expect(p.signer.signHash(hash)).rejects.toThrow();
  expect(p.messages).toHaveLength(0);
});

test('Circle requires explicit dedicated settings and never falls back to test credentials', () => {
  const dedicated = {
    NODE_ENV:'production', RECEIPT_SIGNER:'circle', DATA_ONLY:'false', TESTER_MODE:'false', ROUTING_ENABLED:'false',
    CIRCLE_RECEIPT_API_KEY:config.apiKey.replace('TEST_', 'LIVE_'), CIRCLE_RECEIPT_ENTITY_SECRET:config.entitySecret,
    CIRCLE_RECEIPT_WALLET_ID:config.walletId, CIRCLE_RECEIPT_ADDRESS:config.address, KERB_FEE_BPS:'0',
    TRUST_GEO_HEADER:'true', ADMIN_TOKEN:'a'.repeat(32), EDGE_ORIGIN_TOKEN:'e'.repeat(32), DATABASE_URL:'postgres://localhost/db',
    RHC_RPC_URL:'https://lb.drpc.live/robinhood/synthetic-test-value', BSC_RPC_URL:'https://lb.drpc.live/bsc/synthetic-test-value',
    ETH_RPC_URL:'https://lb.drpc.live/ethereum/synthetic-test-value',
  };
  expect(loadEnv(dedicated).RECEIPT_SIGNER).toBe('circle');
  expect(tradeSettings(dedicated)).toEqual([]);
  for (const change of [
    { DATA_ONLY:'true' }, { TESTER_MODE:'true' }, { RECEIPT_SIGNER_PRIVATE_KEY:generatePrivateKey() },
    { CIRCLE_RECEIPT_API_KEY:config.apiKey }, { CIRCLE_RECEIPT_WALLET_ID:'' }, { CIRCLE_RECEIPT_ADDRESS: '0x' + '0'.repeat(40) },
    { CIRCLE_RECEIPT_ENTITY_SECRET:'' }, { RECEIPT_KMS_KEY_ID:'key' }, { KERB_FEE_RECIPIENT:config.address, KERB_FEE_BPS:'1' },
  ]) {
    expect(() => loadEnv({...dedicated, ...change})).toThrow();
    expect(tradeSettings({...dedicated,...change}).length).toBeGreaterThan(0);
  }
});
