import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { HistoryPair, changePair, crossingNavigation, initialPair, pairDifference, pairNavigation, pairSummary, pairTimeline, type Observation, type Pair } from '../src/dashboard/HistoryPair';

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

test('pair steps skip gaps and invalid quotes in both directions without wrapping', () => {
  const points = [sample(0), sample(1, '10', '20'), sample(2, '5'), sample(3, '0', '4'),
    sample(4, '1e3', '9'), sample(5, '10.000000000000001', '10.000000000000002'),
    sample(6, '12', '12'), sample(7, '12', 'NaN')];
  for (const time of [2,3,4]) {
    expect(pairNavigation(points, keys, time)).toEqual({
      previous: points[1], next: points[5], latest: points[6], count: 3,
    });
  }
  expect(pairNavigation(points, keys, 0).next).toBe(points[1]);
  expect(pairNavigation(points, keys, 1).previous).toBeUndefined();
  expect(pairNavigation(points, keys, 6).next).toBeUndefined();
  expect(pairNavigation(points, keys, 7).previous).toBe(points[6]);
  expect(pairNavigation(points, [keys[1], keys[0]], 5)).toEqual({
    previous: points[1], next: points[6], latest: points[6], count: 3,
  });
});

test('coverage uses only the selected listings and the displayed range', () => {
  const points = [sample(1, '1', '2'), sample(2, '2'), sample(3, undefined, '3')];
  points[1].values.set('xstocks:AAPLx', { raw: '4', price: 4 });
  expect(pairNavigation(points, [keys[0], 'xstocks:AAPLx'], 1).next).toBe(points[1]);
  expect(pairNavigation(points, [keys[1], 'xstocks:AAPLx'], 1).count).toBe(0);
  for (const range of [[], points.slice(1)]) {
    expect(pairNavigation(range, keys, 2)).toEqual({
      count: 0, latest: undefined, previous: undefined, next: undefined,
    });
  }
});

test('widest is the latest exact absolute dollar difference, independent of direction and percentage', () => {
  const points = [sample(1, '1', '2'), sample(2, '104', '100'), sample(4, '200', '204.00'),
    sample(3, '204', '200'), sample(5, '0', '1000'), sample(6, '10'), sample(7, 'bad', '90')];
  for (const pair of [keys, changePair(keys, 0, keys[1])]) {
    expect(pairSummary(points, pair).widest).toBe(points[2]);
    expect(pairSummary(points.slice(0, 2), pair).widest).toBe(points[1]);
  }
  points[1].values.set('third:OTHER', { raw: '400', price: 400 });
  expect(pairSummary(points, [keys[0], 'third:OTHER']).widest).toBe(points[1]);
  expect(pairSummary(points, [keys[0], keys[0]]).widest).toBeUndefined();
});

test('widest uses raw decimals beyond Number, display and default arithmetic precision', () => {
  const tail = '0'.repeat(55);
  const points = [sample(1, '100', '101.' + tail + '2'), sample(2, '100', '101.' + tail + '1')];
  expect(pairSummary(points, keys).widest).toBe(points[0]);
  const tiny = [sample(1, '100', '100.000000000000000002'), sample(2, '100', '100.000000000000000001')];
  expect(pairSummary(tiny, keys).widest).toBe(tiny[0]);
});

test('widest handles no pairs, a single pair and all equal prices', () => {
  const points = [sample(0), sample(1, '8', '8.0'), sample(2, '9', '9'), sample(3, undefined, '999')];
  expect(pairSummary([], keys).widest).toBeUndefined();
  expect(pairSummary(points.slice(3), keys).widest).toBeUndefined();
  expect(pairSummary(points.slice(0, 2), keys).widest).toBe(points[1]);
  expect(pairSummary(points, keys).widest).toBe(points[2]);
});

test('breakdown counts raw second versus base and finds the latest of each group', () => {
  const points = [sample(10, '1', '0.9'), sample(8, '10.000000000000000001', '10'),
    sample(14, '22.00', '22'), sample(16, '22', '22.000000000000000001'), sample(4, '40', '41'),
    sample(18, '0', '4'), sample(19), sample(21, '1', 'bad'), sample(22, '4')];
  const { groups } = pairSummary(points, keys);
  expect(groups).toEqual({
    Below: { count: 2, latest: points[0] },
    Equal: { count: 1, latest: points[2] },
    Above: { count: 2, latest: points[3] },
  });
  expect(pairSummary(points, [keys[1], keys[0]]).groups).toEqual({
    Below: groups.Above, Equal: groups.Equal, Above: groups.Below,
  });
  expect(Object.values(groups).reduce((n, group) => n + group.count, 0)).toBe(pairNavigation(points, keys, 0).count);
});

