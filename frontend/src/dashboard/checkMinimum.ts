import type { Quote } from '../../../src/client';
import { blockedReference, currentObservation, protectedMinimum } from '../../../src/quote/protection';
import { perTokenToPerShare, pricePerShare, pricePerToken, sharesPerToken } from '../../../src/normalize/units';
import { quoteRefusalMessage } from './presentation';

// A display-side ceiling for both services. An existing server refusal always stands.
const limitBps = 300;
const fresh = (age: number, timestamp: string, limit: number, now: number) =>
  age >= 0 && age <= limit && currentObservation(timestamp, limit, now);

function backupPrice(quote: Quote, now: number) {
  for (const feed of quote.chainlink) {
    if (feed.basis !== 'per_token' || !fresh(feed.staleSeconds, feed.updatedAt, 3600, now)) continue;
    const route = quote.routes.find(r => r.issuer === 'robinhood' && r.listingId === feed.listingId);
    if (!route || route.conversion.pending || route.flags.includes('CORPORATE_ACTION_PENDING')) continue;
    try {
      const price = perTokenToPerShare(pricePerToken(feed.price), sharesPerToken(route.sharesPerToken));
      if (price.isFinite() && price.gt(0)) return price;
    } catch {
      // A feed without its own verified conversion cannot price a share.
    }
  }
  return null;
}

// Apply the same raw-amount comparison before ranking, selecting or refreshing a quote.
// No signed data is changed. Price warnings remain visible even if a backup reference exists.
export function checkMinimum(quote: Quote, now = Date.now()): Quote {
  if (!quote.routes.length) return quote;
  const ref = quote.reference;
  const mark = ref?.source === 'robinhood_rhj' && ref.basis === 'per_share' ? {
    ...ref, source: 'robinhood_rhj' as const, isTradingHalt: false,
    bid: pricePerShare(ref.bid), ask: pricePerShare(ref.ask), mid: pricePerShare(ref.mid),
  } : null;
  const stop = quote.routes.some(r => r.flags.includes('TRADING_HALT')) ? 'TRADING_HALT' :
    quote.routes.some(r => r.flags.includes('REFERENCE_SPREAD')) ? 'REFERENCE_SPREAD' :
      blockedReference(mark, limitBps)?.code;
  const primary = mark && fresh(mark.staleSeconds, mark.generatedAt, 900, now) ? mark.mid : null;
  const reference = stop ? null : primary ?? backupPrice(quote, now);
  const routes: Quote['routes'] = [];
  const refusals = [...quote.refusals];
  for (const route of quote.routes) {
    const { listingId, symbol, issuer } = route;
    let code = stop;
    if (!code && reference) {
      try {
        const total = BigInt(route.totalInRaw), minimum = BigInt(route.minOutRaw);
        if (minimum > BigInt(route.expectedOutRaw) || !protectedMinimum(quote.side, total, minimum,
          route.decimals, sharesPerToken(route.sharesPerToken), reference, limitBps)) code = 'UNSAFE_MINIMUM';
      } catch {
        code = 'NORMALIZATION_UNVERIFIED';
      }
    }
    if (code) {
      refusals.push({ listingId, issuer, symbol, code, detail: quoteRefusalMessage(code) });
    } else if (!primary && !route.flags.some(f => f === 'REFERENCE_STALE' || f === 'REFERENCE_UNAVAILABLE')) {
      // Retain informational estimates when the reference is missing. They cannot win a ranking.
      routes.push({ ...route, flags: [...route.flags, mark ? 'REFERENCE_STALE' : 'REFERENCE_UNAVAILABLE'] });
    } else {
      routes.push(route);
    }
  }
  return { ...quote, routes, refusals };
}
