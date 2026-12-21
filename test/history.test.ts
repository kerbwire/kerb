import { beforeAll, describe, expect, test } from 'bun:test';
import { connect, migrate, setDbForTests, type Db } from '../src/db/db';
import type { Board, BoardListing, BoardRow } from '../src/quote/board';
import { sessionAt } from '../src/history/session';
import { getPremiumHistory, getPremiumStats, INFORMATION_HISTORY_DAYS, pruneHistory, recordBoardSnapshot } from '../src/history/history';

let d: Db;

beforeAll(async () => {
  d = await connect('memory');
  await migrate(d);
  setDbForTests(d);
});

const REF = 400;
const bpsOf = (px: number | null) => (px === null ? null : Math.round((px / REF - 1) * 100_000) / 10);

function listing(symbol: string, issuer: string, buy: number | null, sell: number | null, unavailable: string | null = null): BoardListing {
  return {
    listingId: `rhc:${symbol}`, symbol, issuer, sharesPerToken: buy === null && sell === null ? null : '1',
    buyPerShare: buy === null ? null : String(buy), sellPerShare: sell === null ? null : String(sell),
    spreadBps: buy !== null && sell !== null ? Math.round((buy / sell - 1) * 100_000) / 10 : null,
    buyVsRefBps: bpsOf(buy), sellVsRefBps: bpsOf(sell), flags: issuer === 'ondo' ? ['ondo_mint_closed'] : [], unavailable,
  };
}

/** TSLA (robinhood + TSLAon), AAPL with an unavailable AAPLon (skipped), NVDA errored (skipped): 3 rows per board. */
function board(asOf: string, tsla: [number, number], tslaon: [number, number]): Board {
  const reference = { source: 'test', basis: 'per_share' as const, bid: '399.9', ask: '400.1', mid: String(REF), generatedAt: asOf, staleSeconds: 12 };
  const rows: BoardRow[] = [
    { ticker: 'TSLA', name: 'Tesla', reference, crossIssuerBuyGapBps: null, error: null,
      listings: [listing('TSLA', 'robinhood', ...tsla), listing('TSLAon', 'ondo', ...tslaon)] },
    { ticker: 'AAPL', name: 'Apple', reference, crossIssuerBuyGapBps: null, error: null,
      listings: [listing('AAPL', 'robinhood', 400.2, 399.8), listing('AAPLon', 'ondo', null, null, 'no verified pool')] },
    { ticker: 'NVDA', name: 'NVIDIA', reference: null, crossIssuerBuyGapBps: null, error: 'rpc timeout', listings: [] },
  ];
  return { asOf, probeUsd: '100', rows, note: 'test' };
}

// Monday 2026-03-09 is the first weekday after US DST started (2026-03-08): 14:00Z is 10:00 EDT (09:00 if EST were used).
const WEEKDAY = ['2026-03-09T14:00:20.000Z', '2026-03-09T14:01:05.000Z', '2026-03-09T14:02:59.999Z'];
// Saturday 2026-03-14 15:00Z = 11:00 EDT.
const SATURDAY = ['2026-03-14T15:00:00.000Z', '2026-03-14T15:01:30.000Z', '2026-03-14T15:07:00.000Z'];
const SAT_TSLAON_BUY = [412, 416, 404]; // +300, +400, +100 bps

describe('sessionAt', () => {
  test('weekday regular hours, DST-aware', () => {
    expect(sessionAt(new Date('2026-03-09T14:00:00Z'))).toBe('regular');   // 10:00 EDT (after DST start)
    expect(sessionAt(new Date('2026-03-09T13:30:00Z'))).toBe('regular');   // 09:30 EDT open, inclusive
    expect(sessionAt(new Date('2026-03-09T13:29:59Z'))).toBe('off_hours'); // 09:29 EDT
    expect(sessionAt(new Date('2026-03-09T19:59:59Z'))).toBe('regular');   // 15:59 EDT
    expect(sessionAt(new Date('2026-03-09T20:00:00Z'))).toBe('off_hours'); // 16:00 EDT close, exclusive
    expect(sessionAt(new Date('2026-03-06T14:15:00Z'))).toBe('off_hours'); // Fri 09:15 EST (before DST)
    expect(sessionAt(new Date('2026-03-06T14:30:00Z'))).toBe('regular');   // Fri 09:30 EST
    expect(sessionAt(new Date('2026-03-06T21:00:00Z'))).toBe('off_hours'); // Fri 16:00 EST
  });
  test('weekend is by New York calendar day', () => {
    expect(sessionAt(new Date('2026-03-14T15:00:00Z'))).toBe('weekend');   // Sat 11:00 EDT
    expect(sessionAt(new Date('2026-03-14T03:00:00Z'))).toBe('off_hours'); // Fri 23:00 EDT, already Sat in UTC
    expect(sessionAt(new Date('2026-03-16T03:00:00Z'))).toBe('weekend');   // Sun 23:00 EDT, already Mon in UTC
    expect(sessionAt(new Date('2026-03-08T06:59:00Z'))).toBe('weekend');   // Sun 01:59 EST, DST transition night
  });
  test('invalid date throws', () => {
    expect(() => sessionAt(new Date('nope'))).toThrow();
  });
});

