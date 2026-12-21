import { parseReview, reviewPath } from '../../src/markets/review';
import { describe, expect, test } from 'bun:test';
import { createKerbClient, type Quote, type RouteOption } from '../../src/client';
import { refreshSelectedQuote, secondsUntilExpiry } from '../src/dashboard/quoteRefresh';
import { completeCompareQuote, quoteForContext, reselectionMessage, type CompareQuoteState } from '../src/Dashboard';

const token = '0x1111111111111111111111111111111111111111';
const payment = '0x2222222222222222222222222222222222222222';
const route: RouteOption = {
  routeId: 'old-route', listingId: 'listing', issuer: 'robinhood', symbol: 'TSLA', token, decimals: 18,
  routeLabel: 'Selected route', routeKey: 'buy|selected', tokenIn: payment, tokenOut: token,
  totalInRaw: '1000000', swapInRaw: '999000', expectedOutRaw: '200', minOutRaw: '190',
  kerbFee: { bps: 10, raw: '1000', usd: '0.001', token: payment, recipient: null },
  sharesPerToken: '1', expectedShares: '0.002', minShares: '0.0019', expectedNetUsd: null, minNetUsd: null,
  execPricePerShare: '500', allInPricePerShare: null, gas: { units: '1', eth: '0', usd: null },
  premiumBps: null, impactBps: null, score: null, flags: [],
  conversion: { source: 'chain', readAt: 'now', normalizationVersion: 'v1', pending: null },
};
const quote: Quote = {
  quoteId: 'old', ticker: 'TSLA', name: 'Tesla', side: 'buy', amount: '1.00', slippageBps: 75,
  createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:00:15Z', routes: [route], refusals: [], reference: null, chainlink: [], disclosures: [],
};
const nextRoute: RouteOption = { ...route, routeId: 'new-route', expectedShares: '0.0018', minShares: '0.0017', expectedOutRaw: '180', minOutRaw: '170' };
const fresh: Quote = { ...quote, quoteId: 'new', amount: '1', expiresAt: '2999-01-01T00:00:00Z', routes: [nextRoute] };

function clientReturning(value: Quote, capture?: (url: string, signal: AbortSignal | null | undefined) => void) {
  return createKerbClient('', async (input, init) => {
    capture?.(String(input), init?.signal);
    return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  });
}

describe('compare quote state', () => {
  test('a review link can select only its intended token on first load', () => {
    const path = reviewPath({ issuer: 'robinhood', ticker: 'TSLA', amount: '1', side: 'buy', token });
    const draft = parseReview(path);
    if (!draft || draft === 'invalid') throw Error('expected a review');
    const pending: CompareQuoteState = { key: 'TSLA|buy|1', refresh: 2, value: null, selectedId: '', loading: true, error: null, chooseAgain: false };
    const other = { ...route, token: payment, routeId: 'another' };
    expect(completeCompareQuote(pending, pending.key, 2, { ...fresh, routes: [other, nextRoute] }, draft).selectedId).toBe('new-route');
    expect(completeCompareQuote(pending, pending.key, 2, { ...fresh, routes: [other] }, draft)).toMatchObject({selectedId:'',chooseAgain:true});
    for (const bad of [path+'&amount=9', path+'&buildId=123', path.replace('amount=1','amount=0'), path.replace('side=buy','side=send')]) expect(parseReview(bad)).toBe('invalid');
    expect(parseReview('/dashboard/compare?ticker=TSLA')).toBeNull();
  });
  test('preserves the latest exact selection, never substitutes a missing route, and ignores old requests', () => {
    const other = { ...route, routeId: 'other-old', listingId: 'ondo', issuer: 'ondo' as const, symbol: 'TSLAon', routeKey: 'ondo-path' };
    const updatedOther = { ...other, routeId: 'other-new', expectedShares: '0.0017' };
    const pending: CompareQuoteState = { key: 'TSLA|buy|1.00', refresh: 2, value: { ...quote, routes: [route, other] }, selectedId: other.routeId, loading: true, error: null, chooseAgain: false };
    expect(quoteForContext(pending, pending.key)).toBe(pending.value);
    expect(quoteForContext(pending, 'TSLA|buy|2')).toBeNull();
    expect(quoteForContext(pending, 'TSLA|sell|1.00')).toBeNull();
    expect(quoteForContext(pending, 'AAPL|buy|1.00')).toBeNull();
    const next = { ...fresh, routes: [nextRoute, updatedOther] };
    const completed = completeCompareQuote(pending, pending.key, 2, next);
    expect(completed.selectedId).toBe('other-new');
    expect(completed.value?.routes.find(r => r.routeId === completed.selectedId)?.expectedShares).toBe('0.0017');
    expect(completed.loading).toBe(false);
    const changedSelection = completeCompareQuote({ ...pending, selectedId: route.routeId }, pending.key, 2, next);
    expect(changedSelection.selectedId).toBe('new-route');
    const missing = completeCompareQuote(pending, pending.key, 2, { ...next, routes: [nextRoute] });
    expect(missing.selectedId).toBe('');
    expect(missing.chooseAgain).toBe(true);
    expect(missing.unavailableIssuer).toBe('ondo');
    expect(missing.value?.routes).toEqual([nextRoute]);
    expect(reselectionMessage(missing.value, missing.unavailableIssuer)).toContain('Ondo GM is unavailable');
    const restored = completeCompareQuote(missing, pending.key, 2, next);
    expect(restored.selectedId).toBe('');
    expect(reselectionMessage(restored.value, restored.unavailableIssuer)).toContain('Ondo GM has new prices');
    expect(completeCompareQuote(pending, 'AAPL|buy|1.00', 2, next)).toBe(pending);
    expect(completeCompareQuote(pending, pending.key, 1, next)).toBe(pending);
    const initial = completeCompareQuote({ ...pending, value: null, selectedId: '' }, pending.key, 2, next);
    expect(initial.selectedId).toBe('new-route');
  });
});

