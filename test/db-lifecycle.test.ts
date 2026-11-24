import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, db, migrate } from '../src/db/db';

test('concurrent first database callers share one initialized store', async () => {
  // Deliberately re-import this module to exercise a cold singleton without disturbing the suite store.
  const modulePath = '../src/db/db.ts?lifecycle';
  const { db: coldDb }: { db: typeof db } = await import(modulePath);
  expect(coldDb).not.toBe(db);
  const [first, second] = await Promise.all([coldDb(), coldDb()]);
  try {
    expect(first).toBe(second);
  } finally {
    await first.close();
    if (first !== second) await second.close();
  }
}, 20_000);

test('a fresh nested PGlite store starts and retains committed rows on reopen', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'kerb local db '));
  const url = `pglite:${join(scratch, '.data', 'kerb')}`;
  try {
    const first = await connect(url);
    try {
      await migrate(first);
      await first.query('CREATE TABLE startup_probe (value TEXT NOT NULL)');
      await first.query('INSERT INTO startup_probe (value) VALUES ($1)', ['committed']);
    } finally {
      await first.close();
    }
    const reopened = await connect(url);
    try {
      await migrate(reopened);
      expect(await reopened.query('SELECT value FROM startup_probe')).toEqual([{ value: 'committed' }]);
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 20_000);

test('migrations recover interrupted evidence changes and roll back failed markers', async () => {
  const d = await connect('memory');
  try {
    await Promise.all([migrate(d), migrate(d)]);
    await d.query(`DELETE FROM schema_migrations WHERE name = '004_submission_evidence.sql'`);
    await migrate(d);
    expect(await d.query(`SELECT 1 FROM schema_migrations WHERE name = '004_submission_evidence.sql'`)).toHaveLength(1);
    expect(await d.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'submissions' AND column_name = 'settlement_evidence'`)).toHaveLength(1);

    await d.query(`ALTER TABLE submissions DROP COLUMN settlement_evidence`);
    await d.query(`DELETE FROM schema_migrations WHERE name = '004_submission_evidence.sql'`);
    await d.query(`ALTER TABLE schema_migrations ADD CONSTRAINT reject_evidence_marker CHECK (name <> '004_submission_evidence.sql')`);
    await expect(migrate(d)).rejects.toThrow('reject_evidence_marker');
    expect(await d.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'submissions' AND column_name = 'settlement_evidence'`)).toHaveLength(0);
    expect(await d.query(`SELECT 1 FROM schema_migrations WHERE name = '004_submission_evidence.sql'`)).toHaveLength(0);
    await d.query(`ALTER TABLE schema_migrations DROP CONSTRAINT reject_evidence_marker`);
    await migrate(d);
    expect(await d.query(`SELECT 1 FROM schema_migrations WHERE name = '004_submission_evidence.sql'`)).toHaveLength(1);
    expect(await d.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'submissions' AND column_name = 'settlement_evidence'`)).toHaveLength(1);
  } finally {
    await d.close();
  }
});

test('a failed initial migration batch rolls back schema and markers', async () => {
  const d = await connect('memory');
  try {
    await d.query(`CREATE TABLE quotes (wrong_column INT)`);
    await expect(migrate(d)).rejects.toThrow();
    expect(await d.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'schema_migrations'`)).toHaveLength(0);
    expect(await d.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'attestations'`)).toHaveLength(0);
    await d.query(`DROP TABLE quotes`);
    await migrate(d);
    expect(await d.query(`SELECT 1 FROM schema_migrations WHERE name = '004_submission_evidence.sql'`)).toHaveLength(1);
  } finally {
    await d.close();
  }
});