describe('recordBoardSnapshot', () => {
  test('records comparable listings once per minute', async () => {
    expect(await recordBoardSnapshot(board(WEEKDAY[0], [400.4, 399.6], [401, 399]))).toBe(3);
    // same minute (different seconds) is a no-op
    expect(await recordBoardSnapshot(board('2026-03-09T14:00:45.000Z', [500, 300], [500, 300]))).toBe(0);
    expect(await recordBoardSnapshot(board(WEEKDAY[1], [400.4, 399.6], [401, 399]))).toBe(3);
    expect(await recordBoardSnapshot(board(WEEKDAY[2], [400.4, 399.6], [401, 399]))).toBe(3);
    for (let i = 0; i < SATURDAY.length; i++) {
      expect(await recordBoardSnapshot(board(SATURDAY[i], [401, 399], [SAT_TSLAON_BUY[i], 398]))).toBe(3);
    }
    // re-recording everything inserts nothing
    expect(await recordBoardSnapshot(board(SATURDAY[0], [401, 399], [412, 398]))).toBe(0);

    const rows = await d.query(`SELECT ts, ticker, symbol, session, flags, reference_stale_s FROM premium_obs ORDER BY ts, ticker, symbol`);
    expect(rows.length).toBe(18);
    expect(rows.some((r) => r.symbol === 'AAPLon' || r.ticker === 'NVDA')).toBe(false);
    expect(new Date(rows[0].ts).toISOString()).toBe('2026-03-09T14:00:00.000Z');
    expect(new Date(rows[0].ts).getUTCSeconds()).toBe(0);
    expect(rows.filter((r) => r.session === 'regular').length).toBe(9);
    expect(rows.filter((r) => r.session === 'weekend').length).toBe(9);
    expect(rows.find((r) => r.symbol === 'TSLAon').flags).toEqual(['ondo_mint_closed']);
    expect(rows[0].reference_stale_s).toBe(12);
  });

  test('board with nothing comparable inserts nothing', async () => {
    const b: Board = { asOf: '2026-03-10T15:00:00Z', probeUsd: '100', note: '', rows: [
      { ticker: 'TSLA', name: 'Tesla', reference: null, crossIssuerBuyGapBps: null, error: null, listings: [listing('TSLAon', 'ondo', null, null, 'paused')] },
    ] };
    expect(await recordBoardSnapshot(b)).toBe(0);
  });
});

