import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { dailyRanking, type DailyGap } from '../../src/history/gap-model';
import { DailyGaps } from '../src/dashboard/DailyGapIndex';
import { gapCsv } from '../src/dashboard/gapCsv';

const row: DailyGap = {
  day: '2026-12-20', ticker: 'BRK.B', symbol: 'BRK.Bon', issuer: 'ondo', side: 'buy',
  median: -1.025, low: -14.125, high: 23.005, samples: 237, last: '2026-12-20T03:24:15.233Z',
};

test('exports only selected rows in display order with exact numeric gaps, units and UTC times', () => {
  const rows: DailyGap[] = [row, { ...row, ticker: 'BRK' }, { ...row, side: 'sell' },
    { ...row, day: '2026-12-19', last: '2026-12-19T03:24:15Z' },
    { ...row, symbol: 'BRK.B', issuer: 'robinhood', median: 7.444 }];
  const csv = gapCsv(dailyRanking(rows, row.day, 'buy', 'premium', 'BRK.B'));
  expect(csv).toBe([
    'day_utc,ticker,symbol,issuer,side,median,low,high,samples,last_observation_utc,units',
    '"2026-12-20","BRK.B","BRK.B","robinhood","buy",7.444,-14.125,23.005,237,"2026-12-20T03:24:15.233Z","bps"',
    '"2026-12-20","BRK.B","BRK.Bon","ondo","buy",-1.025,-14.125,23.005,237,"2026-12-20T03:24:15.233Z","bps"', '',
  ].join('\r\n'));
});

test('doubles quotes and keeps embedded delimiters inside a single text cell', () => {
  expect(gapCsv([{ ...row, symbol: 'ABC",DEF;G' }])).toContain(',"ABC"",DEF;G",');
});

test('refuses unsafe labels anywhere in a batch without altering financial identifiers', () => {
  for (const symbol of ['=1', '＋2', '－1', '＝1', '＠1', '@a', ' -1', '\tA', 'A\rB', 'B\nC', '\u200b+1', '\uFEFF=1', '\u00a0+1']) {
    expect(() => gapCsv([row, { ...row, symbol }])).toThrow('Unsafe label');
  }
  expect(() => gapCsv([{ ...row, ticker: '-1' }])).toThrow();
  expect(() => gapCsv([{ ...row, median: Infinity }])).toThrow();
});

test('makes no empty file, disables an empty selection and reports its size when available', () => {
  expect(gapCsv([])).toBeNull();
  const view = (rows: DailyGap[]) => renderToStaticMarkup(<DailyGaps data={{ rows, asOf: row.last }}/>);
  expect(view([])).not.toContain('Export CSV');
  expect(view([{ ...row, side: 'sell' }])).toContain('No rows to export');
  expect(view([row])).toContain('Download gaps in basis points');
});
