import { describe, expect, test } from 'bun:test';
import { concat, decodeFunctionData, keccak256, pad, toHex, type Address, type Hex, type PublicClient } from 'viem';
import { erc20Abi } from '../src/chain/abis';
import { findTokenSlots, tokenOverride } from '../src/chain/overrides';
import { ADDR } from '../src/config/constants';

const holder = '0x1000000000000000000000000000000000000001' as Address;
const spender = '0x2000000000000000000000000000000000000002' as Address;
const probeHolder = '0x000000000000000000000000000000000000dEaD' as Address;
const probeSpender = '0x000000000000000000000000000000000000bEEF' as Address;
const namespace = 0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n;
const word = (v: Hex) => pad(v, { size: 32 });
const mapping = (key: Address, slot: Hex) => keccak256(concat([word(key), slot]));
const balanceKey = (owner: Address, slot: bigint) => mapping(owner, word(toHex(slot)));
const allowanceKey = (owner: Address, approved: Address, slot: bigint) => mapping(approved, balanceKey(owner, slot));

type Probe = { to: Address; data: Hex; stateOverride: { address: Address; stateDiff: { slot: Hex; value: Hex }[] }[] };
function rpcFixture(balanceSlot: bigint | null, allowanceSlot: bigint | null, failFirst = false) {
  const calls: Probe[] = [];
  const client = {
    async call(request: Probe) {
      calls.push(request);
      if (failFirst && calls.length === 1) throw new Error('RPC temporarily unavailable');
      const { functionName } = decodeFunctionData({ abi: erc20Abi, data: request.data });
      const expected = functionName === 'balanceOf'
        ? balanceSlot === null ? null : balanceKey(probeHolder, balanceSlot)
        : allowanceSlot === null ? null : allowanceKey(probeHolder, probeSpender, allowanceSlot);
      const diff = request.stateOverride[0].stateDiff[0];
      return { data: diff.slot === expected ? diff.value : word('0x0') };
    },
  } as unknown as PublicClient;
  return { client, calls };
}

describe('read-only token state overrides', () => {
  test('discovers standard slots and supplies distinct balances and permit allowances', async () => {
    const token = '0x3000000000000000000000000000000000000003' as Address;
    const { client, calls } = rpcFixture(2n, 4n, true);
    const result = await tokenOverride(client, token, holder, 1_500_000n, [
      { spender: ADDR.permit2, amount: 1_500_000n },
      { spender, amount: 42n },
    ]);
    expect(result).toEqual({ address: token, stateDiff: [
      { slot: balanceKey(holder, 2n), value: word(toHex(1_500_000n)) },
      { slot: allowanceKey(holder, ADDR.permit2, 4n), value: word(toHex(1_500_000n)) },
      { slot: allowanceKey(holder, spender, 4n), value: word(toHex(42n)) },
    ] });
    expect(calls.every((call) => call.to === token && call.stateOverride[0].address === token && call.stateOverride[0].stateDiff.length === 1)).toBe(true);
    const count = calls.length;
    expect(await findTokenSlots(client, token)).toEqual({ balanceSlot: 2n, allowanceSlot: 4n, layout: 'solidity' });
    expect(calls.length).toBe(count);
    expect((await tokenOverride(client, token, holder, 0n, [])).stateDiff).toEqual([
      { slot: balanceKey(holder, 2n), value: word('0x0') },
    ]);
  });

  test('discovers the ERC-7201 namespace and its adjacent allowance mapping', async () => {
    const token = '0x4000000000000000000000000000000000000004' as Address;
    const { client, calls } = rpcFixture(namespace, namespace + 1n);
    expect(await tokenOverride(client, token, holder, 9n, [{ spender, amount: 7n }])).toEqual({
      address: token,
      stateDiff: [
        { slot: balanceKey(holder, namespace), value: word(toHex(9n)) },
        { slot: allowanceKey(holder, spender, namespace + 1n), value: word(toHex(7n)) },
      ],
    });
    expect(calls.length).toBe(2);
  });

  test('refuses unsupported balance and allowance layouts after bounded probes', async () => {
    const noBalance = '0x5000000000000000000000000000000000000005' as Address;
    const first = rpcFixture(null, null);
    await expect(tokenOverride(first.client, noBalance, holder, 1n, [])).rejects.toThrow(`balance slot not found for ${noBalance}`);
    expect(first.calls.length).toBe(121);

    const noAllowance = '0x6000000000000000000000000000000000000006' as Address;
    const second = rpcFixture(0n, null);
    await expect(tokenOverride(second.client, noAllowance, holder, 1n, [{ spender, amount: 1n }])).rejects.toThrow(`allowance slot not found for ${noAllowance}`);
    expect(second.calls.length).toBe(123);
  });
});
