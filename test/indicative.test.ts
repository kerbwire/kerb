import { expect, spyOn, test } from 'bun:test';
import { decodeFunctionData, encodeFunctionResult, multicall3Abi } from 'viem';
import { ondoSharesOracleAbi } from '../src/chain/abis';
import { enabledTickers } from '../src/config/registry';
import { comparisonReader, shareReads } from '../src/issuers/indicative';

test('one comparison snapshot preserves exact values, per-listing pauses and errors', async () => {
  let calls = 0, time = 1;
  const lookup = shareReads(async () => {
    calls++;
    return new Map([['0xaa',[1000000000000000001n,false] as const],['0xbb',[2n,true] as const],['0xcc',[0n,false] as const]]);
  },() => time);
  const [one,two] = await Promise.all([lookup('0xAA'),lookup('0xbb')]);
  expect(one.value[0]).toBe(1000000000000000001n);
  expect(two.value[1]).toBe(true);
  expect(one.readAt).toBe(two.readAt);
  await expect(lookup('0xcc')).rejects.toThrow();
  await expect(lookup('0xdd')).rejects.toThrow();
  expect(calls).toBe(1);
  time+=25000;
  expect((await lookup('0xaa')).readAt).not.toBe(one.readAt);
  expect(calls).toBe(2);
});
test('expired or unavailable data never reuses prior prices or triggers per-listing retry storms', async () => {
  let calls = 0, time = 1;
  const lookup = shareReads(async () => {
    calls++;
    if (calls === 2) throw Error('provider busy');
    if (calls === 3) time += 26000;
    return new Map([['0xaa',[1n,false] as const]]);
  },() => time);
  await lookup('0xaa');
  time+=25001;
  await expect(lookup('0xaa')).rejects.toThrow('provider busy');
  await expect(lookup('0xaa')).rejects.toThrow('provider busy');
  expect(calls).toBe(2);
  time+=25001;
  await expect(lookup('0xaa')).rejects.toThrow('Conversion unavailable');
});

for (const [label, headers, cooldown] of [
  ['seconds', '120', 120_000],
  ['HTTP date', 'Thu, 01 Jan 1970 00:02:00 GMT', 120_000],
  ['no hint', '', 60_000],
] as const) {
  test('shared dRPC cooldown and recovery with ' + label, async () => {
    let now = 0, requests = 0;
    const read = comparisonReader('bsc', () => now);
    const listings = enabledTickers().flatMap(t => t.listings).filter(l => l.issuer === 'ondo');
    const [first, second] = listings.map(l => l.ondoOracleAssetBsc);
    const previous = globalThis.fetch;
    const log = spyOn(console, 'warn').mockImplementation(() => {});
    globalThis.fetch = Object.assign(async (_url: unknown, init?: RequestInit) => {
      requests++;
      const { id, params } = JSON.parse(String(init?.body));
      if (now < cooldown) return Response.json({
        jsonrpc: '2.0', id, error: { code: 15, message: 'sensitive provider details' },
      }, { status: 429, headers: { 'retry-after': headers } });
      const { args } = decodeFunctionData({ abi: multicall3Abi, data: params[0].data });
      const returnData = encodeFunctionResult({ abi: ondoSharesOracleAbi, functionName: 'getSValue', result: [123n, false] });
      const result = encodeFunctionResult({
        abi: multicall3Abi, functionName: 'aggregate3',
        result: (args![0] as unknown[]).map(() => ({ success: true, returnData })),
      });
      return Response.json({ jsonrpc: '2.0', id, result });
    }, { preconnect: previous.preconnect });
    try {
      const failed = await Promise.allSettled([read(first), read(second)]);
      expect(failed.map(r => r.status)).toEqual(['rejected', 'rejected']);
      expect(log.mock.calls).toHaveLength(1);
      expect(log.mock.calls[0].slice(0,3)).toEqual(['[ondo] comparison read failed', 'bsc', 'rate-limited']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive');
      now = cooldown - 1;
      await expect(read(first)).rejects.toThrow('Conversion unavailable');
      expect(requests).toBe(1);
      now = cooldown;
      expect((await read(first)).value).toEqual([123n, false]);
      expect((await read(second)).value).toEqual([123n, false]);
      expect(requests).toBe(2);
    } finally {
      log.mockRestore();
      globalThis.fetch = previous;
    }
  });
}
