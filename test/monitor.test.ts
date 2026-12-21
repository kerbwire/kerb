import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { Monitor, regularSession } from '../scripts/monitor';

const commit = 'a'.repeat(40);
const regular = new Date('2026-11-23T16:00:00Z');
const weekend = new Date('2026-11-28T16:00:00Z');

function fixture(expectHistory = true) {
  const state = {
    health: true, db: true, pending: false, historyFresh: true,
    reference: 10 as number | null, sink: true, audit: [] as { id: string; action: string }[],
    events: [] as Record<string, string>[], calls: [] as string[],
  };
  const monitor = new Monitor(async (text, params) => {
    state.calls.push(text);
    if (!state.db) throw new Error('private database detail');
    if (text.includes('MAX(id)')) return [{ id: state.audit.at(-1)?.id ?? '0' }];
    if (text.includes('FROM submissions')) return [{ stuck: state.pending }];
    if (text.includes('FROM premium_obs')) return [{ fresh: state.historyFresh }];
    if (text.includes('FROM audit_log')) return state.audit.filter((row) => BigInt(row.id) > BigInt(params![0]));
    throw new Error('unexpected query');
  }, async (path) => {
    if (path === '/v1/health') return { ok: state.health, commit };
    if (path === '/v1/tickers/TSLA/passports') return { ticker: 'TSLA', reference: state.reference === null ? null : { staleSeconds: state.reference } };
    throw new Error('unexpected request');
  }, async (event) => {
    if (!state.sink) return false;
    state.events.push(event);
    return true;
  }, commit, expectHistory);
  return { state, monitor };
}

test('three consecutive failures alert once and recovery resolves once', async () => {
  const { state, monitor } = fixture();
  await monitor.poll(false, regular);
  state.health = false;
  state.db = false;
  await monitor.poll(false, regular);
  await monitor.poll(false, regular);
  expect(state.events).toEqual([]);
  await monitor.poll(false, regular);
  expect(state.events).toEqual([
    { type: 'status', check: 'health', status: 'alert' },
    { type: 'status', check: 'database', status: 'alert' },
  ]);
  await monitor.poll(false, regular);
  expect(state.events).toHaveLength(2);
  state.health = true;
  state.db = true;
  await monitor.poll(false, regular);
  await monitor.poll(false, regular);
  expect(state.events.slice(2)).toEqual([
    { type: 'status', check: 'health', status: 'resolved' },
    { type: 'status', check: 'database', status: 'resolved' },
  ]);
});

test('undelivered status and resolution retry without duplicate accepted alerts', async () => {
  const { state, monitor } = fixture();
  await monitor.poll(false, regular);
  state.pending = true;
  state.sink = false;
  await monitor.poll(false, regular);
  state.sink = true;
  await monitor.poll(false, regular);
  await monitor.poll(false, regular);
  expect(state.events).toEqual([{ type: 'status', check: 'pending', status: 'alert' }]);
  state.pending = false;
  state.sink = false;
  await monitor.poll(false, regular);
  state.sink = true;
  await monitor.poll(false, regular);
  await monitor.poll(false, regular);
  expect(state.events).toEqual([
    { type: 'status', check: 'pending', status: 'alert' },
    { type: 'status', check: 'pending', status: 'resolved' },
  ]);
});

test('stale snapshots and missing references alert and only resolve on observed recovery', async () => {
  const { state, monitor } = fixture();
  state.historyFresh = false;
  state.reference = null;
  await monitor.poll(false, regular);
  expect(state.events).toEqual([
    { type: 'status', check: 'history', status: 'alert' },
    { type: 'status', check: 'reference', status: 'alert' },
  ]);
  state.historyFresh = true;
  state.reference = 901;
  await monitor.poll(false, regular);
  await monitor.poll(false, weekend);
  expect(state.events).toEqual([
    { type: 'status', check: 'history', status: 'alert' },
    { type: 'status', check: 'reference', status: 'alert' },
    { type: 'status', check: 'history', status: 'resolved' },
  ]);
  state.reference = 900;
  await monitor.poll(false, regular);
  expect(state.events.at(-1)).toEqual({ type: 'status', check: 'reference', status: 'resolved' });
});

