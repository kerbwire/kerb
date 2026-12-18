import { useState } from 'react';
import { ArrowUpRight, ArrowRight, Star, Search, Receipt, X, LoaderCircle } from 'lucide-react';
import type { Asset, Board } from '../../../src/client';
import { boardRow, decimal, age, type TrackedBuild } from '../live';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import { Button } from '../components/ui/button';
import { issuerName, referencePriceLabel } from './presentation';

type Props = { assets: Asset[], board: Board | null, boardError: string, boardLoading: boolean, watch: string[], tracked: TrackedBuild[], toggleWatch: (ticker: string) => void };
export function Overview({ assets, board, boardError, boardLoading, watch, tracked, toggleWatch }: Props) {
 const [search, setSearch] = useState('');
 const filtered = assets.filter(a => `${a.ticker} ${a.name}`.toLowerCase().includes(search.toLowerCase()));
 return <div className="overview-view">
  <div className="overview-columns">
   <section className="market-directory art-panel layer-frame">
    <div className="directory-heading"><h2>Stock directory</h2><span className="catalog-count">{filtered.length} {filtered.length === 1 ? 'stock' : 'stocks'}</span></div>
    <div className="directory-search"><Search size={17} aria-hidden="true" /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search stocks or tickers" aria-label="Search market" />{search && <button aria-label="Clear market search" onClick={() => setSearch('')}><X size={15} /></button>}</div>
    <div className="market-directory-labels"><span>Stock</span><span>Issuers</span><span>Reference price</span></div>
    <div className="market-directory-list ticker-scroll" role="region" aria-label="Stock directory" tabIndex={0}>{filtered.map(asset => {
     const row = boardRow(board, asset.ticker); return <div className="market-asset-row" key={asset.ticker}>
      <a href={'/dashboard/compare?ticker=' + encodeURIComponent(asset.ticker)} aria-label={`Compare ${asset.ticker} (${asset.name})${row?.reference ? `, ${referencePriceLabel(row.reference.source)} ${row.reference.mid} USD per share, ${age(row.reference.generatedAt)}` : boardLoading ? ', loading prices' : ''}`}>
       <span className="market-identity"><AssetLogo ticker={asset.ticker} /><span><strong>{asset.ticker}</strong><small>{asset.name}</small></span></span>
       <span className="market-listings"><span className="issuer-stack">{[...new Set(asset.listings.map(r => r.issuer))].map(issuer => <IssuerLogo key={issuer} issuer={issuerName(issuer)} />)}</span></span>
       <span className="market-mark"><span>{row?.reference ? '$' + decimal(row.reference.mid) : boardLoading ? <span className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />Loading prices…</span> : 'Unavailable'}{row?.reference && <small><time dateTime={row.reference.generatedAt} title={referencePriceLabel(row.reference.source)}>{age(row.reference.generatedAt)}</time></small>}</span><ArrowUpRight size={15} aria-hidden="true" /></span>
      </a>
      <button className="watch-toggle" aria-label={`${watch.includes(asset.ticker) ? 'Remove' : 'Add'} ${asset.ticker} ${watch.includes(asset.ticker) ? 'from' : 'to'} watchlist`} aria-pressed={watch.includes(asset.ticker)} onClick={() => toggleWatch(asset.ticker)}><Star size={16} fill={watch.includes(asset.ticker) ? 'currentColor' : 'none'} /></button>
     </div>
    })}</div>
    {!filtered.length && <div className="directory-empty"><Search size={23} aria-hidden="true" /><p>No matching stocks.</p><button onClick={() => setSearch('')}>Clear search <ArrowRight size={14} /></button></div>}
    <div className="directory-footer">{boardError ? <><span>{boardError}</span><Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload market</Button></> : <a href="/dashboard/compare">Compare stocks <ArrowRight size={14} /></a>}</div>
   </section>
   <div className="overview-side">
    <section className="watch-summary art-panel layer-frame"><img className="panel-ornament" src="/media/border-corner-v2.png" alt="" /><div className="panel-heading"><h2>Your watchlist</h2><a href="/dashboard/watchlist" aria-label="Open watchlist"><ArrowUpRight size={18} /></a></div><div className="watch-pills">{watch.length ? watch.slice(0, 5).map(t => <a href={'/dashboard/compare?ticker=' + encodeURIComponent(t)} key={t}><AssetLogo ticker={t} />{t}<ArrowUpRight size={12} /></a>) : <span>Star a stock to save it here.</span>}</div></section>
    <section className="recent-summary art-panel layer-frame"><div className="panel-heading"><h2>Recent activity</h2><a href="/dashboard/receipts" aria-label="Open receipts"><ArrowUpRight size={18} /></a></div>{tracked.length ? <div className="recent-records">{tracked.slice(0, 3).map(r => <a key={r.id} href="/dashboard/receipts"><Receipt size={18} aria-hidden="true" /><span><strong>{r.pending ? 'Wallet status unknown' : r.txHash ? 'Trade submitted' : r.approvalHash ? 'Token approval saved' : 'Trade prepared'}</strong><small>Reference ending in {r.id.slice(-8)}</small></span><ArrowUpRight size={15} /></a>)}</div> : <div className="no-records"><p>No trades on this device yet.</p></div>}</section>
   </div>
  </div>
 </div>;
}
export function Watchlist({ assets, board, boardError, boardLoading, watch, toggleWatch }: Omit<Props, 'tracked'>) {
 const [search, setSearch] = useState(''); const shown = assets.filter(a => watch.includes(a.ticker) && `${a.ticker} ${a.name}`.toLowerCase().includes(search.toLowerCase()));
 return <section className="watchlist-view"><div className="watchlist-toolbar"><label className="directory-search"><Search size={17} /><input aria-label="Search watchlist" placeholder="Find a saved ticker" value={search} onChange={e => setSearch(e.target.value)} /></label><Button size="sm" variant="outline" asChild><a href="/dashboard">Add tickers <ArrowUpRight size={14} /></a></Button></div>
  {boardError && <p role="status">{boardError} <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload market</Button></p>}
  {shown.length ? <div className="watchlist-grid">{shown.map(asset => { const row = boardRow(board, asset.ticker); return <article className="watchlist-card art-panel layer-frame" key={asset.ticker}><img className="panel-ornament" src="/media/border-corner-v2.png" alt="" /><div className="watchlist-card-top"><AssetLogo ticker={asset.ticker} /><button className="watch-toggle" aria-label={`Remove ${asset.ticker} from watchlist`} onClick={() => toggleWatch(asset.ticker)}><Star size={17} fill="currentColor" /></button></div><h2>{asset.ticker}</h2><p>{asset.name}</p><strong className="watchlist-price">{row?.reference ? '$' + decimal(row.reference.mid) : boardLoading ? <span className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />Loading prices…</span> : 'Reference price unavailable'}{row?.reference && <small><time dateTime={row.reference.generatedAt} title={referencePriceLabel(row.reference.source)}>{age(row.reference.generatedAt)}</time></small>}</strong><div className="watchlist-card-bottom"><span>{asset.listings.length} {asset.listings.length === 1 ? 'issuer' : 'issuers'}</span><a href={'/dashboard/compare?ticker=' + encodeURIComponent(asset.ticker)}>Compare <ArrowUpRight size={14} /></a></div></article> })}</div> : <div className="empty-state layer-frame"><Star size={30} /><h2>{search ? 'No matching stocks.' : 'Your watchlist is empty.'}</h2><p>{search ? 'Try a different search.' : watch.length ? 'Your saved stocks aren’t available in the catalog.' : 'Star a stock to save it here.'}</p>{search ? <Button variant="outline" onClick={() => setSearch('')}>Clear search</Button> : <Button asChild><a href="/dashboard">Browse stocks <ArrowRight size={14} /></a></Button>}</div>}
 </section>;
}
