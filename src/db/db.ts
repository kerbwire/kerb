/**
 * Minimal SQL interface over either postgres.js (production) or PGlite (dev/tests, in-process Postgres).
 * Queries use $1-style parameters; JSON is passed as strings and cast with ::jsonb.
 */
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env';
import { observedDb } from './activity';

export interface Queryable {
  query<T = any>(text: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

let instance: Db | undefined;
let connecting: Promise<Db> | undefined;

export async function db(): Promise<Db> {
  if (instance) return instance;
  connecting ??= connect(env().DATABASE_URL)
    .then((connected) => instance ??= env().KERB_MONITOR_ACTIVITY_TOKEN ? observedDb(connected) : connected)
    .finally(() => { connecting = undefined; });
  return connecting;
}

export function setDbForTests(d: Db) { instance = d; }

export async function connect(url: string): Promise<Db> {
  if (url.startsWith('pglite:') || url === 'memory') {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = url === 'memory' || url === 'pglite:memory' ? undefined : url.slice('pglite:'.length);
    const diskDir = dir?.startsWith('file://') ? dir.slice('file://'.length) : dir?.includes('://') ? undefined : dir;
    if (diskDir) mkdirSync(diskDir, { recursive: true, mode: 0o700 });
    const pg = dir ? new PGlite(dir) : new PGlite();
    await pg.waitReady;
    return {
      async query(text, params = []) { return (await pg.query(text, params as any[])).rows as any[]; },
      async transaction(fn) {
        return pg.transaction((tx) => fn({ async query(text, params = []) { return (await tx.query(text, params as any[])).rows as any[]; } }));
      },
      async close() { await pg.close(); },
    };
  }
  const postgres = (await import('postgres')).default;
  const sql = postgres(url, {
    max: 10, idle_timeout: 30, prepare: true,
    // Repository JSON parameters are already serialized; postgres 4 otherwise serializes them again.
    types: { jsonText: { to: 114, from: [114, 3802], serialize: (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value), parse: JSON.parse } },
  });
  return {
    async query(text, params = []) { return (await sql.unsafe(text, params as any[])) as any[]; },
    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      return await sql.begin((tx) => fn({ async query(text, params = []) { return (await tx.unsafe(text, params as any[])) as any[]; } })) as T;
    },
    async close() { await sql.end({ timeout: 5 }); },
  };
}

/** Check the owner's applied migration list without granting DDL to a serving process. */
export async function verifySchema(d: Queryable) {
  const dir = fileURLToPath(new URL('../../migrations', import.meta.url));
  const expected = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const rows = await d.query<{ name: string }>('SELECT name FROM public.schema_migrations');
  const actual = rows.map(r => r.name).sort();
  if (!expected.length || expected.length !== actual.length || expected.some((name, i) => name !== actual[i])) {
    throw new Error('Database migration list does not match the release');
  }
}

export async function migrate(d: Db) {
  const dir = fileURLToPath(new URL('../../migrations', import.meta.url));
  await d.transaction(async (tx) => {
    // Lock before table creation so first-time migrations cannot race.
    await tx.query('SELECT pg_advisory_xact_lock(1262838338, 1296648018)');
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const done = new Set((await tx.query<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      const sqlText = readFileSync(join(dir, f), 'utf8');
      for (const stmt of splitSql(sqlText)) await tx.query(stmt);
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
    }
  });
}

function splitSql(s: string): string[] {
  return s.split(/;\s*$/m).map((x) => x.replace(/--.*$/gm, '').trim()).filter(Boolean);
}
