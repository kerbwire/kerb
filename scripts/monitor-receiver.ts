/** Loopback delivery drill only. Never use this test sink for live incidents. */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const checks = ['health', 'database', 'pending', 'history', 'reference'] as const;
const allowed = z.discriminatedUnion('type', [
  z.object({ type: z.literal('test'), status: z.literal('test-delivery') }).strict(),
  z.object({ type: z.literal('audit'), action: z.enum(['pause', 'unpause', 'legal_gate_add', 'legal_gate_revoke']) }).strict(),
  z.object({ type: z.literal('status'), check: z.enum(checks), status: z.enum(['alert', 'resolved']) }).strict(),
  z.object({
    type: z.literal('check'), status: z.enum(['healthy', 'failed']),
    checks: z.string().refine(s => s === 'none' || s.split(',').every(part => checks.some(c => c === part))),
  }).strict(),
]);

export function testReceiver() {
  const path = '/drill/' + randomUUID();
  const events: z.infer<typeof allowed>[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, maxRequestBodySize: 512, idleTimeout: 5,
    async fetch(req, context) {
      if (req.method !== 'POST' || req.headers.get('host') !== '127.0.0.1:' + context.port ||
          req.headers.has('origin') || req.headers.get('content-type') !== 'application/json' ||
          new URL(req.url).pathname !== path || events.length >= 100) return new Response(null, { status: 404 });
      const data = allowed.safeParse(await req.json().catch(() => null));
      if (!data.success) return new Response(null, { status: 400 });
      events.push(data.data);
      return new Response(null, { status: 204 });
    },
  });
  return { events, url: 'http://127.0.0.1:' + server.port + path, close: () => server.stop(true) };
}

if (import.meta.main) {
  const sink = testReceiver();
  try {
    const child = Bun.spawn([process.execPath, '--no-env-file', 'scripts/monitor.ts', '--test-delivery'], {
      env: { KERB_MONITOR_WEBHOOK: sink.url }, stdout: 'ignore', stderr: 'ignore', timeout: 15_000,
    });
    if (await child.exited !== 0 || sink.events.length !== 1 || sink.events[0].type !== 'test') {
      throw new Error('Private test delivery failed');
    }
    console.log('PASS loopback receiver accepted one test from the monitor. No external alert was sent.');
  } finally { await sink.close(); }
}
