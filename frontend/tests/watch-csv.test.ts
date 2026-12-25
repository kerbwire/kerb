import { expect, test } from 'bun:test';
import type { Asset } from '../../src/client';
import type { DirectoryMark } from '../src/dashboard/DirectoryControls';
import { watchRows } from '../src/dashboard/watchPrices';
import { watchCsv } from '../src/dashboard/watchCsv';

const snapshot = new Date('2027-01-01T00:00:00Z');
const time = '2026-12-31T23:59:59.123456Z';
const assets = ['AAPL', 'SPY', 'XAU', 'syrupUSDC', 'AMZN', 'TSLA', 'META', 'BRK.B'].map(ticker =>
  ({ ticker, name: 'Private name', listings: [], isin: 'private', referenceOnly: ticker === 'BRK.B' } as Asset));
const marks: DirectoryMark[] = [
  { label: 'private', time, value: '0.0000000000001' },
  { label: 'ETF', time: '2027-01-01T01:00:00+01:00', value: '140.485000000000000017' },
  { label: 'Gold', status: 'View quotes' }, { label: 'Credit', status: 'View quotes' },
  { label: 'Old', status: 'Stale', time, value: '100' }, { label: 'Waiting', status: 'Loading' },
  { label: 'Missing' }, { label: 'Paused', status: 'Halted', time },
];
const markFor = (a: Asset) => marks[assets.indexOf(a)];

test('visible Watchlist CSV follows the displayed sort and raw USD values with separate UTC times', () => {
  const { ordered } = watchRows(assets, 'With price', 'Highest price', markFor);
  expect(watchCsv(ordered, snapshot)).toBe([
    'snapshot_utc,ticker,asset_type,reference_status,reference_usd,reading_utc',
    '2027-01-01T00:00:00.000Z,"SPY","ETF","available",140.485000000000000017,2027-01-01T00:00:00.000Z',
    '2027-01-01T00:00:00.000Z,"AAPL","Stock","available",0.0000000000001,' + time, '',
  ].join('\r\n'));
  expect(watchCsv([], snapshot)).toBeNull();
});

test('missing marks keep their exact status and only their own timestamps', () => {
  const { ordered } = watchRows(assets, 'Without price', 'Saved order', markFor);
  expect(watchCsv(ordered, snapshot)!.split('\r\n').slice(1,-1).map(line => line.slice(25))).toEqual([
    '"XAU","Gold","view_quotes",,', '"syrupUSDC","Credit","view_quotes",,',
    '"AMZN","Stock","stale",,' + time, '"TSLA","Stock","loading",,',
    '"META","Stock","unavailable",,', '"BRK.B","Share","halted",,' + time,
  ]);
});

test('unsafe labels, malformed measurements and ambiguous dates cannot enter the file', () => {
  const rows = watchRows(assets, 'With price', 'Saved order', markFor).ordered;
  for (const ticker of ['+X', ' @1', '＝1', 'bad\nlabel', '0x' + 'f'.repeat(40)]) {
    expect(() => watchCsv([{ ...rows[0], ticker, item: { ...rows[0].item, ticker } }], snapshot)).toThrow();
  }
  for (const value of ['0', '1+2', 'Infinity', '-1', '=1', 'NaN']) {
    expect(() => watchCsv([{ ...rows[0], mark: { label: '', value } }], snapshot)).toThrow();
  }
  expect(() => watchCsv([{ ...rows[0], mark: { ...rows[0].mark, time: '2026-01-01' } }], snapshot)).toThrow();
});
