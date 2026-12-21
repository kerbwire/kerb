// Run privately in the trading environment before enabling routes. No wallet or database access.
import { randomUUID } from 'node:crypto';
import { getAddress, isAddress, verifyMessage } from 'viem';
import { env } from '../src/config/env';
import { bodyHashOf, receiptSigner, type ReceiptSigner } from '../src/receipts/signer';

export async function checkSigner(signer: ReceiptSigner, expected: string) {
  if (!isAddress(expected) || /^0x0{40}$/i.test(expected)) throw new Error('Invalid signer address');
  const address = getAddress(expected);
  if (getAddress(await signer.address()) !== address) throw new Error('Unexpected signer');
  const message = { raw: bodyHashOf({ purpose: 'kerb-receipt-signing-check', challenge: randomUUID() }) };
  const signature = await signer.signHash(message.raw);
  if (!await verifyMessage({ address, message, signature })) throw new Error('Signature verification failed');
}

async function main() {
  const config = env();
  if (config.RECEIPT_SIGNER !== 'kms' || !config.RECEIPT_KMS_KEY_ID || !config.AWS_REGION ||
      config.DATA_ONLY || config.TESTER_MODE || config.ROUTING_ENABLED) throw new Error('Invalid configuration');
  await checkSigner(receiptSigner(), process.argv[2] ?? '');
  console.log('PASS receipt signer address and challenge signature');
}

if (import.meta.main) main().catch(() => {
  console.error('Receipt signer check failed. Check the trading profile, disabled routing, expected address and KMS access.');
  process.exitCode = 1;
});
