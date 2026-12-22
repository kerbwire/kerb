import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError, type Asset, type Quote } from '../../src/client';
import { QuoteChecks } from '../src/dashboard/QuoteChecks';
import { ComparisonAnalysis } from '../src/dashboard/ComparisonAnalysis';
import { quoteFailure, quoteRefusalMessage } from '../src/dashboard/presentation';

test('explains a rejected quote in the visible comparison even with other markets present', () => {
  const quote = { side: 'buy', routes: [], refusals: [{ issuer: 'ondo', symbol: 'XYZon', listingId: 'abc',
    code: 'UNSAFE_MINIMUM', detail: 'private provider text' }] } as unknown as Quote;
  const html = renderToStaticMarkup(<ComparisonAnalysis asset={{ ticker: 'XYZ' } as Asset} quote={quote}
    reference={null} selectedId="" onSelect={() => {}} loading={false} error=""
    other={{ data: null, loading: false, failed: false, now: 0, active: '', pick: () => {} }}/>);
  expect(html).toContain('XYZon');
  expect(html).toContain('1 excluded');
  expect(html).toContain('aria-label="Quote checks"');
  expect(html).toContain('fees and slippage');
  expect(html).not.toContain('private provider text');
  expect(quoteRefusalMessage('IMPACT_CHECK_FAILED')).toContain('liquidity');
  expect(quoteRefusalMessage('PRICE_SANITY_FAILED')).toContain('reference');
});
test('distinguishes selected route warnings and automatic exclusions without stale decisions', () => {
  const selected = { flags: ['IMPACT_HIGH', 'PREMIUM_HIGH', 'UNKNOWN_DETAIL'], symbol: 'XYZ', issuer: 'robinhood',
    impactBps: 375 } as unknown as Quote['routes'][number];
  const refusals = [{ listingId: 'q', code: 'IMPACT_TOO_HIGH', symbol: 'XYZon', issuer: 'ondo' },
    { listingId: 't', code: 'NO_QUOTE', symbol: 'OTHER', issuer: 'ondo' }] as unknown as Quote['refusals'];
  const show = (current: boolean, wide = false) => renderToStaticMarkup(
    <QuoteChecks current={current} selected={selected} refusals={refusals} wide={wide}/>);
  const html = show(true);
  expect(html).toContain('2 warnings');
  expect(html).toContain('3.75% impact');
  expect(html).toContain('high premium');
  expect(html).toContain('1 excluded');
  expect(html).not.toContain('OTHER');
  expect(html).not.toContain('UNKNOWN_DETAIL');
  expect(show(false)).toEqual('');
  expect(show(false, true)).toContain('Prices differ by more than 3%');
});

test('maps service failures to safe, actionable warnings', () => {
  for (const code of ['TRADING_HALT','QUOTE_EXPIRED','REFERENCE_UNAVAILABLE','REFERENCE_SPREAD']) {
    const failure = quoteFailure(new ApiError(code, 'internal text', 409), 'buy');
    expect(failure.message).toBe(quoteRefusalMessage(code));
    expect(failure.message).not.toContain('internal');
    expect(failure.retry).toBe(true);
  }
});
