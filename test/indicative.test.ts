import { expect, test } from 'bun:test';
import { shareReads } from '../src/issuers/indicative';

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
