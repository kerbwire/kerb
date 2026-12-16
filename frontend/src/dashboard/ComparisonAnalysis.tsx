import { useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { Asset, Quote } from '../../../src/client';
import { decimal, age } from '../live';
import { AssetLogo,IssuerLogo } from '../components/AssetLogo';
import { issuerName, quoteRefusalMessage, referencePriceLabel } from './presentation';

export function ComparisonAnalysis({asset,quote,reference,selectedId,onSelect,loading,error,priceLoading=false}:{asset:Asset,quote:Quote|null,reference:Quote['reference'],selectedId:string,onSelect:(id:string)=>void,loading:boolean,error:string,priceLoading?:boolean}){
 const [metric,setMetric]=useState<'output'|'cost'>('output');
 return <section className="comparison-analysis panel art-panel layer-frame" aria-busy={loading}>
  <div className="panel-heading"><div className="asset-title"><AssetLogo ticker={asset.ticker}/><div><h2>{asset.ticker} <span>{asset.name}</span></h2><p>{reference?`${referencePriceLabel(reference.source)} · ${age(reference.generatedAt)}`:priceLoading?<span className="loading-cue"><LoaderCircle size={13} aria-hidden="true"/>Loading prices…</span>:'Reference price unavailable'}</p></div></div><strong className="comparison-mark">{reference?'$'+decimal(reference.mid):'—'}</strong></div>
  <div className="comparison-chart-heading"><div><span className="eyebrow">THE COMPARISON</span><h3>{metric==='output'?'What your amount gets.':'What the route costs.'}</h3></div><div className="metric-tabs" role="group" aria-label="Comparison measure"><button aria-pressed={metric==='output'} onClick={()=>setMetric('output')}>Net output</button><button aria-pressed={metric==='cost'} onClick={()=>setMetric('cost')}>Costs</button></div></div>
  {loading&&<p className="loading-cue" role="status"><LoaderCircle size={14} aria-hidden="true"/>{quote?'Refreshing quote… Previous quote shown; not available for review.':'Loading live routes…'}</p>}
  {!loading&&error&&quote&&<p role="status">Refresh failed. Previous quote shown; refresh before review.</p>}
  {!quote?(loading?null:error?<p>No quote for this amount.</p>:<p>Enter an amount to request a quote.</p>):!quote.routes.length?<p role="status">No routes available for this amount.</p>:<div className="quote-bars">{quote.routes.map(route=><button key={route.routeId} className={selectedId===route.routeId?'selected':''} onClick={()=>onSelect(route.routeId)} aria-pressed={selectedId===route.routeId}><span className="quote-bar-label"><IssuerLogo issuer={issuerName(route.issuer)}/><span>{issuerName(route.issuer)} · {route.symbol}<small>{route.routeLabel}</small></span><strong>{metric==='output'?(quote.side==='buy'?`${decimal(route.expectedShares)} shares`:`${decimal(route.expectedNetUsd)} USDG`):`${decimal(route.allInPricePerShare)} USD / share`}</strong></span></button>)}</div>}
  {quote?.refusals.map(refusal=><p className="analysis-note" key={`${refusal.listingId}-${refusal.code}`}>{refusal.symbol}: {quoteRefusalMessage(refusal.code)}</p>)}
  <p className="analysis-note">{metric==='output'?'Routes are ranked after fees and estimated network costs. Final amounts may differ.':'All-in price per share includes Kerb fee and estimated gas; unavailable when gas cannot be priced.'}</p>
 </section>;
}
