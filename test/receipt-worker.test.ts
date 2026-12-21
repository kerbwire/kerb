import { expect, test } from 'bun:test';
import { createHmac, randomBytes } from 'node:crypto';
import { bytesToHex, hexToBytes, toHex, verifyMessage } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { workerSigner } from '../src/receipts/worker';
import { receiptHeaders, SIGN_PATH } from '../src/receipts/worker-auth';
import receiptWorker from '../worker/receipt';
import { checkSigner } from '../scripts/check-receipt-signer';
import { loadEnv } from '../src/config/env';
import { tradeSettings } from '../scripts/trade-preflight';

const origin = 'https://receipts.fixture.workers.dev';
const fresh = () => bytesToHex(randomBytes(32));
const key = generatePrivateKey();
const address = privateKeyToAddress(key);
const auth = randomBytes(32).toString('hex');
const options = { origin, auth, address };
const bindings: Parameters<typeof receiptWorker.fetch>[1] = { KERB_RECEIPT_SIGNING_KEY: key, WORKER_RECEIPT_AUTH: auth };
const asFetch = (call: (url: string, init: RequestInit) => Promise<Response>) =>
  Object.assign(async (url: unknown, init: RequestInit = {}) => call(String(url), init), { preconnect: fetch.preconnect });

function request(url: string, init: RequestInit, env = bindings) {
  const headers = new Headers(init.headers);
  if (!headers.has('content-length')) headers.set('content-length', '32');
  return receiptWorker.fetch(new Request(url, { ...init, headers }), env);
}

test('worker profile is separate from payments, tester mode, data and admin credentials', () => {
  const config = {
    NODE_ENV: 'production', DATABASE_URL: 'postgres://fixture.invalid/kerb', KERB_FEE_BPS: '0',
    TRUST_GEO_HEADER: 'true', ADMIN_TOKEN: fresh().slice(2), EDGE_ORIGIN_TOKEN: fresh().slice(2),
    DATA_ONLY: 'false', TESTER_MODE: 'false', ROUTING_ENABLED: 'false', RECEIPT_SIGNER: 'worker',
    WORKER_RECEIPT_ADDRESS: address, WORKER_RECEIPT_ORIGIN: origin, WORKER_RECEIPT_AUTH: auth,
    RHC_RPC_URL: 'https://lb.drpc.live/robinhood/fixture-read-only',
    ETH_RPC_URL: 'https://lb.drpc.live/ethereum/fixture-read-only',
    BSC_RPC_URL: 'https://lb.drpc.live/bsc/fixture-read-only',
  };
  expect(tradeSettings(config)).toEqual([]);
  for (const override of [{ WORKER_RECEIPT_ORIGIN: undefined }, { WORKER_RECEIPT_AUTH: '' }, { WORKER_RECEIPT_ADDRESS: undefined },
    { KERB_RECEIPT_SIGNING_KEY: key }, { ADMIN_TOKEN: auth }, { EDGE_ORIGIN_TOKEN: auth }, { RECEIPT_SIGNER: 'circle' },
    { WORKER_RECEIPT_ADDRESS: toHex(0, { size: 20 }) }, { KERB_FEE_RECIPIENT: address, KERB_FEE_BPS: '1' },
    { TESTER_MODE: 'true' }, { DATA_ONLY: 'true' }, { RECEIPT_SIGNER_PRIVATE_KEY: key }, { RECEIPT_KMS_KEY_ID: 'test' },
    { CIRCLE_RECEIPT_ENTITY_SECRET: fresh().slice(2) }, { CIRCLE_RECEIPT_API_KEY: 'unrelated' }]) {
    expect(() => loadEnv({ ...config, ...override })).toThrow();
    expect(tradeSettings({ ...config, ...override }).join(' ')).not.toContain(auth);
  }
  const credentialUrl = new URL(origin);
  credentialUrl.username = 'fixture';
  for (const bad of [origin + '/path', origin + '?x', origin + '#x', origin + '.invalid', credentialUrl.href,
    'https://127.0.0.1', 'https://workers.dev', 'http://a.b.workers.dev', origin + ':8080']) {
    expect(() => workerSigner({ ...options, origin: bad })).toThrow();
  }
});

test('message authentication interoperates with Node HMAC and covers the exact digest and timestamp', async () => {
  const digest = fresh();
  const stamp = Date.now();
  const headers = await receiptHeaders(auth, digest, stamp);
  const proof = createHmac('sha256', Buffer.from(auth, 'hex'))
    .update(['Kerb receipt v1', 'POST', '/v1/receipts/sign', Math.floor(stamp / 1000), digest].join('\n')).digest('hex');
  expect(headers.authorization).toBe('Kerb 0x' + proof);
  expect(JSON.stringify(headers)).not.toContain(auth);
  expect(JSON.stringify(headers)).not.toContain(key);
  const response = await request(origin + SIGN_PATH, { headers, method: 'POST', body: Uint8Array.from(hexToBytes(digest)) });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(bytes.length).toBe(65);
  expect(await verifyMessage({ address, message: { raw: digest }, signature: bytesToHex(bytes) })).toBe(true);
});

