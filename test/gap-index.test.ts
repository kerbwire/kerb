import { afterAll, beforeAll, expect, test } from 'bun:test';
import { connect, migrate, setDbForTests, type Db } from '../src/db/db';
import { setEnvForTests } from '../src/config/env';
import { gapIndexReader, readGapIndex } from '../src/history/gap-index';
import { dailyRanking } from '../src/history/gap-model';
import { createApp } from '../src/api/app';
import { informationEdge } from '../src/api/information-edge';

let db: Db;
const now = Date.parse('2026-06-08T11:10:00Z');
beforeAll(async () => {
  setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false', TESTER_MODE: 'false', ENABLED_TICKERS: 'AAPL' });
  db = await connect('memory');
  await migrate(db);
  setDbForTests(db);
});
afterAll(async () => {
  // Restore the shared fixture before the next suite reads the enabled tickers.
  setEnvForTests({});
  await db?.close();
});

test('groups paired observations by UTC day, symbol and side, rejecting stale and disabled listings', async () => {
  expect((await readGapIndex(now)).rows.length).toBe(0);
  async function add(minutes: number, gap: number, stale = 3, flags: string[] = [], symbol = 'AAPL') {
    await db.query(`INSERT INTO premium_obs(ts,ticker,symbol,issuer,reference_mid,reference_stale_s,
        buy_per_share,buy_vs_ref_bps,sell_per_share,sell_vs_ref_bps,shares_per_token,session,flags)
      VALUES($1::timestamptz,$2,$3,$4,100,$5,$6,$7,98,-200,1,'regular',$8::text[])`,
      [new Date(now - minutes * 60_000).toISOString(), symbol === 'TSLA' ? 'TSLA' : 'AAPL', symbol,
        symbol === 'AAPLon' ? 'ondo' : 'robinhood', stale, 100 + gap / 100, gap, flags]);
  }
  await add(0, 50); await add(1, -100); await add(2, -25);
  await add(2, 120, 89, [], 'AAPLon');
  await add(3, -900, 90); await add(4, -900, 1, ['TRADING_HALT']);
  await add(5, 999, 1, [], 'FAKE'); await add(6, 111, 1, [], 'TSLA');
  await add(7, 999, 1, ['CORPORATE_ACTION_PENDING']);
  await add(8, 999, 1, ['REFERENCE_SPREAD']);
  await add(1440, 20); await add(7 * 1440, -1); await add(-5, 12);
  const result = await readGapIndex(now);
  expect(result.rows).toHaveLength(6);
  const buy = dailyRanking(result.rows, '2026-06-08', 'buy', 'discount');
  expect(buy[0]).toMatchObject({ median: -25, samples: 3, low: -100, high: 50 });
  expect(buy[1]).toMatchObject({ symbol: 'AAPLon', median: 120, samples: 1 });
  expect(dailyRanking(result.rows, '2026-06-08', 'sell', 'premium')[0].median).toBe(-200);
  expect(dailyRanking(result.rows, '2026-06-08', 'buy', 'premium')[0].symbol).toBe('AAPLon');
  expect(dailyRanking(result.rows, '2026-06-07', 'buy', 'discount', 'AAPL')[0].median).toBe(20);
});

test('shares pending requests, caches for one minute, rolls over at midnight and recovers after a failure', async () => {
  let time = Date.parse('2026-06-08T23:59:57Z'), calls = 0;
  const load = gapIndexReader(async n => {
    if (++calls === 1) throw new Error('reader unavailable');
    return { asOf: new Date(n!).toISOString(), rows: [] };
  }, () => time);
  await expect(load()).rejects.toThrow();
  await Promise.all([load(), load()]);
  time += 1000; await load(); expect(calls).toBe(2);
  time += 2000; await load(); expect(calls).toBe(3);
  time += 60000; await load(); expect(calls).toBe(4);
});

test('the information edge exposes only a bounded read without request-controlled filters', async () => {
  const app = createApp();
  const read = informationEdge(req => app.fetch(req), 'unused', false);
  const url = 'https://example.org/v1/history/gap-index';
  const response = await read(new Request(url));
  expect(response.status).toBe(200);
  expect((await response.json() as { rows: unknown[] }).rows).toBeArray();
  expect((await read(new Request(url + '?from=2025-01-01'))).status).toBe(400);
  expect((await read(new Request(url, { method: 'POST' }))).status).toBe(404);
});
