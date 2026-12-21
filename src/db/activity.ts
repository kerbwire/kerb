import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Db, Queryable } from './db';

// Process-local hint for one API with its own worker. No clock, count, identifiers or SQL leave the process.
let generation = randomUUID();
let running = 0;

async function observe<T>(operation: () => Promise<T>): Promise<T> {
  running++;
  try { return await operation(); }
  finally {
    running--;
    // Change it AFTER the commit or failure, including changes that race a monitor read.
    generation = randomUUID();
  }
}

export function observedDb(inner: Db): Db {
  return {
    query<T>(text: string, params?: unknown[]) { return observe(() => inner.query<T>(text, params)); },
    transaction<T>(fn: (tx: Queryable) => Promise<T>) { return observe(() => inner.transaction(fn)); },
    close() { return inner.close(); },
  };
}

export function monitorAuthorized(headers: Headers, token: string | undefined): boolean {
  if (!token) return false;
  const raw = headers.get('authorization');
  if (!raw || !raw.startsWith('Bearer ')) return false;
  const actual = createHash('sha256').update(raw.slice(7)).digest();
  const expected = createHash('sha256').update(token).digest();
  return timingSafeEqual(actual, expected);
}

export function activityHint(headers: Headers, token: string | undefined) {
  if (!monitorAuthorized(headers, token)) return undefined;
  const nonce = headers.get('x-kerb-probe');
  if (!nonce || !/^[a-f0-9-]{36}$/.test(nonce)) return undefined;
  return { generation, busy: running > 0, nonce };
}
