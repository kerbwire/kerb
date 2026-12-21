import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Asset, Board, Quote } from '../../src/client';
import { ComparisonAnalysis } from '../src/dashboard/ComparisonAnalysis';
import { ApiError, type Depth, type Eligibility, type PremiumHistory } from '../../src/client';
import { MarketContext } from '../src/dashboard/MarketContext';
import { compactDecimal, eligibilityMessage, quoteFailure, relativeAge } from '../src/dashboard/presentation';
import { Overview, Watchlist } from '../src/dashboard/Overview';

describe('route comparison', () => {
  test('explains an empty quote and retains individual refusals', () => {
    const asset: Asset = { ticker: 'AAPL', name: 'Apple', isin: '', listings: [] };
    const quote: Quote = { quoteId: 'q', ticker: 'AAPL', name: 'Apple', side: 'buy', amount: '10', slippageBps: 50, createdAt: '', expiresAt: '', routes: [], refusals: [{ listingId: 'l', symbol: 'AAP', issuer: 'robinhood', code: 'NO_ROUTE', detail: 'No pool available' }], reference: null, chainlink: [], disclosures: [] };
    const html = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={quote} reference={quote.reference} selectedId="" onSelect={() => { }} loading={false} error="" />);
    expect(html).toContain('No routes available');
    expect(html).toContain('<summary>Unavailable options</summary>');
    expect(html).toContain('No trade route is available for this amount.');
    expect(html).not.toContain('NO_ROUTE');
  });

  function fixture() {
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
    return { asset, route, quote };
  }

  test('compares the best all-in price per issuer, independently of selection', () => {
    const { asset, route, quote } = fixture();
    const other = { ...route, issuer: 'ondo' as const, listingId: 'ondo', routeId: 'other', symbol: 'TSLAon', allInPricePerShare: '100' };
    const render = (side: Quote['side'], price: string | null, expired = false) =>
      renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={{ ...quote, side, routes: [{ ...route, allInPricePerShare: price }, other] }}
        reference={null} selectedId="other" onSelect={() => { }} loading={false} error="" expired={expired} />);
    const buy = render('buy', '99.95');
    expect(buy).toContain('Robinhood is 0.05% lower per share than Ondo GM');
    expect(buy.indexOf('Lower cost · RHC')).toBeGreaterThan(buy.indexOf('Robinhood · TSLA'));
    expect(buy.indexOf('Lower cost · RHC')).toBeLessThan(buy.indexOf('class="selected"'));
    expect(render('sell', '101')).toContain('1% higher per share');
    expect(render('buy', '99.999999')).toContain('&lt;0.001% lower');
    expect(render('buy', '100')).not.toContain('class="best-price"');
    expect(render('buy', null)).not.toContain('class="best-price"');
    expect(render('sell', '101', true)).not.toContain('class="best-price"');
  });

  test('shows the issuer and output first, and distinguishes multiple paths for the same token', () => {
    const { asset, route, quote } = fixture();
    const html = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={quote} reference={quote.reference} selectedId="r" onSelect={() => { }} loading={false} error="" />);
    const button = html.match(/<button[^>]*class="selected"[^>]*>/)?.[0];
    expect(button).toBeDefined();
    expect(button).not.toContain('aria-label');
    expect(html).toContain('Robinhood · TSLA');
    expect(html).not.toContain('Uniswap v3 0.05%');
    expect(html).toContain('2 TSLA shares');
    const closeQuotes = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={{
      ...quote, routes: [
        { ...route, expectedShares: '0.0030301281' },
        { ...route, routeId: 'ondo', listingId: 'ondo', issuer: 'ondo', symbol: 'TSLAon', expectedShares: '0.0030309731' },
      ]
    }} reference={null} selectedId="r" onSelect={() => { }} loading={false} error="" />);
    expect(closeQuotes).toContain('≈0.00303012 TSLA shares');
    expect(closeQuotes).toContain('≈0.00303097 TSLA shares');
    const sameToken = { ...route, routeId: 'other', routeLabel: 'Uniswap v4 0.30%' };
    const options = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={{ ...quote, routes: [route, sameToken] }} reference={null} selectedId="r" onSelect={() => { }} loading={false} error="" />);
    expect(options).toContain('Uniswap v3 0.05%');
    expect(options).toContain('Uniswap v4 0.30%');
    const loading = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={quote} reference={null} selectedId="r" onSelect={() => { }} loading={true} error="" priceLoading={true} />);
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain('Refreshing quote');
    expect(loading).toContain('quote-bars');
    expect(loading).toContain('2 TSLA shares');
    expect(loading).toContain('Loading prices');
    expect(loading).not.toContain('Reference price unavailable');
    const failed = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={quote} reference={null} selectedId="r" onSelect={() => { }} loading={false} error="offline" />);
    expect(failed).toContain('Refresh failed');
    expect(failed).toContain('quote-bars');
    expect(failed).not.toContain('2 TSLA shares');
    expect(failed).toContain('Unavailable');
    expect(failed).toMatch(/class="selected"[^>]*disabled/);
    const expired = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={quote} reference={null} selectedId="r" onSelect={() => { }} loading={false} error="" expired />);
    expect(expired).toContain('Expired');
    expect(expired).not.toContain('2 TSLA shares');
    expect(expired).toMatch(/class="selected"[^>]*disabled/);
    const changedContext = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={null} reference={null} selectedId="" onSelect={() => { }} loading={true} error="" />);
    expect(changedContext).toContain('Loading live routes');
    expect(changedContext).not.toContain('2 TSLA shares');
    expect(changedContext).not.toContain('quote-bars');
  });

  test('distinguishes pending board prices from unavailable references', () => {
    const asset: Asset = { ticker: 'TSLA', name: 'Tesla', isin: '', listings: [] };
    const props = { assets: [asset], board: null, boardError: '', boardLoading: true, watch: ['TSLA'], toggleWatch: () => { } };
    const overview = renderToStaticMarkup(<Overview {...props} activity={null} />);
    const watchlist = renderToStaticMarkup(<Watchlist {...props} />);
    expect(overview).toContain('Loading prices');
    expect(watchlist).toContain('Loading prices');
    expect(overview).not.toContain('Reference price unavailable');
    expect(watchlist).not.toContain('Reference price unavailable');
    const settled = renderToStaticMarkup(<Watchlist {...props} boardLoading={false} />);
    expect(settled).toContain('Reference price unavailable');
    const fresh = new Date().toISOString();
    const board: Board = { asOf: fresh, probeUsd: '100', note: '', rows: [{ ticker: 'TSLA', name: 'Tesla', reference: { source: 'robinhood_rhj', basis: 'per_share', bid: '100', ask: '102', mid: '101', generatedAt: fresh, staleSeconds: 10 }, listings: [], crossIssuerBuyGapBps: null, error: null }] };
    const sourced = renderToStaticMarkup(<Watchlist {...props} board={board} />);
    expect(sourced).toContain('$101');
    expect(sourced).toContain('Robinhood reference price');
    expect(sourced).not.toContain('robinhood_rhj');
    const overviewSourced = renderToStaticMarkup(<Overview {...props} activity={null} board={board} />);
    expect(overviewSourced).toContain('Robinhood reference price');
    expect(overviewSourced).not.toContain('robinhood_rhj');
    expect(sourced).not.toContain('Loading prices');
  });

  test('keeps a quote failure out of the chart', () => {
    const asset: Asset = { ticker: 'TSLA', name: 'Tesla', isin: '', listings: [] };
    const reference: NonNullable<Quote['reference']> = { source: 'robinhood_rhj', basis: 'per_share', bid: '100', ask: '102', mid: '101', generatedAt: '2026-01-02T00:00:00Z', staleSeconds: 10 };
    const html = renderToStaticMarkup(<ComparisonAnalysis asset={asset} quote={null} reference={reference} selectedId="" onSelect={() => { }} loading={false} error="AMOUNT_TOO_LARGE" />);
    expect(html).toContain('No quote for this amount');
    expect(html).toContain('Robinhood reference price');
    expect(html).not.toContain('robinhood_rhj');
    expect(html).toContain('$101');
    expect(html).not.toContain('quote-bars');
    expect(html).not.toContain('AMOUNT_TOO_LARGE');
  });

  test('shows empty history and tabular depth without inventing values', () => {
    const history: PremiumHistory = { ticker: 'TSLA', interval: '1h', from: '2026-01-01', to: '2026-01-02', points: [] };
    const depth: Depth = { ticker: 'TSLA', name: 'Tesla', asOf: '2026-01-02', reference: null, sizesUsd: ['100'], note: 'Before fees and gas.', listings: [{ listingId: 'l', symbol: 'TSLA', issuer: 'robinhood', sharesPerToken: '1', unavailable: null, levels: [{ usd: '100', buyPerShare: '380.25', sellPerShare: null, buyVsRefBps: null, sellVsRefBps: null, buyImpactBps: null, sellImpactBps: null, buyRoute: null, sellRoute: null }] }] };
    const html = renderToStaticMarkup(<MarketContext history={history} depth={depth} actions={null} />);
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
    expect(quoteFailure(new ApiError('PROVIDER_UNAVAILABLE', 'Provider unavailable', 503), 'buy')).toEqual({ field: false, retry: true, message: 'Quote unavailable. Try refreshing the quote.' });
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
    expect(eligibilityMessage(eligible, '', true, false)).toContain('Connect your wallet');
    expect(eligibilityMessage({ ...eligible, canTrade: false, regionKnown: false }, '', true, false)).toContain('Connect your wallet');
    expect(eligibilityMessage({ ...eligible, canTrade: false, regionKnown: false }, '', true, true)).toContain('could not be determined');
    expect(eligibilityMessage({ ...eligible, canTrade: false, regionExcluded: true }, '', true, true)).toContain('not offered');
    expect(eligibilityMessage({ ...eligible, canTrade: false, legalSignOffCoversRegion: false }, '', true, true)).toContain('isn’t available in your region');
    expect(eligibilityMessage({ ...eligible, canTrade: false, paused: true }, '', true, true)).toContain('paused');
    expect(eligibilityMessage(eligible, '', false, true)).toContain('Trading is unavailable');
    expect(eligibilityMessage(null, 'Eligibility unavailable', true, false)).toBe('Eligibility unavailable');
  });
});
