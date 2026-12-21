// Optional developer-controlled Circle EOA dedicated to receipts. Only use a separate, unfunded entity.
// The signing endpoint receives the receipt digest, never the receipt body or a transaction.
import { constants, createPublicKey, publicEncrypt, randomBytes, type KeyObject } from 'node:crypto';
import { getAddress, isAddress, verifyMessage, type Address, type Hex } from 'viem';
import type { ReceiptSigner } from './signer';

type Options = { apiKey: string; entitySecret: string; walletId: string; address: Address };
const URL_BASE = 'https://api.circle.com/v1/w3s';
const failure = () => new Error('Receipt signing unavailable');

export function circleSigner(config: Options, http = fetch, now = Date.now): ReceiptSigner {
  const address = getAddress(config.address);
  if (!isAddress(address) || /^0x0{40}$/i.test(address) || !/^[0-9a-f]{64}$/i.test(config.entitySecret) ||
      !config.apiKey || !config.walletId) throw failure();

  async function request(resource: '/config/entity/publicKey' | '/developer/sign/message', body?: object) {
    const response = await http(URL_BASE + resource, {
      method: body ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
      headers: { authorization: 'Bearer ' + config.apiKey, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok || !response.body) throw failure();
    const reader = response.body.getReader();
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 16384) { await reader.cancel(); throw failure(); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')).data;
  }

  let entityKey: Promise<KeyObject> | undefined;
  async function fetchKey() {
    const { publicKey } = await request('/config/entity/publicKey');
    if (typeof publicKey !== 'string' || !publicKey.startsWith('-----BEGIN PUBLIC KEY-----')) throw failure();
    const key = createPublicKey(publicKey);
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw failure();
    return key;
  }

  let provenUntil = 0, retryAt = 0;
  async function signHash(raw: Hex): Promise<Hex> {
    if (!/^0x[0-9a-f]{64}$/i.test(raw) || now() < retryAt) throw failure();
    try {
      const key = await (entityKey ??= fetchKey());
      // Circle requires fresh randomized encryption for each API call.
      const secret = Buffer.from(config.entitySecret, 'hex');
      let entitySecretCiphertext: string;
      try {
        entitySecretCiphertext = publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, secret).toString('base64');
      } finally { secret.fill(0); }
      const result = await request('/developer/sign/message', {
        walletId: config.walletId, message: raw, encodedByHex: true, entitySecretCiphertext,
      });
      if (typeof result?.signature !== 'string' || !/^(?:0x)?[0-9a-f]{130}$/i.test(result.signature)) throw failure();
      const signature = ('0x' + result.signature.replace(/^0x/i, '')) as Hex;
      if (!await verifyMessage({ address, message: { raw }, signature })) throw failure();
      provenUntil = now() + 60_000;
      return signature;
    } catch {
      entityKey = undefined;
      provenUntil = 0;
      retryAt = now() + 15_000;
      throw failure();
    }
  }

  let pending: Promise<void> | undefined;
  return {
    address: async () => address,
    signHash,
    // Only trade preparation asks for availability. Reading the public config cannot trigger signing.
    async ensureAvailable() {
      if (now() < provenUntil) return;
      pending ??= signHash(('0x' + randomBytes(32).toString('hex')) as Hex)
        .then(() => undefined).finally(() => { pending = undefined; });
      await pending;
    },
  };
}
