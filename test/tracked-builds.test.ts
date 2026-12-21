import { describe, expect, test } from 'bun:test';
import { readTrackedBuilds, resolveTrackedSend, runTrackedSend, updateTrackedBuild, updateTrackedBuildLocked } from '../frontend/src/storage';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
}

describe('tracked transaction recovery', () => {
  test('preserves an uncertain send across reload and merges another tab’s records', () => {
    const storage = memoryStorage();
    updateTrackedBuild(storage, 'build-1', { pending: 'swap' });
    updateTrackedBuild(storage, 'build-2', {});
    expect(readTrackedBuilds(storage)).toEqual([{ id: 'build-2' }, { id: 'build-1', pending: 'swap' }]);
    updateTrackedBuild(storage, 'build-1', { txHash: `0x${'ab'.repeat(32)}`, pending: undefined });
    expect(readTrackedBuilds(storage)[0]).toEqual({ id: 'build-1', txHash: `0x${'ab'.repeat(32)}` });
  });

  test('does not overwrite corrupt or inaccessible recovery data', () => {
    const storage = memoryStorage({ 'kerb-builds-v1': '{broken' });
    expect(() => updateTrackedBuild(storage, 'new', {})).toThrow();
    expect(storage.getItem('kerb-builds-v1')).toBe('{broken');
    expect(() => readTrackedBuilds({ getItem() { throw new Error('denied'); } })).toThrow();
  });

  test('keeps unknown sends blocked after reload but clears an explicit wallet rejection', async () => {
    const storage = memoryStorage();
    const locks = { request: async (_name: string, _options: unknown, action: (lock: object | null) => Promise<unknown>) => action({}) } as unknown as LockManager;
    await expect(runTrackedSend(storage, locks, 'build-1', 'swap', async () => { throw new Error('network lost'); }, () => false)).rejects.toThrow('network lost');
    expect(readTrackedBuilds(storage)[0].pending).toBe('swap');
    let called = false;
    await expect(runTrackedSend(storage, locks, 'build-2', 'swap', async () => { called = true; return `0x${'ab'.repeat(32)}`; }, () => false)).rejects.toThrow('uncertain');
    expect(called).toBe(false);
    const busyLocks = { request: async (_name: string, _options: unknown, action: (lock: object | null) => Promise<unknown>) => action(null) } as unknown as LockManager;
    await expect(resolveTrackedSend(storage, busyLocks, 'build-1')).rejects.toThrow('still in progress');
    expect(readTrackedBuilds(storage).find(r => r.id === 'build-1')?.pending).toBe('swap');
    await resolveTrackedSend(storage, locks, 'build-1');
    await expect(runTrackedSend(storage, locks, 'build-2', 'approval', async () => { throw new Error('rejected'); }, () => true)).rejects.toThrow('rejected');
    expect(readTrackedBuilds(storage).find(r => r.id === 'build-2')?.pending).toBeUndefined();
  });

  test('saves an approval hash without treating it as a swap and refuses unavailable locks', async () => {
    const storage = memoryStorage();
    const locks = { request: async (_name: string, _options: unknown, action: (lock: object | null) => Promise<unknown>) => action({}) } as unknown as LockManager;
    const hash = `0x${'ab'.repeat(32)}` as const;
    await expect(runTrackedSend(storage, locks, 'build-1', 'approval', async () => hash, () => false)).resolves.toBe(hash);
    expect(readTrackedBuilds(storage)).toEqual([{ id: 'build-1', approvalHash: hash }]);
    await expect(runTrackedSend(storage, undefined, 'build-2', 'swap', async () => hash, () => false)).rejects.toThrow('coordinate');
    expect(readTrackedBuilds(storage)).toHaveLength(1);
  });

  test('retains a pending marker when another tab adds a build during the wallet prompt', async () => {
    const storage = memoryStorage();
    const locks = { request: async (_name: string, _options: unknown, action: (lock: object | null) => unknown) => action({}) } as unknown as LockManager;
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const prompt = new Promise<void>(resolve => { started = resolve; });
    const hash = `0x${'cd'.repeat(32)}` as const;
    const sending = runTrackedSend(storage, locks, 'first', 'swap', async () => { started(); await waiting; return hash; }, () => false);
    await prompt;
    await updateTrackedBuildLocked(storage, locks, 'second', {});
    expect(readTrackedBuilds(storage).find(r => r.id === 'first')?.pending).toBe('swap');
    release();
    await sending;
    expect(readTrackedBuilds(storage).find(r => r.id === 'first')?.txHash).toBe(hash);
    expect(readTrackedBuilds(storage).find(r => r.id === 'second')).toEqual({ id: 'second' });
  });
});

