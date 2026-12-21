import { bytesToHex, hexToBytes, type Hex } from 'viem';

export const SIGN_PATH = '/v1/receipts/sign';
export const digestPattern = /^0x[0-9a-f]{64}$/;
export const authPattern = /^[0-9a-f]{64}$/;
// Never redirect or send an authentication proof to an arbitrary path or an insecure host.
export const workerOrigin = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;

async function macKey(secret: string, usage: 'sign' | 'verify') {
  if (!authPattern.test(secret)) throw new Error('Invalid receipt service credential');
  const raw = Uint8Array.from(hexToBytes(('0x' + secret) as Hex));
  try { return await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, [usage]); }
  finally { raw.fill(0); }
}

function message(time: string, digest: Hex) {
  return new TextEncoder().encode(['Kerb receipt v1', 'POST', SIGN_PATH, time, digest].join('\n'));
}

export async function receiptHeaders(secret: string, digest: Hex, now: number) {
  const timestamp = String(Math.floor(now / 1000));
  const proof = await crypto.subtle.sign('HMAC', await macKey(secret, 'sign'), message(timestamp, digest));
  return {
    'content-type': 'application/octet-stream', 'x-kerb-time': timestamp,
    authorization: 'Kerb ' + bytesToHex(new Uint8Array(proof)),
  };
}

export async function checkReceiptRequest(secret: string, digest: Hex, headers: Headers, now: number) {
  const stamp = headers.get('x-kerb-time') ?? '';
  const proof = (headers.get('authorization') ?? '').match(/^Kerb (0x[a-f0-9]{64})$/)?.[1] as Hex | undefined;
  if (!proof || !/^\d{10}$/.test(stamp) || Math.abs(Math.floor(now / 1000) - Number(stamp)) > 30) return false;
  return crypto.subtle.verify('HMAC', await macKey(secret, 'verify'), Uint8Array.from(hexToBytes(proof)), message(stamp, digest));
}
