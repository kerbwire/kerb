import { expect, test } from 'bun:test';
import { connect, migrate } from '../src/db/db';

test('concurrent first database callers share one initialized store', async () => {
  const child = Bun.spawn([process.execPath, '--eval', `
    import { setEnvForTests } from './src/config/env';
    import { db } from './src/db/db';
    setEnvForTests({ DATABASE_URL: 'memory', DATA_ONLY: 'true' });
    const connections = await Promise.all([db(), db()]);
    await Promise.all([...new Set(connections)].map((connection) => connection.close()));
    if (connections[0] !== connections[1]) throw new Error('concurrent callers received different stores');
  `], { stdout: 'ignore', stderr: 'pipe' });
  const error = await new Response(child.stderr).text();
  expect(await child.exited, error).toBe(0);
});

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
