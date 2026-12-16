import { useState } from 'react';
import { ArrowUpRight, ArrowRight, Star, Search, Receipt, Layers, Globe2, ShieldCheck, X, LoaderCircle } from 'lucide-react';
import type { Asset, Board } from '../../../src/client';
import { boardRow, decimal, age, type TrackedBuild } from '../live';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import { Button } from '../components/ui/button';
import { issuerName, referencePriceLabel } from './presentation';

type Props = { assets: Asset[], board: Board | null, boardError: string, boardLoading: boolean, watch: string[], tracked: TrackedBuild[], toggleWatch: (ticker: string) => void };
export function Overview({ assets, board, boardError, boardLoading, watch, tracked, toggleWatch }: Props) {
 const [search, setSearch] = useState('');
 const listings = assets.flatMap(a => a.listings), issuers = [...new Set(listings.map(l => l.issuer))];
 const filtered = assets.filter(a => `${a.ticker} ${a.name}`.toLowerCase().includes(search.toLowerCase()));
 return <div className="overview-view">
  <div className="workspace-metrics">
   <div className="workspace-metric"><Layers size={17} /><strong>{assets.length}<span>enabled assets</span></strong><small>{listings.length} issuer listings</small></div>
   <div className="workspace-metric"><Globe2 size={17} /><strong>1<span>chain represented</span></strong><small>Robinhood Chain</small></div>
   <a className="workspace-metric" href="/dashboard/watchlist"><Star size={17} /><strong>{watch.length}<span>saved tickers</span></strong><small>Your watchlist <ArrowUpRight size={12} /></small></a>
   <a className="workspace-metric" href="/dashboard/receipts"><Receipt size={17} /><strong>{tracked.length}<span>tracked builds</span></strong><small>Review your records <ArrowUpRight size={12} /></small></a>
  </div>
  <div className="overview-columns">
   <section className="market-directory art-panel layer-frame">
    <div className="directory-heading"><div><span className="eyebrow">START WITH THE UNDERLYING</span><h2>The issuer landscape.</h2></div><span className="sample-pill">Server market facts</span></div>
    <label className="directory-search"><Search size={17} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Find a ticker or asset" aria-label="Search market" />{search && <button aria-label="Clear market search" onClick={() => setSearch('')}><X size={15} /></button>}</label>
    <div className="market-directory-labels"><span>ASSET</span><span>ISSUER LISTINGS</span><span>REFERENCE MARK</span></div>
    <div className="market-directory-list">{filtered.map(asset => {
     const row = boardRow(board, asset.ticker); return <div className="market-asset-row" key={asset.ticker}>
      <a href={'/dashboard/compare?ticker=' + encodeURIComponent(asset.ticker)} aria-label={`Compare ${asset.ticker} (${asset.name}) issuers${row?.reference ? `, ${referencePriceLabel(row.reference.source)} ${row.reference.mid} USD per share, ${age(row.reference.generatedAt)}` : boardLoading ? ', loading prices' : ''}`}><span className="market-identity"><AssetLogo ticker={asset.ticker} /><span><strong>{asset.ticker}</strong><small>{asset.name}</small></span></span><span className="market-listings"><span className="issuer-stack">{[...new Set(asset.listings.map(r => r.issuer))].map(issuer => <IssuerLogo key={issuer} issuer={issuerName(issuer)} />)}</span><small>{asset.listings.length} listings · Robinhood Chain</small></span><span className="market-mark"><span>{row?.reference ? '$' + decimal(row.reference.mid) : boardLoading ? <span className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />Loading prices…</span> : 'Unavailable'}<small>{row?.reference ? `${referencePriceLabel(row.reference.source)} · ${age(row.reference.generatedAt)}` : boardLoading ? 'Reference pending' : 'Reference price unavailable'}</small></span><ArrowUpRight size={15} /></span></a>
      <button className="watch-toggle" aria-label={`${watch.includes(asset.ticker) ? 'Remove' : 'Add'} ${asset.ticker} ${watch.includes(asset.ticker) ? 'from' : 'to'} watchlist`} aria-pressed={watch.includes(asset.ticker)} onClick={() => toggleWatch(asset.ticker)}><Star size={16} fill={watch.includes(asset.ticker) ? 'currentColor' : 'none'} /></button>
     </div>
    })}</div>
    {!filtered.length && <div className="directory-empty"><Search size={23} /><p>No matching enabled assets.</p><button onClick={() => setSearch('')}>Clear search <ArrowRight size={14} /></button></div>}
    <div className="directory-footer"><span>{boardError || (board ? `Board ${age(board.asOf)} · ${issuers.length} issuers` : boardLoading ? 'Loading board…' : 'Board unavailable')}</span>{boardError ? <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload market</Button> : <a href="/dashboard/compare">Open comparison <ArrowRight size={14} /></a>}</div>
   </section>
   <div className="overview-side">
    <section className="watch-summary art-panel layer-frame"><img className="panel-ornament" src="/media/border-corner-v2.png" alt="" /><div className="panel-heading"><h2>Your watchlist</h2><a href="/dashboard/watchlist" aria-label="Open watchlist"><ArrowUpRight size={18} /></a></div><p>Keep the tickers you want to revisit.</p><div className="watch-pills">{watch.length ? watch.slice(0, 5).map(t => <a href={'/dashboard/compare?ticker=' + encodeURIComponent(t)} key={t}><AssetLogo ticker={t} />{t}<ArrowUpRight size={12} /></a>) : <span>Star an asset to save it here.</span>}</div></section>
    <section className="recent-summary art-panel layer-frame"><div className="panel-heading"><h2>Recent builds</h2><Receipt size={17} /></div>{tracked.length ? <div className="recent-records">{tracked.slice(0, 3).map(r => <a key={r.id} href="/dashboard/receipts"><Receipt size={18} /><span><strong>{r.txHash ? 'Transaction saved' : 'Route saved'}</strong><small>View in Receipts</small></span><ArrowUpRight size={15} /></a>)}</div> : <div className="no-records"><Receipt size={24} /><p>Tracked builds will appear here.</p><a href="/dashboard/compare">Compare a ticker <ArrowRight size={14} /></a></div>}</section>
    <a href="/docs#rules" className="rules-guide art-panel layer-frame"><ShieldCheck size={24} /><span className="eyebrow">BEFORE YOU SIGN</span><h3>Read the rules.<br />Then the route.</h3><p>Token controls, eligibility and the checks that can stop a build.</p><span className="text-link">Explore the approach <ArrowUpRight size={15} /></span><img className="panel-ornament" src="/media/border-corner-v2.png" alt="" /></a>
   </div>
  </div>
 </div>;
}
export function Watchlist({ assets, board, boardError, boardLoading, watch, toggleWatch }: Omit<Props, 'tracked'>) {
 const [search, setSearch] = useState(''); const shown = assets.filter(a => watch.includes(a.ticker) && `${a.ticker} ${a.name}`.toLowerCase().includes(search.toLowerCase()));
 return <section className="watchlist-view"><div className="watchlist-toolbar"><label className="directory-search"><Search size={17} /><input aria-label="Search watchlist" placeholder="Find a saved ticker" value={search} onChange={e => setSearch(e.target.value)} /></label><Button size="sm" variant="outline" asChild><a href="/dashboard">Add tickers <ArrowUpRight size={14} /></a></Button></div>
  {boardError && <p role="status">{boardError} <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload market</Button></p>}
  {shown.length ? <div className="watchlist-grid">{shown.map(asset => { const row = boardRow(board, asset.ticker); return <article className="watchlist-card art-panel layer-frame" key={asset.ticker}><img className="panel-ornament" src="/media/border-corner-v2.png" alt="" /><div className="watchlist-card-top"><AssetLogo ticker={asset.ticker} /><button className="watch-toggle" aria-label={`Remove ${asset.ticker} from watchlist`} onClick={() => toggleWatch(asset.ticker)}><Star size={17} fill="currentColor" /></button></div><span className="eyebrow">ROBINHOOD CHAIN</span><h2>{asset.ticker}</h2><p>{asset.name}</p><strong className="watchlist-price">{row?.reference ? '$' + decimal(row.reference.mid) : boardLoading ? <span className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />Loading prices…</span> : 'Unavailable'}<small>{row?.reference ? `${referencePriceLabel(row.reference.source)} · ${age(row.reference.generatedAt)}` : boardLoading ? 'Reference pending' : 'Reference price unavailable'}</small></strong><div className="watchlist-card-bottom"><span>{asset.listings.length} issuer listings</span><a href={'/dashboard/compare?ticker=' + encodeURIComponent(asset.ticker)}>Compare <ArrowUpRight size={14} /></a></div></article> })}</div> : <div className="empty-state layer-frame"><Star size={30} /><h2>{watch.length ? 'No matching enabled tickers.' : 'Your watchlist is empty.'}</h2><p>{watch.length ? 'Saved tickers may be unavailable in the current catalog.' : 'Save a ticker to revisit it here.'}</p><Button asChild><a href="/dashboard">Browse assets <ArrowRight size={14} /></a></Button></div>}
 </section>;
}