describe('quote review refresh', () => {
  test('refreshes the same request and selects its route rather than the first ranked route', async () => {
    const other = { ...nextRoute, routeId: 'other', routeKey: 'buy|other', expectedShares: '99' };
    const controller = new AbortController();
    let request = '';
    let signal: AbortSignal | null | undefined;
    const api = clientReturning({ ...fresh, routes: [other, nextRoute] }, (url, sentSignal) => { request = url; signal = sentSignal; });
    const result = await refreshSelectedQuote(api, quote, route, controller.signal);
    const params = new URL(request, 'https://example.test').searchParams;
    expect(Object.fromEntries(params)).toEqual({ ticker: 'TSLA', side: 'buy', amount: '1.00', slippageBps: '75' });
    expect(signal).toBe(controller.signal);
    expect(result.quote.quoteId).toBe('new');
    expect(result.route.routeId).toBe('new-route');
    expect(result.route.expectedShares).toBe('0.0018');
    expect(result.route.minShares).toBe('0.0017');
    expect(quote.quoteId).toBe('old');
    expect(route.minShares).toBe('0.0019');
  });

  test('rejects a changed listing, path, or ambiguous match without replacing the old terms', async () => {
    for (const routes of [
      [{ ...nextRoute, listingId: 'different' }],
      [{ ...nextRoute, routeKey: 'buy|different' }],
      [{ ...nextRoute, tokenOut: payment }],
      [nextRoute, { ...nextRoute, routeId: 'duplicate' }],
    ]) {
      await expect(refreshSelectedQuote(clientReturning({ ...fresh, routes }), quote, route, new AbortController().signal)).rejects.toThrow('selected listing and route');
    }
    expect(route.minShares).toBe('0.0019');
  });

  test('rejects mismatched request terms and already expired refreshed quotes', async () => {
    await expect(refreshSelectedQuote(clientReturning({ ...fresh, slippageBps: 50 }), quote, route, new AbortController().signal)).rejects.toThrow('different request');
    await expect(refreshSelectedQuote(clientReturning({ ...fresh, expiresAt: '2020-01-01T00:00:00Z' }), quote, route, new AbortController().signal)).rejects.toThrow('refreshed quote has expired');
  });

  test('counts down and fails closed for expired or invalid dates', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(secondsUntilExpiry('2026-01-01T00:00:01.001Z', now)).toBe(2);
    expect(secondsUntilExpiry('2026-01-01T00:00:01.001Z', now + 1001)).toBe(0);
    expect(secondsUntilExpiry('invalid', now)).toBe(0);
  });
});
