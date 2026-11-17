import { createApp } from './app';
import { env } from '../config/env';
import { db, migrate } from '../db/db';
import { runWorker } from '../tracker/tracker';
import { getRegistry } from '../config/registry';
import { runRecorder } from '../history/recorder';

const e = env();
const d = await db();
await migrate(d);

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

// Single-process MVP: the confirmation worker runs alongside the API. Set RUN_WORKER=false to split it out.
// Premium history: record the board every minute (both modes). RUN_RECORDER=false to run it elsewhere.
if (process.env.RUN_RECORDER !== 'false') {
  const rc = new AbortController();
  runRecorder(rc.signal, Math.max(30, Number(process.env.RECORDER_INTERVAL_S ?? 60)) * 1000);
  process.on('SIGTERM', () => rc.abort());
}

if (!e.DATA_ONLY && process.env.RUN_WORKER !== 'false') {
  const ac = new AbortController();
  runWorker(ac.signal);
  process.on('SIGTERM', () => { ac.abort(); server.stop(); });
}
