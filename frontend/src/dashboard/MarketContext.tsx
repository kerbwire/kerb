import { localize } from '../locale';
import type { CorporateActionsResult, Depth, PassportsResponse, PremiumHistory } from '../../../src/client';
import { decimal } from '../live';
import { issuerName, relativeAge } from './presentation';
import { PriceHistory } from './PriceHistory';
import type { PriceWindow } from './HistoryRanges';
import { MarketDepth } from './MarketDepth';

export function PassportFacts({ passports }: { passports: PassportsResponse | null }) {
  if (!passports) return <p>{localize("Issuer details unavailable.")}</p>;
  return <div className="passport-facts">{passports.passports.map(p => <section key={p.listingId}>
    <h3>{issuerName(p.listing.issuer)} · {p.listing.symbol}</h3>
    <dl className="fact-list">
      <div><dt>{localize("Token listing")}</dt><dd>{p.listing.verified ? localize("Verified") : localize("Unverified")}</dd></div>
      <div><dt>{localize("Shares per token")}</dt><dd>{'unavailable' in p.conversion ? localize("Unavailable") : decimal(p.conversion.sharesPerToken)}</dd></div>
      <div><dt>{localize("Trading status")}</dt><dd>{p.controls.issuer === 'robinhood' ? (p.controls.tradableNow === null ? 'Unknown' : p.controls.tradableNow ? 'Tradable' : 'Not tradable') : (p.controls.sValuePaused === null ? 'Unknown' : p.controls.sValuePaused ? 'Issuer price feed paused' : 'Issuer price feed active')}</dd></div>
      <div><dt>{localize("Updated")}</dt><dd>{relativeAge(p.asOf)}</dd></div>
    </dl>
    {p.warnings.length > 0 && <p>{localize("Some issuer information could not be verified.")}</p>}
    <details className="market-disclosure"><summary>{localize("Issuer model, addresses and controls")}</summary>
      <p>{p.issuer.tokenModel.text}</p><p>{localize("Model source:")} {p.issuer.tokenModel.source || 'Unavailable'}</p>
      <p>{localize("Token address:")} {p.listing.address}</p>
      {p.warnings.map(w => <p key={w}>{w}</p>)}
      <p>{localize("Conversion:")} {'unavailable' in p.conversion ? p.conversion.unavailable : `${p.conversion.source} · ${relativeAge(p.conversion.readAt)} · ${p.conversion.paused ? 'paused' : 'not paused'}`}</p>
      <p>{localize("Issuer controls:")} {p.controls.issuer === 'robinhood' ? `status ${p.controls.issuerStatus || 'unavailable'} · tradable ${p.controls.tradableNow === null ? 'unknown' : p.controls.tradableNow ? 'yes' : 'no'} · oracle ${p.controls.chainlink.feed.address}` : `oracle pause ${p.controls.sValuePaused === null ? 'unknown' : p.controls.sValuePaused ? 'paused' : 'not paused'} · compliance ${p.controls.compliance?.address || 'unavailable'}`}</p>
    </details>
    <details className="market-disclosure"><summary>{localize("Restricted regions")}</summary><p>{p.restrictedRegions.countries.join(', ') || 'None returned'}</p></details>
  </section>)}</div>;
}

const actionLabels: Partial<Record<string, string>> = {
  cash_dividend: 'Cash dividend',
  stock_split: 'Stock split',
  reverse_split: 'Reverse stock split',
  multiplier_change: 'Shares per token change',
  shares_per_token_change: 'Shares per token change',
  other: 'Other event',
};
const actionStatuses: Partial<Record<string, string>> = { upcoming: 'Upcoming', in_progress: 'In progress', completed: 'Completed', observed: 'Observed' };

export function MarketContext({ history, chart, depth, actions }: {
  history?: PremiumHistory | null; chart?: PriceWindow; depth: Depth | null; actions: CorporateActionsResult | null;
}) {
  return <section className="market-context" aria-label={localize("Market context")}>
    <PriceHistory history={chart ? chart.data : history ?? null} chart={chart}/>
    <MarketDepth depth={depth} />
    <div className="market-section"><h4>{localize("Corporate actions")} {actions && <small>· {relativeAge(actions.asOf)}</small>}</h4>{!actions ? <p>{localize("Corporate actions unavailable.")}</p> : <>{actions.warnings.length > 0 && <p>{localize("Some corporate action data is unavailable.")}</p>}{actions.events.length ? <ul>{actions.events.map(e => <li key={e.id}><strong>{actionLabels[e.kind] ?? 'Other event'} · {actionStatuses[e.status] ?? 'Status unavailable'}</strong> · {e.date ? relativeAge(e.date) : localize("Date unavailable")}<br />{e.explanation}</li>)}</ul> : <p>{localize("No corporate actions reported.")}</p>}</>}</div>
  </section>;
}
