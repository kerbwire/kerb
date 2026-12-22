import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Markets, Quote } from '../../src/client';
import { PriceRanking } from '../src/dashboard/PriceRanking';
import { rankPrices, sampleSizes, sizes } from '../src/dashboard/rankingModel';

const now = Date.UTC(2026, 0, 10);
const createdAt = new Date(now).toISOString(), expiresAt = new Date(now + 30000).toISOString();
const request = { ticker: 'XYZ', side: 'buy' as const, amount: '100' };
function sample() {
  const quote = { ...request, createdAt, expiresAt, routes: [
    { issuer: 'robinhood', expectedShares: '1', minShares: '0.99', kerbFee: { usd: '0.3' }, gas: { usd: '1' }, flags: [] },
    { issuer: 'ondo', expectedShares: '1.1', minShares: '1.05', kerbFee: { usd: '0.3' }, gas: { usd: null }, flags: [] },
  ] } as unknown as Quote;
  const markets = { ...request, currency: 'USDC', unit: 'share', offers: [
    { issuer: 'Ondo GM', network: 'Ethereum', comparisonOnly: true, result: { price: '100', output: '1',
      gasUsd: '0.5', observedAt: createdAt, expiresAt } },
  ] } as Markets;
  return { quote, markets };
}

test('ranks known costs once, keeps the slippage floor distinct and discloses missing fees', () => {
  const data = sample();
  const { rows, leader } = rankPrices(request, data, now);
  expect(leader?.network).toBe('Ethereum');
  expect(rows.map(r => r.gas)).toEqual(['0.5', '1', null]);
  expect(rows[1].price.toString()).toBe('101');
  expect(rows[1].minPrice?.toFixed(3)).toBe('102.020');
  expect(rows[0].minPrice).toBeNull();
  expect(rows[2].reason).toContain('unknown');
  const html = renderToStaticMarkup(<PriceRanking request={request} current={data} now={now}/>);
  expect(html).toContain('Compare $100, $1,000 and $5,000');
  expect(html).toContain('Gas unknown');
  expect(html).not.toContain('Review route');
});

test('sell ranking subtracts gas from net proceeds and uses actual shares', () => {
  const { quote } = sample();
  quote.side = 'sell';
  Object.assign(quote.routes[0], { expectedShares: '100', expectedNetUsd: '1001', minNetUsd: '991' });
  const { rows } = rankPrices({ ...request, side: 'sell' }, { quote }, now);
  expect(rows[0].price.toFixed()).toBe('10');
  expect(rows[0].minPrice?.toFixed()).toBe('9.9');
});

test('skips ambiguous winners, suspicious values, wrong requests and expired snapshots', () => {
  const data = sample();
  expect(rankPrices(request, data, now + 30000).rows).toHaveLength(0);
  expect(rankPrices(request, data, now - 3000).rows).toHaveLength(0);
  expect(rankPrices({ ...request, ticker: 'OTHER' }, data, now).rows).toHaveLength(0);
  expect(rankPrices({ ...request, amount: '10' }, data, now).rows).toHaveLength(0);
  data.quote.routes[0].gas.usd = '0.5';
  expect(rankPrices(request, data, now).leader).toBeNull();
  data.quote.routes[0].gas.usd = '12';
  expect(rankPrices(request, data, now).wide).toBe(true);
  expect(rankPrices(request, data, now).leader).toBeNull();
  data.quote.routes[0].gas.usd = '1';
  data.quote.routes[0].flags = ['REFERENCE_SPREAD'];
  expect(rankPrices(request, data, now).leader).toBeNull();
  data.quote.routes[0].flags = ['IMPACT_HIGH'];
  expect(rankPrices(request, data, now).leader).toBeNull();
  data.markets.offers[0].result!.output = '2';
  expect(rankPrices(request, data, now).rows).toHaveLength(2);
});

test('loads sizes sequentially, retains partial results and stops on cancellation', async () => {
  const events: string[] = [], controller = new AbortController();
  const data = sample();
  const api = {
    quote: async ({ amount }: { amount: string }) => { events.push('q' + amount); return data.quote; },
    markets: async () => { throw new Error('rate limited'); },
  };
  await sampleSizes(api, 'XYZ', controller.signal, (size, result) => {
    events.push(size);
    if (size !== '100') expect(result.markets).toBeNull();
    expect(result.quote).toBe(data.quote);
  }, { size: sizes[0], sample: data });
  expect(events).toEqual(['100', 'q1000', '1000', 'q5000', '5000']);
  events.length = 0;
  await sampleSizes(api, 'XYZ', controller.signal, () => controller.abort());
  expect(events).toEqual(['q100']);
});
