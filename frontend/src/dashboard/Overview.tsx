import { useState, type ReactNode } from 'react';
import { ArrowUpRight, ArrowRight, Star, Search, X, LoaderCircle } from 'lucide-react';
import type { Asset, Board } from '../../../src/client';
import { boardRow, decimal, age } from '../live';
import { matchesAsset } from './Markets';
import { extraAssets } from '../../../src/markets/model';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import { Button } from '../components/ui/button';
import { issuerName, referencePriceLabel } from './presentation';

type Props = { assets: Asset[], board: Board | null, boardError: string, boardLoading: boolean, watch: string[], toggleWatch: (ticker: string) => void };
export function Overview({ assets, board, boardError, boardLoading, watch, activity, toggleWatch }: Props & { activity: ReactNode }) {
 const [search, setSearch] = useState('');
 const filtered = assets.filter(a => matchesAsset(a,search));
 return <div className="overview-view">
  <div className="overview-columns">
   <section className="market-directory art-panel layer-frame">
    <div className="directory-heading"><h2>Asset directory</h2><span className="catalog-count">{filtered.length} {filtered.length === 1 ? 'asset' : 'assets'}</span></div>
    <div className="directory-search"><Search size={17} aria-hidden="true" /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search assets or tickers" aria-label="Search market" />{search && <button aria-label="Clear market search" onClick={() => setSearch('')}><X size={15} /></button>}</div>
    <div className="market-directory-labels"><span>Asset</span><span>Issuers</span><span>Reference price</span></div>
    <div className="market-directory-list ticker-scroll" role="region" aria-label="Asset directory" tabIndex={0}>{filtered.map(asset => {
     const row = boardRow(board, asset.ticker);
     const extra=extraAssets.find(a=>a.ticker===asset.ticker); return <div className="market-asset-row" key={asset.ticker}>
      <a href={'/dashboard/compare?ticker=' + encodeURIComponent(asset.ticker)} aria-label={`Compare ${asset.ticker} (${asset.name})${row?.reference ? `, ${referencePriceLabel(row.reference.source)} ${row.reference.mid} USD per share, ${age(row.reference.generatedAt)}` : boardLoading ? ', loading prices' : ''}`}>
       <span className="market-identity"><AssetLogo ticker={asset.ticker} /><span><strong>{asset.ticker}</strong><small>{asset.name}</small></span></span>
       <span className="market-listings"><span className="issuer-stack"><MarketLogos asset={asset}/></span></span>
       <span className="market-mark"><span>{extra?'View quotes':row?.reference ? '$' + decimal(row.reference.mid) : boardLoading ? <span className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />Loading prices…</span> : 'Unavailable'}{row?.reference && <small><time dateTime={row.reference.generatedAt} title={referencePriceLabel(row.reference.source)}>{age(row.reference.generatedAt)}</time></small>}</span><ArrowUpRight size={15} aria-hidden="true" /></span>
      </a>
      <button className="watch-toggle" aria-label={`${watch.includes(asset.ticker) ? 'Remove' : 'Add'} ${asset.ticker} ${watch.includes(asset.ticker) ? 'from' : 'to'} watchlist`} aria-pressed={watch.includes(asset.ticker)} onClick={() => toggleWatch(asset.ticker)}><Star size={16} fill={watch.includes(asset.ticker) ? 'currentColor' : 'none'} /></button>
     </div>
    })}</div>
    {!filtered.length && <div className="directory-empty"><Search size={23} aria-hidden="true" /><p>No matching assets.</p><button onClick={() => setSearch('')}>Clear search <ArrowRight size={14} /></button></div>}
    <div className="directory-footer">{boardError ? <><span>{boardError}</span><Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload market</Button></> : <a href="/dashboard/compare">Compare assets <ArrowRight size={14} /></a>}</div>
   </section>
   <div className="overview-side">
    <section className="watch-summary art-panel layer-frame"><img className="panel-ornament" src="/media/border-corner-v2.png" alt="" /><div className="panel-heading"><h2>Your watchlist</h2><a href="/dashboard/watchlist" aria-label="Open watchlist"><ArrowUpRight size={18} /></a></div><div className="watch-pills">{watch.length ? watch.slice(0, 5).map(t => <a href={'/dashboard/compare?ticker=' + encodeURIComponent(t)} key={t}><AssetLogo ticker={t} />{t}<ArrowUpRight size={12} /></a>) : <span>Star an asset to save it here.</span>}</div></section>
    <section className="recent-summary art-panel layer-frame"><div className="panel-heading"><h2>Recent activity</h2><a href="/dashboard/receipts" aria-label="Open receipts"><ArrowUpRight size={18} /></a></div>{activity ?? <div className="no-records"><p>No trades on this device yet.</p></div>}</section>
   </div>
  </div>
 </div>;
}
export function Watchlist({ assets, board, boardError, boardLoading, watch, toggleWatch }: Props) {
 const [search, setSearch] = useState(''); const shown = assets.filter(a => watch.includes(a.ticker) && matchesAsset(a,search));
 return <section className="watchlist-view"><div className="watchlist-toolbar"><label className="directory-search"><Search size={17} /><input aria-label="Search watchlist" placeholder="Find a saved ticker" value={search} onChange={e => setSearch(e.target.value)} /></label><Button size="sm" variant="outline" asChild><a href="/dashboard">Add assets <ArrowUpRight size={14} /></a></Button></div>
  {boardError && <p role="status">{boardError} <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload market</Button></p>}
  {shown.length ? <div className="watchlist-grid">{shown.map(asset => { const row = boardRow(board, asset.ticker);
     const extra=extraAssets.find(a=>a.ticker===asset.ticker); return <article className="watchlist-card art-panel layer-frame" key={asset.ticker}><img className="panel-ornament" src="/media/border-corner-v2.png" alt="" /><div className="watchlist-card-top"><AssetLogo ticker={asset.ticker} /><button className="watch-toggle" aria-label={`Remove ${asset.ticker} from watchlist`} onClick={() => toggleWatch(asset.ticker)}><Star size={17} fill="currentColor" /></button></div><h2>{asset.ticker}</h2><p>{asset.name}</p><strong className="watchlist-price">{extra?'View quotes':row?.reference ? '$' + decimal(row.reference.mid) : boardLoading ? <span className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />Loading prices…</span> : 'Reference price unavailable'}{row?.reference && <small><time dateTime={row.reference.generatedAt} title={referencePriceLabel(row.reference.source)}>{age(row.reference.generatedAt)}</time></small>}</strong><div className="watchlist-card-bottom"><span><MarketLogos asset={asset}/></span><a href={'/dashboard/compare?ticker=' + encodeURIComponent(asset.ticker)}>Compare <ArrowUpRight size={14} /></a></div></article> })}</div> : <div className="empty-state layer-frame"><Star size={30} /><h2>{search ? 'No matching assets.' : 'Your watchlist is empty.'}</h2><p>{search ? 'Try a different search.' : watch.length ? 'Your saved assets aren’t available in the catalog.' : 'Star an asset to save it here.'}</p>{search ? <Button variant="outline" onClick={() => setSearch('')}>Clear search</Button> : <Button asChild><a href="/dashboard">Browse assets <ArrowRight size={14} /></a></Button>}</div>}
 </section>;
}

function MarketLogos({asset}:{asset:Asset}){
 const names=asset.ticker==='XAU'?['Paxos Gold','Tether Gold']:asset.ticker==='syrupUSDC'?['Maple']:asset.ticker==='USDY'?['Ondo GM']:Array.from(new Set([...asset.listings.map(l=>issuerName(l.issuer)),'xStocks',...(asset.ticker==='COIN'?[]:['Ondo GM'])]));
 return <>{names.map(name=><IssuerLogo issuer={name} key={name}/>)}</>
}
