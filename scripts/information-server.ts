/** Dedicated Railway entry point for the comparison website. Never runs trading migrations or a trading worker. */
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Reader, type CountryResponse } from 'mmdb-lib';
import { informationEdge } from '../src/api/information-edge';
import { buildCommit } from '../src/api/release-commit';

if (process.env.DATA_ONLY !== 'true' || process.env.ROUTING_ENABLED !== 'false' || !buildCommit) {
  throw new Error('This entry point requires a stamped, data-only release with routing disabled.');
}
const token = randomBytes(32).toString('hex');
process.env.EDGE_ORIGIN_TOKEN = token;
process.env.GEO_HEADER = 'cf-ipcountry';
const { env } = await import('../src/config/env');
const config = env();
if (!config.DATA_ONLY || config.ROUTING_ENABLED || config.TESTER_MODE || !config.TRUST_GEO_HEADER) {
  throw new Error('Invalid information service configuration.');
}
const bytes = readFileSync(new URL('../country.mmdb', import.meta.url));
if (createHash('sha256').update(bytes).digest('hex') !== '34bf09a23f3b4b43be28e723a9dfd5bef9ea38cc80e2b9194520427aa7b2d054') {
  throw new Error('Country database checksum mismatch.');
}
const reader = new Reader<CountryResponse>(bytes);
const { createApp } = await import('../src/api/app');
const { db } = await import('../src/db/db');
const { runRecorder } = await import('../src/history/recorder');
const database = await db();
await database.query('SELECT ts, symbol, ticker, session, shares_per_token FROM premium_obs LIMIT 0');
const app = createApp();
const server = Bun.serve({
  hostname: config.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1',
  port: config.PORT, idleTimeout: 120, maxRequestBodySize: 65536,
  fetch: informationEdge(req => app.fetch(req), token, ip => reader.get(ip)?.country?.iso_code),
});
console.log('Kerb information service ready');
const lifetime = new AbortController();
const recorder = process.env.RUN_RECORDER === 'false' ? undefined :
  runRecorder(lifetime.signal, Math.max(30, Number(process.env.RECORDER_INTERVAL_S ?? 120)) * 1000);
process.once('SIGTERM', async () => {
  lifetime.abort();
  await server.stop();
  await recorder;
  await database.close();
});
