export * from '../src/client.js';
export { cleanSymbol, extraAssets, resolveMarket } from '../src/markets/model.js';
import { createKerbClient, ApiError, type KerbClient, type QuoteRequest } from '../src/client.js';
import { extraAssets, resolveMarket } from '../src/markets/model.js';

/** An information query. Keep failures visible so missing coverage cannot look like a winning price. */
export async function compare(
  api: Pick<KerbClient, 'assets' | 'quote' | 'markets'>,
  request: Pick<QuoteRequest, 'ticker' | 'side' | 'amount'>,
  signal?: AbortSignal,
) {
  const { tickers } = await api.assets();
  signal?.throwIfAborted();
  const ticker = resolveMarket(
    request.ticker,
    tickers.map((t) => t.ticker),
  );
  if (!ticker) throw new ApiError('TICKER_NOT_ENABLED', 'Unsupported asset', 400);
  const q = { ticker, side: request.side, amount: request.amount };
  const extra = extraAssets.find((a) => a.ticker === ticker);
  const [robinhood, external] = await Promise.allSettled([
    extra ? Promise.resolve(null) : api.quote(q, signal),
    api.markets(q, signal),
  ]);
  signal?.throwIfAborted();
  for (const result of [robinhood, external]) {
    if (
      result.status === 'rejected' &&
      result.reason instanceof ApiError &&
      [401, 403, 451].includes(result.reason.status)
    )
      throw result.reason;
  }
  if (external.status === 'rejected' && (extra || robinhood.status === 'rejected')) throw external.reason;
  return {
    ...q,
    unit: extra?.unit ?? 'share',
    robinhoodChain: robinhood.status === 'fulfilled' ? robinhood.value : null,
    otherMarkets: external.status === 'fulfilled' ? external.value : null,
    unavailable: [
      ...(robinhood.status === 'rejected' ? ['Robinhood Chain'] : []),
      ...(external.status === 'rejected' ? ['External markets'] : []),
    ],
  };
}

/** Configure one API origin. No provider keys, private keys or wallet permissions required. */
export function kerb(origin: string, fetchImpl: typeof fetch = fetch) {
  const api = createKerbClient(origin, fetchImpl);
  return {
    ...api,
    compare: (request: Parameters<typeof compare>[1], signal?: AbortSignal) => compare(api, request, signal),
  };
}
