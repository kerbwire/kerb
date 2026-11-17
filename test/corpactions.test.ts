import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { connect, migrate, setDbForTests, type Db } from '../src/db/db';
import { CorpActionsError, getCorporateActions, resetCorpActionsCache } from '../src/corpactions/corpactions';
import fixture from './fixtures/rhj-corporate-actions.json';

// Setup enables AAPL, NVDA, TSLA, SPY, QQQ. The fixture also holds CEG, SHY, INTU (actions) and META, CEG (assets).
const CA_URL = 'https://api.robinhood.com/rhj/corporate-actions';
const ASSETS_URL = 'https://api.robinhood.com/rhj/assets';

const realFetch = globalThis.fetch;
let calls: string[] = [];
let down = false;

function assetsWithPending() {
  const j = structuredClone(fixture.assets) as { assets: any[] };
  const by = (s: string) => j.assets.find((a) => a.tokenSymbol === s)!;
  by('TSLA').pendingMultiplier = '1.0042';                     // enabled -> upcoming multiplier_change
  by('AAPL').pendingMultiplier = by('AAPL').currentMultiplier; // same as current -> ignored
  by('META').pendingMultiplier = '1.01';                       // not enabled in tests -> filtered out
  return j;
}

function stubFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    if (down) throw new TypeError('fetch failed: connect ECONNREFUSED');
    if (url === CA_URL) return Response.json(fixture.corporateActions);
    if (url === ASSETS_URL) return Response.json(assetsWithPending());
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

let d: Db;

async function obs(ts: string, ticker: string, symbol: string, issuer: string, spt: string | null) {
  await d.query(
    `INSERT INTO premium_obs (ts, ticker, symbol, issuer, shares_per_token, session) VALUES ($1, $2, $3, $4, $5, 'regular')`,
    [ts, ticker, symbol, issuer, spt],
  );
}

beforeAll(async () => {
  d = await connect('memory');
  await migrate(d);
  setDbForTests(d);
  // TSLA (Robinhood): multiplier 1 -> 1.0005 at 2026-10-20T14:00Z
  await obs('2026-10-20T13:58:00Z', 'TSLA', 'TSLA', 'robinhood', '1');
  await obs('2026-10-20T13:59:00Z', 'TSLA', 'TSLA', 'robinhood', '1');
  await obs('2026-10-20T14:00:00Z', 'TSLA', 'TSLA', 'robinhood', '1.0005');
  await obs('2026-10-20T14:01:00Z', 'TSLA', 'TSLA', 'robinhood', '1.0005');
  // TSLAon (Ondo): sValue 1.1 -> 1.1033 at 2026-10-21T14:00Z
  await obs('2026-10-21T13:59:00Z', 'TSLA', 'TSLAon', 'ondo', '1.1');
  await obs('2026-10-21T14:00:00Z', 'TSLA', 'TSLAon', 'ondo', '1.1033');
  // SPY (Robinhood): change on the day of the fixture's completed SPY dividend (2026-10-30)
  await obs('2026-10-30T14:59:00Z', 'SPY', 'SPY', 'robinhood', '1.0010');
  await obs('2026-10-30T15:00:00Z', 'SPY', 'SPY', 'robinhood', '1.0017');
  // AAPL: relative change ~1e-16 (noise) -> ignored
  await obs('2026-10-22T14:00:00Z', 'AAPL', 'AAPL', 'robinhood', '1.000566080061092436');
  await obs('2026-10-22T14:01:00Z', 'AAPL', 'AAPL', 'robinhood', '1.000566080061092436000000000000001');
  // NVDA: a missing reading in between is not a change
  await obs('2026-10-23T14:00:00Z', 'NVDA', 'NVDA', 'robinhood', '1.0007');
  await obs('2026-10-23T14:01:00Z', 'NVDA', 'NVDA', 'robinhood', null);
  await obs('2026-10-23T14:02:00Z', 'NVDA', 'NVDA', 'robinhood', '1.0007');
  // CEG is not an enabled ticker -> ignored
  await obs('2026-10-24T14:00:00Z', 'CEG', 'CEG', 'robinhood', '1');
  await obs('2026-10-24T14:01:00Z', 'CEG', 'CEG', 'robinhood', '1.01');
});

