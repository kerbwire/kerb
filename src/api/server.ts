import { createApp } from './app';
import { env } from '../config/env';
import { db, migrate } from '../db/db';
import { runWorker } from '../tracker/tracker';
import { getRegistry } from '../config/registry';
import { runRecorder } from '../history/recorder';
import { buildCommit } from './release-commit';

const e = env();
if (e.NODE_ENV === 'production' && !buildCommit) throw new Error('Production requires a stamped release image');
try {
  await migrate(await db());
} catch {
  console.error('[db] startup migration failed; check database connectivity, permissions and migration state');
  process.exit(1);
}

const ageDays = (Date.now() - Date.parse(getRegistry().generatedAt)) / 86_400_000;
if (!(ageDays < 7)) console.warn(`[registry] generated ${ageDays.toFixed(1)} days ago; run \`bun scripts/verify-chain.ts --check\` before trading`);

const app = createApp();
const server = Bun.serve({
  port: e.PORT,
  idleTimeout: 120,
  maxRequestBodySize: 64 * 1024,
  fetch: app.fetch,
});
console.log(`kerb api on http://localhost:${server.port}  mode=${e.DATA_ONLY ? 'DATA-ONLY' : 'trade'}  routing=${e.ROUTING_ENABLED ? 'ENABLED' : 'disabled'}`);

// Keep reconciliation and premium history in the API process unless separately deployed.
const lifetime = new AbortController();
const work: Promise<void>[] = [];
if (process.env.RUN_RECORDER !== 'false') {
  work.push(runRecorder(lifetime.signal, Math.max(30, Number(process.env.RECORDER_INTERVAL_S ?? 60)) * 1000));
}
if (!e.DATA_ONLY && process.env.RUN_WORKER !== 'false') {
  work.push(runWorker(lifetime.signal));
}
process.once('SIGTERM', async () => {
  lifetime.abort();
  await server.stop();
  await Promise.allSettled(work);
  try {
    await (await db()).close();
  } catch {
    console.error('[db] shutdown failed');
    process.exitCode = 1;
  }
});