test('audit starts at the current cursor and retries each undelivered action in order', async () => {
  const { state, monitor } = fixture(false);
  state.audit.push({ id: '9007199254740993', action: 'legal_gate_add' });
  await monitor.poll(false, regular);
  expect(state.events).toEqual([]);
  state.audit.push({ id: '9007199254740994', action: 'pause' }, { id: '9007199254740995', action: 'legal_gate_revoke' });
  state.sink = false;
  await monitor.poll(false, regular);
  expect(state.events).toEqual([]);
  state.sink = true;
  await monitor.poll(false, regular);
  await monitor.poll(false, regular);
  expect(state.events).toEqual([{ type: 'audit', action: 'pause' }, { type: 'audit', action: 'legal_gate_revoke' }]);
  expect(state.calls.some((query) => query.includes('premium_obs'))).toBe(false);
});

test('once checks report actual failures, sink failure, and never infer audit state', async () => {
  const { state, monitor } = fixture();
  expect(await monitor.poll(true, regular)).toBe(true);
  expect(state.events).toEqual([{ type: 'check', status: 'healthy', checks: 'none' }]);
  state.pending = true;
  state.historyFresh = false;
  state.reference = null;
  expect(await monitor.poll(true, regular)).toBe(false);
  expect(state.events.at(-1)).toEqual({ type: 'check', status: 'failed', checks: 'pending,history,reference' });
  state.pending = false;
  state.historyFresh = true;
  state.reference = 0;
  state.sink = false;
  expect(await monitor.poll(true, regular)).toBe(false);
  expect(state.calls.some((query) => query.includes('audit_log'))).toBe(false);
});

test('regular session respects New York time, holidays, and early closes', () => {
  expect(regularSession(regular)).toBe(true);
  expect(regularSession(weekend)).toBe(false);
  expect(regularSession(new Date('2026-11-26T16:00:00Z'))).toBe(false); // Thanksgiving
  expect(regularSession(new Date('2026-11-27T17:59:00Z'))).toBe(true);
  expect(regularSession(new Date('2026-11-27T18:00:00Z'))).toBe(false);
  expect(regularSession(new Date('2026-04-03T15:00:00Z'))).toBe(false); // Good Friday
  expect(regularSession(new Date('2026-07-02T17:00:00Z'))).toBe(false);
  expect(regularSession(new Date('2026-07-03T15:00:00Z'))).toBe(false);
  expect(regularSession(new Date('2021-12-31T16:00:00Z'))).toBe(true);
});

test('test-delivery sends only a distinct test event and rejects redirects', async () => {
  const received: unknown[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request): Promise<Response> {
      if (new URL(request.url).pathname === '/redirect') return Response.redirect(`http://127.0.0.1:${server.port}/sink`, 302);
      received.push(await request.json());
      return new Response(null, { status: 204 });
    },
  });
  const run = async (path: string) => {
    const child = Bun.spawn([process.execPath, '--no-env-file', fileURLToPath(new URL('../scripts/monitor.ts', import.meta.url)), '--test-delivery'], {
      env: { KERB_MONITOR_WEBHOOK: `http://127.0.0.1:${server.port}${path}`, KERB_MONITOR_DB_URL: 'invalid', KERB_MONITOR_ORIGIN: 'invalid' },
      stdout: 'pipe', stderr: 'ignore',
      timeout: 8_000,
    });
    const [exit, out] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    return { exit, out };
  };
  try {
    const success = await run('/sink');
    expect(success.exit).toBe(0);
    expect(success.out).toContain('test delivery accepted');
    expect(received).toEqual([{ type: 'test', status: 'test-delivery' }]);
    const redirected = await run('/redirect');
    expect(redirected.exit).not.toBe(0);
    expect(redirected.out).toContain('test delivery failed');
    expect(received).toHaveLength(1);
  } finally { server.stop(true); }
});

test('an extended chart interval uses its configured history threshold', async () => {
  let age: string | undefined;
  const monitor = new Monitor(async (sql, params) => {
    if (sql.includes('FROM premium_obs')) { age = params?.[0]; return [{ fresh: true }]; }
    return [{ stuck: false }];
  }, async () => ({ ok: true, commit }), async () => true, commit, true, 660);
  expect(await monitor.poll(true, weekend)).toBe(true);
  expect(age).toBe('660');
});
