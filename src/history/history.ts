/**
 * Premium/discount history: board snapshots stored per minute, then bucketed for charts and summarized per
 * US equity session (regular / off_hours / weekend) to show how far issuer tokens drift when the stock market,
 * and issuer minting, is closed.
 *
 * Bucketing uses date_bin(interval, ts, epoch), available in Postgres 14+ and in PGlite. Buckets are aligned to
 * the Unix epoch, so '1d' buckets are UTC days.
 */
import { seriesKey } from './issuer-observations';
import { db } from '../db/db';
import { enabledTickers } from '../config/registry';
import type { Board } from '../quote/board';
import { sessionAt, type Session } from './session';

export type HistoryInterval = '1m' | '5m' | '1h' | '1d';

export interface PremiumHistoryListing {
  symbol: string;
  issuer: string;
  buyPerShare: string | null;
  sellPerShare: string | null;
  buyVsRefBps: number | null;
  sellVsRefBps: number | null;
  maxAbsBuyVsRefBps: number | null;
}

export interface PremiumHistoryPoint {
  /** Bucket start, ISO 8601 UTC. */
  t: string;
  /** Most frequent session among the bucket's observations. */
  session: string;
  reference: string | null;
  listings: PremiumHistoryListing[];
}

export interface PremiumHistory {
  ticker: string;
  /** The interval actually used (may be coarser than requested to stay within MAX_POINTS). */
  interval: HistoryInterval;
  from: string;
  to: string;
  points: PremiumHistoryPoint[];
}

export interface BpsSummary { avg: number | null; min: number | null; max: number | null }

export interface DeviationObs {
  ts: string;
  /** Signed bps vs reference of the side with the larger absolute deviation. */
  bps: number;
  side: 'buy' | 'sell';
  session: Session;
}

export interface SessionStats {
  samples: number;
  buyVsRefBps: BpsSummary;
  sellVsRefBps: BpsSummary;
  /** Average buy-vs-sell spread, bps, over observations with both sides. */
  avgSpreadBps: number | null;
  largestDeviation: DeviationObs | null;
}

export interface SymbolStats {
  symbol: string;
  issuer: string;
  overall: SessionStats;
  sessions: Partial<Record<Session, SessionStats>>;
}

export interface PremiumStats {
  ticker: string;
  days: number;
  from: string;
  to: string;
  symbols: SymbolStats[];
}

export const MAX_POINTS = 2000;
// One full calendar year of prices plus leap days and partial UTC days.
export const INFORMATION_HISTORY_DAYS = 370;
const DEFAULT_RANGE_MS = 7 * 86_400_000;
const INTERVALS: HistoryInterval[] = ['1m', '5m', '1h', '1d'];
const INTERVAL_MS: Record<HistoryInterval, number> = { '1m': 60_000, '5m': 300_000, '1h': 3_600_000, '1d': 86_400_000 };
const INTERVAL_SQL: Record<HistoryInterval, string> = { '1m': '1 minute', '5m': '5 minutes', '1h': '1 hour', '1d': '1 day' };
/** Price columns keep 8 decimal places after averaging. */
const PRICE_DP = 8;

export class HistoryError extends Error {
  constructor(public code: 'UNKNOWN_TICKER' | 'BAD_RANGE' | 'BAD_INTERVAL' | 'BAD_ARGUMENT', message: string) {
    super(message);
    this.name = 'HistoryError';
  }
}

function resolveTicker(ticker: string): string {
  const t = String(ticker ?? '').trim().toUpperCase();
  const known = enabledTickers().map((e) => e.ticker);
  if (!t || !known.includes(t)) {
    throw new HistoryError('UNKNOWN_TICKER', `Unknown or disabled ticker "${ticker}". Enabled tickers: ${known.join(', ')}.`);
  }
  return t;
}

function parseTime(s: string, name: string): Date {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new HistoryError('BAD_RANGE', `"${name}" is not a valid timestamp: ${s}`);
  return d;
}

const iso = (v: unknown) => new Date(v as string | Date).toISOString();
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
/** Round to 0.1 bps; null-safe. */
const bps = (v: unknown): number | null => {
  const n = num(v);
  return n === null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10;
};
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

