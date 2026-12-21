import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { Monitor } from '../scripts/monitor';
import { activityHint, observedDb } from '../src/db/activity';
import { loadEnv, setEnvForTests } from '../src/config/env';
import { createApp } from '../src/api/app';
import type { Db } from '../src/db/db';

const commit = '1'.repeat(40);
const token = randomUUID();
const profile = { KERB_MONITOR_ACTIVITY_TOKEN: token, SINGLE_PROCESS_TRACKING: 'true', RUN_WORKER: 'true', RUN_RECORDER: 'false' };
const base = new Date('2026-11-28T16:00:00Z').getTime(); // Weekend
const at = (minute: number) => new Date(base + minute * 60_000);
const headers = () => new Headers({ authorization: 'Bearer ' + token, 'x-kerb-probe': randomUUID() });

function fixture() {
  const state = {
    generation: randomUUID(), active: false, stuck: false, busy: false, fail: false, replay: false, missing: false,
    valid: true, send: true, dbReads: 0, healthReads: 0, references: 0, events: [] as Record<string, string>[],
    audit: [] as { id: string; action: string }[],
  };
  const monitor = new Monitor(async (sql, params) => {
    if (state.fail) throw new Error('db unavailable');
    if (sql.includes('MAX(id)')) return [{ id: '0' }];
    if (sql.includes('kerb_monitor_queue')) {
      state.dbReads++;
      return [{ active: state.active, stuck: state.stuck }];
    }
    if (sql.includes('audit_log')) return state.audit.filter(row => BigInt(row.id) > BigInt(params![0])).slice(0, 100);
    throw new Error('unexpected query');
  }, async (path, h) => {
    if (h?.authorization !== 'Bearer ' + token) throw new Error('missing authorization');
    if (path === '/v1/tickers/TSLA/reference') {
      state.references++;
      return { ticker: 'TSLA', reference: { staleSeconds: 30 } };
    }
    if (path !== '/v1/health') throw new Error('unexpected path');
    state.healthReads++;
    return {
      ok: true, mode: 'trade', commit: state.valid ? commit : '0'.repeat(40),
      monitor: state.missing ? undefined : {
        generation: state.generation, busy: state.busy, nonce: state.replay ? randomUUID() : h['x-kerb-probe'],
      },
    };
  }, async event => {
    if (!state.send) return false;
    state.events.push(event);
    return true;
  }, commit, false, 180, token);
  return { state, poll: (m: number, once = false) => monitor.poll(once, at(m)) };
}

test('one writer only, separate credentials, and an explicitly disabled recorder', () => {
  const settings = { ...profile, KERB_FEE_BPS: '0' };
  expect(loadEnv(settings).KERB_MONITOR_ACTIVITY_TOKEN).toBe(token);
  for (const override of [{ DATA_ONLY: 'true' }, { TESTER_MODE: 'true' }, { RUN_WORKER: undefined },
    { RUN_RECORDER: 'true' }, { SINGLE_PROCESS_TRACKING: 'false' }, { ADMIN_TOKEN: token },
    { EDGE_ORIGIN_TOKEN: token }, { KERB_MONITOR_ACTIVITY_TOKEN: 'short' }]) {
    expect(() => loadEnv({ ...settings, ...override })).toThrow();
  }
  const args = [async () => [], async () => ({}), async () => true, commit] as const;
  expect(() => new Monitor(...args, true, 180, token)).toThrow();
  expect(() => new Monitor(...args, false, 180, 'bad')).toThrow();
});

test('health never publishes the activity marker or token to ordinary callers', async () => {
  setEnvForTests({ ...profile, EDGE_ORIGIN_TOKEN: randomUUID() });
  try {
    const app = createApp();
    for (const h of [{}, { authorization: 'Bearer ' + randomUUID(), 'x-kerb-probe': randomUUID() },
      { authorization: 'Bearer ' + token }]) {
      const res = await app.request('/v1/health', { headers: new Headers(h as Record<string, string>) });
      expect(res.status).toBe(200);
      expect(await res.json()).not.toHaveProperty('monitor');
    }
    const h = headers();
    const good = await app.request('/v1/health', { headers: h });
    expect(good.headers.get('cache-control')).toBe('private, no-store');
    const body = await good.json() as { monitor: unknown };
    expect(body.monitor).toEqual(activityHint(h, token));
    expect(JSON.stringify(body)).not.toContain(token);
    expect((await app.request('/v1/tickers/TSLA/reference', { headers: h })).status).toBe(401);
    expect((await app.request('/v1/config', { headers: h })).status).toBe(401);
    expect((await app.request('/admin/gates', { headers: h })).status).toBe(401);
  } finally { setEnvForTests({}); }
});

