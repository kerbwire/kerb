import { db, migrate } from './db/db';
import { runWorker } from './tracker/tracker';

try {
  await migrate(await db());
} catch {
  console.error('[db] worker startup failed; check environment, database connectivity and migration state');
  process.exit(1);
}
console.log('kerb confirmation worker started');
const ac = new AbortController();
process.on('SIGTERM', () => ac.abort());
await runWorker(ac.signal);
