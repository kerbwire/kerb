/**
 * Minimal SQL interface over either postgres.js (production) or PGlite (dev/tests, in-process Postgres).
 * Queries use $1-style parameters; JSON is passed as strings and cast with ::jsonb.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '../config/env';

export interface Db {
  query<T = any>(text: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

let instance: Db | undefined;

export async function db(): Promise<Db> {
  if (!instance) instance = await connect(env().DATABASE_URL);
  return instance;
}

export function setDbForTests(d: Db) { instance = d; }

export async function connect(url: string): Promise<Db> {
  if (url.startsWith('pglite:') || url === 'memory') {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = url === 'memory' || url === 'pglite:memory' ? undefined : url.slice('pglite:'.length);
    const pg = dir ? new PGlite(dir) : new PGlite();
    await pg.waitReady;
    return {
      async query(text, params = []) { return (await pg.query(text, params as any[])).rows as any[]; },
      async close() { await pg.close(); },
    };
  }
  const postgres = (await import('postgres')).default;
  const sql = postgres(url, { max: 10, idle_timeout: 30, prepare: true });
  return {
    async query(text, params = []) { return (await sql.unsafe(text, params as any[])) as any[]; },
    async close() { await sql.end({ timeout: 5 }); },
  };
}

export async function migrate(d: Db) {
  const dir = new URL('../../migrations', import.meta.url).pathname;
  await d.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const done = new Set((await d.query<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    const sqlText = readFileSync(join(dir, f), 'utf8');
    for (const stmt of splitSql(sqlText)) await d.query(stmt);
    await d.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
  }
}

function splitSql(s: string): string[] {
  return s.split(/;\s*$/m).map((x) => x.replace(/--.*$/gm, '').trim()).filter(Boolean);
}
