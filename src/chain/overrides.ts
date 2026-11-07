/**
 * eth_call state overrides for simulating a user's swap on live mainnet state without sending anything:
 * give a test address a token balance and an ERC-20 allowance by writing the token's storage slots in the call.
 * Used by the pre-signature simulator (for users who lack an approval yet) and by the mainnet simulation tests.
 */
import { encodeAbiParameters, encodeFunctionData, keccak256, pad, toHex, type Address, type Hex, type PublicClient } from 'viem';
import { erc20Abi } from './abis';

/** OpenZeppelin ERC20Upgradeable ERC-7201 namespace: keccak256(abi.encode(uint256(keccak256("openzeppelin.storage.ERC20")) - 1)) & ~0xff */
const OZ_ERC20_NAMESPACE = 0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n;

export interface TokenSlots { balanceSlot: bigint; allowanceSlot: bigint; layout: 'solidity' | 'vyper' }

const cache = new Map<string, TokenSlots>();

const mapKey = (key: Address, slot: bigint): Hex => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [key, slot]));
const nestedKey = (a: Address, b: Address, slot: bigint): Hex => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [b, mapKey(a, slot)]));

export function balanceStorageKey(holder: Address, s: TokenSlots): Hex { return mapKey(holder, s.balanceSlot); }
export function allowanceStorageKey(owner: Address, spender: Address, s: TokenSlots): Hex { return nestedKey(owner, spender, s.allowanceSlot); }

async function readWith(c: PublicClient, token: Address, data: Hex, slot: Hex, value: Hex): Promise<bigint | null> {
  try {
    const r = await c.call({ to: token, data, stateOverride: [{ address: token, stateDiff: [{ slot, value }] }] });
    return r.data ? BigInt(r.data) : null;
  } catch { return null; }
}

/** Find the balance and allowance mapping slots by probing (works for plain and ERC-7201 OZ layouts, behind proxies). */
export async function findTokenSlots(c: PublicClient, token: Address): Promise<TokenSlots> {
  const hit = cache.get(token.toLowerCase());
  if (hit) return hit;
  const probe = '0x00000000000000000000000000000000000000000000000000000000000c0ffe' as Hex;
  const holder = '0x000000000000000000000000000000000000dEaD' as Address;
  const spender = '0x000000000000000000000000000000000000bEEF' as Address;
  const candidates = [OZ_ERC20_NAMESPACE, ...Array.from({ length: 120 }, (_, i) => BigInt(i))];
  const balData = encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [holder] });
  const allData = encodeFunctionData({ abi: erc20Abi, functionName: 'allowance', args: [holder, spender] });
  let balanceSlot: bigint | null = null;
  for (const s of candidates) {
    if ((await readWith(c, token, balData, mapKey(holder, s), probe)) === BigInt(probe)) { balanceSlot = s; break; }
  }
  if (balanceSlot === null) throw new Error(`balance slot not found for ${token}`);
  const allowCandidates = balanceSlot === OZ_ERC20_NAMESPACE ? [OZ_ERC20_NAMESPACE + 1n] : candidates;
  let allowanceSlot: bigint | null = null;
  for (const s of allowCandidates) {
    if ((await readWith(c, token, allData, nestedKey(holder, spender, s), probe)) === BigInt(probe)) { allowanceSlot = s; break; }
  }
  if (allowanceSlot === null) throw new Error(`allowance slot not found for ${token}`);
  const out: TokenSlots = { balanceSlot, allowanceSlot, layout: 'solidity' };
  cache.set(token.toLowerCase(), out);
  return out;
}

export async function tokenOverride(c: PublicClient, token: Address, holder: Address, balance: bigint, approvals: { spender: Address; amount: bigint }[]) {
  const s = await findTokenSlots(c, token);
  return {
    address: token,
    stateDiff: [
      { slot: balanceStorageKey(holder, s), value: pad(toHex(balance), { size: 32 }) },
      ...approvals.map((a) => ({ slot: allowanceStorageKey(holder, a.spender, s), value: pad(toHex(a.amount), { size: 32 }) })),
    ],
  };
}
