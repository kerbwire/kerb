import { createApp } from './app';
import { env } from '../config/env';
import { db, migrate, verifySchema } from '../db/db';
import { runWorker } from '../tracker/tracker';
import { getRegistry } from '../config/registry';
import { runRecorder } from '../history/recorder';
import { buildCommit } from './release-commit';

const e = env();
if (e.NODE_ENV === 'production' && !buildCommit) throw new Error('Production requires a stamped release image');
try {
  if (e.KERB_SCHEMA_MODE === 'verify') await verifySchema(await db());
  else await migrate(await db());
} catch {
  console.error('[db] startup schema check failed; check database connectivity, permissions and migration state');
  process.exit(1);
}

const ageDays = (Date.now() - Date.parse(getRegistry().generatedAt)) / 86_400_000;
if (!(ageDays < 7)) console.warn(`[registry] generated ${ageDays.toFixed(1)} days ago; run \`bun scripts/verify-chain.ts --check\` before trading`);

const app = createApp();
const local = e.NODE_ENV !== 'production';
const server = Bun.serve({
  hostname: local ? '127.0.0.1' : '0.0.0.0',
  port: e.PORT,
  idleTimeout: 120,
  maxRequestBodySize: 64 * 1024,
  fetch: local ? (request) => {
    const { hostname } = new URL(request.url);
    return hostname === '127.0.0.1' || hostname === 'localhost'
      ? app.fetch(request)
      : new Response('Local host required.', { status: 400 });
  } : app.fetch,
});
console.log(`kerb api on ${server.url}  mode=${e.DATA_ONLY ? 'DATA-ONLY' : 'trade'}  routing=${e.ROUTING_ENABLED ? 'ENABLED' : 'disabled'}`);

// Keep reconciliation and premium history in the API process unless separately deployed.
const lifetime = new AbortController();
const work: Promise<void>[] = [];
if (process.env.RUN_RECORDER !== 'false') {
  work.push(runRecorder(lifetime.signal, (e.RECORDER_INTERVAL_S ?? 60) * 1000));
}
if (!e.DATA_ONLY && process.env.RUN_WORKER !== 'false') {
  work.push(runWorker(lifetime.signal, process.env.SINGLE_PROCESS_TRACKING === 'true'));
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
