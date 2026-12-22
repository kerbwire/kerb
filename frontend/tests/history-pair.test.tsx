import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { HistoryPair, changePair, initialPair, pairDifference, pairTimeline, type Observation, type Pair } from '../src/dashboard/HistoryPair';

const keys: Pair = ['robinhood:AAPL', 'ondo:AAPLon'];
const choices = keys.map((key,i) => ({ key, label: i ? 'Ondo GM AAPLon buy' : 'Robinhood AAPL buy', className: 'line' }));
function sample(time: number, a?: string, b?: string): Observation {
  const point: Observation = { time, iso: new Date(time).toISOString(), values: new Map() };
  [a, b].forEach((raw,i) => { if (raw) point.values.set(keys[i], { raw, price: Number(raw) }); });
  return point;
}

test('uses only different issuers and permits reversing a pair without a third series', () => {
  expect(initialPair([])).toBeNull();
  expect(initialPair([choices[0], { ...choices[0], key: 'robinhood:OTHER' }])).toBeNull();
  expect(initialPair(choices)).toEqual(keys);
  expect(changePair(keys, 1, keys[0])).toEqual([keys[1], keys[0]]);
  expect(changePair(keys, 0, 'xstocks:AAPLx')).toEqual(['xstocks:AAPLx', keys[1]]);
});

test('reports second minus first in dollars per share and relative to the first', () => {
  const point = sample(0, '80.0', '100');
  expect(pairDifference(point, keys)).toEqual({ usd: '+$20.00', percent: '+25.000%' });
  expect(pairDifference(point, [keys[1], keys[0]])).toEqual({ usd: '−$20.00', percent: '−20.000%' });
  expect(pairDifference(sample(0, '100', '100'), keys)).toEqual({ usd: '$0.00', percent: '0.000%' });
  expect(pairDifference(sample(0, '100.00000001', '100.00000002'), keys)?.usd).toBe('+$0.00000001');
  expect(pairDifference(sample(0, '100', '100.00000001'), keys)?.percent).toBe('+0.00000001%');
});

test('retains empty bins and never pairs prices from neighboring observations', () => {
  const start = Date.parse('2026-12-20T00:00:00Z');
  for (const step of [60000, 300000, 3600000, 86400000]) {
    const points = [sample(start, '85'), sample(start + 2*step, undefined, '90'), sample(start + 3*step, '85', '91')];
    const timeline = pairTimeline(points, start + 1, start + 4*step, step)!;
    expect(timeline.map(p => p.time)).toEqual([start, start + step, start + 2*step, start + 3*step]);
    expect(timeline.slice(0, 3).map(p => pairDifference(p,keys))).toEqual([null, null, null]);
    expect(pairDifference(timeline[3],keys)?.usd).toBe('+$6.00');
    expect(timeline[1].values.size).toBe(0);
    expect(points).toHaveLength(3);
  }
  expect(pairTimeline([], 0, 1e15, 60000)).toBeNull();
});

test('rejects malformed or zero prices and leaves a missing quote visibly unpaired', () => {
  for (const a of ['0', '-2', 'Infinity', 'NaN', '1x', undefined]) {
    expect(pairDifference(sample(0, a, '12'), keys)).toBeNull();
  }
  const view = { choices, keys, select: () => {} };
  const html = renderToStaticMarkup(<HistoryPair view={view} sample={sample(0, '80')}/>);
  expect(html).toContain('Base issuer');
  expect(html).toContain('Second issuer');
  expect(html).toContain('No sample');
  expect(html).toContain('No pair');
  expect(html).not.toContain('%');
});
