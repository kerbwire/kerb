import { localize } from '../locale';
import { isReference, ReferenceContext } from './references';
import { useContext, useRef, useState, type ReactNode } from 'react';
import { History, SlidersHorizontal, Star } from 'lucide-react';
import { BoardNotice, useDirectoryMarks, type DirectoryProps, groups, utc, categoryOf, typeOf, marketIssuers, compareLink, ReferenceMark, SearchBox, Filter, SaveAsset } from './DirectoryControls';
import { SaveTickerList } from './SaveTickerList';
import { ListReview } from './ListReview';
import { isTickerList, requestedOrder, reviewTickerList } from './tickerList';
import { matchesAsset } from './Markets';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import { ContractCheck } from './ContractCheck';
import { Dialog } from '../components/ui/dialog';
export { Watchlist } from './Watchlist';

export function Overview({ assets, board, boardError, boardLoading, refreshBoard, boardRefreshing, watch, activity, toggleWatch, onSave }: DirectoryProps & { activity: ReactNode; onSave?: (next: string[]) => void }) {
  const [search, setSearch] = useState('');
  const [listOrder, setListOrder] = useState(false);
  function updateSearch(value: string) {
    setSearch(value);
    if (!isTickerList(value)) setListOrder(false);
  }
  const [category, setCategory] = useState<string>(groups[0]);
  const [issuer, setIssuer] = useState('All issuers');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const feed = useContext(ReferenceContext);
  const markFor = useDirectoryMarks({ board, boardLoading, boardError });
  const expanded = assets.some(isReference);
  const issuers = ['All issuers', ...(expanded ? ['Issuer quotes', 'Reference only'] : []), ...new Set(assets.flatMap(marketIssuers))];
  const list = reviewTickerList(search, assets);
  const term = search.replace(/^[,;，；\s]+$/, '');
  const isin = term.trim().toUpperCase();
  const matches = assets.filter(a => (list ? list.matched.has(a.ticker) : matchesAsset(a,term) || (isin && a.isin === isin)) &&
    (category === groups[0] || category === categoryOf(a)) &&
    (issuer === issuers[0] || (issuer === 'Reference only' ? isReference(a)
      : issuer === 'Issuer quotes' ? !isReference(a) : marketIssuers(a).includes(issuer))));
  const filtered = list && listOrder ? requestedOrder(list, matches) : matches;
  const saved = watch.filter(t => assets.some(a => a.ticker === t));
  const clearFilters = () => { setCategory(groups[0]); setIssuer(issuers[0]); };
  const clear = () => { updateSearch(''); clearFilters(); };
  const filters = <>
    <Filter label="Asset type" value={category} values={groups} onChange={setCategory} />
    <Filter label="Issuer" value={issuer} values={issuers} onChange={setIssuer} />
  </>;
  return <section className="desk-overview">
    <div className="directory-tools">
      <div className="directory-folds" aria-hidden="true" />
      <SearchBox value={search} onChange={updateSearch} label="Search market" placeholder={localize("Search name or ticker list")} />
      <div className="directory-filters">{filters}</div>
      <button className="directory-filter-btn" ref={filterTrigger} aria-label={localize("Market filters")} aria-haspopup="dialog" aria-expanded={filtersOpen}
        data-active={issuer !== issuers[0]} onClick={() => setFiltersOpen(true)}><SlidersHorizontal size={19}/></button>
      <ContractCheck assets={assets} search={list ? '' : search}/>
      <Dialog open={filtersOpen} onOpenChange={setFiltersOpen} returnFocus={filterTrigger} title={localize("Market filters")} description={localize("Narrow the list by asset or issuer.")}>
        <div className="directory-mobile-filters">{filters}
          <button className="desk-cta" onClick={() => setFiltersOpen(false)}>{localize("Show")} {filtered.length} {filtered.length === 1 ? localize("asset") : localize("assets")}</button>
        </div>
      </Dialog>
    </div>
    <div className="ticker-list">{list && <>
      <div role="status" aria-atomic="true">
        <strong>{localize("Ticker list")}</strong>
        <span>{list.matched.size} {localize("matched")}</span>
        {list.unknown > 0 && <span>{list.unknown} {localize("unknown")}</span>}
        {list.matched.size > filtered.length && <span>{list.matched.size - filtered.length} {localize("hidden by filters")}</span>}
      </div>
      <div className="list-order" role="group" aria-label={localize("Ticker order")}>
        <button type="button" aria-pressed={!listOrder} onClick={() => setListOrder(false)}>{localize("Directory order")}</button>
        <button type="button" aria-pressed={listOrder} onClick={() => setListOrder(true)}>{localize("List order")}</button>
      </div>
      <ListReview key={search} list={list} visible={new Set(filtered.map(a => a.ticker))} clearFilters={clearFilters}/>
      {onSave && filtered.length > 0 && <SaveTickerList key={JSON.stringify([category,issuer,search])} visible={filtered.map(a => a.ticker)}
        hidden={list.matched.size - filtered.length} unknown={list.unknown} watch={watch} onSave={onSave}/>}
    </>}</div>
    <div className="directory-summary">
      <div className="directory-saved">
        <a href="/dashboard/watchlist" aria-label={localize("Open watchlist")}><Star size={20} fill="currentColor" /><span>{localize("Watchlist")}</span><b>{localize("Saved")}</b></a>
        {saved.length ? <>
          {saved.slice(0,5).map(t => {
            const referenceOnly = isReference(assets.find(a => a.ticker === t));
            return <a className="directory-saved-item" data-reference={referenceOnly} key={t} href={compareLink(t)}
              aria-label={(referenceOnly ? 'View reference for ' : 'Compare ') + t}>
              {!referenceOnly && <AssetLogo ticker={t}/>}<span>{t}</span>
            </a>;
          })}
          {saved.length > 3 && <a className="directory-more" href="/dashboard/watchlist">+{saved.length - 3}</a>}
          <a className="directory-all" href="/dashboard/watchlist">{localize("View all")}</a>
        </> : <span>{localize("Star an asset to save it here.")}</span>}
      </div>
      <div className="directory-recent">
        <a href="/dashboard/receipts" aria-label={localize("Open receipts")}><History size={21}/> {localize("Recent activity")}</a>
        {activity ?? <a className="directory-none" href="/dashboard/receipts">{localize("No trades on this device yet")}</a>}
      </div>
    </div>
    <div className="directory-tabs" role="group" aria-label={localize("Asset type")}>
      {groups.map(g => <button key={g} onClick={() => setCategory(g)} aria-pressed={category === g}>{localize(g)}</button>)}
    </div>
    {(feed.failed || (expanded && !assets.some(a => isReference(a) && feed.prices[a.ticker]))) && <p role="status">{localize("Additional share prices unavailable.")} <button className="underline" onClick={feed.refresh} disabled={feed.pending}>{localize("Retry")}</button></p>}
    <BoardNotice assets={filtered} board={board} boardError={boardError} refreshBoard={refreshBoard} boardRefreshing={boardRefreshing}/>
    <div className="directory-labels"><span>{localize("Asset")} <span aria-live="polite">· {filtered.length}</span></span>
      <span className="directory-type">{localize("Type")}</span><span title={localize("Supported issuers. Quote availability varies.")}>{localize("Issuers")}</span><span>{localize("Reference")}<span className="directory-wide"> {localize("price")}</span></span>
      <span className="directory-stamp">{localize("As of (UTC)")}</span></div>
    {filtered.length ? <div key={JSON.stringify([category,issuer,search,listOrder])} className="directory-rows desk-scroll" role="region" aria-label={localize("Asset directory")} tabIndex={0}>
      {filtered.map(asset => {
        const referenceOnly = isReference(asset);
        const mark = markFor(asset);
        const asOf = mark.time;
        const names = marketIssuers(asset);
        const label = (referenceOnly
          ? 'View reference for ' + asset.ticker + ' (' + asset.name + '), reference only, '
          : 'Compare ' + asset.ticker + ' (' + asset.name + '), ' + names.join(', ') + ', ') + mark.label;
        return <div className="directory-line" key={asset.ticker}>
          <SaveAsset ticker={asset.ticker} saved={watch.includes(asset.ticker)} toggle={toggleWatch}/>
          <a className="directory-row" href={compareLink(asset.ticker)} aria-label={label}>
            <span className="directory-asset"><AssetLogo ticker={asset.ticker}/><span>
              <strong>{asset.ticker}</strong>{asset.ticker !== asset.name.toUpperCase() && <small title={asset.name}>{asset.name}</small>}</span></span>
            <span className="directory-type">{localize(typeOf(asset))}</span>
            <span className="directory-issuers" title={referenceOnly ? localize("Underlying price only") : names.join(', ')}>
              {referenceOnly ? <span className="directory-reference">{localize("Price only")}</span> : names.map(name => <IssuerLogo issuer={name} key={name}/>)}
            </span>
            <span className="directory-value"><ReferenceMark mark={mark}/></span>
            <time className="directory-stamp" dateTime={asOf}>{asOf && Number.isFinite(Date.parse(asOf)) ? utc.format(Date.parse(asOf)) : '—'}</time>
            <span className="directory-compare">{referenceOnly ? localize("Details") : localize("Compare")}</span>
          </a>
        </div>;
      })}
    </div> : <div className="desk-empty"><h2>{localize("No matching assets.")}</h2><p>{localize("Try a different ticker or issuer.")}</p><button className="desk-outline" onClick={clear}>{localize("Clear filters")}</button></div>}
  </section>;
}
