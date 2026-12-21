import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { z } from 'zod';
import { sessionAt } from '../src/history/session';

type EventName = 'health' | 'database' | 'pending' | 'history' | 'reference';
type Query = (text: string, params?: string[]) => Promise<unknown[]>;
type Send = (event: Record<string, string>) => Promise<boolean>;

const actions: Record<string, true> = { pause: true, unpause: true, legal_gate_add: true, legal_gate_revoke: true };
const sleep = (ms: number) => Bun.sleep(ms);

// shortcut: unscheduled exchange closures are not modeled; use an exchange calendar when available.
export function regularSession(now: Date): boolean {
  if (sessionAt(now) !== 'regular') return false;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(now);
  const value = (name: string) => Number(parts.find((p) => p.type === name)?.value);
  const year = value('year'), month = value('month'), day = value('day'), hour = value('hour');
  const date = new Date(Date.UTC(year, month - 1, day));
  const key = (d: Date) => d.toISOString().slice(0, 10);
  const observed = (y: number, m: number, d: number) => {
    const x = new Date(Date.UTC(y, m - 1, d));
    if (x.getUTCDay() === 6) x.setUTCDate(x.getUTCDate() - 1);
    if (x.getUTCDay() === 0) x.setUTCDate(x.getUTCDate() + 1);
    return x;
  };
  const nth = (m: number, weekday: number, n: number) => {
    const x = new Date(Date.UTC(year, m - 1, 1));
    x.setUTCDate(1 + (weekday - x.getUTCDay() + 7) % 7 + 7 * (n - 1));
    return x;
  };
  const memorial = new Date(Date.UTC(year, 5, 0));
  memorial.setUTCDate(memorial.getUTCDate() - (memorial.getUTCDay() + 6) % 7);
  // Gregorian Easter, used to identify Good Friday.
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const easter = h + l - 7 * m + 114;
  const goodFriday = new Date(Date.UTC(year, Math.floor(easter / 31) - 1, easter % 31 - 1));
  const thanksgiving = nth(11, 4, 4);
  const newYear = (y: number) => {
    const x = new Date(Date.UTC(y, 0, 1));
    return x.getUTCDay() === 6 ? x : observed(y, 1, 1);
  };
  const holidays = [newYear(year), newYear(year + 1), nth(1, 1, 3), nth(2, 1, 3), goodFriday, memorial,
    observed(year, 6, 19), observed(year, 7, 4), nth(9, 1, 1), thanksgiving, observed(year, 12, 25)];
  if (holidays.some((holiday) => key(holiday) === key(date))) return false;
  const afterThanksgiving = new Date(thanksgiving.getTime() + 86_400_000);
  const julyEarly = month === 7 && (day === 3 || (day === 2 && new Date(Date.UTC(year, 6, 4)).getUTCDay() === 6));
  return !(hour >= 13 && (key(date) === key(afterThanksgiving) || julyEarly || (month === 12 && day === 24)));
}

