import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Decimal } from '../../src/normalize/units';
import type { Quote } from '../../src/client';
import { capturePin, matchesPin, priceChanges, readPin } from '../src/dashboard/pinnedPrices';
import { PriceRanking } from '../src/dashboard/PriceRanking';
import { rankPrices, type PriceRow } from '../src/dashboard/rankingModel';

const now = Date.parse('2026-12-22T08:30:00Z');
const request = { ticker: 'AAPL', amount: '1000.00', side: 'buy' as const };
const row: PriceRow = {
  issuer: 'Ondo GM', network: 'Ethereum', gas: '0.5', price: new Decimal('10.012'),
  minPrice: null, observed: now - 2000, expires: now + 20000, reason: '',
  fees: '0.1', output: new Decimal(100), minimum: null,
};
const network = { ...row, network: 'BNB Chain', gas: '0.004' };
const rank = (...rows: PriceRow[]) => ({ ...rankPrices(request, {}, now), rows });
const pin = capturePin(request, rank(row, network), now)!;

test('persists a minimal local snapshot, never an offer, quote or transaction', () => {
  const extra = { privateData: 'omitted', quoteId: 'omitted', address: 'omitted', wallet: 'omitted', calldata: 'omitted' };
  const result = capturePin({ ...request, ...extra }, rank({ ...row, ...extra }), now);
  expect(result).toEqual({ ticker: 'AAPL', side: 'buy', amount: '1000', at: now,
    rows: [{ issuer: 'Ondo GM', network: 'Ethereum', gas: '0.5', price: '10.012', observed: row.observed }] });
  expect(readPin(JSON.stringify(result))).toEqual(result);
  expect(readPin(JSON.stringify({ ...result, ...extra }))).toBeNull();
  expect(readPin(JSON.stringify({ ...pin, rows: [{ ...pin.rows[0], ...extra }] }))).toBeNull();
});

test('refuses broken storage, duplicate identities, unsafe fields and non-numeric prices', () => {
  for (const raw of [null, 'not json', '{}', '1'.repeat(13000)]) expect(readPin(raw)).toBeNull();
  for (const fields of [{ ticker: '0x' + 'f'.repeat(40) }, { at: now + 40000 }, { amount: '0' },
    { rows: [pin.rows[0], pin.rows[0]] }, { rows: [{ ...pin.rows[0], price: 'NaN' }] }]) {
    expect(readPin(JSON.stringify({ ...pin, ...fields }))).toBeNull();
  }
  expect(capturePin(request, rank({ ...row, issuer: 'arbitrary' }), now)).toBeNull();
});

test('captures only fresh, unambiguous offers with known gas and no warnings', () => {
  for (const skip of [{ gas: null }, { reason: 'Check quote warnings' }, { expires: now },
    { observed: now - 30000 }, { observed: now + 2001 }]) {
    expect(capturePin(request, rank({ ...row, ...skip }), now)).toBeNull();
  }
  expect(capturePin(request, rank(row, { ...row }, network), now)?.rows).toEqual([pin.rows[1]]);
  expect(capturePin(request, rank(row), row.expires)).toBeNull();
});

test('requires the same scoped amount, stock and side before matching issuer and network', () => {
  expect(matchesPin(pin, { ...request, amount: '1000' })).toBe(true);
  for (const changed of [{ amount: '5000' }, { ticker: 'TSLA' }, { side: 'sell' as const }]) {
    expect(priceChanges(pin, { ...request, ...changed }, rank(row), now)).toBeNull();
  }
  const current = { ...row, observed: now, price: new Decimal('10.0221'), gas: '0.3' };
  const swapped = rank({ ...current, network: 'BNB Chain', gas: '0.005' }, current);
  const changes = priceChanges(pin, request, swapped, now)!;
  expect(changes.map(r => typeof r.change === 'string' ? r.change :
    [r.change.price.toFixed(), r.change.gas.toFixed()])).toEqual([['0.0101','-0.2'], ['0.0101','0.001']]);
  expect(priceChanges(pin, request, rank({ ...row, issuer: 'xStocks' }), now)?.[0].change).toBe('Unavailable');
});

test('never assigns zero changes to unknown, older, missing or expired samples', () => {
  const status = (...rows: PriceRow[]) => priceChanges(pin, request, rank(...rows), now)?.[0].change;
  expect(status()).toBe('Unavailable');
  expect(status(row, row)).toBe('Multiple offers');
  expect(status(row)).toBe('Same sample');
  expect(status({ ...row, observed: now - 3000 })).toBe('Older sample');
  expect(status({ ...row, gas: null })).toBe('Gas unknown');
  expect(status({ ...row, expires: now })).toBe('Expired');
  expect(status({ ...row, reason: 'Check quote warnings' })).toBe('Check quote warnings');
  const fresh = status({ ...row, observed: now });
  expect(typeof fresh === 'object' && fresh.price.isZero() && fresh.gas.isZero()).toBe(true);
});

test('preserves sell units, prices net of gas, and expiry when ranking hides an old quote', () => {
  const sell = { ...request, side: 'sell' as const, amount: '2' };
  const quote = { ...sell, createdAt: new Date(now).toISOString(), expiresAt: new Date(now+5000).toISOString(),
    routes: [{ issuer: 'robinhood', flags: [], expectedShares: '2', expectedNetUsd: '100', minNetUsd: '99',
      gas: { usd: '0.4' }, kerbFee: { usd: '0.3' } }] } as unknown as Quote;
  const saved = capturePin(sell, rankPrices(sell, { quote }, now), now)!;
  expect(saved.rows[0].price).toBe('49.8');
  for (const stale of [{ quote }, { nativeExpired: true }]) {
    expect(priceChanges(saved, sell, rankPrices(sell, stale, now + 5000), now + 5000)?.[0].change).toBe('Expired');
  }
  const html = renderToStaticMarkup(<PriceRanking request={sell} current={{ quote }} now={now}/>);
  expect(html).toContain('Pin comparison');
  expect(html).not.toContain('View pin');
});