test('activity changes on transaction end, overlapping operations and database errors', async () => {
  const pending = Promise.withResolvers<never[]>();
  const d: Db = { query: async () => pending.promise, transaction: async fn => fn(d), close: async () => {} };
  const current = () => activityHint(headers(), token)!;
  const db = observedDb(d);
  const before = current().generation;
  const query = db.query('SELECT 1');
  expect(current().busy).toBe(true);
  expect(await db.transaction(async () => 2)).toBe(2);
  expect(current().busy).toBe(true);
  const interim = current().generation;
  expect(interim).not.toBe(before);
  pending.resolve([]);
  await query;
  expect(current().busy).toBe(false);
  const after = current().generation;
  expect(after).not.toBe(interim);
  await expect(db.transaction(async () => { throw new Error('failure'); })).rejects.toThrow();
  expect(current().generation).not.toBe(after);
  expect(current().busy).toBe(false);
  await db.close();
});

test('healthy idle interval never extends itself, once and clock rollback always query', async () => {
  const { state, poll } = fixture();
  for (let i = 0; i < 16; i++) expect(await poll(i)).toBe(true);
  expect(state.dbReads).toBe(1);
  expect(state.healthReads).toBe(16);
  await poll(16);
  expect(state.dbReads).toBe(2);
  await poll(15);
  expect(state.dbReads).toBe(3);
  await poll(16, true);
  expect(state.dbReads).toBe(4);
  expect(state.events).toEqual([{ type: 'check', status: 'healthy', checks: 'none' }]);
});

test('a 31-day quiet service with fifteen-minute worker sweeps stays under the idle budget', async () => {
  const { state, poll } = fixture();
  // Sample one day and project the more conservative six minutes of compute per sweep.
  for (let m = 0; m < 1440; m++) {
    if (m % 15 === 0) state.generation = randomUUID();
    expect(await poll(m)).toBe(true);
  }
  expect(state.healthReads).toBe(1440);
  expect(state.dbReads).toBe(96);
  expect(state.dbReads * 31 * (6 / 60) * 0.25).toBeLessThan(75);
  expect(state.events).toEqual([]);
});

test('market checks continue on every poll using only a single reference endpoint', async () => {
  const { state, poll } = fixture();
  const start = (Date.parse('2026-11-23T16:00:00Z') - base) / 60_000;
  for (let i = 0; i < 12; i++) expect(await poll(start + i)).toBe(true);
  expect(state.references).toBe(12);
  expect(state.dbReads).toBe(1);
});

test('new activity wakes SQL, pending work cannot go idle, old orders alert and resolve', async () => {
  const { state, poll } = fixture();
  await poll(0);
  state.active = true;
  state.generation = randomUUID();
  for (let m = 1; m <= 10; m++) await poll(m);
  state.stuck = true;
  expect(await poll(11)).toBe(false);
  expect(await poll(12)).toBe(false);
  state.active = state.stuck = false;
  await poll(13);
  await poll(14);
  expect(state.dbReads).toBe(14);
  expect(state.events).toEqual([{ type: 'status', check: 'pending', status: 'alert' },
    { type: 'status', check: 'pending', status: 'resolved' }]);
});

test('a different boot, in-flight commit, bad revision, stale echo or stripped hint cannot suppress SQL', async () => {
  const { state, poll } = fixture();
  await poll(0);
  state.generation = randomUUID();
  await poll(1);
  state.busy = true;
  await poll(2);
  await poll(3);
  state.busy = false;
  await poll(4);
  state.replay = true;
  expect(await poll(5)).toBe(false);
  state.replay = false;
  state.missing = true;
  expect(await poll(6)).toBe(false);
  state.missing = false;
  state.valid = false;
  expect(await poll(7)).toBe(false);
  state.valid = true;
  await poll(8);
  await poll(9);
  expect(state.dbReads).toBe(9);
  expect(state.events).toEqual([{ type: 'status', check: 'health', status: 'alert' },
    { type: 'status', check: 'health', status: 'resolved' }]);
});

test('failed database probes and failed deliveries keep retrying until actual recovery', async () => {
  const { state, poll } = fixture();
  await poll(0);
  state.fail = true;
  for (let m = 16; m <= 18; m++) expect(await poll(m)).toBe(false);
  state.send = state.fail = false;
  await poll(19);
  state.send = true;
  await poll(20);
  state.audit.push({ id: '1', action: 'pause' });
  state.generation = randomUUID();
  state.send = false;
  expect(await poll(21)).toBe(false);
  state.send = true;
  await poll(22);
  await poll(23);
  expect(state.events).toEqual([{ type: 'status', check: 'database', status: 'alert' },
    { type: 'status', check: 'database', status: 'resolved' }, { type: 'audit', action: 'pause' }]);
  expect(state.dbReads).toBe(5);
});

test('a full audit page is drained immediately on the next poll', async () => {
  const { state, poll } = fixture();
  for (let i = 1; i <= 101; i++) state.audit.push({ id: String(i), action: 'unpause' });
  await poll(0);
  expect(state.events).toHaveLength(100);
  await poll(1);
  await poll(2);
  expect(state.events).toHaveLength(101);
  expect(state.dbReads).toBe(2);
});
