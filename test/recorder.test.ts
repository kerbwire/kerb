import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { connect, migrate, setDbForTests, type Db } from '../src/db/db';
import { getPremiumHistory, recordBoardSnapshot } from '../src/history/history';
import { runRecorder } from '../src/history/recorder';
import * as boardModule from '../src/quote/board';
import type { Board } from '../src/quote/board';

let database: Db;

beforeAll(async () => {
  database = await connect('memory');
  await migrate(database);
  setDbForTests(database);
});

afterAll(async () => { await database.close(); });

function board(asOf: string, buy: string): Board {
  return {
    asOf, probeUsd: '100', note: 'fixture', rows: [{
      ticker: 'TSLA', name: 'Tesla', error: null, crossIssuerBuyGapBps: null,
      reference: { source: 'fixture', basis: 'per_share', bid: '399', ask: '401', mid: '400', generatedAt: asOf, staleSeconds: 1 },
      listings: [{
        listingId: 'rhc:tsla', symbol: 'TSLA', issuer: 'robinhood', sharesPerToken: '1',
        buyPerShare: buy, sellPerShare: '398', spreadBps: 150, buyVsRefBps: 100,
        sellVsRefBps: -50, flags: [], unavailable: null,
      }],
    }],
  };
}

const iso = (ms: number) => new Date(ms).toISOString();

async function points(from: number, to: number) {
  return (await getPremiumHistory({ ticker: 'TSLA', from: iso(from), to: iso(to), interval: '1m' })).points;
}

describe('history recorder', () => {
  test('samples until stopped and prunes only expired observations', async () => {
    const minute = Math.floor(Date.now() / 60_000) * 60_000;
    const old = minute - 181 * 86_400_000;
    const retained = minute - 179 * 86_400_000;
    await recordBoardSnapshot(board(iso(old), '390'));
    await recordBoardSnapshot(board(iso(retained), '395'));

    const controller = new AbortController();
    let samples = 0;
    const getBoard = spyOn(boardModule, 'getBoard').mockImplementation(async () => {
      samples++;
      if (samples === 3) controller.abort();
      const asOf = samples === 3 ? minute + 72_000 : minute + samples * 12_000;
      return board(iso(asOf), samples === 1 ? '404' : samples === 2 ? '406' : '408');
    });
    try {
      await runRecorder(controller.signal, 1);
      expect(samples).toBe(3);
      expect(await points(old, old + 60_000)).toEqual([]);
      expect((await points(retained, retained + 60_000))[0].listings[0].buyPerShare).toBe('395');
      const recorded = await points(minute, minute + 120_000);
      expect(recorded.map((point) => ({ t: point.t, reference: point.reference, listing: point.listings[0] }))).toEqual([
        { t: iso(minute), reference: '400', listing: { symbol: 'TSLA', issuer: 'robinhood', buyPerShare: '404', sellPerShare: '398', buyVsRefBps: 100, sellVsRefBps: -50, maxAbsBuyVsRefBps: 100 } },
        { t: iso(minute + 60_000), reference: '400', listing: { symbol: 'TSLA', issuer: 'robinhood', buyPerShare: '408', sellPerShare: '398', buyVsRefBps: 100, sellVsRefBps: -50, maxAbsBuyVsRefBps: 100 } },
      ]);
    } finally {
      controller.abort();
      getBoard.mockRestore();
    }
  });

  test('continues after a failed snapshot and does not start when already stopped', async () => {
    const minute = Math.floor(Date.now() / 60_000) * 60_000 + 180_000;
    const controller = new AbortController();
    let samples = 0;
    const getBoard = spyOn(boardModule, 'getBoard').mockImplementation(async () => {
      samples++;
      if (samples === 1) throw new Error('board unavailable');
      controller.abort();
      return board(iso(minute), '410');
    });
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await runRecorder(controller.signal, 1);
      expect(samples).toBe(2);
      expect((await points(minute, minute + 60_000))[0].listings[0].buyPerShare).toBe('410');
      await runRecorder(controller.signal, 1);
      expect(samples).toBe(2);
    } finally {
      controller.abort();
      getBoard.mockRestore();
      log.mockRestore();
    }
  });
});
