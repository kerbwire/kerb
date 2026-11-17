import { useState } from 'react';
import type { Asset, Quote } from '../../../src/client';
import { decimal, age } from '../live';
import { AssetLogo,IssuerLogo } from '../components/AssetLogo';

export function ComparisonAnalysis({asset,quote,selectedId,onSelect,loading,error}:{asset:Asset,quote:Quote|null,selectedId:string,onSelect:(id:string)=>void,loading:boolean,error:string}){
 const [metric,setMetric]=useState<'output'|'cost'>('output');
 return <section className="comparison-analysis panel art-panel layer-frame">
  <div className="panel-heading"><div className="asset-title"><AssetLogo ticker={asset.ticker}/><div><h2>{asset.ticker} <span>{asset.name}</span></h2><p>{quote?.reference?`${quote.reference.source} · ${age(quote.reference.generatedAt)}`:'Reference mark unavailable'}</p></div></div><strong className="comparison-mark">{quote?.reference?'$'+decimal(quote.reference.mid):'—'}</strong></div>
  <div className="comparison-chart-heading"><div><span className="eyebrow">THE COMPARISON</span><h3>{metric==='output'?'What your amount gets.':'What the route costs.'}</h3></div><div className="metric-tabs" role="group" aria-label="Comparison measure"><button aria-pressed={metric==='output'} onClick={()=>setMetric('output')}>Net output</button><button aria-pressed={metric==='cost'} onClick={()=>setMetric('cost')}>Costs</button></div></div>
  {loading?<p role="status">Loading live routes…</p>:error?<p>No quote for this amount.</p>:!quote?<p>Enter an amount to request a quote.</p>:!quote.routes.length?<p role="status">No routes available for this amount.</p>:<div className="quote-bars">{quote.routes.map(route=><button key={route.routeId} className={selectedId===route.routeId?'selected':''} onClick={()=>onSelect(route.routeId)} aria-pressed={selectedId===route.routeId}><span className="quote-bar-label"><IssuerLogo issuer={route.issuer==='robinhood'?'Robinhood':route.issuer==='ondo'?'Ondo GM':route.issuer}/><span>{route.issuer} · {route.symbol}<small>{route.routeLabel}</small></span><strong>{metric==='output'?(quote.side==='buy'?`${decimal(route.expectedShares)} shares`:`${decimal(route.expectedNetUsd)} USDG`):`${decimal(route.allInPricePerShare)} USD / share`}</strong></span></button>)}</div>}
  {quote?.refusals.map(refusal=><p className="analysis-note" key={`${refusal.listingId}-${refusal.code}`}>{refusal.symbol}: {refusal.code} — {refusal.detail}</p>)}
  <p className="analysis-note">{metric==='output'?'Routes are ranked by the server; expected output is not guaranteed.':'All-in price per share includes Kerb fee and estimated gas; unavailable when gas cannot be priced.'}</p>
 </section>;
}