async function jsonGet(url: string, headers?: Record<string, string>): Promise<unknown> {
  const response = await fetch(url, { headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  if (!response.ok || !response.body) throw new Error('request failed');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1_000_000) throw new Error('response too large');
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export class Monitor {
  private failures = { health: 0, database: 0 };
  private delivered = new Map<EventName, boolean>();
  private cursor: string | undefined;
  private quiet: { generation: string; since: number } | undefined;
  constructor(
    private query: Query, private get: (path: string, headers?: Record<string, string>) => Promise<unknown>,
    private send: Send, private commit: string, private expectHistory: boolean, private historyMaxAgeSeconds = 180,
    private activityToken?: string,
  ) {
    if (activityToken !== undefined && (expectHistory || !/^[A-Za-z0-9_-]{32,256}$/.test(activityToken))) {
      throw new Error('Invalid idle monitor configuration');
    }
  }

  async poll(once = false, now = new Date()): Promise<boolean> {
    let health = false, database = false;
    let pending = false, history = false, reference = false;
    let auditRows: { id: string; action: string }[] = [];
    const auth = this.activityToken ? { authorization: 'Bearer ' + this.activityToken } : undefined;
    let generation: string | undefined;
    let active = true;
    try {
      const nonce = randomUUID();
      const raw = await this.get('/v1/health', auth && { ...auth, 'x-kerb-probe': nonce });
      const result = z.object({ ok: z.literal(true), commit: z.string() }).parse(raw);
      if (auth) {
        const { monitor } = z.object({
          mode: z.literal('trade'), monitor: z.object({ generation: z.string().uuid(), busy: z.boolean(), nonce: z.literal(nonce) }),
        }).parse(raw);
        if (!monitor.busy) generation = monitor.generation;
      }
      health = result.commit === this.commit;
    } catch { /* missing or replayed activity hint also forces a direct DB check */ }
    const time = now.getTime();
    const idle = !once && health && this.quiet && this.quiet.generation === generation &&
      time >= this.quiet.since && time - this.quiet.since < 16 * 60_000;
    if (!idle) this.quiet = undefined;
    if (!idle) try {
      if (!once && this.cursor === undefined) {
        const rows = await this.query('SELECT COALESCE(MAX(id), 0)::text AS id FROM audit_log');
        this.cursor = z.object({ id: z.string().regex(/^\d+$/) }).parse(rows[0]).id;
      }
      if (auth) {
        const rows = await this.query('SELECT active, stuck FROM public.kerb_monitor_queue');
        const [queue] = z.array(z.object({ active: z.boolean(), stuck: z.boolean() })).length(1).parse(rows);
        active = queue.active;
        pending = queue.stuck;
      } else {
        const rows = await this.query(`SELECT EXISTS (SELECT 1 FROM submissions WHERE status = 'pending' AND created_at < now() - interval '10 minutes') AS stuck`);
        pending = z.object({ stuck: z.boolean() }).parse(rows[0]).stuck;
      }
      if (this.expectHistory) {
        const snapshots = await this.query(`SELECT COALESCE(MAX(ts) BETWEEN now() - $1::int * interval '1 second' AND now(), false) AS fresh FROM premium_obs WHERE ticker = 'TSLA'`, [String(this.historyMaxAgeSeconds)]);
        history = !z.object({ fresh: z.boolean() }).parse(snapshots[0]).fresh;
      }
      if (!once && this.cursor !== undefined) {
        const rows = await this.query(`SELECT id::text AS id, action FROM audit_log WHERE id > $1::bigint AND action IN ('pause', 'unpause', 'legal_gate_add', 'legal_gate_revoke') ORDER BY id LIMIT 100`, [this.cursor]);
        auditRows = z.array(z.object({ id: z.string().regex(/^\d+$/), action: z.string() })).parse(rows);
      }
      database = true;
    } catch { /* reported as database failure */ }
    const inSession = regularSession(now);
    if (inSession) {
      try {
        const data = z.object({ ticker: z.literal('TSLA'), reference: z.object({ staleSeconds: z.number().finite().nonnegative() }) }).parse(await this.get(auth ? '/v1/tickers/TSLA/reference' : '/v1/tickers/TSLA/passports', auth));
        reference = data.reference.staleSeconds > 900;
      } catch { reference = true; }
    }
    const bad: Record<EventName, boolean> = { health: !health, database: !idle && !database, pending, history, reference };
    if (once) {
      const failed = Object.values(bad).some(Boolean);
      const sent = await this.send({ type: 'check', status: failed ? 'failed' : 'healthy', checks: (Object.keys(bad) as EventName[]).filter((name) => bad[name]).join(',') || 'none' });
      console.log(`monitor check ${failed ? 'failed' : 'healthy'}; delivery ${sent ? 'accepted' : 'failed'}${failed ? `; checks ${(Object.keys(bad) as EventName[]).filter((name) => bad[name]).join(',')}` : ''}`);
      return !failed && sent;
    }
    this.failures.health = health ? 0 : this.failures.health + 1;
    if (!idle) this.failures.database = database ? 0 : this.failures.database + 1;
    let deliveryOk = true;
    for (const name of ['health', 'database', 'pending', 'history', 'reference'] as const) {
      if (name === 'reference' && !inSession) continue;
      if (idle && name === 'database') continue;
      if (!database && (name === 'pending' || name === 'history')) continue;
      const desired = name === 'health' || name === 'database' ? this.failures[name] >= 3 : bad[name];
      // A single good check resolves a delivered alert; fewer than three failures never do.
      if ((name === 'health' || name === 'database') && bad[name] && !desired) continue;
      if (desired === (this.delivered.get(name) ?? false)) continue;
      const sent = await this.send({ type: 'status', check: name, status: desired ? 'alert' : 'resolved' });
      if (sent) this.delivered.set(name, desired);
      else deliveryOk = false;
    }
    if (database) {
      for (const row of auditRows) {
        if (!actions[row.action]) { deliveryOk = false; break; }
        if (!await this.send({ type: 'audit', action: row.action })) { deliveryOk = false; break; }
        this.cursor = row.id;
      }
    }
    // Only a successful direct probe can start an idle interval. Idle polls never extend it
    // or resolve a DB alert. A busy API, a restart, any DB activity or a clock rollback wakes it.
    if (database && health && generation && !active && !pending && deliveryOk && auditRows.length < 100) {
      this.quiet = { generation, since: time };
    }
    if (!deliveryOk) {
      this.quiet = undefined;
      console.error('monitor delivery or audit check failed');
    }
    return !Object.values(bad).some(Boolean) && deliveryOk;
  }
}

function webUrl(value: string | undefined, root: boolean): string {
  if (!value) throw new Error('missing URL');
  const url = new URL(value);
  if (url.username || url.password || url.hash || (root && (url.pathname !== '/' || url.search)) ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('invalid URL');
  return root ? url.origin : url.toString();
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !['--once', '--test-delivery'].includes(args[0]))) throw new Error('invalid arguments');
  const webhook = webUrl(process.env.KERB_MONITOR_WEBHOOK, false);
  const send: Send = async (event) => {
    try {
      const response = await fetch(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event), redirect: 'error', signal: AbortSignal.timeout(10_000) });
      await response.body?.cancel();
      return response.ok;
    } catch { return false; }
  };
  if (args[0] === '--test-delivery') {
    const sent = await send({ type: 'test', status: 'test-delivery' });
    console.log(`monitor test delivery ${sent ? 'accepted' : 'failed'}`);
    if (!sent) process.exitCode = 1;
    return;
  }
  const origin = webUrl(process.env.KERB_MONITOR_ORIGIN, true);
  const commit = process.env.KERB_MONITOR_COMMIT;
  if (!commit || !/^[0-9a-f]{40}$/.test(commit)) throw new Error('invalid commit');
  const dbUrl = process.env.KERB_MONITOR_DB_URL;
  if (!dbUrl || !['postgres:', 'postgresql:'].includes(new URL(dbUrl).protocol)) throw new Error('invalid database URL');
  const history = process.env.KERB_MONITOR_EXPECT_HISTORY;
  if (history !== undefined && history !== 'true' && history !== 'false') throw new Error('invalid history setting');
  let sql: postgres.Sql | undefined;
  const query: Query = async (text, params = []) => {
    sql ??= postgres(dbUrl, { max: 1, connect_timeout: 5, idle_timeout: 20, onnotice: false, connection: { statement_timeout: 5000, default_transaction_read_only: true } });
    const current = sql;
    const { promise, reject } = Promise.withResolvers<never>();
    const timer = setTimeout(() => reject(new Error('database timeout')), 10_000);
    try {
      return await Promise.race([
        current.unsafe(text, params),
        promise,
      ]);
    } catch (error) {
      sql = undefined;
      await current.end({ timeout: 1 }).catch(() => {});
      throw error;
    } finally { clearTimeout(timer); }
  };
  const interval = Number(process.env.RECORDER_INTERVAL_S ?? 120);
  if (!Number.isSafeInteger(interval) || interval < 30 || interval > 86400) throw new Error('invalid recorder interval');
  const monitor = new Monitor(query, (path, headers) => jsonGet(origin + path, headers),
    send, commit, history !== 'false', Math.max(180, interval + 60), process.env.KERB_MONITOR_ACTIVITY_TOKEN);
  try {
    if (args[0] === '--once') {
      if (!await monitor.poll(true)) process.exitCode = 1;
    } else {
      while (true) {
        const start = Date.now();
        await monitor.poll();
        await sleep(Math.max(1000, 60_000 - (Date.now() - start)));
      }
    }
  } finally { if (sql) await sql.end({ timeout: 1 }); }
}

if (import.meta.main) main().catch(() => { console.error('monitor configuration or runtime failure'); process.exitCode = 1; });