// ---------------------------------------------------------------------------------------------------------------
// recording

/**
 * Store one observation per comparable listing of the board. Rows with an error and listings with neither a buy
 * nor a sell price are skipped. The timestamp is board.asOf truncated to the minute, and re-recording the same
 * minute is a no-op. Returns the number of rows inserted.
 */
export async function recordBoardSnapshot(board: Board): Promise<number> {
  const asOf = new Date(board.asOf);
  if (Number.isNaN(asOf.getTime())) throw new HistoryError('BAD_ARGUMENT', `Board asOf is not a valid timestamp: ${board.asOf}`);
  const ts = new Date(Math.floor(asOf.getTime() / 60_000) * 60_000);
  const session = sessionAt(ts);
  const tsIso = ts.toISOString();

  const values: string[] = [];
  const params: unknown[] = [];
  const seen = new Set<string>();
  for (const row of board.rows) {
    if (row.error) continue;
    const ticker = row.ticker.toUpperCase();
    for (const l of row.listings) {
      if (!l.buyPerShare && !l.sellPerShare) continue;
      const key = `${ticker}\u0000${l.symbol}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const p = params.length;
      values.push(`($${p + 1}::timestamptz,$${p + 2},$${p + 3},$${p + 4},$${p + 5}::numeric,$${p + 6}::int,$${p + 7}::numeric,$${p + 8}::numeric,$${p + 9}::numeric,$${p + 10}::numeric,$${p + 11}::numeric,$${p + 12},$${p + 13}::text[])`);
      params.push(
        tsIso, ticker, l.symbol, l.issuer,
        row.reference && Number.isFinite(row.reference.staleSeconds) && row.reference.staleSeconds >= 0 && row.reference.staleSeconds <= 15 * 60 ? row.reference.mid : null,
        row.reference && Number.isFinite(row.reference.staleSeconds) && row.reference.staleSeconds >= 0 ? Math.round(row.reference.staleSeconds) : null,
        l.buyPerShare ?? null, l.sellPerShare ?? null,
        l.buyVsRefBps ?? null, l.sellVsRefBps ?? null,
        l.sharesPerToken ?? null,
        session,
        l.flags ?? [],
      );
    }
  }
  if (!values.length) return 0;
  const inserted = await (await db()).query(
    `INSERT INTO premium_obs (ts, ticker, symbol, issuer, reference_mid, reference_stale_s, buy_per_share, sell_per_share,
       buy_vs_ref_bps, sell_vs_ref_bps, shares_per_token, session, flags)
     VALUES ${values.join(',')}
     ON CONFLICT (ticker, symbol, ts) DO NOTHING
     RETURNING 1 AS ok`,
    params,
  );
  return inserted.length;
}

// ---------------------------------------------------------------------------------------------------------------
// history

function autoInterval(spanMs: number): HistoryInterval {
  if (spanMs <= 86_400_000) return '5m';
  if (spanMs <= 14 * 86_400_000) return '1h';
  return '1d';
}

/**
 * Bucketed premium history for a ticker. Defaults to the last 7 days; without an interval one is chosen from the
 * span (<= 1 day: 5m, <= 14 days: 1h, else 1d). If the interval would yield more than MAX_POINTS buckets the next
 * coarser interval is used, and at most the latest MAX_POINTS buckets are returned.
 */
export async function getPremiumHistory(q: { ticker: string; from?: string; to?: string; interval?: HistoryInterval; issuers?: 'all' }): Promise<PremiumHistory> {
  const ticker = resolveTicker(q.ticker);
  const to = q.to ? parseTime(q.to, 'to') : new Date();
  const from = q.from ? parseTime(q.from, 'from') : new Date(to.getTime() - DEFAULT_RANGE_MS);
  if (from.getTime() >= to.getTime()) throw new HistoryError('BAD_RANGE', '"from" must be before "to".');
  if (q.interval !== undefined && !INTERVALS.includes(q.interval)) {
    throw new HistoryError('BAD_INTERVAL', `Interval must be one of ${INTERVALS.join(', ')}.`);
  }
  const span = to.getTime() - from.getTime();
  let interval = q.interval ?? autoInterval(span);
  while (span / INTERVAL_MS[interval] > MAX_POINTS && interval !== '1d') interval = INTERVALS[INTERVALS.indexOf(interval) + 1];

  const rows = await (await db()).query(
    `WITH b AS (
       SELECT date_bin($2::interval, ts, TIMESTAMPTZ '1970-01-01T00:00:00Z') AS bucket, *
       FROM premium_obs
       WHERE (ticker = $1 OR ticker = $5::text) AND ts >= $3::timestamptz AND ts < $4::timestamptz
     ),
     p AS (
       SELECT bucket,
              trim_scale(round(avg(reference_mid), ${PRICE_DP}))::text AS reference,
              mode() WITHIN GROUP (ORDER BY session) AS session
       FROM b GROUP BY bucket ORDER BY bucket DESC LIMIT ${MAX_POINTS}
     )
     SELECT p.bucket, p.reference, p.session, b.symbol,
            max(b.issuer) AS issuer,
            trim_scale(round(avg(b.buy_per_share), ${PRICE_DP}))::text AS buy,
            trim_scale(round(avg(b.sell_per_share), ${PRICE_DP}))::text AS sell,
            avg(b.buy_vs_ref_bps)::float8 AS buy_bps,
            avg(b.sell_vs_ref_bps)::float8 AS sell_bps,
            max(abs(b.buy_vs_ref_bps))::float8 AS max_abs_buy_bps
     FROM p JOIN b ON b.bucket = p.bucket
     GROUP BY p.bucket, p.reference, p.session, b.symbol
     ORDER BY p.bucket, b.symbol`,
    [ticker, INTERVAL_SQL[interval], from.toISOString(), to.toISOString(),
      q.issuers === 'all' ? seriesKey(ticker) : null],
  );

  const points: PremiumHistoryPoint[] = [];
  let cur: PremiumHistoryPoint | null = null;
  for (const r of rows) {
    const t = iso(r.bucket);
    if (!cur || cur.t !== t) {
      cur = { t, session: r.session, reference: str(r.reference), listings: [] };
      points.push(cur);
    }
    cur.listings.push({
      symbol: r.symbol,
      issuer: r.issuer,
      buyPerShare: str(r.buy),
      sellPerShare: str(r.sell),
      buyVsRefBps: bps(r.buy_bps),
      sellVsRefBps: bps(r.sell_bps),
      maxAbsBuyVsRefBps: bps(r.max_abs_buy_bps),
    });
  }
  return { ticker, interval, from: from.toISOString(), to: to.toISOString(), points };
}

// ---------------------------------------------------------------------------------------------------------------
// stats

/**
 * Per listing and per session over the last `days` days: sample count, avg/min/max of buy and sell vs reference,
 * average buy-vs-sell spread, and the single largest absolute deviation (either side). `overall` covers all sessions.
 */
export async function getPremiumStats(ticker: string, days = 30): Promise<PremiumStats> {
  const t = resolveTicker(ticker);
  if (!Number.isFinite(days) || days <= 0) throw new HistoryError('BAD_ARGUMENT', '"days" must be a positive number.');
  const d = await db();
  const range = await d.query<{ from: unknown; to: unknown }>(
    `SELECT now() - make_interval(secs => $1::float8 * 86400) AS "from", now() AS "to"`, [days]);
  const fromTs = range[0].from;
  const params = [t, iso(fromTs), iso(range[0].to)];

  const agg = await d.query(
    `SELECT symbol, max(issuer) AS issuer, session, GROUPING(session) AS all_sessions,
            count(*)::int AS samples,
            avg(buy_vs_ref_bps)::float8 AS buy_avg, min(buy_vs_ref_bps)::float8 AS buy_min, max(buy_vs_ref_bps)::float8 AS buy_max,
            avg(sell_vs_ref_bps)::float8 AS sell_avg, min(sell_vs_ref_bps)::float8 AS sell_min, max(sell_vs_ref_bps)::float8 AS sell_max,
            avg(CASE WHEN buy_per_share IS NOT NULL AND sell_per_share > 0
                     THEN (buy_per_share / sell_per_share - 1) * 10000 END)::float8 AS spread_avg
     FROM premium_obs
     WHERE ticker = $1 AND ts >= $2::timestamptz AND ts <= $3::timestamptz
     GROUP BY GROUPING SETS ((symbol, session), (symbol))
     ORDER BY symbol, session`,
    params,
  );

  const extremes = await d.query(
    `SELECT DISTINCT ON (symbol, session) symbol, session, ts,
            CASE WHEN buy_vs_ref_bps IS NULL OR abs(sell_vs_ref_bps) > abs(buy_vs_ref_bps) THEN 'sell' ELSE 'buy' END AS side,
            (CASE WHEN buy_vs_ref_bps IS NULL OR abs(sell_vs_ref_bps) > abs(buy_vs_ref_bps)
                  THEN sell_vs_ref_bps ELSE buy_vs_ref_bps END)::float8 AS dev
     FROM premium_obs
     WHERE ticker = $1 AND ts >= $2::timestamptz AND ts <= $3::timestamptz AND (buy_vs_ref_bps IS NOT NULL OR sell_vs_ref_bps IS NOT NULL)
     ORDER BY symbol, session, greatest(abs(coalesce(buy_vs_ref_bps, 0)), abs(coalesce(sell_vs_ref_bps, 0))) DESC, ts DESC`,
    params,
  );
  const extremeOf = new Map<string, DeviationObs>();
  for (const e of extremes) {
    extremeOf.set(`${e.symbol}\u0000${e.session}`, { ts: iso(e.ts), bps: bps(e.dev) as number, side: e.side, session: e.session });
  }

  const bySymbol = new Map<string, SymbolStats>();
  for (const r of agg) {
    let s = bySymbol.get(r.symbol);
    if (!s) {
      s = { symbol: r.symbol, issuer: r.issuer, overall: emptyStats(), sessions: {} };
      bySymbol.set(r.symbol, s);
    }
    const stats: SessionStats = {
      samples: Number(r.samples),
      buyVsRefBps: { avg: bps(r.buy_avg), min: bps(r.buy_min), max: bps(r.buy_max) },
      sellVsRefBps: { avg: bps(r.sell_avg), min: bps(r.sell_min), max: bps(r.sell_max) },
      avgSpreadBps: bps(r.spread_avg),
      largestDeviation: null,
    };
    if (Number(r.all_sessions) === 1) s.overall = stats;
    else {
      stats.largestDeviation = extremeOf.get(`${r.symbol}\u0000${r.session}`) ?? null;
      s.sessions[r.session as Session] = stats;
    }
  }
  for (const s of bySymbol.values()) {
    let best: DeviationObs | null = null;
    for (const st of Object.values(s.sessions)) {
      const dev = st?.largestDeviation;
      if (dev && (!best || Math.abs(dev.bps) > Math.abs(best.bps) || (Math.abs(dev.bps) === Math.abs(best.bps) && dev.ts > best.ts))) best = dev;
    }
    s.overall.largestDeviation = best;
  }
  return { ticker: t, days, from: iso(fromTs), to: iso(range[0].to), symbols: [...bySymbol.values()] };
}

function emptyStats(): SessionStats {
  const none = { avg: null, min: null, max: null };
  return { samples: 0, buyVsRefBps: { ...none }, sellVsRefBps: { ...none }, avgSpreadBps: null, largestDeviation: null };
}

// ---------------------------------------------------------------------------------------------------------------
// retention

/** Delete observations older than `retainDays` days. Returns the number of rows deleted. */
export async function pruneHistory(retainDays = 180): Promise<number> {
  if (!Number.isFinite(retainDays) || retainDays <= 0) throw new HistoryError('BAD_ARGUMENT', '"retainDays" must be a positive number.');
  const r = await (await db()).query<{ n: number }>(
    `WITH d AS (DELETE FROM premium_obs WHERE ts < now() - make_interval(secs => $1::float8 * 86400) RETURNING 1)
     SELECT count(*)::int AS n FROM d`,
    [retainDays],
  );
  return Number(r[0]?.n ?? 0);
}
