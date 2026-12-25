import { localize } from '../locale';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { FileSpreadsheet, Info, Plus, Search, Undo2, X } from 'lucide-react';
import { HistoryRanges, ranges, usePriceWindow, type PriceWindow } from './HistoryRanges';
import { AssetLogo } from '../components/AssetLogo';
import { matchesAsset } from './Markets';
import { WatchReorder } from './WatchReorder';
import { WatchlistBackup } from './WatchlistBackup';
import { WatchPlot } from './PriceHistory';
import { BoardNotice, Filter, useDirectoryMarks, compareLink, type DirectoryProps, extraMarket, ReferenceMark, SaveAsset, SearchBox } from './DirectoryControls';
import { ReferenceDetail } from './ReferenceDetail';
import { isReference } from './references';
import { removeStar, restoreStar, type Removal } from './watchUndo';
import { downloadWatchlist, type WatchSnapshot } from './watchCsv';
import { priceFilters, watchRows, type PriceFilter } from './watchPrices';
import { watchOrders, type WatchOrder } from './watchOrder';

function WatchHistory({ chart, probe }: { chart: PriceWindow; probe?: string }) {
  const { data, since, range, retry } = chart;
  return <>
    <div className="watch-chart-head">
      <h3>{localize("Price per share")}</h3>
      <span>{localize("Issuer history")} <span>/</span> <span aria-live="polite">{since || ranges[range]}</span></span>
      <HistoryRanges range={range} select={chart.select}/>
    </div>
    <WatchPlot history={data}/>
    {!data && <div className="watch-no-chart" role="status">
      {data === undefined ? localize("Loading price history…") : <>{localize("Price history unavailable.")}
        <button className="underline" onClick={retry}>{localize("Retry")}</button></>}
    </div>}
    {data && data.points.length > 0 && <p className="watch-chart-note"><Info size={16} />
      <span>{probe ? '$' + probe + ' order' : localize("Prices")} {localize("before fees")}</span>
    </p>}
  </>;
}

function WatchExport({ rows, missing }: { rows: WatchSnapshot; missing: boolean }) {
  const [failed, setFailed] = useState(false);
  const hint = useId();
  function download() {
    try {
      downloadWatchlist(rows);
      setFailed(false);
    } catch { setFailed(true); }
  }
  return <div className="watch-export">
    <details className="watch-guide">
      <summary>{localize("Price & CSV guide")}</summary>
      <p id={hint}>{localize("CSV saves visible rows in display order with reference prices and status. Backup saves only supported tickers in saved order.")}</p>
      {missing && <>
        <p>{localize("Loading means a price is pending. Stale readings are too old or failed to refresh. Halted means trading is paused.")}</p>
        <p>{localize("Unavailable means there’s no usable reading. View quotes means this asset has no directory reference price.")}</p>
      </>}
    </details>
    <button type="button" disabled={!rows.length} aria-describedby={hint} onClick={download}>
      <FileSpreadsheet size={15} aria-hidden/>{localize("Watchlist CSV")} <span>{rows.length}</span>
    </button>
    {failed && rows.length > 0 && <p role="alert">{localize("Couldn’t download the Watchlist CSV. Check the visible rows and try again.")}</p>}
  </div>;
}

