import { useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { Asset, Quote } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import { decimal } from '../live';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import { compactDecimal, issuerName, quoteRefusalMessage, referencePriceLabel, relativeAge, shareEquivalent } from './presentation';

function priceAdvantage(quote: Quote) {
 const best = quote.routes[0];
 if (!best?.allInPricePerShare) return null;
 const other = quote.routes.find(route => route.issuer !== best.issuer);
 if (!other?.allInPricePerShare) return null;
 const price = new Decimal(best.allInPricePerShare);
 const baseline = new Decimal(other.allInPricePerShare);
 if (price.lte(0) || baseline.lte(0)) return null;
 const buy = quote.side === 'buy';
 const difference = buy ? baseline.minus(price) : price.minus(baseline);
 if (difference.lte(0)) return null;
 const percent = difference.div(baseline).mul(100);
 const label = percent.lt('0.001') ? '<0.001' : percent.toDecimalPlaces(3).toFixed();
 return `${label}% ${buy ? 'lower' : 'higher'} per share than ${issuerName(other.issuer)}, including estimated network costs.`;
}

export function ComparisonAnalysis({ asset, quote, reference, selectedId, onSelect, loading, error, priceLoading = false, expired = false }: { asset: Asset, quote: Quote | null, reference: Quote['reference'], selectedId: string, onSelect: (id: string) => void, loading: boolean, error: string, priceLoading?: boolean, expired?: boolean }) {
 const [metric, setMetric] = useState<'output' | 'cost'>('output');
 const advantage = quote && !expired && !loading && !error ? priceAdvantage(quote) : null;
 return <section className="comparison-analysis panel art-panel layer-frame" aria-busy={loading}>
  <div className="panel-heading"><div className="asset-title"><AssetLogo ticker={asset.ticker} /><div><h2>{asset.ticker} <span>{asset.name}</span></h2><p>{reference ? <time dateTime={reference.generatedAt}>{referencePriceLabel(reference.source)} · {relativeAge(reference.generatedAt)}</time> : priceLoading ? <span className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />Loading prices…</span> : 'Reference price unavailable'}</p></div></div><strong className="comparison-mark">{reference ? '$' + decimal(reference.mid) : '—'}</strong></div>
  <div className="comparison-chart-heading"><h3>{metric === 'cost' ? 'Cost per share' : quote?.side === 'buy' ? 'Share equivalent' : 'Estimated output'}</h3><div className="metric-tabs" role="group" aria-label="Comparison measure"><button aria-pressed={metric === 'output'} onClick={() => setMetric('output')}>Net output</button><button aria-pressed={metric === 'cost'} onClick={() => setMetric('cost')}>Costs</button></div></div>
  {loading && <p className="loading-cue" role="status"><LoaderCircle size={14} aria-hidden="true" />{quote ? 'Refreshing quote… Previous quote shown; not available for review.' : 'Loading live routes…'}</p>}
  {!loading && error && quote && <p role="status">Refresh failed. Previous quote shown; refresh before review.</p>}
  {!quote ? (loading ? null : error ? <p>No quote for this amount.</p> : <p>Enter an amount to compare quotes.</p>) : !quote.routes.length ? <p role="status">No routes available for this amount.</p> : <div className="quote-bars">{quote.routes.map(route => {
   const value = metric === 'cost' ? route.allInPricePerShare : quote.side === 'buy' ? route.expectedShares : route.expectedNetUsd;
   const unit = metric === 'cost' ? 'USD / share' : quote.side === 'buy' ? `${asset.ticker} shares` : 'USDG';
   const exact = value === null ? undefined : `${decimal(value)} ${unit}`;
   const output = value === null ? 'Unavailable' : metric === 'output' && quote.side === 'buy'
    ? shareEquivalent(value, asset.ticker) : `${compactDecimal(decimal(value))} ${unit}`;
   return <button key={route.routeId} className={selectedId === route.routeId ? 'selected' : ''} onClick={() => onSelect(route.routeId)} aria-pressed={selectedId === route.routeId}>
    <span className="quote-bar-label"><IssuerLogo issuer={issuerName(route.issuer)} /><span>
     {issuerName(route.issuer)} · {route.symbol}{' '}
     {advantage && route === quote.routes[0] && <span className="best-price">Best price</span>}
     {quote.routes.some(other => other !== route && other.listingId === route.listingId) && <small>{route.routeLabel}</small>}
    </span><strong title={exact}>{output}</strong></span>
   </button>;
  })}</div>}
  {!!quote?.routes.length && <p className="analysis-note">{advantage ? `${issuerName(quote.routes[0].issuer)} is ${advantage}` : metric === 'output' ? 'Estimates after fees. Network costs may change.' : 'Includes the Kerb fee and estimated network costs.'}</p>}
  {!!quote?.refusals.length && <details className="dashboard-disclosure"><summary>Unavailable options</summary>{quote.refusals.map(refusal => <p key={`${refusal.listingId}-${refusal.code}`}>{refusal.symbol}: {quoteRefusalMessage(refusal.code)}</p>)}</details>}
 </section>;
}
