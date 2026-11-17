import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeAbiParameters, getAddress, type Address, type Hex, type PublicClient } from 'viem';
import { assertRobinhoodCanonical } from '../src/chain/canonical';
import type { Registry } from '../src/config/registry';
import { finalizeRegistry } from '../scripts/verify-chain';

const token = '0x117cc2133c37B721F49dE2A7a74833232B3B4C0C' as Address;
const beacon = getAddress('0xe10b6f6B275de231345c20D14Ab812db62151b00');
const implementation = getAddress('0xb35490d6f9163DE4F80d88dc75c3516eb64C5aE2');
const foreign = '0x0000000000000000000000000000000000001234' as Address;

function fixture(overrides: { chainId?: number; slot?: Hex; implementation?: Address; emptyCode?: Address; storageError?: boolean } = {}): PublicClient {
  return {
    async getChainId() { return overrides.chainId ?? 4663; },
    async getStorageAt({ address, slot }: { address: Address; slot: Hex }) {
      expect(address).toBe(token);
      expect(slot).toBe('0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50');
      if (overrides.storageError) throw new Error('storage unavailable');
      return overrides.slot ?? encodeAbiParameters([{ type: 'address' }], [beacon]);
    },
    async getCode({ address }: { address: Address }) {
      return address.toLowerCase() === overrides.emptyCode?.toLowerCase() ? '0x' : '0x6000';
    },
    async readContract({ functionName }: { functionName: string }) {
      if (functionName === 'symbol') return 'SPY';
      if (functionName === 'implementation') return overrides.implementation ?? implementation;
      throw new Error(`unexpected function ${functionName}`);
    },
  } as unknown as PublicClient;
}

describe('Robinhood canonical verification', () => {
  test('returns evidence only after reading the expected beacon, implementation and code', async () => {
    expect(await assertRobinhoodCanonical(fixture(), token)).toEqual({ beacon, implementation });
  });

  test('rejects a fake with a convincing symbol but a foreign beacon', async () => {
    const client = fixture({ slot: encodeAbiParameters([{ type: 'address' }], [foreign]) });
    expect(await client.readContract({ address: token, abi: [{ type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }], functionName: 'symbol' })).toBe('SPY');
    await expect(assertRobinhoodCanonical(client, token)).rejects.toThrow('unexpected beacon');
  });

  test('rejects a wrong chain, missing or malformed beacon, and unknown implementation', async () => {
    await expect(assertRobinhoodCanonical(fixture({ chainId: 1 }), token)).rejects.toThrow('chainId');
    await expect(assertRobinhoodCanonical(fixture({ slot: '0x' }), token)).rejects.toThrow('invalid beacon slot');
    await expect(assertRobinhoodCanonical(fixture({ slot: `0x${'f'.repeat(24)}${beacon.slice(2)}` }), token)).rejects.toThrow('invalid beacon slot');
    await expect(assertRobinhoodCanonical(fixture({ implementation: foreign }), token)).rejects.toThrow('unexpected implementation');
  });

  test('rejects empty token, beacon and implementation bytecode', async () => {
    for (const address of [token, beacon, implementation]) {
      await expect(assertRobinhoodCanonical(fixture({ emptyCode: address }), token)).rejects.toThrow('no bytecode');
    }
  });

  test('propagates an unavailable storage read', async () => {
    await expect(assertRobinhoodCanonical(fixture({ storageError: true }), token)).rejects.toThrow('storage unavailable');
  });
});

describe('registry finalization', () => {
  test('never rewrites on a failed check or in check-only mode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kerb-registry-'));
    const path = join(dir, 'registry.json');
    const registry: Registry = { chainId: 4663, generatedAt: 'now', block: '1', tickers: [] };
    try {
      await writeFile(path, 'original');
      expect(await finalizeRegistry(registry, ['symbol mismatch'], false, path)).toBe(false);
      expect(await readFile(path, 'utf8')).toBe('original');
      expect(await finalizeRegistry(registry, [], true, path)).toBe(true);
      expect(await readFile(path, 'utf8')).toBe('original');
      expect(await finalizeRegistry(registry, [], false, path)).toBe(true);
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(registry);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
