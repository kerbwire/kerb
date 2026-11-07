import { db, migrate } from './db/db';
import { runWorker } from './tracker/tracker';

await migrate(await db());
console.log('kerb confirmation worker started');
const ac = new AbortController();
process.on('SIGTERM', () => ac.abort());
await runWorker(ac.signal);
