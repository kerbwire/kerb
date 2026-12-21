/**
 * Normalized corporate-actions feed. Issuers apply dividends and splits differently, so every event carries a plain
 * explanation for the token model it affects:
 *   - Robinhood Stock Tokens: raw balances never change; dividends and splits change the token's multiplier
 *     (uiMultiplier, shares per token).
 *   - Ondo Global Markets tokens: total-return trackers; the token count is fixed and shares per token (sValue) rises
 *     when net dividends are reinvested, so the token price does not drop by the dividend on the ex-date.
 *
 * Sources, merged:
 *   a. Robinhood's public corporate actions (GET /rhj/corporate-actions), limited to enabled tickers.
 *   b. Pending multipliers from GET /rhj/assets (pendingMultiplier set and different from currentMultiplier).
 *   c. Shares-per-token changes Kerb itself observed between consecutive premium_obs rows (LAG window).
 *
 * Robinhood responses are cached for 10 minutes. If Robinhood is unreachable the feed still returns what it has
 * (stale cache, Kerb's own observations) and says so in `warnings`.
 */
import Decimal from 'decimal.js';
import { db } from '../db/db';
import { enabledTickers, type TickerEntry } from '../config/registry';
import { RHC_CHAIN_ID } from '../config/constants';

export type CorporateActionKind =
  | 'cash_dividend' | 'stock_split' | 'reverse_split' | 'multiplier_change' | 'shares_per_token_change' | 'other';
export type CorporateActionStatus = 'upcoming' | 'in_progress' | 'completed' | 'observed';
export type CorporateActionSource = 'robinhood_api' | 'robinhood_asset_pending' | 'kerb_observed';

export type CorporateActionEvent = {
  id: string;
  ticker: string;
  symbol: string | null;
  issuer: 'robinhood' | 'ondo' | 'underlying';
  kind: CorporateActionKind;
  status: CorporateActionStatus;
  /** 'YYYY-MM-DD' for Robinhood process dates, ISO 8601 UTC timestamp for Kerb observations, null when unknown. */
  date: string | null;
  details: Record<string, unknown>;
  explanation: string;
  source: CorporateActionSource;
};

export interface CorporateActionsResult {
  asOf: string;
  events: CorporateActionEvent[];
  /** Non-empty when a source was unreachable or stale; the events are then partial. */
  warnings: string[];
}

export class CorpActionsError extends Error {
  constructor(public code: 'UNKNOWN_TICKER' | 'BAD_ARGUMENT', message: string) {
    super(message);
    this.name = 'CorpActionsError';
  }
}

const RHJ_BASE = 'https://api.robinhood.com/rhj';
const CACHE_TTL_MS = 10 * 60_000;
/** After a failed fetch, don't retry (and wait on the timeout again) for this long. */
const RETRY_AFTER_MS = 60_000;
const FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;
/** Shares-per-token changes smaller than this (relative) are treated as noise. */
const MIN_RELATIVE_CHANGE = '1e-9';
/** An observed change is linked to a Robinhood dividend whose process date is within this many days. */
const RELATED_WINDOW_DAYS = 10;

// ---------------------------------------------------------------------------------------------------------------
// Robinhood fetches (cached)

interface CacheSlot { ok?: { at: number; data: any }; failedAt?: number; inflight?: Promise<any> }
const cache = new Map<string, CacheSlot>();

/** Clears the Robinhood response cache (tests). */
export function resetCorpActionsCache(): void {
  cache.clear();
}

