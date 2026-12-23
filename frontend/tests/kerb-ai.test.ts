import { expect, test } from 'bun:test';
import type { QuoteIntent } from '../../src/ai/contract';
import type { Markets, Quote } from '../../src/client';
import { Decimal } from '../../src/normalize/units';
import { estimate, compare, targetFor, targetId, reached, parseTargets, dollars, perShare, shares } from '../src/ai/market';

const now = Date.now()-1000;
const at = (ms: number) => new Date(now + ms).toISOString();
const intent: QuoteIntent = { kind: 'quote', ticker: 'AAPL', network: 'any', issuer: 'any', amount: '1000', target: '3' };
const sample = (output: string, issuer = 'xStocks', gas: string | null = '0.02', observed = -4) => ({
  network: 'Solana', issuer, comparisonOnly: true, result: {
    price: new Decimal('1000').div(output).toFixed(), output, gasUsd: gas, observedAt: at(observed), expiresAt: at(18000),
  },
} as Markets['offers'][number]);
const markets = (...offers: Markets['offers']) => ({ ticker: 'AAPL', amount: '1000', unit: 'share', side: 'buy', offers } as Markets);
function native(flags: string[] = []) {
  return {
    ticker: 'AAPL', amount: '1000', side: 'buy', createdAt: at(-5), expiresAt: at(29000),
    reference: { source: 'robinhood_rhj', basis: 'per_share', bid: '339.90', ask: '340.10', mid: '340',
      staleSeconds: 1, generatedAt: at(-1000) },
    chainlink: [], refusals: [],
    routes: [{ listingId: 'a', issuer: 'robinhood', symbol: 'AAPL', decimals: 6, flags,
      sharesPerToken: '1', totalInRaw: '1000000000', expectedOutRaw: '2930389', minOutRaw: '2915737',
      expectedShares: '2.930389', minShares: '2.915737', gas: { usd: '0.10' }, kerbFee: { usd: '0' },
      conversion: { pending: null } }],
  } as unknown as Quote;
}

test('size-specific share display, threshold and shortfall use decimal quote output before network costs', () => {
  const result = estimate(intent, { quote: native(), markets: markets(sample('2.929')) }, now);
  expect(result.quotes).toHaveLength(2);
  expect(result.selected.issuer).toBe('Robinhood');
  expect(shares(result.selected.output)).toBe('2.930');
  expect(perShare(result.selected.rate)).toBe('$341.25');
  expect(perShare(result.selected.rate.mul(3).minus(intent.amount))).toBe('$23.75');
  expect(perShare(result.threshold!,true)).toBe('$333.33');
  expect(dollars(intent.amount)).toBe('$1,000');
  expect(shares(new Decimal('2.99999999'))).toBe('2.999');
  expect(shares(new Decimal('0.0000001'))).toBe('<0.001');
  expect(dollars('1.000001')).toBe('$1.000001');
  expect(perShare(new Decimal('0.000007531'))).toBe('$0.00000753');
});

test('discard stale, mismatched, halted, inconsistent and unsafe estimates', () => {
  const wrong = sample('4');
  wrong.result!.price = '1';
  const input = [markets(wrong), markets(sample('4', 'xStocks','0.02',-30000)), markets(sample('4','xStocks','0.02',4000)),
    { ...markets(sample('4')), ticker: 'TSLA' }, { ...markets(sample('4')), amount: '999' }, { ...markets(sample('4')), unit: 'token' }];
  for (const m of input) expect(estimate(intent, { markets: m }, now).selected).toBeUndefined();
  for (const flag of ['TRADING_HALT','REFERENCE_STALE','IMPACT_HIGH','CORPORATE_ACTION_PENDING']) {
    expect(estimate(intent, { quote: native([flag]) }, now).selected).toBeUndefined();
  }
  const unsafe = native(); unsafe.routes[0].minOutRaw = '1';
  expect(estimate(intent, { quote: unsafe }, now).selected).toBeUndefined();
  expect(estimate(intent, { quote: native() }, now+30000).selected).toBeUndefined();
});

test('only validated matching listings are used, even when the other provider is unavailable', async () => {
  let calls = 0;
  const api = {
    quote: async () => { calls++; throw new Error('Provider unavailable'); },
    markets: async () => markets(sample('2.5'),sample('2.6','Ondo GM')),
  };
  const signal = new AbortController().signal;
  const only = await compare({ ...intent, network: 'Solana', issuer: 'xStocks' },signal,api);
  expect(calls).toBe(0);
  expect(only.quotes.map(q => q.issuer)).toEqual(['xStocks']);
  const partial = await compare(intent,signal,api);
  expect(calls).toBe(1);
  expect(partial.selected.issuer).toBe('Ondo GM');
  expect(partial.wide).toBe(true);
  expect((await compare({ ...intent, network: 'Ethereum' },signal,api)).quotes).toHaveLength(0);
  const controller = new AbortController(); controller.abort();
  await expect(compare(intent,controller.signal,api)).rejects.toThrow();
});

test('alerts require a new, fresh, matching issuer, asset, amount and network observation', () => {
  const listing = estimate(intent, { markets: markets(sample('2.99')) },now).selected;
  const active = targetFor(intent,listing,now)!;
  expect(active.intent.network).toBe('Solana');
  expect(active.intent.issuer).toBe('xStocks');
  expect(reached(active,listing,now)).toBe(false);
  const hit = estimate(intent,{ markets: markets(sample('3','xStocks','0.04',10)) },now+20).selected;
  expect(reached(active,hit,now+20)).toBe(true);
  for (const different of [
    { issuer:'Robinhood' }, { ticker:'TSLA' }, { amount:'1001' }, { network:'Ethereum' }, { reason:'Network cost unknown' },
    { observed:now }, { observed:now+21 }, { validUntil: now+20 }, { output:new Decimal('2.999999999') },
  ]) expect(reached(active,{ ...hit,...different },now+20)).toBe(false);
  expect(reached({ ...active, hit: now+10 },hit,now+20)).toBe(false);
  expect(reached(active,undefined)).toBe(false);
  expect(targetFor(intent,hit,now+20)).toBeNull();
  expect(targetFor(intent,listing,now+19000)).toBeNull();
  expect(targetFor({ ...intent, target:'' },listing,now)).toBeNull();
  const unknown = estimate(intent,{ markets:markets(sample('2','xStocks',null)) },now).selected;
  expect(unknown.reason).toBe('Network cost unknown');
  expect(targetFor(intent,unknown,now)).toBeNull();
});

test('alert storage rejects malformed values, duplicates, arbitrary destinations and unknown ISINs', () => {
  const listing = estimate(intent,{ quote: native() },now).selected;
  const rule = targetFor(intent,listing,now)!;
  const dup = { ...rule, intent: { ...rule.intent, amount: '1000.00', target: '3.0' } };
  expect(targetId(dup)).toBe(targetId(rule));
  expect(parseTargets(JSON.stringify([rule,dup]))).toHaveLength(1);
  for (const bad of [null,[],{}, { ...rule,isin:'none' },{ ...rule,intent },{ ...rule,hit:now-1 },
    { ...rule,intent:{ ...rule.intent,amount:'0' } }, { ...rule,intent:{ ...rule.intent,api:'url' } }]) {
    expect(parseTargets(JSON.stringify([bad]))).toHaveLength(0);
  }
  expect(parseTargets('bad')).toEqual([]);
  expect(parseTargets(JSON.stringify(Array(5).fill(rule)))).toEqual([]);
  expect(parseTargets(null)).toEqual([]);
});