beforeEach(() => {
  resetCorpActionsCache();
  calls = [];
  down = false;
  stubFetch();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  resetCorpActionsCache();
});

describe('getCorporateActions', () => {
  test('maps a Robinhood cash dividend for an enabled ticker', async () => {
    const r = await getCorporateActions();
    expect(r.warnings).toEqual([]);
    expect(Number.isNaN(Date.parse(r.asOf))).toBe(false);
    const aapl = r.events.find((e) => e.source === 'robinhood_api' && e.ticker === 'AAPL')!;
    expect(aapl).toMatchObject({
      symbol: 'AAPL',
      issuer: 'robinhood',
      kind: 'cash_dividend',
      status: 'in_progress',
      date: '2026-11-16',
      source: 'robinhood_api',
    });
    expect(aapl.id.startsWith('0x')).toBe(true);
    expect(aapl.details).toMatchObject({
      apiType: 'CORPORATE_ACTION_TYPE_CASH_DIVIDEND',
      apiStatus: 'CORPORATE_ACTION_STATUS_IN_PROGRESS',
      ratePerShare: '0.27',
      underlyingSymbol: 'AAPL',
      cashDividend: { underlyingSymbol: 'AAPL', rate: '0.27' },
    });
    expect(aapl.explanation).toStartWith(
      "Robinhood token holders: the $0.27 per-share dividend is reinvested by raising the token's multiplier; token balances don't change.",
    );
    expect(aapl.explanation).toContain("Ondo's AAPLon tracks total return");

    const spy = r.events.find((e) => e.source === 'robinhood_api' && e.ticker === 'SPY')!;
    expect(spy.status).toBe('completed');
    expect(spy.date).toBe('2026-10-30');
    expect(spy.explanation).toContain('$1.888834 per-share dividend was reinvested');
    expect(r.events.find((e) => e.source === 'robinhood_api' && e.ticker === 'QQQ')?.status).toBe('completed');
  });

  test('filters out tickers that are not enabled', async () => {
    const r = await getCorporateActions();
    const tickers = new Set(r.events.map((e) => e.ticker));
    for (const t of ['CEG', 'SHY', 'INTU', 'META']) expect(tickers.has(t)).toBe(false);
    for (const e of r.events) expect(['AAPL', 'NVDA', 'TSLA', 'SPY', 'QQQ']).toContain(e.ticker);
    expect(r.events.filter((e) => e.source === 'robinhood_api').map((e) => e.ticker).sort()).toEqual(['AAPL', 'QQQ', 'SPY']);
  });

  test('pending multiplier becomes an upcoming multiplier_change, listed first', async () => {
    const r = await getCorporateActions();
    const pending = r.events.filter((e) => e.source === 'robinhood_asset_pending');
    expect(pending).toHaveLength(1);
    const p = pending[0];
    expect(p).toMatchObject({ ticker: 'TSLA', symbol: 'TSLA', issuer: 'robinhood', kind: 'multiplier_change', status: 'upcoming', date: null });
    expect(p.details).toMatchObject({ currentMultiplier: '1.000000000000000000', pendingMultiplier: '1.0042', changePct: 0.42 });
    expect(p.explanation).toContain('from 1 to 1.0042 shares per token (+0.42%)');
    expect(r.events[0]).toEqual(p);
  });

  test('invalid pending multipliers and impossible process dates do not become facts', async () => {
    const assets = assetsWithPending();
    assets.assets.find((a) => a.tokenSymbol === 'TSLA')!.pendingMultiplier = '0';
    const actions = structuredClone(fixture.corporateActions);
    actions.corpActions.find((a) => a.tokenSymbol === 'AAPL')!.processDate = { year: 2026, month: 2, day: 30 };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      return Response.json(url === CA_URL ? actions : assets);
    }) as typeof fetch;
    const result = await getCorporateActions();
    expect(result.events.some((e) => e.source === 'robinhood_asset_pending' && e.ticker === 'TSLA')).toBe(false);
    expect(result.events.find((e) => e.source === 'robinhood_api' && e.ticker === 'AAPL')?.date).toBeNull();
  });

  test('does not attribute another chain’s deployment by symbol or address', async () => {
    const actions = structuredClone(fixture.corporateActions);
    const aapl = actions.corpActions.find((a) => a.tokenSymbol === 'AAPL')!;
    aapl.deployments[0].chainId = 1;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      return Response.json(url === CA_URL ? actions : assetsWithPending());
    }) as typeof fetch;
    const result = await getCorporateActions({ ticker: 'AAPL' });
    expect(result.events.some((e) => e.source === 'robinhood_api')).toBe(false);
  });

  test('observed shares-per-token changes for both issuers', async () => {
    const r = await getCorporateActions();
    const observed = r.events.filter((e) => e.source === 'kerb_observed');
    expect(observed.map((e) => e.symbol)).toEqual(['SPY', 'TSLAon', 'TSLA']); // newest first; AAPL noise, NVDA gap, CEG ignored

    const rh = observed.find((e) => e.symbol === 'TSLA')!;
    expect(rh).toMatchObject({ ticker: 'TSLA', issuer: 'robinhood', kind: 'multiplier_change', status: 'observed', date: '2026-10-20T14:00:00.000Z' });
    expect(rh.details).toMatchObject({ from: '1', to: '1.0005', changePct: 0.05, previousObservedAt: '2026-10-20T13:59:00.000Z' });
    expect(rh.explanation).toContain("multiplier (shares per token) rise from 1 to 1.0005 (+0.05%)");
    expect(rh.explanation).toContain("token balances don't change");

    const on = observed.find((e) => e.symbol === 'TSLAon')!;
    expect(on).toMatchObject({ ticker: 'TSLA', issuer: 'ondo', kind: 'shares_per_token_change', status: 'observed', date: '2026-10-21T14:00:00.000Z' });
    expect(on.details).toMatchObject({ from: '1.1', to: '1.1033', changePct: 0.3 });
    expect(on.explanation).toContain('sValue');
    expect(on.explanation).toContain('total return');

    const spy = observed.find((e) => e.symbol === 'SPY')!;
    expect(spy.details.possiblyRelatedActionId).toBe(r.events.find((e) => e.source === 'robinhood_api' && e.ticker === 'SPY')!.id);
    expect(spy.explanation).toContain('$1.888834 SPY dividend');
  });

  test('sorted upcoming first, then newest first', async () => {
    const r = await getCorporateActions();
    expect(r.events.map((e) => `${e.ticker}:${e.source}:${e.date}`)).toEqual([
      'TSLA:robinhood_asset_pending:null',
      'AAPL:robinhood_api:2026-11-16',
      'SPY:kerb_observed:2026-10-30T15:00:00.000Z',
      'SPY:robinhood_api:2026-10-30',
      'TSLA:kerb_observed:2026-10-21T14:00:00.000Z',
      'TSLA:kerb_observed:2026-10-20T14:00:00.000Z',
      'QQQ:robinhood_api:2026-10-08',
    ]);
  });

  test('ticker filter (case-insensitive, listing symbols accepted)', async () => {
    const t = await getCorporateActions({ ticker: 'tsla' });
    expect(t.events.map((e) => `${e.symbol}:${e.kind}`)).toEqual(['TSLA:multiplier_change', 'TSLAon:shares_per_token_change', 'TSLA:multiplier_change']);
    const on = await getCorporateActions({ ticker: 'TSLAon' });
    expect(on.events).toEqual(t.events);
    const spy = await getCorporateActions({ ticker: 'SPY' });
    expect(spy.events.every((e) => e.ticker === 'SPY')).toBe(true);
    expect(spy.events).toHaveLength(2);
  });

  test('since and limit', async () => {
    const s = await getCorporateActions({ since: '2026-10-21T00:00:00Z' });
    expect(s.events.map((e) => `${e.ticker}:${e.source}`)).toEqual([
      'TSLA:robinhood_asset_pending', // undated upcoming is kept
      'AAPL:robinhood_api',
      'SPY:kerb_observed',
      'SPY:robinhood_api',
      'TSLA:kerb_observed',
    ]);
    // a date-only event counts for the whole day
    const day = await getCorporateActions({ ticker: 'SPY', since: '2026-10-30T18:00:00Z' });
    expect(day.events.map((e) => e.source)).toEqual(['robinhood_api']);

    const l = await getCorporateActions({ limit: 2 });
    expect(l.events.map((e) => e.ticker)).toEqual(['TSLA', 'AAPL']);
    await expect(getCorporateActions({ limit: 0 })).rejects.toThrow(/limit/);
    await expect(getCorporateActions({ since: 'last week' })).rejects.toThrow(/since/);
  });

  test('unknown ticker throws CorpActionsError UNKNOWN_TICKER', async () => {
    let err: unknown;
    try {
      await getCorporateActions({ ticker: 'XYZ' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CorpActionsError);
    expect((err as CorpActionsError).code).toBe('UNKNOWN_TICKER');
    expect(calls).toEqual([]);
  });

  test('Robinhood responses are cached', async () => {
    await getCorporateActions();
    await getCorporateActions({ ticker: 'AAPL' });
    expect(calls.sort()).toEqual([ASSETS_URL, CA_URL]);
  });

  test('Robinhood down: warnings, observed events still returned', async () => {
    down = true;
    const r = await getCorporateActions();
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings.join(' ')).toContain('/corporate-actions');
    expect(r.warnings.join(' ')).toContain('/assets');
    expect(r.events.every((e) => e.source === 'kerb_observed')).toBe(true);
    expect(r.events.map((e) => e.symbol)).toEqual(['SPY', 'TSLAon', 'TSLA']);
    expect(r.events.find((e) => e.symbol === 'SPY')!.details.possiblyRelatedActionId).toBeUndefined();
  });

  test('Robinhood down after a successful fetch: stale data with a warning', async () => {
    await getCorporateActions();
    // Force expiry by pretending the cached data is old.
    const realNow = Date.now;
    Date.now = () => realNow() + 11 * 60_000;
    try {
      down = true;
      const r = await getCorporateActions({ ticker: 'AAPL' });
      expect(r.warnings).toHaveLength(2);
      expect(r.warnings[0]).toContain('using data cached at');
      expect(r.events.some((e) => e.source === 'robinhood_api' && e.ticker === 'AAPL')).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });

  test('unknown action types and statuses are kept generically', async () => {
    const extra = structuredClone(fixture.corporateActions) as { corpActions: any[] };
    const tsla = fixture.assets.assets.find((a) => a.tokenSymbol === 'TSLA')!;
    extra.corpActions.push(
      {
        id: '0xsplit', type: 'CORPORATE_ACTION_TYPE_STOCK_SPLIT', status: 'CORPORATE_ACTION_STATUS_SCHEDULED',
        processDate: { year: 2099, month: 1, day: 2 }, tokenSymbol: 'TSLA', deployments: tsla.deployments,
        details: { stockSplit: { ratio: '3:1' } },
      },
      {
        id: '0xmerger', type: 'CORPORATE_ACTION_TYPE_MERGER', status: 'CORPORATE_ACTION_STATUS_SOMETHING_NEW',
        processDate: { year: 2026, month: 1, day: 5 }, tokenSymbol: 'TSLA', deployments: tsla.deployments,
        details: { merger: { acquirer: 'X' } },
      },
    );
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      return Response.json(url === CA_URL ? extra : fixture.assets);
    }) as typeof fetch;
    const r = await getCorporateActions({ ticker: 'TSLA' });
    const split = r.events.find((e) => e.id === '0xsplit')!;
    expect(split).toMatchObject({ kind: 'stock_split', status: 'upcoming', date: '2099-01-02' });
    expect(split.details).toMatchObject({ stockSplit: { ratio: '3:1' }, apiType: 'CORPORATE_ACTION_TYPE_STOCK_SPLIT' });
    expect(split.explanation).toContain("raising the token's multiplier");
    const other = r.events.find((e) => e.id === '0xmerger')!;
    expect(other).toMatchObject({ kind: 'other', status: 'completed', date: '2026-01-05' });
    expect(other.details).toMatchObject({ merger: { acquirer: 'X' }, apiStatus: 'CORPORATE_ACTION_STATUS_SOMETHING_NEW' });
  });
});