async function fetchRhj(path: string, validate: (j: any) => boolean): Promise<any> {
  const r = await fetch(`${RHJ_BASE}${path}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  if (!validate(j)) throw new Error('unexpected response shape');
  return j;
}

/** Cached GET. Returns null data (plus a warning) when Robinhood is unreachable and nothing is cached. */
async function cachedRhj(path: string, validate: (j: any) => boolean, warnings: string[]): Promise<any | null> {
  const slot = cache.get(path) ?? {};
  cache.set(path, slot);
  const now = Date.now();
  if (slot.ok && now - slot.ok.at < CACHE_TTL_MS) return slot.ok.data;

  const fallback = (why: string) => {
    if (slot.ok) {
      warnings.push(`Robinhood ${path} is unavailable (${why}); using data cached at ${new Date(slot.ok.at).toISOString()}.`);
      return slot.ok.data;
    }
    warnings.push(`Robinhood ${path} is unavailable (${why}); events from it are missing.`);
    return null;
  };

  if (slot.failedAt !== undefined && now - slot.failedAt < RETRY_AFTER_MS) return fallback('recent request failed');

  if (!slot.inflight) {
    slot.inflight = fetchRhj(path, validate)
      .then((data) => {
        slot.ok = { at: Date.now(), data };
        slot.failedAt = undefined;
        return data;
      })
      .catch((e) => {
        slot.failedAt = Date.now();
        throw e;
      })
      .finally(() => {
        slot.inflight = undefined;
      });
  }
  try {
    return await slot.inflight;
  } catch (e) {
    return fallback(e instanceof Error ? e.message : String(e));
  }
}

// ---------------------------------------------------------------------------------------------------------------
// helpers

interface RhTarget { ticker: TickerEntry; symbol: string }

/** Enabled Robinhood listings by lowercase contract address and by token symbol. */
function robinhoodTargets(tickers: TickerEntry[]) {
  const byAddr = new Map<string, RhTarget>();
  const bySymbol = new Map<string, RhTarget>();
  for (const t of tickers) {
    for (const l of t.listings) {
      if (l.issuer !== 'robinhood') continue;
      const target = { ticker: t, symbol: l.symbol };
      byAddr.set(l.address.toLowerCase(), target);
      bySymbol.set(l.symbol.toUpperCase(), target);
    }
  }
  return (deployments: unknown, tokenSymbol: unknown): RhTarget | undefined => {
    if (Array.isArray(deployments) && deployments.length) {
      for (const d of deployments) {
        const hit = d?.chainId === RHC_CHAIN_ID && typeof d.contractAddress === 'string' ? byAddr.get(d.contractAddress.toLowerCase()) : undefined;
        if (hit) return hit;
      }
      return undefined;
    }
    return typeof tokenSymbol === 'string' ? bySymbol.get(tokenSymbol.toUpperCase()) : undefined;
  };
}

const ondoSymbol = (t: TickerEntry): string | null => t.listings.find((l) => l.issuer === 'ondo')?.symbol ?? null;

function dec(v: unknown): Decimal | null {
  if (v === null || v === undefined || v === '') return null;
  try {
    const d = new Decimal(String(v));
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}

/** Human-readable number: up to 10 significant digits, never exponent notation. */
const show = (d: Decimal) => d.toSignificantDigits(10).toFixed();

/** Percent change from -> to, rounded to 4 dp (null when from is 0). */
function pctChange(from: Decimal, to: Decimal): number | null {
  if (from.isZero()) return null;
  return to.minus(from).div(from).times(100).toDecimalPlaces(4).toNumber();
}

function showPct(from: Decimal, to: Decimal): string {
  if (from.isZero()) return 'from zero';
  const p = to.minus(from).div(from).times(100);
  const r = p.abs().gte('0.0001') ? p.toDecimalPlaces(4) : p.toSignificantDigits(2);
  return `${r.isNegative() ? '' : '+'}${r.toFixed()}%`;
}

function processDate(pd: any): string | null {
  const y = Number(pd?.year), m = Number(pd?.month), d = Number(pd?.day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d) || y <= 0 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

const dayMs = (date: string) => Date.parse(date.length === 10 ? `${date}T00:00:00Z` : date);
const todayUtc = () => new Date().toISOString().slice(0, 10);
const iso = (v: unknown) => new Date(v as string | Date).toISOString();

function mapKind(type: string): CorporateActionKind {
  const t = type.toUpperCase();
  if (t.includes('CASH_DIVIDEND')) return 'cash_dividend';
  if (t.includes('SPLIT')) return t.includes('REVERSE') ? 'reverse_split' : 'stock_split';
  return 'other';
}

function mapStatus(status: string, date: string | null): CorporateActionStatus {
  const s = status.toUpperCase();
  if (s.endsWith('IN_PROGRESS') || s.endsWith('PROCESSING')) return 'in_progress';
  if (/(COMPLETED|COMPLETE|PROCESSED|SETTLED|DONE)$/.test(s)) return 'completed';
  if (/(PENDING|SCHEDULED|ANNOUNCED|UPCOMING|CREATED|DECLARED)$/.test(s)) return 'upcoming';
  // Unknown (or cancelled / unspecified): fall back on the date; the raw status stays in details.apiStatus.
  return date !== null && date > todayUtc() ? 'upcoming' : 'completed';
}

// ---------------------------------------------------------------------------------------------------------------
// a. Robinhood corporate actions

function apiEvents(json: any, tickers: TickerEntry[]): CorporateActionEvent[] {
  const target = robinhoodTargets(tickers);
  const out: CorporateActionEvent[] = [];
  for (const a of json.corpActions as any[]) {
    if (!a || typeof a !== 'object') continue;
    const hit = target(a.deployments, a.tokenSymbol);
    if (!hit) continue;
    const apiType = String(a.type ?? 'CORPORATE_ACTION_TYPE_UNSPECIFIED');
    const apiStatus = String(a.status ?? 'CORPORATE_ACTION_STATUS_UNSPECIFIED');
    const date = processDate(a.processDate);
    const kind = mapKind(apiType);
    const status = mapStatus(apiStatus, date);
    const rawDetails = a.details && typeof a.details === 'object' ? (a.details as Record<string, unknown>) : {};
    const details: Record<string, unknown> = { ...rawDetails, apiType, apiStatus };
    const done = status === 'completed';
    const cancelled = /CANCEL/i.test(apiStatus);
    const ondo = ondoSymbol(hit.ticker);
    let explanation: string;

    if (kind === 'cash_dividend') {
      const cd = (rawDetails.cashDividend ?? {}) as Record<string, unknown>;
      const rate = dec(cd.rate);
      if (rate) details.ratePerShare = rate.toFixed();
      if (typeof cd.underlyingSymbol === 'string') details.underlyingSymbol = cd.underlyingSymbol;
      const amount = rate ? `$${rate.toFixed()} per-share dividend` : 'per-share dividend';
      explanation = done
        ? `Robinhood token holders: the ${amount} was reinvested by raising the token's multiplier; token balances didn't change.`
        : `Robinhood token holders: the ${amount} is reinvested by raising the token's multiplier; token balances don't change.`;
      if (ondo) {
        explanation += ` Ondo's ${ondo} tracks total return instead: its token count stays fixed and shares per token (sValue) rises by the net dividend, so its price doesn't drop by the dividend on the ex-date.`;
      }
    } else if (kind === 'stock_split' || kind === 'reverse_split') {
      const dir = kind === 'stock_split' ? 'raising' : 'lowering';
      const more = kind === 'stock_split' ? 'more' : 'fewer';
      const label = kind === 'stock_split' ? 'stock split' : 'reverse split';
      explanation = done
        ? `Robinhood token holders: the ${label} was applied by ${dir} the token's multiplier, so each token represents ${more} shares; token balances didn't change.`
        : `Robinhood token holders: the ${label} is applied by ${dir} the token's multiplier, so each token will represent ${more} shares; token balances don't change.`;
    } else {
      explanation = `Robinhood reports a corporate action of type ${apiType} for ${hit.symbol}. Robinhood applies corporate actions by changing the token's multiplier (shares per token), not token balances; the raw details are included.`;
    }
    if (cancelled) explanation = `Robinhood lists this action as cancelled (${apiStatus}). ${explanation}`;

    out.push({
      id: String(a.id ?? `rh:${hit.symbol}:${apiType}:${date ?? 'nodate'}`),
      ticker: hit.ticker.ticker,
      symbol: hit.symbol,
      issuer: 'robinhood',
      kind,
      status,
      date,
      details,
      explanation,
      source: 'robinhood_api',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// b. Pending multipliers

function pendingEvents(json: any, tickers: TickerEntry[]): CorporateActionEvent[] {
  const target = robinhoodTargets(tickers);
  const out: CorporateActionEvent[] = [];
  for (const a of json.assets as any[]) {
    if (!a || typeof a !== 'object') continue;
    const pending = dec(a.pendingMultiplier);
    const rawCurrent = dec(a.currentMultiplier);
    const current = rawCurrent?.gt(0) ? rawCurrent : null;
    if (!pending || !pending.gt(0) || (current && pending.eq(current))) continue;
    const hit = target(a.deployments, a.tokenSymbol);
    if (!hit) continue;
    const details: Record<string, unknown> = {
      currentMultiplier: current ? String(a.currentMultiplier) : null,
      pendingMultiplier: String(a.pendingMultiplier),
      changePct: current ? pctChange(current, pending) : null,
    };
    const change = current
      ? `from ${show(current)} to ${show(pending)} shares per token (${showPct(current, pending)})`
      : `to ${show(pending)} shares per token`;
    const why = current && pending.lt(current)
      ? 'A lower multiplier usually reflects a reverse split.'
      : 'This is how Robinhood applies a reinvested dividend or a split.';
    out.push({
      id: `rh-pending:${hit.symbol}:${pending.toFixed()}`,
      ticker: hit.ticker.ticker,
      symbol: hit.symbol,
      issuer: 'robinhood',
      kind: 'multiplier_change',
      status: 'upcoming',
      date: null,
      details,
      explanation: `Robinhood has a pending multiplier change for ${hit.symbol} ${change}. Token balances won't change; each token will represent the new number of underlying shares. ${why}`,
      source: 'robinhood_asset_pending',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// c. Changes Kerb observed in its own history

async function observedEvents(tickers: string[], since: Date | null, limit: number): Promise<CorporateActionEvent[]> {
  if (tickers.length === 0) return [];
  const rows = await (await db()).query(
    `SELECT ticker, symbol, issuer, ts, prev_ts, spt::text AS to_v, prev::text AS from_v
     FROM (
       SELECT ticker, symbol, issuer, ts, shares_per_token AS spt,
              LAG(shares_per_token) OVER w AS prev,
              LAG(ts) OVER w AS prev_ts
       FROM premium_obs
       WHERE ticker = ANY(string_to_array($1, ',')) AND shares_per_token IS NOT NULL
       WINDOW w AS (PARTITION BY ticker, symbol ORDER BY ts)
     ) x
     WHERE prev IS NOT NULL
       AND abs(spt - prev) > abs(prev) * ${MIN_RELATIVE_CHANGE}::numeric
       AND ($2::timestamptz IS NULL OR ts >= $2::timestamptz)
     ORDER BY ts DESC, symbol
     LIMIT $3::int`,
    [tickers.join(','), since ? since.toISOString() : null, limit],
  );

  return rows.map((r): CorporateActionEvent => {
    const from = new Decimal(r.from_v), to = new Decimal(r.to_v);
    const ts = iso(r.ts), prevTs = iso(r.prev_ts);
    const up = to.gt(from);
    const verb = up ? 'rise' : 'fall';
    const change = `${verb} from ${show(from)} to ${show(to)} (${showPct(from, to)}) between ${prevTs} and ${ts}`;
    const issuer = r.issuer === 'robinhood' || r.issuer === 'ondo' ? r.issuer : 'underlying';
    let kind: CorporateActionKind;
    let explanation: string;
    if (issuer === 'robinhood') {
      kind = 'multiplier_change';
      const ratio = from.isZero() ? null : to.div(from);
      const hint = ratio && ratio.gte(1.5) ? ' A change this large usually means a stock split.'
        : ratio && ratio.lte('0.67') ? ' A change this large usually means a reverse split.'
        : up ? ' A small rise like this usually reflects a reinvested dividend.' : '';
      explanation = `Kerb observed the ${r.symbol} token's multiplier (shares per token) ${change}. Robinhood applies dividends and splits this way: token balances don't change, each token now represents ${up ? 'more' : 'fewer'} underlying shares.${hint}`;
    } else if (issuer === 'ondo') {
      kind = 'shares_per_token_change';
      explanation = up
        ? `Kerb observed ${r.symbol}'s shares per token (sValue) ${change}. Ondo tokens track total return: the token count stays fixed and net dividends are reinvested by raising shares per token, so the token price doesn't drop by the dividend on the ex-date.`
        : `Kerb observed ${r.symbol}'s shares per token (sValue) ${change}. Ondo's sValue normally only rises, as net dividends are reinvested; a fall may reflect a corporate action such as a reverse split, or a correction. The token count itself stays fixed.`;
    } else {
      kind = 'other';
      explanation = `Kerb observed ${r.symbol}'s shares per token ${change}.`;
    }
    return {
      id: `kerb:${r.symbol}:${ts}`,
      ticker: r.ticker,
      symbol: r.symbol,
      issuer,
      kind,
      status: 'observed',
      date: ts,
      details: { from: from.toFixed(), to: to.toFixed(), changePct: pctChange(from, to), previousObservedAt: prevTs, observedAt: ts },
      explanation,
      source: 'kerb_observed',
    };
  });
}

/** Point an observed change at the nearest Robinhood cash dividend for the same ticker, if one is close in time. */
function linkObserved(observed: CorporateActionEvent[], api: CorporateActionEvent[]) {
  const windowMs = RELATED_WINDOW_DAYS * 86_400_000;
  for (const o of observed) {
    const t = dayMs(o.date!);
    let best: CorporateActionEvent | null = null;
    let bestGap = Infinity;
    for (const a of api) {
      if (a.ticker !== o.ticker || a.kind !== 'cash_dividend' || !a.date) continue;
      const gap = Math.abs(dayMs(a.date) - t);
      if (gap <= windowMs && gap < bestGap) { best = a; bestGap = gap; }
    }
    if (!best) continue;
    o.details.possiblyRelatedActionId = best.id;
    const rate = best.details.ratePerShare;
    o.explanation += ` It is likely related to the ${rate ? `$${rate} ` : ''}${best.ticker} dividend Robinhood lists for ${best.date}.`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// public

function resolveTicker(ticker: string, tickers: TickerEntry[]): TickerEntry {
  const t = String(ticker ?? '').trim().toUpperCase();
  const hit = t ? tickers.find((e) => e.ticker === t || e.listings.some((l) => l.symbol.toUpperCase() === t)) : undefined;
  if (!hit) {
    throw new CorpActionsError('UNKNOWN_TICKER', `Unknown or disabled ticker "${ticker}". Enabled tickers: ${tickers.map((e) => e.ticker).join(', ')}.`);
  }
  return hit;
}

/**
 * Corporate actions for enabled tickers, newest first (upcoming first). `ticker` accepts a ticker or one of its
 * listing symbols; `since` (any timestamp Date can parse) keeps events dated on or after it (undated upcoming events
 * are kept); `limit` defaults to 100 (max 1000).
 */
export async function getCorporateActions(opts: { ticker?: string; since?: string; limit?: number } = {}): Promise<CorporateActionsResult> {
  const all = enabledTickers();
  const tickers = opts.ticker !== undefined ? [resolveTicker(opts.ticker, all)] : all;

  let since: Date | null = null;
  if (opts.since !== undefined && opts.since !== null && opts.since !== '') {
    since = new Date(opts.since);
    if (Number.isNaN(since.getTime())) throw new CorpActionsError('BAD_ARGUMENT', `"since" is not a valid timestamp: ${opts.since}`);
  }
  const limit = opts.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) throw new CorpActionsError('BAD_ARGUMENT', '"limit" must be a positive integer.');
  const cap = Math.min(limit, MAX_LIMIT);

  const warnings: string[] = [];
  const [caJson, assetsJson, observed] = await Promise.all([
    cachedRhj('/corporate-actions', (j) => Array.isArray(j?.corpActions), warnings),
    cachedRhj('/assets', (j) => Array.isArray(j?.assets), warnings),
    observedEvents(tickers.map((t) => t.ticker), since, cap).catch((e) => {
      warnings.push(`Kerb's own history is unavailable (${e instanceof Error ? e.message : String(e)}); observed changes are missing.`);
      return [] as CorporateActionEvent[];
    }),
  ]);

  const api = caJson ? apiEvents(caJson, tickers) : [];
  const pending = assetsJson ? pendingEvents(assetsJson, tickers) : [];
  linkObserved(observed, api);

  let events = [...pending, ...api, ...observed];
  if (since) {
    const sinceMs = since.getTime();
    const sinceDay = since.toISOString().slice(0, 10);
    events = events.filter((e) => {
      if (e.date === null) return e.status === 'upcoming' || e.status === 'in_progress';
      return e.date.length === 10 ? e.date >= sinceDay : dayMs(e.date) >= sinceMs;
    });
  }

  const rank = (e: CorporateActionEvent) => (e.status === 'upcoming' ? 0 : 1);
  const time = (e: CorporateActionEvent) => (e.date ? dayMs(e.date) : rank(e) === 0 ? Infinity : -Infinity);
  events.sort((a, b) => rank(a) - rank(b) || time(b) - time(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return { asOf: new Date().toISOString(), events: events.slice(0, cap), warnings };
}
