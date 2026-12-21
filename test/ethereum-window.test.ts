import { expect, test } from 'bun:test';
import { retryDelay } from '../src/issuers/indicative';
import { ethereumWindow, type ReadWindow } from '../src/markets/ethereum-window';

function fixture() {
  let t = 0, reads = 0, metadata = 0;
  const times: number[] = [];
  const market = ethereumWindow({ now: () => t, wait: async ms => { t += ms; } });
  const read = async (controls: ReadWindow) => {
    reads++;
    await controls.metadata('gold', async () => { metadata++; });
    await controls.beforeVenue();
    times.push(t);
    return { price: '1', multiplier: '1', tokens: '1', output: '1', gasUsd: null,
      observedAt: new Date(t).toISOString(), expiresAt: new Date(t + 30_000).toISOString() };
  };
  return { market, read, times, advance: (ms: number) => { t += ms; }, stats: () => ({ reads, metadata }) };
}

test('a burst shares one observation and retains the original timestamp on exact repeats', async () => {
  const f = fixture();
  const results = await Promise.all(Array.from({length: 40}, () => f.market('gold/buy/1', f.read)));
  expect(results.every(r => r?.price === '1')).toBeTrue();
  expect(f.stats()).toEqual({ reads: 1, metadata: 1 });
  results[0]!.price = '9';
  f.advance(2999);
  const again = await f.market('gold/buy/1', f.read);
  expect(again?.price).toBe('1');
  expect(again?.observedAt).toBe(new Date(0).toISOString());
  expect(again?.expiresAt).toBe(new Date(30_000).toISOString());
  f.advance(1);
  expect((await f.market('gold/buy/1', f.read))?.observedAt).toBe(new Date(3000).toISOString());
  expect(f.stats()).toEqual({ reads: 2, metadata: 1 });
});

test('different pairs, directions and sizes stay separate and are spaced below three calls per second', async () => {
  const f = fixture();
  const keys = ['gold/buy/1','gold/buy/2','gold/sell/1','credit/buy/1'];
  const data = await Promise.all(keys.map(k => f.market(k, f.read)));
  expect(data.every(Boolean)).toBeTrue();
  expect(f.times).toHaveLength(4);
  expect(f.times[3] - f.times[0]).toBeGreaterThan(1000);
  f.advance(20_000);
  await f.market('gold/buy/3', f.read);
  expect(f.stats()).toEqual({ reads: 5, metadata: 2 });
});

test('a throttle stops pending metadata reads, clears recent quotes and recovers only on demand', async () => {
  const f = fixture();
  await f.market('old', f.read);
  const stop = f.market('busy', async c => {
    await c.beforeVenue();
    c.limited(120_000);
    throw Error('upstream busy');
  });
  const jobs = ['two','three','four','five'].map(k => f.market(k, f.read));
  expect(await stop).toBeNull();
  expect(await Promise.all(jobs)).toEqual([null,null,null,null]);
  expect(await f.market('old', f.read)).toBeNull();
  f.advance(119_999);
  expect(await f.market('again', f.read)).toBeNull();
  expect(f.stats()).toEqual({ reads: 1, metadata: 1 });
  f.advance(1);
  expect(await f.market('again', f.read)).not.toBeNull();
  expect(f.stats()).toEqual({ reads: 2, metadata: 2 });
});

test('a metadata throttle blocks queued work before starting a quote', async () => {
  const f = fixture();
  const drained = await Promise.all([
    f.market('one', async c => {
      await c.metadata('token', async () => { c.limited(60000); throw Error('provider'); });
      return f.read(c);
    }),
    f.market('two', f.read),
  ]);
  expect(drained).toEqual([null,null]);
  expect(f.stats()).toEqual({ reads: 0, metadata: 0 });
  expect(f.times).toEqual([]);
});

test('unexpected token metadata never becomes a successful cache entry', async () => {
  const f = fixture();
  expect(await f.market('one', async c => {
    await c.metadata('gold', async () => { throw Error('wrong token'); });
    return f.read(c);
  })).toBeNull();
  expect(await f.market('one', f.read)).not.toBeNull();
  expect(f.stats()).toEqual({ reads: 1, metadata: 1 });
});

test('timeouts and capacity limits leave no delayed requests behind', async () => {
  const f = fixture();
  const expired = f.market('one', async c => { f.advance(8000); return f.read(c); });
  const queued = Array.from({length:12},(_,i) => f.market('q'+i,f.read));
  expect(await expired).toBeNull();
  expect((await Promise.all(queued)).every(v => v === null)).toBeTrue();
  expect(f.times).toEqual([]);
  expect(await f.market('after',f.read)).not.toBeNull();
  expect(f.times).toHaveLength(1);
});

test('never serves an expired offer or a previous response after an unsuccessful refresh', async () => {
  const f = fixture();
  expect(await f.market('old', f.read)).not.toBeNull();
  f.advance(3001);
  expect(await f.market('old', async () => null)).toBeNull();
  expect(await f.market('old', async () => { throw Error('no quote'); })).toBeNull();
  expect(await f.market('old', async c => ({ ...await f.read(c), expiresAt: new Date(0).toISOString() }))).toBeNull();
  expect(await f.market('old', f.read)).not.toBeNull();
});

test('retry delays honor dates and seconds and default to a quiet minute without a usable hint', () => {
  const now = Date.parse('2026-01-05T01:00:00Z');
  expect(retryDelay(' 180 ',now)).toBe(180_000);
  expect(retryDelay('Mon, 05 Jan 2026 01:02:00 GMT',now)).toBe(120_000);
  for(const retry of [null, '', 'unknown', '0', '9999999999999999999999', 'Mon, 05 Jan 2026 00:00:00 GMT'])
    expect(retryDelay(retry, now)).toBe(60_000);
});
