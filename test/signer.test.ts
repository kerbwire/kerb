import { expect, spyOn, test } from 'bun:test';
import { GetPublicKeyCommand, KMSClient, SignCommand } from '@aws-sdk/client-kms';
import { hashMessage, parseSignature, type Hex, verifyMessage } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { setEnvForTests } from '../src/config/env';
import type { receiptSigner as receiptSignerFactory } from '../src/receipts/signer';

const account = privateKeyToAccount(`0x${'0'.repeat(63)}1`);
const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

function derInteger(value: bigint): Buffer {
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  if (parseInt(hex.slice(0, 2), 16) >= 0x80) hex = `00${hex}`;
  const bytes = Buffer.from(hex, 'hex');
  return Buffer.concat([Buffer.from([0x02, bytes.length]), bytes]);
}

test('KMS signs the personal-message digest and propagates service failures', async () => {
  const publicKey = Buffer.concat([
    Buffer.from('3056301006072a8648ce3d020106052b8104000a034200', 'hex'),
    Buffer.from(account.publicKey.slice(2), 'hex'),
  ]);
  const bodyHash: Hex = `0x${'12'.repeat(32)}`;
  const digest = hashMessage({ raw: bodyHash });
  const signature = parseSignature(await account.sign({ hash: digest }));
  const r = derInteger(BigInt(signature.r));
  const s = derInteger(order - BigInt(signature.s));
  const der = Buffer.concat([Buffer.from([0x30, r.length + s.length]), r, s]);
  let publicKeyCalls = 0;
  let fail = false;
  const send = spyOn(KMSClient.prototype, 'send').mockImplementation((async (command: GetPublicKeyCommand | SignCommand) => {
    if (fail) throw new Error('KMS service unavailable');
    if (command instanceof GetPublicKeyCommand) {
      publicKeyCalls++;
      expect(command.input.KeyId).toBe('fixture-key');
      return { PublicKey: publicKey };
    }
    expect(command).toBeInstanceOf(SignCommand);
    expect(command.input).toMatchObject({ KeyId: 'fixture-key', MessageType: 'DIGEST', SigningAlgorithm: 'ECDSA_SHA_256' });
    expect(Buffer.from(command.input.Message!)).toEqual(Buffer.from(digest.slice(2), 'hex'));
    return { Signature: der };
  }) as unknown as typeof KMSClient.prototype.send);

  try {
    setEnvForTests({ RECEIPT_SIGNER: 'kms', RECEIPT_KMS_KEY_ID: 'fixture-key', AWS_REGION: 'us-east-1' });
    // A separate module instance keeps the production signer's cached singleton untouched.
    const path = '../src/receipts/signer.ts?kms-fixture';
    const { receiptSigner } = await import(path) as { receiptSigner: typeof receiptSignerFactory };
    const signer = receiptSigner();
    expect(await signer.address()).toBe(account.address);
    expect(await signer.address()).toBe(account.address);
    expect(publicKeyCalls).toBe(1);
    const signed = await signer.signHash(bodyHash);
    expect(await verifyMessage({ address: account.address, message: { raw: bodyHash }, signature: signed })).toBe(true);
    expect(await verifyMessage({ address: account.address, message: { raw: `0x${'13'.repeat(32)}` }, signature: signed })).toBe(false);
    fail = true;
    await expect(signer.signHash(bodyHash)).rejects.toThrow('KMS service unavailable');
  } finally {
    send.mockRestore();
    setEnvForTests({});
  }
});

test('readiness checks the expected account before signing a distinct receipt challenge', async () => {
  const { checkSigner } = await import('../scripts/check-receipt-signer');
  const seen: Hex[] = [];
  const signer = {
    address: async () => account.address,
    signHash: async (raw: Hex) => { seen.push(raw); return account.signMessage({ message: { raw } }); },
  };
  await expect(checkSigner(signer, '0x1000000000000000000000000000000000000001')).rejects.toThrow('Unexpected signer');
  expect(seen).toHaveLength(0);
  await checkSigner(signer, account.address);
  await checkSigner(signer, account.address);
  expect(seen[0]).not.toBe(seen[1]);
  await expect(checkSigner({ ...signer, signHash: () => signer.signHash(seen[0]) }, account.address)).rejects.toThrow('Signature verification failed');
});