describe('interrupted wallet rehearsal', () => {
  const locks = { request: async (_: string, _options: unknown, fn: (lock: object) => unknown) => fn({}) } as unknown as LockManager;
  const approval = `0x${'12'.repeat(32)}` as const;
  const swap = `0x${'34'.repeat(32)}` as const;

  test('recovers the original trade after a lost response and refuses a repeat even after reload', async () => {
    const storage = memoryStorage();
    let calls = 0;
    const submit = () => runTrackedSend(storage, locks, 'build', 'swap', async () => {
      calls++;
      throw new Error('response lost');
    }, () => false);
    await expect(submit()).rejects.toThrow('response lost');
    const reload = memoryStorage({ 'kerb-builds-v1': storage.getItem('kerb-builds-v1')! });
    const retry = () => runTrackedSend(reload, locks, 'build', 'swap', async () => { calls++; return swap; }, () => false);
    await expect(retry()).rejects.toThrow('uncertain');
    await resolveTrackedSend(reload, locks, 'build', swap, 'swap');
    expect(readTrackedBuilds(reload)).toEqual([{ id: 'build', txHash: swap }]);
    await expect(retry()).rejects.toThrow('already has a transaction');
    await expect(updateTrackedBuildLocked(reload, locks, 'build', { txHash: approval })).rejects.toThrow('different transaction');
    expect(readTrackedBuilds(reload)[0].txHash).toEqual(swap);
    expect(calls).toBe(1);
  });

  test('isolates requests and keeps the marker on bad, cross-row and cross-tab input', async () => {
    const storage = memoryStorage();
    updateTrackedBuild(storage, 'a', { pending: 'approval' });
    updateTrackedBuild(storage, 'b', { pending: 'swap' });
    for (const value of ['', '0x01', '0x' + '0'.repeat(64)]) {
      await expect(resolveTrackedSend(storage, locks, 'a', value, 'approval')).rejects.toThrow('hash');
    }
    await expect(resolveTrackedSend(storage, locks, 'a', swap, 'swap')).rejects.toThrow('changed');
    await expect(updateTrackedBuildLocked(storage, locks, 'b', { txHash: swap })).rejects.toThrow('Resolve');
    await resolveTrackedSend(storage, locks, 'a', approval, 'approval');
    await expect(resolveTrackedSend(storage, locks, 'b', approval, 'swap')).rejects.toThrow('already saved');
    expect(readTrackedBuilds(storage)).toEqual([{ id: 'a', approvalHash: approval }, { id: 'b', pending: 'swap' }]);
    await resolveTrackedSend(storage, locks, 'b', swap, 'swap');
    expect(readTrackedBuilds(storage)).toEqual([{ id: 'b', txHash: swap }, { id: 'a', approvalHash: approval }]);
  });

  test('an approval can precede one swap but neither can be repeated', async () => {
    const storage = memoryStorage();
    let calls = 0;
    const submit = (kind: 'approval' | 'swap') => runTrackedSend(storage, locks, 'one', kind,
      async () => { calls++; return kind === 'approval' ? approval : swap; }, () => false);
    await submit('approval');
    await expect(submit('approval')).rejects.toThrow('already has');
    await submit('swap');
    await expect(submit('swap')).rejects.toThrow('already has');
    expect(calls).toBe(2);
    expect(readTrackedBuilds(storage)[0]).toEqual({ id: 'one', approvalHash: approval, txHash: swap });
  });
});
