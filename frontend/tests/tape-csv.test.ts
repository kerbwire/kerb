import { expect, test } from 'bun:test';
import type { AfterHoursTapeRow } from '../src/dashboard/afterHoursModel';
import { tapeCsv } from '../src/dashboard/tapeCsv';

const board = '2026-12-20T12:45:00-05:00';
const exported = new Date('2026-12-20T17:45:03Z');
const row: AfterHoursTapeRow = {
  referenceAgeSec: 5, referenceSource: 'example', bestIssuer: 'example', bestSellPerShare: null,
  tightestSpreadBps: null, savingsPer1k: 0, liveIssuerCount: 2, totalIssuerCount: 2, status: 'premium',
  name: 'Test, "Inc"', ticker: 'TEST', referenceMid: '100', referenceStatus: null,
  referenceGeneratedAt: '2026-12-20T17:44:55Z', bestBuyPerShare: '100.200000000000001',
  bestIssuerName: 'Issuer', bestSymbol: 'Test.One', bestBuyVsRefBps: 20, gapBps: 0, gapQuotes: [], error: 'private error',
};

test('snapshot keeps order, both UTC times, exact prices and table rounding including zero', () => {
  const csv = tapeCsv([row, { ...row, ticker: 'AA', bestBuyVsRefBps: -1.29, gapBps: 4.2 }], board, exported);
  expect(csv?.split('\r\n').slice(1)).toEqual([
    '2026-12-20T17:45:00.000Z,2026-12-20T17:45:03.000Z,"TEST","Test, ""Inc""",100,2026-12-20T17:44:55.000Z,"Available",100.200000000000001,"Issuer","Test.One",+20.0,0.0',
    '2026-12-20T17:45:00.000Z,2026-12-20T17:45:03.000Z,"AA","Test, ""Inc""",100,2026-12-20T17:44:55.000Z,"Available",100.200000000000001,"Issuer","Test.One",-1.3,4.2', '',
  ]);
  expect(tapeCsv([{ ...row, bestBuyVsRefBps: -0.01 }], board, exported)).toEndWith(',0.0,0.0\r\n');
  expect(tapeCsv([], board, exported)).toBeNull();
});

test('withheld references never supply a comparison and absent values stay empty', () => {
  for (const referenceStatus of ['Stale', 'Halted', 'Unavailable'] as const) {
    const csv = tapeCsv([{ ...row, referenceStatus }], board, exported);
    expect(csv).toEndWith(',,2026-12-20T17:44:55.000Z,"' + referenceStatus + '",100.200000000000001,"Issuer","Test.One",,0.0\r\n');
  }
  expect(tapeCsv([{ ...row, referenceGeneratedAt: 'bad', referenceMid: null, bestBuyPerShare: null,
    gapBps: null }], board, exported)).toEndWith(',,,"Unavailable",,,,,\r\n');
});

test('fails the entire download on invalid numbers, unsafe text or invalid board time', () => {
  for (const bad of [{ name: ' ＝1' }, { ticker: '-A' }, { bestIssuerName: '@issuer' }, { bestSymbol: 'A\nB' },
    { referenceMid: '0' }, { bestBuyPerShare: '1,2' }, { bestBuyPerShare: '+1' }, { bestBuyVsRefBps: Infinity },
    { gapBps: NaN }, { gapBps: -2 }]) {
    expect(() => tapeCsv([row, { ...row, ...bad }], board, exported)).toThrow();
  }
  expect(() => tapeCsv([row], 'bad', exported)).toThrow();
});
