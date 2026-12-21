import { expect, test } from 'bun:test';
import { encodeAbiParameters, keccak256, pad, toHex, type Address, type Hex, type PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { verifySettlement } from '../scripts/verify-settlement';
import { ADDR, RHC_CHAIN_ID } from '../src/config/constants';
import { payloadHash } from '../src/build/encode';
import { bodyHashOf } from '../src/receipts/signer';
import sample from './fixtures/client-settled.json';

const account = privateKeyToAccount(generatePrivateKey());
const transfer = keccak256(toHex('Transfer(address,address,uint256)'));
const wallet = sample.receipt.body.wallet as Address;
const stock = sample.receipt.body.listing.address as Address;
const fee = sample.receipt.body.fee.recipient as Address;
const hash = sample.receipt.body.txHash as Hex;
const blockHash = toHex(100n, { size: 32 });
const blockNumber = BigInt(sample.receipt.body.blockNumber);
const input = '0x1234' as const;
const approved = payloadHash({ chainId: RHC_CHAIN_ID, from: wallet, to: ADDR.universalRouter, value: 0n, data: input });

async function fixture(side: 'buy' | 'sell' = 'buy', bps = 10) {
  const tokenIn = side === 'buy' ? ADDR.usdg : stock;
  const tokenOut = side === 'buy' ? stock : ADDR.usdg;
  const totalIn = '1000000', minOut = '1900000';
  const amountFee = BigInt((side === 'buy' ? 100 : 200) * bps);
  const recipient = bps ? fee : null;
  const debit = BigInt(totalIn) - (side === 'buy' ? amountFee : 0n);
  const out = 2000000n - (side === 'sell' ? amountFee : 0n);
  const expected = {
    signer: account.address, wallet, txHash: hash, payloadHash: approved, side, totalIn, minOut, feeBps: bps, feeRecipient: recipient,
    listingId: sample.receipt.body.listing.id,
  };
  const body = {
    ...sample.receipt.body, signer: account.address, tokenIn, tokenOut, side, payloadHash: approved,
    quoted: { totalIn, expectedOut: out.toString(), minOut }, actual: { amountIn: totalIn, amountOut: out.toString(), issues: [] },
    fee: { bps, recipient, amount: amountFee.toString(), token: ADDR.usdg },
  };
  const bodyHash = bodyHashOf(body);
  const signature = await account.signMessage({ message: { raw: bodyHash } });
  const record = { expected, receipt: { ...sample.receipt, signer: account.address, body, bodyHash, signature } };
  const tx = { hash, input: input as Hex, blockNumber, blockHash, transactionIndex: 0, chainId: RHC_CHAIN_ID,
    from: wallet, to: ADDR.universalRouter, value: 0n };
  const log = (address: Address, from: Address, to: Address, value: bigint, logIndex: number) => ({
    address, topics: [transfer, pad(from), pad(to)], data: encodeAbiParameters([{ type: 'uint256' }], [value]),
    transactionHash: hash, transactionIndex: 0, logIndex, blockHash, blockNumber, removed: false,
  });
  const logs = [log(tokenIn, wallet, ADDR.universalRouter, debit, 0), log(tokenOut, ADDR.universalRouter, wallet, out, 1)];
  if (bps) logs.push(log(ADDR.usdg, side === 'buy' ? wallet : ADDR.universalRouter, fee, amountFee, 2));
  const receipt = { ...tx, transactionHash: hash, status: 'success', logs,
    gasUsed: BigInt(body.gas.used), effectiveGasPrice: BigInt(body.gas.effectiveGasPrice) };
  const block = { number: blockNumber, hash: blockHash, transactions: [hash] };
  const state = { calls: 0, head: blockNumber + 1n, chainId: RHC_CHAIN_ID as number };
  const chain = {
    getChainId: async () => { state.calls++; return state.chainId; },
    getTransaction: async () => { state.calls++; return tx; },
    getTransactionReceipt: async () => { state.calls++; return receipt; },
    getBlock: async () => { state.calls++; return block; },
    getBlockNumber: async () => { state.calls++; return state.head; },
  } as unknown as PublicClient;
  return { state, record, receipt, tx, block, run: () => verifySettlement(record, chain) };
}

test('read-only settlement verification checks buys and sells including zero fees with five reads', async () => {
  for (const direction of ['buy', 'sell'] as const) for (const bps of [0, 10]) {
    const { run, state } = await fixture(direction, bps);
    expect(await run()).toEqual({ confirmations: 2n });
    expect(state.calls).toBe(5);
  }
});

test('untrusted signer, altered proof, unrelated transaction, fee or reviewed amount stop before RPC', async () => {
  const f = await fixture();
  for (const change of [{ signer: wallet }, { wallet: fee }, { txHash: blockHash }, { payloadHash: blockHash },
    { totalIn: '1' }, { minOut: '1' }, { feeBps: 0 }, { feeRecipient: wallet }, { side: 'sell' }, { listingId: 'other' }]) {
    const original = f.record.expected;
    Object.assign(f.record, { expected: { ...original, ...change } });
    await expect(f.run()).rejects.toThrow();
    f.record.expected = original;
  }
  f.record.receipt.body.actual.amountOut = '1';
  await expect(f.run()).rejects.toThrow('signature');
  expect(f.state.calls).toBe(0);
});

test('a signature alone cannot override chain, approval, transaction, canonicality or gas discrepancies', async () => {
  for (const modify of [
    (f: F) => { f.state.chainId = 1; }, (f: F) => { f.tx.input = '0xff'; },
    (f: F) => { f.tx.from = fee; }, (f: F) => { f.tx.value = 1n; }, (f: F) => { f.tx.to = wallet; },
    (f: F) => { f.receipt.status = 'reverted'; }, (f: F) => { f.receipt.blockNumber++; },
    (f: F) => { f.state.head--; }, (f: F) => { f.block.transactions = []; },
    (f: F) => { f.block.hash = hash; }, (f: F) => { f.receipt.gasUsed++; },
  ]) {
    const f = await fixture();
    modify(f);
    await expect(f.run()).rejects.toThrow();
  }
});

type F = Awaited<ReturnType<typeof fixture>>;
test('removed, duplicated, unrelated or incomplete token transfers cannot certify settlement', async () => {
  for (const change of [
    (f: F) => { f.receipt.logs[0].removed = true; }, (f: F) => { f.receipt.logs[0].logIndex = 1; },
    (f: F) => { f.receipt.logs[0].transactionHash = blockHash; }, (f: F) => { f.receipt.logs[1].topics[2] = pad(fee); },
    (f: F) => { f.receipt.logs[1].data = toHex(1n, { size: 32 }); }, (f: F) => { f.receipt.logs.pop(); },
  ]) {
    const f = await fixture();
    change(f);
    await expect(f.run()).rejects.toThrow();
  }
});
