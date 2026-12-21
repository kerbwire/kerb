/**
 * Receipt signing. EIP-191 personal_sign over keccak256(canonical JSON of the receipt body), so anyone can verify
 * with viem.verifyMessage({ address: signer, message: { raw: bodyHash }, signature }).
 *   RECEIPT_SIGNER=env  dev only: hex key in env
 *   RECEIPT_SIGNER=worker  isolated receipt service with an independently pinned address
 *   RECEIPT_SIGNER=circle  optional dedicated unfunded Circle EVM EOA
 *   RECEIPT_SIGNER=kms  AWS KMS ECC_SECG_P256K1 key, sign-only, non-exportable (~$1/month + $0.15 per 10k signs)
 */
import { hashMessage, keccak256, serializeSignature, toHex, type Address, type Hex, recoverAddress, getAddress } from 'viem';
import { privateKeyToAccount, publicKeyToAddress } from 'viem/accounts';
import { circleSigner } from './circle';
import { workerSigner } from './worker';
import { env } from '../config/env';

export interface ReceiptSigner { ensureAvailable?(): Promise<void>; address(): Promise<Address>; signHash(bodyHash: Hex): Promise<Hex> }

/** RFC 8785-style canonical JSON: sorted keys, no whitespace, bigints as strings. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(typeof v === 'bigint' ? v.toString() : v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(typeof o[k] === 'bigint' ? (o[k] as bigint).toString() : o[k])}`).join(',')}}`;
}

export function bodyHashOf(body: unknown): Hex {
  return keccak256(toHex(canonicalJson(body)));
}

let signer: ReceiptSigner | undefined;
export function receiptSigner(): ReceiptSigner {
  if (signer) return signer;
  const e = env();
  if (e.RECEIPT_SIGNER === 'env') {
    if (!e.RECEIPT_SIGNER_PRIVATE_KEY) throw new Error('RECEIPT_SIGNER_PRIVATE_KEY missing');
    const acct = privateKeyToAccount(e.RECEIPT_SIGNER_PRIVATE_KEY as Hex);
    signer = { address: async () => acct.address, signHash: (h) => acct.signMessage({ message: { raw: h } }) };
  } else if (e.RECEIPT_SIGNER === 'worker') {
    signer = workerSigner({ origin: e.WORKER_RECEIPT_ORIGIN!, auth: e.WORKER_RECEIPT_AUTH!, address: e.WORKER_RECEIPT_ADDRESS! });
  } else if (e.RECEIPT_SIGNER === 'circle') {
    signer = circleSigner({
      apiKey: e.CIRCLE_RECEIPT_API_KEY!, entitySecret: e.CIRCLE_RECEIPT_ENTITY_SECRET!,
      walletId: e.CIRCLE_RECEIPT_WALLET_ID!, address: e.CIRCLE_RECEIPT_ADDRESS!,
    });
  } else {
    signer = kmsSigner(e.RECEIPT_KMS_KEY_ID!, e.AWS_REGION);
  }
  return signer;
}

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

function kmsSigner(keyId: string, region?: string): ReceiptSigner {
  let addr: Address | undefined;
  const client = async () => {
    const { KMSClient } = await import('@aws-sdk/client-kms');
    return new KMSClient(region ? { region } : {});
  };
  return {
    async address() {
      if (addr) return addr;
      const { GetPublicKeyCommand } = await import('@aws-sdk/client-kms');
      const out = await (await client()).send(new GetPublicKeyCommand({ KeyId: keyId }));
      const der = Buffer.from(out.PublicKey!);
      const pub = der.subarray(der.length - 65); // uncompressed 0x04||X||Y at the end of the SPKI
      addr = publicKeyToAddress(toHex(pub));
      return addr;
    },
    async signHash(bodyHash) {
      const { SignCommand } = await import('@aws-sdk/client-kms');
      const digest = hashMessage({ raw: bodyHash });
      const out = await (await client()).send(new SignCommand({
        KeyId: keyId, Message: Buffer.from(digest.slice(2), 'hex'), MessageType: 'DIGEST', SigningAlgorithm: 'ECDSA_SHA_256',
      }));
      const { r, s: s0 } = parseDerSignature(Buffer.from(out.Signature!));
      const s = s0 > SECP256K1_N / 2n ? SECP256K1_N - s0 : s0; // low-s
      const me = await this.address();
      for (const yParity of [0, 1] as const) {
        const sig = serializeSignature({ r: toHex(r, { size: 32 }), s: toHex(s, { size: 32 }), yParity });
        if (getAddress(await recoverAddress({ hash: digest, signature: sig })) === me) return sig;
      }
      throw new Error('KMS signature recovery failed');
    },
  };
}

export function parseDerSignature(der: Buffer): { r: bigint; s: bigint } {
  let i = 2;
  if (der[1] & 0x80) i += der[1] & 0x7f;
  if (der[i] !== 0x02) throw new Error('bad DER');
  const rLen = der[i + 1]; const r = BigInt(`0x${der.subarray(i + 2, i + 2 + rLen).toString('hex')}`);
  i = i + 2 + rLen;
  if (der[i] !== 0x02) throw new Error('bad DER');
  const sLen = der[i + 1]; const s = BigInt(`0x${der.subarray(i + 2, i + 2 + sLen).toString('hex')}`);
  return { r, s };
}

export function setReceiptSignerForTests(s: ReceiptSigner) { signer = s; }
