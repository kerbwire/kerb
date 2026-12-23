import { localize } from '../locale';
import { CircleMinus, ShieldAlert, TriangleAlert } from 'lucide-react';
import type { Quote } from '../../../src/client';
import { IssuerLogo } from '../components/AssetLogo';
import { issuerName, quoteFlagMessage, quoteRefusalMessage } from './presentation';
import './quote-checks.css';

const attention = ['TRADING_HALT', 'REFERENCE_SPREAD', 'IMPACT_HIGH', 'PREMIUM_HIGH', 'DISCOUNT_HIGH',
  'CORPORATE_ACTION_PENDING', 'REFERENCE_STALE', 'REFERENCE_UNAVAILABLE'];
const excluded = new Set(['IMPACT_CHECK_FAILED', 'IMPACT_TOO_HIGH', 'PRICE_SANITY_FAILED', 'UNSAFE_MINIMUM',
  'TRADING_HALT', 'REFERENCE_SPREAD', 'NORMALIZATION_UNVERIFIED']);

// Avoid showing a past decision as the status of a different size or an expired route.
export function QuoteChecks({ selected, refusals, wide, current }: {
  selected?: Quote['routes'][number];
  refusals: Quote['refusals'];
  wide: boolean;
  current: boolean;
}) {
  const warnings = current && selected ? attention.filter(flag => selected.flags.includes(flag)) : [];
  const blocked = current ? refusals.filter(r => excluded.has(r.code)) : [];
  const review = warnings.length + Number(wide);
  if (!blocked.length && !review) return null;
  return <section className="quote-checks spread-warning" role="status" aria-label={localize("Quote checks")}>
    <div className="quote-checks-head">
      <strong><ShieldAlert size={18} aria-hidden/> {localize("Quote checks")}</strong>
      {review > 0 && <span>{review} {review === 1 ? localize("warning") : localize("warnings")}</span>}
      {blocked.length > 0 && <span data-block>{blocked.length} {localize("excluded")}</span>}
    </div>
    <ul>
      {selected && warnings.map(flag => <li key={flag}>
        <b><IssuerLogo issuer={issuerName(selected.issuer)} /><span>{selected.symbol}<small>Robinhood Chain</small></span></b>
        <strong><TriangleAlert size={15} aria-hidden/>
          {flag === 'IMPACT_HIGH' && selected.impactBps != null ? (selected.impactBps / 100).toFixed(2) + '% impact' : localize("Review")}
        </strong>
        <span>{flag === 'IMPACT_HIGH' ? localize("High price impact. Try a smaller amount.") : quoteFlagMessage(flag)}</span>
      </li>)}
      {blocked.map(r => <li key={r.listingId} data-block>
        <b><IssuerLogo issuer={issuerName(r.issuer)} /><span>{r.symbol}<span className="sr-only"> {localize("excluded.")}</span><small>Robinhood Chain</small></span></b>
        <strong aria-hidden><CircleMinus size={15}/>{localize("Excluded")}</strong>
        <span>{localize(quoteRefusalMessage(r.code))}</span>
      </li>)}
      {wide && <li>
        <b>{localize("Across venues")}</b>
        <strong><TriangleAlert size={15} aria-hidden/>{localize("Over 3% apart")}</strong>
        <span>{localize("Prices differ by more than 3%. Check liquidity and fees before comparing these estimates.")}</span>
      </li>}
    </ul>
  </section>;
}
