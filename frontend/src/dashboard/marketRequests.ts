import { customer } from '../customer';
import { type ApiConfig, type Asset } from '../../../src/client';

// The app shell and dashboard mount together on a direct link. Share only a pending
// configuration read. A later visit and all transaction-time checks still fetch afresh.
export function startupConfigReader(load: () => Promise<ApiConfig>) {
  let pending: Promise<ApiConfig> | undefined;
  return () => pending ??= load().finally(() => { pending = undefined; });
}
export const readStartupConfig = startupConfigReader(() => customer.config());

export function needsIssuerBoard(
  page: string, ticker: string, native: Asset[] | null, saved: string[], directory: Asset[], waiting: boolean,
  mode?: ApiConfig['mode'],
): boolean {
  // One comparison already includes its own reference. Only trading deployments
  // need the broader board for balance sizing. Wait for mode before requesting it.
  if (page === '/compare') return mode === 'trade' && !!ticker && !!native?.some(a => a.ticker === ticker);
  if (page === '/baskets' || page === '/after-hours') return true;
  if (page !== '/watchlist') return page === '';
  if (!saved.length) return true; // suggested markets
  if (!native) return false;
  if (native.some(a => saved.includes(a.ticker))) return true;
  // Suggestions return when none of the saved symbols can be resolved.
  return !waiting && !directory.some(a => saved.includes(a.ticker));
}