describe('getPremiumHistory', () => {
  test('buckets weekend observations into 5m points', async () => {
    const h = await getPremiumHistory({ ticker: 'tsla', from: '2026-03-14T15:00:00Z', to: '2026-03-14T15:10:00Z', interval: '5m' });
    expect(h.ticker).toBe('TSLA');
    expect(h.interval).toBe('5m');
    expect(h.points.map((p) => p.t)).toEqual(['2026-03-14T15:00:00.000Z', '2026-03-14T15:05:00.000Z']);
    const [p0, p1] = h.points;
    expect(p0.session).toBe('weekend');
    expect(p0.reference).toBe('400');
    expect(p0.listings.map((l) => l.symbol)).toEqual(['TSLA', 'TSLAon']);
    const on0 = p0.listings.find((l) => l.symbol === 'TSLAon')!;
    expect(on0.issuer).toBe('ondo');
    expect(on0.buyPerShare).toBe('414');
    expect(on0.sellPerShare).toBe('398');
    expect(on0.buyVsRefBps).toBe(350);
    expect(on0.sellVsRefBps).toBe(-50);
    expect(on0.maxAbsBuyVsRefBps).toBe(400);
    const on1 = p1.listings.find((l) => l.symbol === 'TSLAon')!;
    expect(on1.buyPerShare).toBe('404');
    expect(on1.buyVsRefBps).toBe(100);
    expect(on1.maxAbsBuyVsRefBps).toBe(100);
  });

  test('1m interval and weekday session', async () => {
    const h = await getPremiumHistory({ ticker: 'TSLA', from: '2026-03-09T13:00:00Z', to: '2026-03-09T15:00:00Z', interval: '1m' });
    expect(h.points.length).toBe(3);
    expect(h.points.every((p) => p.session === 'regular')).toBe(true);
    const tsla = h.points[0].listings.find((l) => l.symbol === 'TSLA')!;
    expect(tsla.buyPerShare).toBe('400.4');
    expect(tsla.buyVsRefBps).toBe(10);
    expect(tsla.sellVsRefBps).toBe(-10);
  });

  test('stale board references are not recorded as historical market prices', async () => {
    const b = board('2026-03-10T16:00:00Z', [401, 399], [402, 398]);
    b.rows = [b.rows[0]];
    b.rows[0].ticker = 'QQQ';
    b.rows[0].reference = { ...b.rows[0].reference!, staleSeconds: 901 };
    for (const l of b.rows[0].listings) {
      l.buyVsRefBps = null;
      l.sellVsRefBps = null;
    }
    await recordBoardSnapshot(b);
    const history = await getPremiumHistory({ ticker: 'QQQ', from: '2026-03-10T16:00:00Z', to: '2026-03-10T16:01:00Z', interval: '1m' });
    expect(history.points[0].reference).toBeNull();
    expect(history.points[0].listings[0].buyPerShare).toBe('401');
  });

  test('a 1d bucket spanning the week covers both sessions', async () => {
    const h = await getPremiumHistory({ ticker: 'TSLA', from: '2026-03-08T00:00:00Z', to: '2026-03-16T00:00:00Z' });
    expect(h.interval).toBe('1h'); // auto: 8 days
    expect(h.points.map((p) => p.t)).toEqual(['2026-03-09T14:00:00.000Z', '2026-03-14T15:00:00.000Z']);
    const d1 = await getPremiumHistory({ ticker: 'TSLA', from: '2026-03-01T00:00:00Z', to: '2026-03-31T00:00:00Z' });
    expect(d1.interval).toBe('1d'); // auto: 30 days
    expect(d1.points.length).toBe(2);
    const sat = d1.points[1].listings.find((l) => l.symbol === 'TSLAon')!;
    expect(sat.buyVsRefBps).toBe(266.7);
    expect(sat.maxAbsBuyVsRefBps).toBe(400);
  });

  test('interval auto choice, cap and defaults', async () => {
    const short = await getPremiumHistory({ ticker: 'TSLA', from: '2026-03-14T00:00:00Z', to: '2026-03-14T20:00:00Z' });
    expect(short.interval).toBe('5m');
    // 30 days at 1m would be 43,200 points: widened to 1h (720)
    const capped = await getPremiumHistory({ ticker: 'TSLA', from: '2026-03-01T00:00:00Z', to: '2026-03-31T00:00:00Z', interval: '1m' });
    expect(capped.interval).toBe('1h');
    const dflt = await getPremiumHistory({ ticker: 'TSLA' });
    expect(dflt.interval).toBe('1h');
    expect(Date.parse(dflt.to) - Date.parse(dflt.from)).toBe(7 * 86_400_000);
    expect(dflt.points).toEqual([]);
  });

  test('bad ranges and unknown tickers are refused', async () => {
    await expect(getPremiumHistory({ ticker: 'MSFT' })).rejects.toThrow(/Unknown or disabled ticker "MSFT"/);
    await expect(getPremiumHistory({ ticker: '' })).rejects.toThrow(/Unknown or disabled ticker/);
    await expect(getPremiumHistory({ ticker: 'TSLA', from: 'yesterday' })).rejects.toThrow(/not a valid timestamp/);
    await expect(getPremiumHistory({ ticker: 'TSLA', from: '2026-03-02T00:00:00Z', to: '2026-03-01T00:00:00Z' })).rejects.toThrow(/before/);
    await expect(getPremiumHistory({ ticker: 'TSLA', interval: '2h' as any })).rejects.toThrow(/Interval/);
  });
});

