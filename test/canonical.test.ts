import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeAbiParameters, getAddress, type Address, type Hex, type PublicClient } from 'viem';
import { assertRobinhoodCanonical } from '../src/chain/canonical';
import type { Registry } from '../src/config/registry';
import { oracleSnapshot, finalizeRegistry, isSanePoolPrice, registryDifferences, verifyOndoConversion } from '../scripts/verify-chain';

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

describe('registry verification', () => {
  const one = 10n ** 18n;
  const goodPrimary = async () => [one, false] as const;
  const goodRatio = async () => one / 10n;

  test('requires the BNB conversion and an independently verified StablePair ratio', async () => {
    expect(await verifyOndoConversion(goodPrimary, goodRatio, one, 18)).toEqual({ s: one, dev: 0 });
    await expect(verifyOndoConversion(async () => { throw new Error('unavailable'); }, goodRatio, one, 18)).rejects.toThrow();
    await expect(verifyOndoConversion(goodPrimary, async () => { throw new Error('unavailable'); }, one, 18)).rejects.toThrow();
    await expect(verifyOndoConversion(async () => [one, true], goodRatio, one, 18)).rejects.toThrow();
    await expect(verifyOndoConversion(async () => [0n, false], goodRatio, one, 18)).rejects.toThrow();
    await expect(verifyOndoConversion(goodPrimary, async () => 0n, one, 18)).rejects.toThrow();
    await expect(verifyOndoConversion(goodPrimary, async () => one / 5n, one, 18)).rejects.toThrow();
    await expect(verifyOndoConversion(goodPrimary, goodRatio, 0n, 18)).rejects.toThrow();
  });

  test('uses a finite, positive reference and enforces the 300 bps pool limit', () => {
    expect(isSanePoolPrice(102.99, 100)).toBe(true);
    expect(isSanePoolPrice(103, 100)).toBe(true);
    expect(isSanePoolPrice(97, 100)).toBe(true);
    expect(isSanePoolPrice(103.001, 100)).toBe(false);
    expect(isSanePoolPrice(103.01, 100)).toBe(false);
    expect(isSanePoolPrice(100, 0)).toBe(false);
    expect(isSanePoolPrice(Infinity, 100)).toBe(false);
  });

  test('checks configured routes without requiring every discovered candidate', () => {
    const pool = { venue: 'uniswap-v3' as const, fee: 500, address: token };
    const registry: Registry = {
      chainId: 4663, generatedAt: 'earlier', block: '1',
      tickers: [{
        ticker: 'EXAMPLE', name: 'Example', isin: 'example',
        listings: [{ issuer: 'robinhood', symbol: 'EXAMPLE', address: token, decimals: 18, conversion: 'erc8056_ui_multiplier', chainlinkFeed: beacon, verified: true }],
        usdgPools: [pool],
      }],
    };
    const current: Registry = {
      ...registry, generatedAt: 'later', block: '2',
      tickers: [{ ...registry.tickers[0]!, usdgPools: [pool, { ...pool, fee: 3000 }] }],
    };
    expect(registryDifferences(registry, current)).toEqual([]);
    expect(registryDifferences(registry, { ...current, tickers: [] })).toContain('registry ticker count changed');
    expect(registryDifferences(registry, { ...current, tickers: [{ ...current.tickers[0]!, usdgPools: [] }] })).toContain('EXAMPLE pool no longer verifies');
    expect(registryDifferences({ ...registry, tickers: [{ ...registry.tickers[0]!, usdgPools: [] }] }, current)).toContain('EXAMPLE has no configured USDG pool');
    const listing = registry.tickers[0]!.listings[0]!;
    expect(registryDifferences(registry, { ...current, tickers: [{ ...current.tickers[0]!, listings: [{ ...listing, address: foreign }] }] })).toContain('EXAMPLE/robinhood listing changed');
  });
});

test('registry snapshots retain address alignment, missing responses and pauses in one request', async () => {
  const addresses = [1, 2, 3].map(n => getAddress('0x' + String(n).padStart(40, '0')));
  let calls = 0;
  const client = { multicall: async ({ contracts }: { contracts: {args: Address[]}[] }) => {
    calls++;
    expect(contracts.map(c => c.args[0])).toEqual(addresses);
    return [
      {status: 'success', result: [1n, false]}, {status: 'failure'}, {status: 'success', result: [3n, true]},
    ];
  } } as unknown as PublicClient;
  const read = await oracleSnapshot(client, addresses[0], addresses);
  expect(read(addresses[0])).toEqual([1n, false]);
  expect(() => read(addresses[1])).toThrow();
  expect(read(addresses[2])).toEqual([3n, true]);
  expect(calls).toBe(1);
  for (const rows of [[], addresses.map(() => ({status:'failure'}))]) {
    const broken = { multicall: async () => rows } as unknown as PublicClient;
    await expect(oracleSnapshot(broken, addresses[0], addresses)).rejects.toThrow();
  }
});
