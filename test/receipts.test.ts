import { describe, expect, test } from 'bun:test';
import { encodeAbiParameters, getAddress, keccak256, pad, toHex, verifyMessage, type Hex } from 'viem';
import { bodyHashOf, canonicalJson, parseDerSignature, receiptSigner } from '../src/receipts/signer';
import { reconcile } from '../src/tracker/tracker';
import { ADDR } from '../src/config/constants';
import type { BuildRecord } from '../src/build/builder';

const TRANSFER = keccak256(toHex('Transfer(address,address,uint256)'));
const topic = (a: string) => pad(a as Hex, { size: 32 });
const log = (token: string, from: string, to: string, v: bigint) => ({ address: token, topics: [TRANSFER, topic(from), topic(to)] as Hex[], data: encodeAbiParameters([{ type: 'uint256' }], [v]) });

const USER = getAddress('0x1000000000000000000000000000000000000001');
const FEE = getAddress('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
const POOL = '0x3000000000000000000000000000000000000003';
const STOCK = getAddress('0x322F0929c4625eD5bAd873c95208D54E1c003b2d');

const buyBuild = { user: USER, side: 'buy', tokenIn: ADDR.usdg, tokenOut: STOCK, totalIn: '100000000', minOut: '250000000000000000', feeBps: 10, feeRaw: '100000', feeRecipient: FEE } as unknown as BuildRecord;
const sellBuild = { user: USER, side: 'sell', tokenIn: STOCK, tokenOut: ADDR.usdg, totalIn: '250000000000000000', minOut: '90000000', feeBps: 10, feeRaw: '0', feeRecipient: FEE } as unknown as BuildRecord;

describe('settlement reconciliation from receipt logs', () => {
  test('buy: spent, received and fee all match', () => {
    const r = reconcile(buyBuild, [log(ADDR.usdg, USER, FEE, 100_000n), log(ADDR.usdg, USER, POOL, 99_900_000n), log(STOCK, POOL, USER, 260_000_000_000_000_000n)]);
    expect(r.ok).toBe(true);
    expect(r.amountIn).toBe('100000000');
    expect(r.amountOut).toBe('260000000000000000');
  });
  test('buy: below the signed minimum is flagged', () => {
    const r = reconcile(buyBuild, [log(ADDR.usdg, USER, FEE, 100_000n), log(ADDR.usdg, USER, POOL, 99_900_000n), log(STOCK, POOL, USER, 1n)]);
    expect(r.ok).toBe(false);
    expect(r.issues[0]).toContain('signed minimum');
  });
  test('output sent back out of the wallet does not satisfy the minimum', () => {
    const r = reconcile(buyBuild, [
      log(ADDR.usdg, USER, FEE, 100_000n), log(ADDR.usdg, USER, POOL, 99_900_000n),
      log(STOCK, POOL, USER, 260_000_000_000_000_000n), log(STOCK, USER, POOL, 20_000_000_000_000_000n),
    ]);
    expect(r.amountOut).toBe('240000000000000000');
    expect(r.ok).toBe(false);
  });
  test('unrelated fee-recipient transfers cannot disguise a missing trade fee', () => {
    const r = reconcile(buyBuild, [
      log(ADDR.usdg, USER, POOL, 100_000_000n), log(ADDR.usdg, POOL, FEE, 100_000n),
      log(STOCK, POOL, USER, 260_000_000_000_000_000n),
    ]);
    expect(r.feeTransferred).toBe('0');
    expect(r.ok).toBe(false);
  });
  test('sell: fee must be exactly bps of gross', () => {
    const ok = reconcile(sellBuild, [log(STOCK, USER, POOL, 250_000_000_000_000_000n), log(ADDR.usdg, '0x204FAca1764B154221e35c0d20aBb3c525710498', FEE, 96_000n), log(ADDR.usdg, '0x204FAca1764B154221e35c0d20aBb3c525710498', USER, 95_904_000n)]);
    expect(ok.ok).toBe(true);
    const bad = reconcile(sellBuild, [log(STOCK, USER, POOL, 250_000_000_000_000_000n), log(ADDR.usdg, POOL, FEE, 500_000n), log(ADDR.usdg, POOL, USER, 95_500_000n)]);
    expect(bad.ok).toBe(false);
  });
});

describe('signed receipts', () => {
  test('canonical JSON is key-order independent', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2n], c: null } })).toBe(canonicalJson({ a: { c: null, d: [1, '2'] }, b: 1 }));
  });
  test('receipt signature verifies with plain viem', async () => {
    const body = { v: 1, txHash: '0xabc', amountOut: '123', fee: { bps: 10 } };
    const h = bodyHashOf(body);
    const s = receiptSigner();
    const sig = await s.signHash(h);
    expect(await verifyMessage({ address: await s.address(), message: { raw: h }, signature: sig })).toBe(true);
    expect(await verifyMessage({ address: await s.address(), message: { raw: bodyHashOf({ ...body, amountOut: '124' }) }, signature: sig })).toBe(false);
  });
  test('DER signature parsing (KMS path)', () => {
    const der = Buffer.from('3045022100' + 'aa'.repeat(32) + '0220' + '11'.repeat(32), 'hex');
    const { r, s } = parseDerSignature(der);
    expect(r).toBe(BigInt('0x' + 'aa'.repeat(32)));
    expect(s).toBe(BigInt('0x' + '11'.repeat(32)));
  });
});
