import type { CorporateActionsResult, Depth, PassportsResponse, PremiumHistory } from '../../../src/client';
import { decimal } from '../live';
import { issuerName, relativeAge } from './presentation';

export function PassportFacts({ passports }: { passports: PassportsResponse | null }) {
  if (!passports) return <p>Issuer details unavailable.</p>;
  return <div className="passport-facts">{passports.passports.map(p => <section key={p.listingId}>
    <h3>{issuerName(p.listing.issuer)} · {p.listing.symbol}</h3>
    <dl className="fact-list">
      <div><dt>Token listing</dt><dd>{p.listing.verified ? 'Verified' : 'Unverified'}</dd></div>
      <div><dt>Shares per token</dt><dd>{'unavailable' in p.conversion ? 'Unavailable' : decimal(p.conversion.sharesPerToken)}</dd></div>
      <div><dt>Trading status</dt><dd>{p.controls.issuer === 'robinhood' ? (p.controls.tradableNow === null ? 'Unknown' : p.controls.tradableNow ? 'Tradable' : 'Not tradable') : (p.controls.sValuePaused === null ? 'Unknown' : p.controls.sValuePaused ? 'Issuer price feed paused' : 'Issuer price feed active')}</dd></div>
      <div><dt>Updated</dt><dd>{relativeAge(p.asOf)}</dd></div>
    </dl>
    {p.warnings.length > 0 && <p>Some issuer information could not be verified.</p>}
    <details className="market-disclosure"><summary>Issuer model, addresses and controls</summary>
      <p>{p.issuer.tokenModel.text}</p><p>Model source: {p.issuer.tokenModel.source || 'Unavailable'}</p>
      <p>Token address: {p.listing.address}</p>
      {p.warnings.map(w => <p key={w}>{w}</p>)}
      <p>Conversion: {'unavailable' in p.conversion ? p.conversion.unavailable : `${p.conversion.source} · ${relativeAge(p.conversion.readAt)} · ${p.conversion.paused ? 'paused' : 'not paused'}`}</p>
      <p>Issuer controls: {p.controls.issuer === 'robinhood' ? `status ${p.controls.issuerStatus || 'unavailable'} · tradable ${p.controls.tradableNow === null ? 'unknown' : p.controls.tradableNow ? 'yes' : 'no'} · oracle ${p.controls.chainlink.feed.address}` : `oracle pause ${p.controls.sValuePaused === null ? 'unknown' : p.controls.sValuePaused ? 'paused' : 'not paused'} · compliance ${p.controls.compliance?.address || 'unavailable'}`}</p>
    </details>
    <details className="market-disclosure"><summary>Restricted regions</summary><p>{p.restrictedRegions.countries.join(', ') || 'None returned'}</p></details>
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

export function MarketContext({ history, depth, actions }: { history: PremiumHistory | null; depth: Depth | null; actions: CorporateActionsResult | null }) {
  return <section className="market-context"><h3>Market context</h3>
    <div className="market-section"><h4>History</h4>{!history ? <p>History unavailable.</p> : !history.points.length ? <p>No history observations for this period · {history.interval} interval · through {relativeAge(history.to)}.</p> : <><p>{history.points.length} observations · {history.interval} interval · through {relativeAge(history.to)}</p><details className="market-disclosure"><summary>View history observations</summary><ul>{history.points.map(point => <li key={point.t}>{relativeAge(point.t)} · {point.session} · reference {decimal(point.reference)} USD/share{point.listings.map(l => ` · ${l.symbol}: buy ${decimal(l.buyPerShare)}, sell ${decimal(l.sellPerShare)} USD/share`).join('')}</li>)}</ul></details></>}</div>
    <div className="market-section"><h4>Depth {depth && <small>· {relativeAge(depth.asOf)}</small>}</h4>{!depth ? <p>Depth unavailable.</p> : <><p>{depth.note}</p><div className="market-table-scroll"><table><thead><tr><th>Issuer / token</th><th>Size (USD)</th><th>Buy (USD/share)</th><th>Sell (USD/share)</th></tr></thead><tbody>{depth.listings.flatMap(l => l.levels.length ? l.levels.map((level, i) => <tr key={`${l.listingId}-${i}`}><th scope="row">{issuerName(l.issuer)} · {l.symbol}</th><td>{decimal(level.usd)}</td><td>{decimal(level.buyPerShare)}</td><td>{decimal(level.sellPerShare)}</td></tr>) : [<tr key={l.listingId}><th scope="row">{issuerName(l.issuer)} · {l.symbol}</th><td>—</td><td>—</td><td>—</td></tr>])}</tbody></table></div>{depth.listings.filter(l => l.unavailable).map(l => <p key={l.listingId}>{l.symbol}: Depth unavailable.</p>)}</>}</div>
    <div className="market-section"><h4>Corporate actions {actions && <small>· {relativeAge(actions.asOf)}</small>}</h4>{!actions ? <p>Corporate actions unavailable.</p> : <>{actions.warnings.length > 0 && <p>Some corporate action data is unavailable.</p>}{actions.events.length ? <ul>{actions.events.map(e => <li key={e.id}><strong>{actionLabels[e.kind] ?? 'Other event'} · {actionStatuses[e.status] ?? 'Status unavailable'}</strong> · {e.date ? relativeAge(e.date) : 'Date unavailable'}<br/>{e.explanation}</li>)}</ul> : <p>No corporate actions reported.</p>}</>}</div>
  </section>;
}