describe('getPremiumStats', () => {
  test('per symbol and per session', async () => {
    const s = await getPremiumStats('TSLA', 3650);
    expect(s.ticker).toBe('TSLA');
    expect(s.symbols.map((x) => x.symbol)).toEqual(['TSLA', 'TSLAon']);

    const on = s.symbols.find((x) => x.symbol === 'TSLAon')!;
    expect(on.issuer).toBe('ondo');
    expect(Object.keys(on.sessions).sort()).toEqual(['regular', 'weekend']);

    const wk = on.sessions.weekend!;
    expect(wk.samples).toBe(3);
    expect(wk.buyVsRefBps).toEqual({ avg: 266.7, min: 100, max: 400 });
    expect(wk.sellVsRefBps).toEqual({ avg: -50, min: -50, max: -50 });
    // spreads: 412/398, 416/398, 404/398
    const spread = ([412, 416, 404].map((b) => (b / 398 - 1) * 10_000).reduce((a, b) => a + b) / 3);
    expect(wk.avgSpreadBps).toBe(Math.round(spread * 10) / 10);
    expect(wk.largestDeviation).toEqual({ ts: '2026-03-14T15:01:00.000Z', bps: 400, side: 'buy', session: 'weekend' });

    const reg = on.sessions.regular!;
    expect(reg.samples).toBe(3);
    expect(reg.buyVsRefBps).toEqual({ avg: 25, min: 25, max: 25 });
    expect(reg.sellVsRefBps).toEqual({ avg: -25, min: -25, max: -25 });
    expect(reg.avgSpreadBps).toBe(50.1);
    expect(reg.largestDeviation?.session).toBe('regular');
    expect(Math.abs(reg.largestDeviation!.bps)).toBe(25);

    expect(on.overall.samples).toBe(6);
    expect(on.overall.buyVsRefBps).toEqual({ avg: 145.8, min: 25, max: 400 });
    expect(on.overall.largestDeviation).toEqual(wk.largestDeviation);

    const rh = s.symbols.find((x) => x.symbol === 'TSLA')!;
    expect(rh.sessions.weekend!.buyVsRefBps.avg).toBe(25);
    expect(rh.sessions.regular!.buyVsRefBps.avg).toBe(10);
  });

  test('window excludes old data; unknown ticker throws', async () => {
    const s = await getPremiumStats('TSLA', 1);
    expect(s.symbols).toEqual([]);
    expect(s.days).toBe(1);
    await expect(getPremiumStats('XYZ')).rejects.toThrow(/Unknown or disabled ticker/);
  });

  test('one-sided zero deviation is attributed correctly and future observations are excluded', async () => {
    const now = new Date();
    const b = board(now.toISOString(), [400, 400], [400, 400]);
    b.rows = [{ ticker: 'QQQ', name: 'QQQ', reference: b.rows[0].reference, crossIssuerBuyGapBps: null, error: null,
      listings: [listing('QQQ', 'robinhood', null, 400)] }];
    await recordBoardSnapshot(b);
    const future = structuredClone(b);
    future.asOf = new Date(now.getTime() + 86_400_000).toISOString();
    future.rows[0].listings[0].sellVsRefBps = 999;
    await recordBoardSnapshot(future);
    const stats = await getPremiumStats('QQQ', 1);
    expect(stats.symbols[0].overall.samples).toBe(1);
    expect(stats.symbols[0].overall.largestDeviation).toMatchObject({ side: 'sell', bps: 0 });
  });
});

describe('pruneHistory', () => {
  test('deletes only rows older than the retention window', async () => {
    expect(await recordBoardSnapshot(board('2020-01-06T15:00:00Z', [401, 399], [402, 398]))).toBe(3);
    const before = (await d.query(`SELECT count(*)::int AS n FROM premium_obs`))[0].n;
    // retain everything since 2026-01-01
    const retain = Math.ceil((Date.now() - Date.parse('2026-01-01T00:00:00Z')) / 86_400_000);
    expect(await pruneHistory(retain)).toBe(3);
    const after = (await d.query(`SELECT count(*)::int AS n FROM premium_obs`))[0].n;
    expect(after).toBe(before - 3);
    expect(await pruneHistory(retain)).toBe(0);
    await expect(pruneHistory(0)).rejects.toThrow();
  });

  test('the information service keeps a leap year of price history and still removes older samples', async () => {
    const now = Date.now();
    const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
    for (const days of [371, 366]) {
      await recordBoardSnapshot(board(ago(days), [422, 421], [424, 423]));
    }
    await pruneHistory(INFORMATION_HISTORY_DAYS);
    const history = await getPremiumHistory({ ticker: 'TSLA', interval: '1d', from: ago(372), to: ago(365) });
    expect(history.points.map(p => p.t.slice(0, 10))).toEqual([ago(366).slice(0, 10)]);
  });
});