export function Watchlist({ assets, board, boardError, boardLoading, refreshBoard, boardRefreshing, watch, toggleWatch, loadingReferences, alertTools, onSave }: DirectoryProps & { loadingReferences?: boolean; alertTools?: ReactNode; onSave?: (next: string[]) => void }) {
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [order, setOrder] = useState<WatchOrder>('Saved order');
  const [priceFilter, setPriceFilter] = useState<PriceFilter>('All');
  const allPrices = useRef<HTMLButtonElement>(null);
  const [selection, setSelection] = useState('');
  const [removed, setRemoved] = useState<Removal | null>(null);
  const [failed, setFailed] = useState(false);
  const undo = useRef<HTMLButtonElement>(null);
  const library = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (removed && watch.includes(removed.ticker)) {
      setRemoved(null);
      setFailed(false);
    }
  }, [removed, watch]);
  useEffect(() => { if (removed) undo.current?.focus(); }, [removed]);
  function toggle(ticker: string) {
    setFailed(false);
    if (!onSave || !watch.includes(ticker)) return toggleWatch(ticker);
    try {
      const { next, removal } = removeStar(ticker, localStorage);
      onSave(next);
      setRemoved(removal);
    } catch { setFailed(true); }
  }
  function finish(restore: boolean) {
    if (restore && removed && onSave) {
      try { onSave(restoreStar(removed, localStorage)); }
      catch { setFailed(true); return; }
    }
    setRemoved(null);
    setFailed(false);
    requestAnimationFrame(() => {
      const rows = library.current?.querySelectorAll<HTMLElement>('.watch-row');
      const row = rows && Array.from(rows).find(r => r.dataset.ticker === removed?.ticker);
      (row?.querySelector<HTMLButtonElement>('.desk-star') ?? library.current)?.focus();
    });
  }
  const prices = useRef<HTMLElement>(null);
  const markFor = useDirectoryMarks({ board, boardLoading, boardError });
  function showTicker(ticker: string) {
    setSelection(ticker);
    const chart = prices.current;
    if (!chart || !window.matchMedia('(max-width: 800px)').matches || chart.getBoundingClientRect().top >= 0) return;
    chart.focus({ preventScroll: true });
    chart.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'start',
    });
  }
  const watchSet = useMemo(() => new Set(watch), [watch]);
  const saved = useMemo(() => {
    if (!watchSet.size) return [];
    const byTicker = new Map(assets.map(item => [item.ticker, item]));
    return Array.from(watchSet, ticker => byTicker.get(ticker)).filter(item => item !== undefined);
  }, [assets, watchSet]);
  // Show a real, explorable market before the first save. Never seed local storage.
  const discovering = saved.length === 0;
  const waiting = discovering && watch.length > 0 && loadingReferences;
  const candidates = discovering && !waiting ? assets : saved;
  const matches = candidates.filter(a => matchesAsset(a, search));
  const { counts, shown, ordered } = watchRows(matches, discovering ? 'All' : priceFilter,
    discovering ? 'Saved order' : order, markFor);
  const active = shown.find(row => row.ticker === selection)
    ?? (discovering ? shown.find(row => row.ticker === 'NVDA') : undefined)
    ?? shown[0];
  const asset = active?.item;
  const statusEmpty = !discovering && matches.length > 0 && !shown.length;
  const referenceOnly = asset && isReference(asset);
  const hasHistory = asset && !referenceOnly && !extraMarket(asset);
  const chart = usePriceWindow(hasHistory ? asset.ticker : '', '4H');
  const feedback = <>
    {removed && <div className="watch-undo">
      <span id="watch-removed" role="status">{localize('{ticker} removed from Watchlist.').replace('{ticker}', removed.ticker)}</span>
      <button type="button" ref={undo} aria-describedby="watch-removed" onClick={() => finish(true)}><Undo2 size={16} aria-hidden/>{localize('Undo')}</button>
      <button type="button" aria-label={localize('Dismiss')} onClick={() => finish(false)}><X size={16} aria-hidden/></button>
    </div>}
    {failed && <p role="alert" className="watch-intro">{localize('Couldn’t save. Check browser storage and try again.')}</p>}
  </>;
  if (waiting) return <>{alertTools}{feedback}<p className="watch-intro" role="status">{localize("Loading saved assets…")}</p></>;
  const count = discovering ? localize('Suggested') : saved.length + localize(' saved');
  return <section className="desk-watch">
    <div className="watch-library" ref={library} tabIndex={-1} aria-label={localize("Watchlist")} role="group">
      <div className="watch-tools" data-open={searchOpen}>
        <div className="watch-label">
          <h2>{count}</h2>
          {onSave && <WatchlistBackup assets={assets} watch={watch} loading={loadingReferences} onSave={onSave}/>}
          {discovering && <span>{localize("Reference price")}</span>}
        </div>
        <SearchBox id="watch-query" value={search} onChange={setSearch} label="Search watchlist" placeholder={localize("Find a saved ticker")} />
        <button className="watch-open-search" aria-label={localize("Toggle search")} aria-expanded={searchOpen} onClick={() => {
          if (searchOpen) setSearch('');
          else requestAnimationFrame(() => document.getElementById('watch-query')?.focus());
          setSearchOpen(!searchOpen);
        }}><Search size={20}/></button>
        {alertTools}
        <a href="/dashboard" className="desk-outline" aria-label={localize("Add assets")}><span>{localize("Add")}</span><Plus size={17} /></a>
      </div>
      <div className="watch-order" hidden={discovering}>
        <Filter label="Sort watchlist" values={watchOrders} value={order} onChange={value => setOrder(value as WatchOrder)}/>
        {onSave && <WatchReorder assets={assets} watch={watch} disabled={saved.length < 2 || !!loadingReferences}
          onSave={next => {
            if (asset && !shown.some(a => a.ticker === selection)) setSelection(asset.ticker);
            onSave(next);
          }}/>}
        <span>{localize("Reference price")}</span>
      </div>
      {!discovering && <>
        <div className="watch-status" role="group" aria-label={localize("Reference price status")}>
          {priceFilters.map(filter => <button type="button" key={filter} ref={filter === 'All' ? allPrices : undefined}
            aria-pressed={priceFilter === filter} onClick={() => setPriceFilter(filter)}>
            {localize(filter)} <strong>{counts[filter]}</strong>
          </button>)}
        </div>
        <WatchExport rows={ordered} missing={counts['Without price'] > 0}/>
      </>}
      {feedback}
      {discovering && <div className="watch-intro">
        <strong>{watch.length ? localize("Saved assets unavailable.") : localize("Your watchlist is empty.")}</strong> {localize("Star an asset to save it here.")}
      </div>}
      <BoardNotice assets={shown.map(row => row.item)} board={board} boardError={boardError} refreshBoard={refreshBoard} boardRefreshing={boardRefreshing}/>
      {shown.length ? <div className="watch-rows desk-scroll" tabIndex={0} role="region" aria-label={discovering ? localize("Suggested assets") : localize("Saved assets")}>
        {ordered.map(({ item, mark }) => <div className="watch-row" data-ticker={item.ticker} key={item.ticker} data-active={item === asset}>
          <button aria-pressed={item === asset} onClick={() => showTicker(item.ticker)} aria-controls="watch-prices">
            <AssetLogo ticker={item.ticker}/>
            <span className="watch-symbol"><strong>{item.ticker}</strong>{item.ticker !== item.name.toUpperCase() && <small title={item.name}>{item.name}</small>}</span>
            <span className="watch-value">{mark.value || discovering ? <ReferenceMark mark={mark}/> :
              <small>{localize(mark.status ?? "Unavailable")}</small>}</span>
          </button>
          <SaveAsset ticker={item.ticker} saved={watchSet.has(item.ticker)} toggle={toggle}/>
        </div>)}
      </div> : statusEmpty ? <div className="desk-empty">
        <h2 role="status">{localize("No matches for this price status.")}</h2>
        <button type="button" className="desk-outline" onClick={() => { setPriceFilter('All'); allPrices.current?.focus(); }}>
          {localize("Clear price filter")}
        </button>
      </div> : <div className="desk-empty"><h2>{localize("No matching assets.")}</h2><p>{localize("Try a different search.")}</p>
        <button className="desk-outline" onClick={() => {
          setSearch('');
          (allPrices.current ?? library.current)?.focus();
        }}>{localize("Clear search")}</button></div>}
    </div>
    {asset && <section className="watch-prices" id="watch-prices" ref={prices} tabIndex={-1} aria-label={asset.ticker + ' prices'}>
      {referenceOnly
        ? <ReferenceDetail asset={asset} saved={watchSet.has(asset.ticker)} toggleWatch={toggleWatch} inWatchlist/>
        : <>
          <div className="watch-focus"><AssetLogo ticker={asset.ticker}/><h2>{asset.ticker}</h2><span>{asset.name}</span>
            <span className="watch-mobile"><ReferenceMark mark={active.mark}/></span></div>
          {hasHistory ? <WatchHistory key={asset.ticker} chart={chart} probe={board?.probeUsd}/> :
            <p className="watch-no-chart">{localize("Open Compare for current")} {asset.ticker} {localize("offers.")}</p>}
          <a href={compareLink(asset.ticker)} className="desk-cta">{localize("Compare")} <span className="watch-desktop">{localize("issuers")}</span><span className="watch-mobile">{asset.ticker}</span></a>
        </>}
    </section>}
  </section>;
}
