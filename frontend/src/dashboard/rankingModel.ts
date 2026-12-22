import type { KerbClient, Markets, Quote, QuoteRequest } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import { issuerName } from './presentation';

export const sizes = ['100', '1000', '5000'] as const;
export type Sample = { nativeExpired?: boolean; quote?: Quote | null; markets?: Markets | null };
export type PriceRow = {
  issuer: string; network: string; price: Decimal; minPrice: Decimal | null;
  fees: string | null; gas: string | null; output: Decimal; minimum: Decimal | null;
  reason: string; observed: number; expires: number;
};

const positive = (v: string | null) => v != null && Number.isFinite(Number(v)) && Number(v) > 0;
const ageOk = (observed: number, expires: number, now: number) =>
  observed <= now + 2000 && observed < expires && now < expires && now - observed < 30_000;

// The swap output already reflects venue and Kerb fees. Add only the network charge.
// Missing gas is never treated as a zero-cost estimate in the ranking.
export function rankPrices(request: QuoteRequest, { quote, markets, nativeExpired }: Sample, now: number) {
  const rows: PriceRow[] = [];
  const expired: Pick<PriceRow, 'issuer' | 'network'>[] = [];
  const buy = request.side === 'buy';
  const match = (q: Quote | Markets) => q.ticker === request.ticker && q.side === request.side &&
    positive(request.amount) && new Decimal(q.amount).eq(request.amount);
  const make = (issuer: string, network: string, shares: string, proceeds: string | null,
    min: string | null, fees: string | null, gas: string | null, start: string, end: string, reason: string) => {
    const observed = Date.parse(start), expires = Date.parse(end);
    if (!ageOk(observed, expires, now)) {
      if (now >= expires || now - observed >= 30_000) expired.push({ issuer, network });
      return;
    }
    if (!positive(shares) || !positive(proceeds)) return;
    if (gas !== null && !(Number(gas) >= 0 && Number.isFinite(Number(gas)))) return;
    const total = new Decimal(proceeds!).plus(new Decimal(gas ?? 0).mul(buy ? 1 : -1));
    const output = new Decimal(buy ? shares : proceeds!);
    const minimum = positive(min) ? new Decimal(min!) : null;
    if (minimum && minimum.gt(output)) return;
    const price = total.div(shares);
    const minPrice = minimum ? buy ? total.div(minimum) : minimum.minus(gas ?? 0).div(shares) : null;
    if (gas == null) reason ||= 'Network cost unknown';
    if (total.lte(0) || minPrice?.lte(0)) reason = 'Costs exceed proceeds';
    rows.push({ issuer, network, price, minPrice, fees, gas, output, minimum, reason, observed, expires });
  };
  if (quote && match(quote)) {
    for (const r of quote.routes) {
      const reason = r.flags.some(f => ['TRADING_HALT', 'CORPORATE_ACTION_PENDING', 'IMPACT_HIGH',
        'PREMIUM_HIGH', 'DISCOUNT_HIGH', 'REFERENCE_UNAVAILABLE', 'REFERENCE_STALE', 'REFERENCE_SPREAD'].includes(f))
        ? 'Check quote warnings' : '';
      make(issuerName(r.issuer), 'Robinhood Chain', r.expectedShares, buy ? quote.amount : r.expectedNetUsd,
        buy ? r.minShares : r.minNetUsd, r.kerbFee.usd, r.gas.usd, quote.createdAt, quote.expiresAt, reason);
    }
  }
  if (markets && match(markets) && markets.unit === 'share') {
    for (const o of markets.offers) {
      const r = o.result;
      if (!r || !o.comparisonOnly || !positive(r.price) || !positive(r.output)) continue;
      const basis = new Decimal(buy ? markets.amount : r.output).div(buy ? r.output : markets.amount);
      if (basis.div(r.price).minus(1).abs().gt('0.00001')) continue;
      make(o.issuer, o.network, buy ? r.output : markets.amount, buy ? markets.amount : r.output,
        null, null, r.gasUsd, r.observedAt, r.expiresAt, '');
    }
  }
  rows.sort((a, b) => Number(!!a.reason) - Number(!!b.reason) ||
    a.price.cmp(b.price) * (buy ? 1 : -1) || a.network.localeCompare(b.network));
  const ranked = rows.filter(r => !r.reason);
  const wide = ranked.length >= 2 && Decimal.max(...ranked.map(r => r.price))
    .gt(Decimal.min(...ranked.map(r => r.price)).mul('1.03'));
  const leader = !wide && ranked.length >= 2 && !ranked[0].price.eq(ranked[1].price) ? ranked[0] : null;
  return { rows, leader, wide, expired, nativeExpired };
}

// Compare sizes only on request. Advance one size at a time so a single user
// cannot fan out three simultaneous requests to the same provider.
export async function sampleSizes(api: Pick<KerbClient, 'quote' | 'markets'>, ticker: string,
  signal: AbortSignal, emit: (size: string, sample: Sample) => void, reuse?: { size: string; sample: Sample }) {
  for (const amount of sizes) {
    if (signal.aborted) return;
    if (reuse?.size === amount) { emit(amount, reuse.sample); continue; }
    const req = { ticker, amount, side: 'buy' as const };
    const [quote, markets] = await Promise.allSettled([api.quote(req, signal), api.markets(req, signal)]);
    if (signal.aborted) return;
    emit(amount, { quote: quote.status === 'fulfilled' ? quote.value : null,
      markets: markets.status === 'fulfilled' ? markets.value : null });
  }
}
