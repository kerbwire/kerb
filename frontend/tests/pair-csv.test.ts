import { expect, test } from 'bun:test';
import { type Observation, type Pair } from '../src/dashboard/HistoryPair';
import { pairCsv, type PairHistory } from '../src/dashboard/pairCsv';

const keys: Pair = ['robinhood:BRK.B', 'ondo:BRK.Bon'];
function sample(i: number, a?: string, b?: string): Observation {
  const time = Date.UTC(2026, 11, 20, 0, i * 5);
  const point: Observation = { time, iso: new Date(time).toISOString(), values: new Map() };
  [a,b].forEach((raw,j) => {
    if (raw) point.values.set(keys[j], { raw, price: Number(raw) });
  });
  return point;
}
const data: PairHistory = {
  ticker: 'BRK.B', interval: '5m', side: 'sell', keys,
  observations: [sample(3, undefined, '7.0'), sample(1), sample(2, '8.0000', '0'), sample(0, '8.01', '8.00')],
};

test('one chronological UTC row per displayed interval with exact prices, listing identities and blank gaps', () => {
  const identity = '"5m","BRK.B","sell","robinhood","BRK.B","ondo","BRK.Bon"';
  expect(pairCsv(data)).toBe([
    'interval_start_utc,interval,ticker,side,base_issuer,base_symbol,second_issuer,second_symbol,base_usd_per_share,second_usd_per_share,second_minus_base_usd_per_share',
    '"2026-12-20T00:00:00.000Z",' + identity + ',8.01,8.00,-0.01',
    '"2026-12-20T00:05:00.000Z",' + identity + ',,,',
    '"2026-12-20T00:10:00.000Z",' + identity + ',8.0000,,',
    '"2026-12-20T00:15:00.000Z",' + identity + ',,7.0,', '',
  ].join('\r\n'));
  expect(data.observations[0].iso).toContain('00:15:00');
});

test('uses decimal strings beyond floating-point precision and reverses the signed difference', () => {
  const a = '100.000000000000000001', b = '100.000000000000000002';
  const view = { ...data, observations: [sample(0,a,b), sample(1,'1','1.00')] };
  expect(pairCsv(view)).toContain(a + ',' + b + ',+0.000000000000000001\r\n');
  expect(pairCsv(view)).toContain(',1,1.00,0\r\n');
  expect(pairCsv({ ...view, keys: [keys[1],keys[0]] })).toContain(
    '"ondo","BRK.Bon","robinhood","BRK.B",' + b + ',' + a + ',-0.000000000000000001\r\n');
  const tiny = '0.' + '0'.repeat(55) + '1';
  expect(pairCsv({ ...data, observations: [sample(0,tiny,'1')] })).toContain(',+0.' + '9'.repeat(56) + '\r\n');
});

test('refuses absent pairs, same issuers and malformed prices', () => {
  for (const observations of [[], [sample(0,'1'),sample(1,undefined,'2')], [sample(0,'=1','3'),sample(1,'0','4')]]) {
    expect(pairCsv({ ...data, observations })).toBeNull();
  }
  expect(pairCsv({ ...data, keys: [keys[0],keys[0]] })).toBeNull();
});

test('quotes identifiers and rejects spreadsheet controls, formulas and ambiguous identities', () => {
  const point = sample(0,'4','5');
  const key = 'ondo:AB",CD';
  point.values.set(key, point.values.get(keys[1])!);
  expect(pairCsv({ ...data, keys: [keys[0],key], observations: [point] })).toContain('"AB"",CD",4,5,+1');
  for (const label of ['=1',' ＠a','＋1','-1','−1','\n1','a\rb','\u200b=1','\t1','\u00a0+1']) {
    expect(() => pairCsv({ ...data, ticker: label })).toThrow();
    expect(() => pairCsv({ ...data, keys: [keys[0],'ondo:' + label] })).toThrow();
    expect(() => pairCsv({ ...data, keys: [label + ':BRK.B',keys[1]] })).toThrow();
  }
  expect(() => pairCsv({ ...data, keys: [keys[0],'ondo:ambiguous:BRK.B'] })).toThrow();
});
