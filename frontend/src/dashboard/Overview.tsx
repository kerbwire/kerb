import { isReference, ReferenceContext } from './references';
import { useContext, useRef, useState, type ReactNode } from 'react';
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
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const feed = useContext(ReferenceContext);
  const expanded = assets.some(isReference);
  const issuers = ['All issuers', ...(expanded ? ['Issuer quotes', 'Reference only'] : []), ...new Set(assets.flatMap(marketIssuers))];
  const filtered = assets.filter(a => matchesAsset(a,search) &&
    (category === groups[0] || category === categoryOf(a)) &&
    (issuer === issuers[0] || (issuer === 'Reference only' ? isReference(a)
      : issuer === 'Issuer quotes' ? !isReference(a) : marketIssuers(a).includes(issuer))));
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
      <button className="directory-filter-btn" ref={filterTrigger} aria-label="Market filters" aria-haspopup="dialog" aria-expanded={filtersOpen}
        data-active={issuer !== issuers[0]} onClick={() => setFiltersOpen(true)}><SlidersHorizontal size={19}/></button>
      <Dialog open={filtersOpen} onOpenChange={setFiltersOpen} returnFocus={filterTrigger} title="Market filters" description="Narrow the list by asset or issuer.">
        <div className="directory-mobile-filters">{filters}
          <button className="desk-cta" onClick={() => setFiltersOpen(false)}>Show {filtered.length} {filtered.length === 1 ? 'asset' : 'assets'}</button>
        </div>
      </Dialog>
    </div>
    <div className="directory-summary">
      <div className="directory-saved">
        <a href="/dashboard/watchlist" aria-label="Open watchlist"><Star size={20} fill="currentColor" /><span>Watchlist</span><b>Saved</b></a>
        {saved.length ? <>
          {saved.slice(0,5).map(t => {
            const referenceOnly = isReference(assets.find(a => a.ticker === t));
            return <a className="directory-saved-item" data-reference={referenceOnly} key={t} href={compareLink(t)}
              aria-label={(referenceOnly ? 'View reference for ' : 'Compare ') + t}>
              {!referenceOnly && <AssetLogo ticker={t}/>}<span>{t}</span>
            </a>;
          })}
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
    {(feed.failed || (expanded && !assets.some(a => isReference(a) && feed.prices[a.ticker]))) && <p role="status">Additional share prices unavailable. <button className="underline" onClick={feed.refresh} disabled={feed.pending}>Retry</button></p>}
    {boardError && filtered.some(a => !isReference(a) && !extraMarket(a)) && <p role="status">{boardError} <button className="underline" onClick={() => window.location.reload()}>Reload market</button></p>}
    <div className="directory-labels"><span>Asset <span aria-live="polite">· {filtered.length}</span></span>
      <span className="directory-type">Type</span><span>Issuers</span><span>Reference<span className="directory-wide"> price</span></span>
      <span className="directory-stamp">As of (UTC)</span></div>
    {filtered.length ? <div key={JSON.stringify([category,issuer,search])} className="directory-rows desk-scroll" role="region" aria-label="Asset directory" tabIndex={0}>
      {filtered.map(asset => {
        const referenceOnly = isReference(asset);
        const mark = referenceOnly ? feed.prices[asset.ticker] : null;
        const r = referenceOnly ? null : boardRow(board, asset.ticker)?.reference;
        const asOf = mark?.generatedAt ?? r?.generatedAt;
        const names = marketIssuers(asset);
        const label = referenceOnly
          ? 'View reference for ' + asset.ticker + ' (' + asset.name + '), reference only, ' +
            (!mark ? 'price unavailable' : mark.halted ? 'halted' : mark.stale ? 'stale' : mark.mid + ' USD per share, ' + mark.generatedAt)
          : 'Compare ' + asset.ticker + ' (' + asset.name + '), ' + names.join(', ') +
            (r ? ', ' + referencePriceLabel(r.source) + ' ' + r.mid + ' USD per share, ' + r.generatedAt : boardLoading && !extraMarket(asset) ? ', loading prices' : '');
        return <div className="directory-line" key={asset.ticker}>
          <SaveAsset ticker={asset.ticker} saved={watch.includes(asset.ticker)} toggle={toggleWatch}/>
          <a className="directory-row" href={compareLink(asset.ticker)} aria-label={label}>
            <span className="directory-asset"><AssetLogo ticker={asset.ticker}/><span>
              <strong>{asset.ticker}</strong>{asset.ticker !== asset.name.toUpperCase() && <small title={asset.name}>{asset.name}</small>}</span></span>
            <span className="directory-type">{typeOf(asset)}</span>
            <span className="directory-issuers" title={referenceOnly ? 'Underlying price only' : names.join(', ')}>
              {referenceOnly ? <span className="directory-reference">Price only</span> : names.map(name => <IssuerLogo issuer={name} key={name}/>)}
            </span>
            <span className="directory-value"><ReferenceMark asset={asset} board={board} boardLoading={boardLoading}/></span>
            <time className="directory-stamp" dateTime={asOf}>{asOf && Number.isFinite(Date.parse(asOf)) ? utc.format(Date.parse(asOf)) : '—'}</time>
            <span className="directory-compare">{referenceOnly ? 'Details' : 'Compare'}</span>
          </a>
        </div>;
      })}
    </div> : <div className="desk-empty"><h2>No matching assets.</h2><p>Try a different ticker or issuer.</p><button className="desk-outline" onClick={clear}>Clear filters</button></div>}
  </section>;
}
