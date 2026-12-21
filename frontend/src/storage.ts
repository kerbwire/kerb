import type { TrackedBuild } from './live';

const buildsKey = 'kerb-builds-v1';
export function isTransactionHash(value: string): value is `0x${string}` {
  return /^0x[0-9a-f]{64}$/i.test(value) && value.startsWith('0x') && !/^0x0+$/.test(value);
}
type StorageReader = Pick<Storage, 'getItem'>;
type StorageWriter = Pick<Storage, 'getItem' | 'setItem'>;

export function readTrackedBuilds(storage: StorageReader): TrackedBuild[] {
  const value = storage.getItem(buildsKey);
  if (value === null) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error('Tracked build storage is corrupted. Preserve it and recover your transactions before continuing.'); }
  if (!Array.isArray(parsed) || !parsed.every(r => r && typeof r === 'object' && typeof r.id === 'string' && (r.txHash === undefined || typeof r.txHash === 'string') && (r.approvalHash === undefined || typeof r.approvalHash === 'string') && (r.pending === undefined || r.pending === 'approval' || r.pending === 'swap'))) {
    throw new Error('Tracked build storage is corrupted. Preserve it and recover your transactions before continuing.');
  }
  return parsed;
}

export function updateTrackedBuild(storage: StorageWriter, id: string, update: Partial<Omit<TrackedBuild, 'id'>>): TrackedBuild[] {
  const builds = readTrackedBuilds(storage);
  const saved = builds.find(r => r.id === id);
  for (const field of ['txHash', 'approvalHash'] as const) {
    const hash = update[field];
    if (hash === undefined) continue;
    if (!isTransactionHash(hash)) throw new Error('Enter the original 32-byte transaction hash.');
    if (saved?.pending && (update.pending !== undefined || !Object.hasOwn(update, 'pending') || (field === 'approvalHash') !== (saved.pending === 'approval'))) {
      throw new Error('Resolve the original wallet request first.');
    }
    if (saved?.[field] && saved[field].toLowerCase() !== hash.toLowerCase()) {
      throw new Error('A different transaction is already saved. Check the original hash in your wallet.');
    }
    if (builds.some(r => (r.id !== id || field !== 'txHash') && r.txHash?.toLowerCase() === hash.toLowerCase() ||
                        (r.id !== id || field !== 'approvalHash') && r.approvalHash?.toLowerCase() === hash.toLowerCase())) {
      throw new Error('That hash is already saved for a different wallet request.');
    }
  }
  const item = { ...saved, id, ...update };
  const next = [item, ...builds.filter(r => r.id !== id)];
  storage.setItem(buildsKey, JSON.stringify(next));
  return next;
}
export async function updateTrackedBuildLocked(storage: StorageWriter, locks: LockManager | undefined, id: string, update: Partial<Omit<TrackedBuild, 'id'>>): Promise<TrackedBuild[]> {
  if (!locks) throw new Error('This browser cannot safely coordinate recovery storage across tabs.');
  return locks.request('kerb-builds-write', {}, () => updateTrackedBuild(storage, id, update));
}

export async function runTrackedSend(
  storage: StorageWriter, locks: LockManager | undefined, id: string, kind: 'approval' | 'swap',
  send: () => Promise<`0x${string}`>, definitelyNotSent: (error: unknown) => boolean,
): Promise<`0x${string}`> {
  if (!locks) throw new Error('This browser cannot safely coordinate wallet requests across tabs.');
  return locks.request('kerb-wallet-send', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('Another wallet request is already in progress.');
    const records = readTrackedBuilds(storage);
    const existing = records.find(item => item.id === id);
    if (existing?.txHash || (kind === 'approval' && existing?.approvalHash)) {
      throw new Error('This request already has a transaction. Check the saved hash in Receipts.');
    }
    if (records.some(item => item.pending)) throw new Error('A previous wallet request has an uncertain result. Review tracked builds before sending.');
    await updateTrackedBuildLocked(storage, locks, id, { pending: kind });
    let hash: `0x${string}`;
    try {
      hash = await send();
      if (!isTransactionHash(hash)) throw new Error('Unknown wallet response. Check your wallet before continuing.');
    }
    catch (error) {
      if (definitelyNotSent(error)) await updateTrackedBuildLocked(storage, locks, id, { pending: undefined });
      throw error;
    }
    try {
      await updateTrackedBuildLocked(storage, locks, id, { ...(kind === 'approval' ? { approvalHash: hash } : { txHash: hash }), pending: undefined });
    } catch {
      throw new Error(`Transaction ${hash} was sent, but its hash could not be saved locally. Record this hash and do not send again.`);
    }
    return hash;
  });
}
export async function resolveTrackedSend(storage: StorageWriter, locks: LockManager | undefined, id: string, hash?: string, expectedKind?: TrackedBuild['pending']): Promise<TrackedBuild[]> {
  if (!locks) throw new Error('This browser cannot safely coordinate wallet requests across tabs.');
  return locks.request('kerb-wallet-send', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('A wallet request is still in progress. Wait for it to finish before resolving it.');
    const pending = readTrackedBuilds(storage).find(item => item.id === id)?.pending;
    if (!pending) throw new Error('This build has no uncertain wallet request.');
    if (expectedKind && expectedKind !== pending) throw new Error('The wallet request changed. Review the current request.');
    if (hash !== undefined && !isTransactionHash(hash)) throw new Error('Enter the original 32-byte transaction hash.');
    return updateTrackedBuildLocked(storage, locks, id, { ...(hash ? pending === 'approval' ? { approvalHash: hash } : { txHash: hash } : {}), pending: undefined });
  });
}



export function readLocal<T>(key:string,fallback:T,valid:(v:unknown)=>v is T):T{try{const value:unknown=JSON.parse(localStorage.getItem(key)||'null');return valid(value)?value:fallback}catch{return fallback}}
export function saveLocal(key:string,value:unknown){try{localStorage.setItem(key,JSON.stringify(value));return true}catch{return false}}
