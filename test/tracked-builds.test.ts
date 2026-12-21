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
