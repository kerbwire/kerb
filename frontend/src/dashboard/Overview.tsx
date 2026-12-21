import { useState, type ReactNode } from 'react';
import { History, SlidersHorizontal, Star } from 'lucide-react';
import { type DirectoryProps, groups, utc, categoryOf, typeOf, marketIssuers, compareLink, extraMarket, ReferenceMark, SearchBox, Filter, SaveAsset } from './DirectoryControls';
import { boardRow } from '../live';
import { matchesAsset } from './Markets';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import { referencePriceLabel } from './presentation';
import { Dialog } from '../components/ui/dialog';
export { Watchlist } from './Watchlist';

export function Overview({ assets, board, boardError, boardLoading, watch, activity, toggleWatch }: DirectoryProps & { activity: ReactNode }) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string>(groups[0]);
  const [issuer, setIssuer] = useState('All issuers');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const issuers = ['All issuers', ...new Set(assets.flatMap(marketIssuers))];
  const filtered = assets.filter(a => matchesAsset(a,search) &&
    (category === groups[0] || category === categoryOf(a)) &&
    (issuer === issuers[0] || marketIssuers(a).includes(issuer)));
  const saved = watch.filter(t => assets.some(a => a.ticker === t));
  const clear = () => { setSearch(''); setCategory(groups[0]); setIssuer(issuers[0]); };
  const filters = <>
    <Filter label="Asset type" value={category} values={groups} onChange={setCategory} />
    <Filter label="Issuer" value={issuer} values={issuers} onChange={setIssuer} />
  </>;
  return <section className="desk-overview">
    <div className="directory-tools">
      <div className="directory-folds" aria-hidden="true" />
      <SearchBox value={search} onChange={setSearch} label="Search market" placeholder="Search name or ticker" />
      <div className="directory-filters">{filters}</div>
      <button className="directory-filter-btn" aria-label="Market filters" aria-haspopup="dialog"
        data-active={issuer !== issuers[0]} onClick={() => setFiltersOpen(true)}><SlidersHorizontal size={19}/></button>
      <Dialog open={filtersOpen} onOpenChange={setFiltersOpen} title="Market filters" description="Narrow the list by asset or issuer.">
        <div className="directory-mobile-filters">{filters}
          <button className="desk-cta" onClick={() => setFiltersOpen(false)}>Show {filtered.length} {filtered.length === 1 ? 'asset' : 'assets'}</button>
        </div>
      </Dialog>
    </div>
    <div className="directory-summary">
      <div className="directory-saved">
        <a href="/dashboard/watchlist" aria-label="Open watchlist"><Star size={20} fill="currentColor" /><span>Watchlist</span><b>Saved</b></a>
        {saved.length ? <>
          {saved.slice(0,5).map(t => <a className="directory-saved-item" aria-label={'Compare ' + t} href={compareLink(t)} key={t}><AssetLogo ticker={t}/><span>{t}</span></a>)}
          {saved.length > 3 && <a className="directory-more" href="/dashboard/watchlist">+{saved.length - 3}</a>}
          <a className="directory-all" href="/dashboard/watchlist">View all</a>
        </> : <span>Star an asset to save it here.</span>}
      </div>
      <div className="directory-recent">
        <a href="/dashboard/receipts" aria-label="Open receipts"><History size={21}/> Recent activity</a>
        {activity ?? <a className="directory-none" href="/dashboard/receipts">No trades on this device yet</a>}
      </div>
    </div>
    <div className="directory-tabs" role="group" aria-label="Asset type">
      {groups.map(g => <button key={g} onClick={() => setCategory(g)} aria-pressed={category === g}>{g}</button>)}
    </div>
    {boardError && <p role="status">{boardError} <button className="underline" onClick={() => window.location.reload()}>Reload market</button></p>}
    <div className="directory-labels"><span>Asset <span aria-live="polite">· {filtered.length}</span></span>
      <span className="directory-type">Type</span><span>Issuers</span><span>Reference<span className="directory-wide"> price</span></span>
      <span className="directory-stamp">As of (UTC)</span></div>
    {filtered.length ? <div key={JSON.stringify([category,issuer,search])} className="directory-rows desk-scroll" role="region" aria-label="Asset directory" tabIndex={0}>
      {filtered.map(asset => {
        const r = boardRow(board, asset.ticker)?.reference;
        const names = marketIssuers(asset);
        return <div className="directory-line" key={asset.ticker}>
          <SaveAsset ticker={asset.ticker} saved={watch.includes(asset.ticker)} toggle={toggleWatch}/>
          <a className="directory-row" href={compareLink(asset.ticker)}
            aria-label={'Compare ' + asset.ticker + ' (' + asset.name + '), ' + names.join(', ') +
              (r ? ', ' + referencePriceLabel(r.source) + ' ' + r.mid + ' USD per share, ' + r.generatedAt : boardLoading && !extraMarket(asset) ? ', loading prices' : '')}>
            <span className="directory-asset"><AssetLogo ticker={asset.ticker}/><span>
              <strong>{asset.ticker}</strong><small title={asset.name}>{asset.name}</small></span></span>
            <span className="directory-type">{typeOf(asset)}</span>
            <span className="directory-issuers" title={names.join(', ')}>{names.map(name => <IssuerLogo issuer={name} key={name}/>)}</span>
            <span className="directory-value"><ReferenceMark asset={asset} board={board} boardLoading={boardLoading}/></span>
            <time className="directory-stamp" dateTime={r?.generatedAt}>{r && Number.isFinite(Date.parse(r.generatedAt)) ? utc.format(Date.parse(r.generatedAt)) : '—'}</time>
            <span className="directory-compare">Compare</span>
          </a>
        </div>;
      })}
    </div> : <div className="desk-empty"><h2>No matching assets.</h2><p>Try a different ticker or issuer.</p><button className="desk-outline" onClick={clear}>Clear filters</button></div>}
  </section>;
}
