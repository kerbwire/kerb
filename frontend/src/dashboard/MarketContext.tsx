import type { CorporateActionsResult, Depth, PassportsResponse, PremiumHistory } from '../../../src/client';
import { decimal } from '../live';
import { relativeAge } from './presentation';

const issuerName = (id: string) => id === 'robinhood' ? 'Robinhood' : id === 'ondo' ? 'Ondo GM' : id;

export function PassportFacts({ passports }: { passports: PassportsResponse | null }) {
  if (!passports) return <p>Token passports unavailable.</p>;
  return <div className="passport-facts">{passports.passports.map(p => <section key={p.listingId}>
    <h3>{issuerName(p.listing.issuer)} · {p.listing.symbol}</h3>
    <dl className="fact-list">
      <div><dt>Registry</dt><dd>{p.listing.verified ? 'Verified' : 'Unverified'}</dd></div>
      <div><dt>Conversion</dt><dd>{'unavailable' in p.conversion ? p.conversion.unavailable : `${decimal(p.conversion.sharesPerToken)} shares/token`}</dd></div>
      <div><dt>Trading status</dt><dd>{p.controls.issuer === 'robinhood' ? (p.controls.tradableNow === null ? 'Unknown' : p.controls.tradableNow ? 'Tradable' : 'Not tradable') : (p.controls.sValuePaused === null ? 'Oracle status unknown' : p.controls.sValuePaused ? 'Oracle paused' : 'Oracle not paused')}</dd></div>
      <div><dt>Updated</dt><dd>{relativeAge(p.asOf)}</dd></div>
    </dl>
    {p.warnings.map(w => <p key={w}>{w}</p>)}
    <details className="market-disclosure"><summary>Issuer model, addresses and controls</summary>
      <p>{p.issuer.tokenModel.text}</p><p>Model source: {p.issuer.tokenModel.source || 'Unavailable'}</p>
      <p>Token address: {p.listing.address}</p>
      <p>Conversion: {'unavailable' in p.conversion ? p.conversion.unavailable : `${p.conversion.source} · ${relativeAge(p.conversion.readAt)} · ${p.conversion.paused ? 'paused' : 'not paused'}`}</p>
      <p>Issuer controls: {p.controls.issuer === 'robinhood' ? `status ${p.controls.issuerStatus || 'unavailable'} · tradable ${p.controls.tradableNow === null ? 'unknown' : p.controls.tradableNow ? 'yes' : 'no'} · oracle ${p.controls.chainlink.feed.address}` : `oracle pause ${p.controls.sValuePaused === null ? 'unknown' : p.controls.sValuePaused ? 'paused' : 'not paused'} · compliance ${p.controls.compliance?.address || 'unavailable'}`}</p>
    </details>
    <details className="market-disclosure"><summary>Restricted regions</summary><p>Rules {p.restrictedRegions.rulesVersion}: {p.restrictedRegions.countries.join(', ') || 'None returned'}</p></details>
  </section>)}</div>;
}

export function MarketContext({ history, depth, actions }: { history: PremiumHistory | null; depth: Depth | null; actions: CorporateActionsResult | null }) {
  return <section className="market-context"><h3>Market context</h3>
    <div className="market-section"><h4>History</h4>{!history ? <p>History unavailable.</p> : !history.points.length ? <p>No history observations for this period · {history.interval} interval · through {relativeAge(history.to)}.</p> : <><p>{history.points.length} observations · {history.interval} interval · through {relativeAge(history.to)}</p><details className="market-disclosure"><summary>View history observations</summary><ul>{history.points.map(point => <li key={point.t}>{relativeAge(point.t)} · {point.session} · reference {decimal(point.reference)} USD/share{point.listings.map(l => ` · ${l.symbol}: buy ${decimal(l.buyPerShare)}, sell ${decimal(l.sellPerShare)} USD/share`).join('')}</li>)}</ul></details></>}</div>
    <div className="market-section"><h4>Depth {depth && <small>· {relativeAge(depth.asOf)}</small>}</h4>{!depth ? <p>Depth unavailable.</p> : <><p>{depth.note}</p><div className="market-table-scroll"><table><thead><tr><th>Issuer / token</th><th>Size (USD)</th><th>Buy (USD/share)</th><th>Sell (USD/share)</th></tr></thead><tbody>{depth.listings.flatMap(l => l.levels.length ? l.levels.map((level, i) => <tr key={`${l.listingId}-${i}`}><th scope="row">{issuerName(l.issuer)} · {l.symbol}</th><td>{decimal(level.usd)}</td><td>{decimal(level.buyPerShare)}</td><td>{decimal(level.sellPerShare)}</td></tr>) : [<tr key={l.listingId}><th scope="row">{issuerName(l.issuer)} · {l.symbol}</th><td>—</td><td>—</td><td>—</td></tr>])}</tbody></table></div>{depth.listings.filter(l => l.unavailable).map(l => <p key={l.listingId}>{l.symbol}: {l.unavailable}</p>)}</>}</div>
    <div className="market-section"><h4>Corporate actions {actions && <small>· {relativeAge(actions.asOf)}</small>}</h4>{!actions ? <p>Corporate actions unavailable.</p> : <>{actions.warnings.map(w => <p key={w}>Partial data: {w}</p>)}{actions.events.length ? <ul>{actions.events.map(e => <li key={e.id}><strong>{e.kind} · {e.status}</strong> · {e.date ? relativeAge(e.date) : 'Date unavailable'} · {e.source}<br/>{e.explanation}</li>)}</ul> : <p>No corporate actions returned.</p>}</>}</div>
  </section>;
}
