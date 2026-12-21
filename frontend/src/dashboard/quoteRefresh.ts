import type { KerbClient, Quote, RouteOption } from '../../../src/client';

export function secondsUntilExpiry(date: string, now: number): number {
  const expiry = Date.parse(date);
  return Number.isFinite(expiry) ? Math.max(0, Math.ceil((expiry - now) / 1000)) : 0;
}

export function matchingRoute(routes: RouteOption[], route: RouteOption): RouteOption | null {
  const matches = routes.filter(candidate => candidate.listingId === route.listingId && candidate.routeKey === route.routeKey && candidate.issuer === route.issuer && candidate.symbol === route.symbol && candidate.decimals === route.decimals && candidate.token.toLowerCase() === route.token.toLowerCase() && candidate.tokenIn.toLowerCase() === route.tokenIn.toLowerCase() && candidate.tokenOut.toLowerCase() === route.tokenOut.toLowerCase());
  return matches.length === 1 ? matches[0] : null;
}

export async function refreshSelectedQuote(api: Pick<KerbClient, 'quote'>, quote: Quote, route: RouteOption, signal: AbortSignal) {
  const next = await api.quote({ ticker: quote.ticker, side: quote.side, amount: quote.amount, slippageBps: quote.slippageBps }, signal);
  const match = matchingRoute(next.routes, route);
  if (!match) throw new Error('The selected listing and route are no longer available. Return to Compare to choose a route.');
  if (!secondsUntilExpiry(next.expiresAt, Date.now())) throw new Error('The refreshed quote has expired. Try refreshing again.');
  return { quote: next, route: match };
}