test('only a recent, authenticated POST with exactly 32 bytes is accepted', async () => {
  const digest = fresh();
  const payload = Uint8Array.from(hexToBytes(digest));
  const headers = await receiptHeaders(auth, digest, Date.now());
  const url = origin + SIGN_PATH;
  async function blocked(h: Record<string, string>, body: Uint8Array<ArrayBuffer> = payload, u = url, env = bindings, method = 'POST') {
    const res = await request(u, { method, headers: h, body }, env);
    expect(res.status).toBe(403);
    expect(await res.text()).toBe('');
  }
  await blocked({});
  await blocked({ ...headers, 'content-type': 'application/json' });
  await blocked({ ...headers, origin: 'https://untrusted.invalid' });
  await blocked({ ...headers, 'content-encoding': 'gzip' });
  await blocked({ ...headers, 'content-length': '31' });
  await blocked(headers, new Uint8Array(31));
  await blocked(headers, new Uint8Array(33));
  await blocked(headers, Uint8Array.from(randomBytes(32)));
  await blocked(headers, payload, url + '?alternate');
  await blocked(headers, payload, origin + '/send');
  await blocked(headers, payload, url.replace('https:', 'http:'));
  await blocked(headers, payload, url, bindings, 'PUT');
  await blocked(await receiptHeaders(auth, digest, Date.now() - 60_000));
  await blocked(await receiptHeaders(auth, digest, Date.now() + 60_000));
  await blocked(await receiptHeaders(fresh().slice(2), digest, Date.now()));
  for (const bad of ['missing', '0x' + auth, toHex(0n, { size: 32 }), toHex(1n, { size: 32 })]) {
    await blocked(headers, payload, url, { ...bindings, KERB_RECEIPT_SIGNING_KEY: bad });
  }
});

test('parallel readiness checks share one challenge, config reads sign nothing, every receipt is signed', async () => {
  let now = Date.now(), calls = 0;
  const signer = workerSigner(options, asFetch(async (url, init) => {
    calls++;
    expect(url).toBe(origin + SIGN_PATH);
    expect(init.redirect).toBe('error');
    expect(init.cache).toBe('no-store');
    expect(init.method).toBe('POST');
    expect((init.body as Uint8Array).length).toBe(32);
    return request(url, init);
  }), () => now);
  expect(await signer.address()).toBe(address);
  expect(calls).toBe(0);
  await Promise.all(Array.from({ length: 20 }, () => signer.ensureAvailable!()));
  await signer.ensureAvailable!();
  expect(calls).toBe(1);
  await signer.signHash(fresh());
  await signer.signHash(fresh());
  expect(calls).toBe(3);
  now += 59_000;
  await signer.ensureAvailable!();
  expect(calls).toBe(3);
  now = Date.now();
  await checkSigner(signer, address);
  expect(calls).toBe(4);
});

test('invalid responses pause readiness, a new valid proof recovers, and no sensitive errors propagate', async () => {
  const mime = { 'content-type': 'application/octet-stream' };
  for (const invalid of [
    () => new Response(null, { status: 429 }),
    () => new Response(null, { status: 301, headers: { location: 'https://other.invalid' } }),
    () => new Response('internal ' + auth),
    () => new Response(new Uint8Array(66), { headers: mime }),
    () => new Response(new Uint8Array(64), { headers: mime }),
    () => new Response(new Uint8Array(65), { headers: mime }),
    () => { throw new Error('private ' + auth); },
  ]) {
    let calls = 0, time = Date.now();
    const signer = workerSigner(options, asFetch(async (url, init) => ++calls === 1 ? invalid() : request(url, init)), () => time);
    await expect(signer.signHash('0xff')).rejects.toThrow('Receipt signing unavailable');
    expect(calls).toBe(0);
    await expect(signer.signHash(fresh())).rejects.toThrow(/^Receipt signing unavailable$/);
    await expect(signer.ensureAvailable!()).rejects.toThrow(/^Receipt signing unavailable$/);
    expect(calls).toBe(1);
    time += 15_000;
    await signer.ensureAvailable!();
    expect(calls).toBe(2);
  }
  const wrong = workerSigner({ ...options, address: privateKeyToAddress(generatePrivateKey()) }, asFetch(request));
  await expect(wrong.ensureAvailable!()).rejects.toThrow('Receipt signing unavailable');
  const replay = workerSigner(options, asFetch(async () => {
    const digest = fresh();
    return request(origin + SIGN_PATH, { method: 'POST', headers: await receiptHeaders(auth, digest, Date.now()), body: Uint8Array.from(hexToBytes(digest)) });
  }));
  await expect(replay.signHash(fresh())).rejects.toThrow('Receipt signing unavailable');
});
