import { randomBytes } from 'node:crypto';
import { bytesToHex, getAddress, hexToBytes, verifyMessage, type Address, type Hex } from 'viem';
import type { ReceiptSigner } from './signer';
import { SIGN_PATH, authPattern, digestPattern, receiptHeaders, workerOrigin } from './worker-auth';

type Options = { origin: string; auth: string; address: Address };
const unavailable = () => new Error('Receipt signing unavailable');

async function signatureBytes(response: Response): Promise<Hex> {
  if (response.status !== 200 || response.redirected || !response.body ||
      response.headers.get('content-type') !== 'application/octet-stream') {
    await response.body?.cancel();
    throw unavailable();
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(65);
  let offset = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value.length > bytes.length - offset) { await reader.cancel(); throw unavailable(); }
      bytes.set(chunk.value, offset);
      offset += chunk.value.length;
    }
  } finally { reader.releaseLock(); }
  if (offset !== bytes.length) throw unavailable();
  return bytesToHex(bytes);
}

/** The trade service never receives the signing key. It verifies every response against its pinned address. */
export function workerSigner(config: Options, http = fetch, now = Date.now): ReceiptSigner {
  const address = getAddress(config.address);
  if (!workerOrigin.test(config.origin) || !authPattern.test(config.auth) || /^0x0{40}$/i.test(address)) throw unavailable();
  let provenUntil = 0, retryAt = 0;
  let pending: Promise<void> | undefined;

  async function signHash(raw: Hex): Promise<Hex> {
    if (!digestPattern.test(raw) || now() < retryAt) throw unavailable();
    try {
      const response = await http(config.origin + SIGN_PATH, {
        method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(6000),
        headers: await receiptHeaders(config.auth, raw, now()), body: Uint8Array.from(hexToBytes(raw)),
      });
      const signature = await signatureBytes(response);
      if (!await verifyMessage({ address, message: { raw }, signature })) throw unavailable();
      provenUntil = now() + 60_000;
      return signature;
    } catch {
      provenUntil = 0;
      retryAt = now() + 15_000;
      throw unavailable();
    }
  }

  return {
    address: async () => address,
    signHash,
    async ensureAvailable() {
      if (now() < provenUntil && now() >= retryAt) return;
      pending ??= signHash(bytesToHex(randomBytes(32))).then(() => undefined).finally(() => { pending = undefined; });
      await pending;
    },
  };
}
