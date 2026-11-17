import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Asset, Quote } from '../../src/client';
import { ComparisonAnalysis } from '../src/dashboard/ComparisonAnalysis';
import { ApiError, type Depth, type Eligibility, type PremiumHistory } from '../../src/client';
import { MarketContext } from '../src/dashboard/MarketContext';
import { compactDecimal, eligibilityMessage, quoteFailure, relativeAge } from '../src/dashboard/presentation';

describe('route comparison', () => {
  test('explains an empty quote and retains individual refusals', () => {
    const asset: Asset = { ticker: 'AAPL', name: 'Apple', isin: '', listings: [] };
    const quote: Quote = { quoteId: 'q', ticker: 'AAPL', name: 'Apple', side: 'buy', amount: '10', slippageBps: 50, createdAt: '', expiresAt: '', routes: [], refusals: [{ listingId: 'l', symbol: 'AAP', issuer: 'robinhood', code: 'NO_ROUTE', detail: 'No pool available' }], reference: null, chainlink: [], disclosures: [] };
    const html = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={quote} selectedId="" onSelect={() => {}} loading={false} error=""/>);
    expect(html).toContain('No routes available');
    expect(html).toContain('NO_ROUTE');
    expect(html).toContain('No pool available');
  });

  test('uses the visible issuer, symbol, route and output as the route button name', () => {
    const address = '0x1111111111111111111111111111111111111111';
    const asset: Asset = { ticker: 'TSLA', name: 'Tesla', isin: '', listings: [] };
    const route: Quote['routes'][number] = {
      routeId: 'r', listingId: 'l', issuer: 'robinhood', symbol: 'TSLA', token: address, decimals: 18,
      routeLabel: 'Uniswap v3 0.05%', routeKey: 'key', tokenIn: address, tokenOut: address,
      totalInRaw: '10', swapInRaw: '10', expectedOutRaw: '2', minOutRaw: '1',
      kerbFee: { bps: 0, raw: '0', usd: '0', token: address, recipient: null },
      sharesPerToken: '1', expectedShares: '2', minShares: '1', expectedNetUsd: null, minNetUsd: null,
      execPricePerShare: '5', allInPricePerShare: null, gas: { units: '1', eth: '0', usd: null },
      premiumBps: null, impactBps: null, score: null, flags: [],
      conversion: { source: 'chain', readAt: 'now', normalizationVersion: 'v1', pending: null },
    };
    const quote: Quote = { quoteId: 'q', ticker: 'TSLA', name: 'Tesla', side: 'buy', amount: '10', slippageBps: 50, createdAt: '', expiresAt: '', routes: [route], refusals: [], reference: null, chainlink: [], disclosures: [] };
    const html = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={quote} selectedId="r" onSelect={() => {}} loading={false} error=""/>);
    const button = html.match(/<button[^>]*class="selected"[^>]*>/)?.[0];
    expect(button).toBeDefined();
    expect(button).not.toContain('aria-label');
    expect(html).toContain('robinhood · TSLA');
    expect(html).toContain('Uniswap v3 0.05%');
    expect(html).toContain('2 shares');
  });

  test('keeps a quote failure out of the chart', () => {
    const asset: Asset = { ticker: 'TSLA', name: 'Tesla', isin: '', listings: [] };
    const html = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={null} selectedId="" onSelect={() => {}} loading={false} error="AMOUNT_TOO_LARGE"/>);
    expect(html).toContain('No quote for this amount');
    expect(html).not.toContain('AMOUNT_TOO_LARGE');
  });

  test('shows empty history and tabular depth without inventing values', () => {
    const history: PremiumHistory = { ticker: 'TSLA', interval: '1h', from: '2026-01-01', to: '2026-01-02', points: [] };
    const depth: Depth = { ticker: 'TSLA', name: 'Tesla', asOf: '2026-01-02', reference: null, sizesUsd: ['100'], note: 'Before fees and gas.', listings: [{ listingId: 'l', symbol: 'TSLA', issuer: 'robinhood', sharesPerToken: '1', unavailable: null, levels: [{ usd: '100', buyPerShare: '380.25', sellPerShare: null, buyVsRefBps: null, sellVsRefBps: null, buyImpactBps: null, sellImpactBps: null, buyRoute: null, sellRoute: null }] }] };
    const html = renderToStaticMarkup(<MarketContext history={history} depth={depth} actions={null}/>);
    expect(html).toContain('No history observations');
    expect(html).toContain('<table>');
    expect(html).toContain('Buy (USD/share)');
    expect(html).toContain('380.25');
    expect(html).toContain('<td>—</td>');
    expect(html).toContain('Before fees and gas.');
  });

  test('classifies validation separately from recoverable provider failures', () => {
    const failure = new ApiError('AMOUNT_TOO_LARGE', 'max 5000 USD per trade during the bounded MVP', 400);
    expect(quoteFailure(failure, 'sell')).toEqual({ field: true, retry: false, message: 'Trade value exceeds $5,000. Reduce the shares to sell and try again.' });
    expect(quoteFailure(failure, 'buy').message).toContain('Reduce the USDG amount');
    expect(quoteFailure(new ApiError('AMOUNT_TOO_SMALL', 'minimum 1 USD', 400), 'buy').retry).toBe(false);
    expect(quoteFailure(new ApiError('PROVIDER_UNAVAILABLE', 'Provider unavailable', 503), 'buy').retry).toBe(true);
    expect(quoteFailure(new ApiError('REGION_BLOCKED', 'Service unavailable in your region', 451), 'buy').retry).toBe(false);
    expect(quoteFailure(new TypeError('Failed to fetch'), 'buy').retry).toBe(true);
  });

  test('preserves decimal precision while shortening the headline', () => {
    expect(compactDecimal('2.625610819132047125')).toBe('≈2.62561');
    expect(compactDecimal('999,999,999,999,999,999.123456789')).toBe('≈999,999,999,999,999,999.123456');
    expect(compactDecimal('0.00000001')).toBe('≈0');
    expect(compactDecimal('1.230000000')).toBe('1.23');
    expect(relativeAge('2026-01-02T00:00:00Z', Date.parse('2026-01-01T00:00:00Z'))).toBe('in 1d');
  });

  test('explains the actual eligibility gate', () => {
    const eligible: Eligibility = { country: 'GB', regionKnown: true, regionExcluded: false, routingEnabled: true, paused: false, legalSignOffCoversRegion: true, canTrade: true, testerMode: false, testerApproved: null, rulesVersion: 'v1' };
    expect(eligibilityMessage(eligible, '', true, false)).toContain('Connect a wallet');
    expect(eligibilityMessage({ ...eligible, canTrade: false, regionKnown: false }, '', true, true)).toContain('could not be determined');
    expect(eligibilityMessage({ ...eligible, canTrade: false, regionExcluded: true }, '', true, true)).toContain('not offered');
    expect(eligibilityMessage({ ...eligible, canTrade: false, legalSignOffCoversRegion: false }, '', true, true)).toContain('Legal sign-off');
    expect(eligibilityMessage({ ...eligible, canTrade: false, paused: true }, '', true, true)).toContain('paused');
    expect(eligibilityMessage(eligible, '', false, true)).toContain('Routing is disabled');
    expect(eligibilityMessage(null, 'Eligibility unavailable', true, false)).toBe('Eligibility unavailable');
  });
});
