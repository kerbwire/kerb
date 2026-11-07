/**
 * Operator CLI for the running API (uses ADMIN_TOKEN and KERB_API_URL, default http://localhost:8787).
 *
 *   bun scripts/admin.ts pause "reason"            # kill switch: refuse all builds now
 *   bun scripts/admin.ts unpause
 *   bun scripts/admin.ts gate:list
 *   bun scripts/admin.ts gate:add --regions DE,FR --opinion ./signed-opinion.pdf --signed-by counsel-of-record
 *   bun scripts/admin.ts gate:revoke <id>
 *
 * The opinion file never leaves this machine: only its sha256 is recorded.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const base = process.env.KERB_API_URL ?? 'http://localhost:8787';
const token = process.env.ADMIN_TOKEN;
if (!token) { console.error('ADMIN_TOKEN is not set'); process.exit(1); }

async function call(method: string, path: string, body?: unknown) {
  const r = await fetch(`${base}/admin${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  console.log(JSON.stringify(j, null, 2));
  if (!r.ok) process.exit(1);
}

const [cmd, ...rest] = process.argv.slice(2);
const flag = (n: string) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };

switch (cmd) {
  case 'pause': await call('POST', '/pause', { paused: true, reason: rest.join(' ') || undefined }); break;
  case 'unpause': await call('POST', '/pause', { paused: false }); break;
  case 'gate:list': await call('GET', '/legal-gate'); break;
  case 'gate:add': {
    const regions = flag('regions')?.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    const file = flag('opinion');
    const signedBy = flag('signed-by');
    if (!regions?.length || !file || !signedBy) { console.error('need --regions, --opinion and --signed-by'); process.exit(1); }
    const opinionHash = createHash('sha256').update(readFileSync(file)).digest('hex');
    await call('POST', '/legal-gate', { allowedRegions: regions, opinionHash, signedBy });
    break;
  }
  case 'gate:revoke': await call('DELETE', `/legal-gate/${rest[0]}`); break;
  default:
    console.log('commands: pause [reason] | unpause | gate:list | gate:add --regions XX,YY --opinion FILE --signed-by LABEL | gate:revoke ID');
}