test('breakdown clears missing groups when listings or observations change', () => {
  const points = [sample(1, '4', '4'), sample(2, '8', '8')];
  const none = { Below: { count: 0 }, Equal: { count: 0 }, Above: { count: 0 } };
  expect(pairSummary([], keys).groups).toEqual(none);
  expect(pairSummary(points, [keys[0], 'third:OTHER']).groups).toEqual(none);
  expect(pairSummary(points, [keys[0], keys[0]]).groups).toEqual(none);
  expect(pairSummary(points, keys).groups).toEqual({ ...none, Equal: { count: 2, latest: points[1] } });
  expect(pairSummary([sample(1, '4', '3')], keys).groups.Below.count).toBe(1);
});

test('longest runs count consecutive UTC bins and choose the most recent end on ties', () => {
  for (const step of [60_000, 300_000, 3_600_000, 86_400_000]) {
    const points = ['1','1','2','2.00','2','3','3','1','1','2','3'].map((b,i) => sample(i * step, '2', b));
    const { groups, runs } = pairSummary(points, keys, step);
    expect(runs).toEqual({
      Below: { count: 2, latest: points[8] }, Equal: { count: 3, latest: points[4] }, Above: { count: 2, latest: points[6] },
    });
    expect(groups.Above.latest).toBe(points[10]);
    expect(pairSummary(points, [keys[1], keys[0]], step).runs).toEqual({
      Below: runs.Above, Equal: runs.Equal, Above: runs.Below,
    });
  }
});

test('a missing step, one-sided sample, zero or invalid quote breaks the run', () => {
  const points = [sample(0,'2','3'), sample(2,'2','3'), sample(3,'2'), sample(4,'2','3'),
    sample(5,'0','3'), sample(6,'2','3'), sample(7,'2','bad'), sample(8,'2','3')];
  const { runs, groups } = pairSummary(points, keys, 1);
  expect(groups.Above.count).toBe(5);
  expect(runs.Above).toEqual({ count: 1, latest: points[7] });
  expect(runs.Below).toEqual({ count: 0 });
  expect(pairSummary(points, keys, 2).runs.Above).toEqual({ count: 2, latest: points[1] });
  expect(pairSummary(points, [keys[0], keys[0]], 1).runs).toEqual(pairSummary([], keys, 1).runs);
});

test('raw price differences beyond display and number precision still determine runs', () => {
  const raw = '100.' + '0'.repeat(54);
  const points = ['1','2','0','1'].map((digit, i) => sample(i, '100', raw + digit));
  const { runs } = pairSummary(points, keys, 1);
  expect(runs.Above).toEqual({ count: 2, latest: points[1] });
  expect(runs.Equal).toEqual({ count: 1, latest: points[2] });
});

test('crossings only use adjacent opposite signs and identify the latter UTC bin on reversal', () => {
  for (const step of [60_000, 300_000, 3_600_000, 86_400_000]) {
    const points = ['1','3','3','1','2','3','0','1','bad','3',undefined,'1'].map((b,i) => sample(i * step, '2', b));
    points.push(sample(13 * step, '2', '3'), sample(14 * step, '2', '1'));
    const { crossings } = pairSummary(points, keys, step);
    expect(crossings).toEqual([{ time: step, to: 'Above' }, { time: 3 * step, to: 'Below' }, { time: 14 * step, to: 'Below' }]);
    expect(pairSummary(points, [keys[1], keys[0]], step).crossings).toEqual([
      { time: step, to: 'Below' }, { time: 3 * step, to: 'Above' }, { time: 14 * step, to: 'Above' },
    ]);
    expect(pairSummary(points, [keys[0], keys[0]], step).crossings).toEqual([]);
    expect(pairSummary(points, keys, 0).crossings).toEqual([]);
  }
});

test('crossing navigation never wraps or counts the cursor as its own neighbor', () => {
  const points = ['2','1','2','1'].map((b,i) => sample(i * 10, '1.5', b));
  const crossings = pairSummary(points, keys, 10).crossings;
  const [first, middle, last] = crossings;
  expect(crossingNavigation(crossings, 0)).toEqual({ previous: undefined, current: undefined, next: first });
  expect(crossingNavigation(crossings, 10)).toEqual({ previous: undefined, current: first, next: middle });
  expect(crossingNavigation(crossings, 20)).toEqual({ previous: first, current: middle, next: last });
  expect(crossingNavigation(crossings, 25)).toEqual({ previous: middle, current: undefined, next: last });
  expect(crossingNavigation(crossings, 30)).toEqual({ previous: middle, current: last, next: undefined });
  expect(crossingNavigation(crossings, 40)).toEqual({ previous: last, current: undefined, next: undefined });
  expect(crossingNavigation([], 0)).toEqual({ previous: undefined, current: undefined, next: undefined });
});

test('sub-display crossings remain exact and equality is never a bridge', () => {
  const raw = '100.' + '0'.repeat(55);
  const points = ['1','3','2','1'].map((digit, i) => sample(i, raw + '2', raw + digit));
  expect(pairSummary(points, keys, 1).crossings).toEqual([{ time: 1, to: 'Above' }]);
  expect(pairSummary(points.slice(1), keys, 1).crossings).toEqual([]);
});
