import { useRef, useState } from 'react';
import { Info, Plus, Search } from 'lucide-react';
import { HistoryRanges, ranges, usePriceWindow, type PriceWindow } from './HistoryRanges';
import { AssetLogo } from '../components/AssetLogo';
import { matchesAsset } from './Markets';
import { WatchPlot } from './PriceHistory';
import { compareLink, type DirectoryProps, extraMarket, ReferenceMark, SaveAsset, SearchBox } from './DirectoryControls';

function WatchHistory({ chart, probe }: { chart: PriceWindow; probe?: string }) {
  const { data, since, range, retry } = chart;
  return <>
    <div className="watch-chart-head">
      <h3>Price per share</h3>
      <span>Robinhood Chain <span>/</span> <span aria-live="polite">{since || ranges[range]}</span></span>
      <HistoryRanges range={range} select={chart.select}/>
    </div>
    {data ? <WatchPlot key={range} history={data}/> : <div className="watch-no-chart" role="status">
      {data === undefined ? 'Loading price history…' : <>Price history unavailable.
        <button className="underline" onClick={retry}>Retry</button></>}
    </div>}
    {data && data.points.length > 0 && <p className="watch-chart-note"><Info size={16} />
      <span>{probe ? '$' + probe + ' order' : 'Prices'} before fees</span>
    </p>}
  </>;
}

export function Watchlist({ assets, board, boardError, boardLoading, watch, toggleWatch }: DirectoryProps) {
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [selection, setSelection] = useState('');
  const prices = useRef<HTMLElement>(null);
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
  const saved = watch.flatMap(t => assets.filter(asset => asset.ticker === t));
  // Show a real, explorable market before the first save. Never seed local storage.
  const discovering = saved.length === 0;
  const candidates = discovering ? assets : saved;
  const shown = candidates.filter(a => matchesAsset(a, search));
  const asset = shown.find(a => a.ticker === selection)
    ?? (discovering ? shown.find(a => a.ticker === 'NVDA') : undefined)
    ?? shown[0] ?? candidates[0];
  const hasHistory = asset && !extraMarket(asset);
  const chart = usePriceWindow(hasHistory ? asset.ticker : '', '4H');
  const count = discovering ? 'Suggested' : saved.length + ' saved';
  return <section className="desk-watch">
    <div className="watch-library">
      <div className="watch-tools" data-open={searchOpen}>
        <h2>{count}</h2>
        <SearchBox id="watch-query" value={search} onChange={setSearch} label="Search watchlist" placeholder="Find a saved ticker" />
        <button className="watch-open-search" aria-label="Toggle search" aria-expanded={searchOpen} onClick={() => {
          if (searchOpen) setSearch('');
          else requestAnimationFrame(() => document.getElementById('watch-query')?.focus());
          setSearchOpen(!searchOpen);
        }}><Search size={20}/></button>
        <a href="/dashboard" className="desk-outline" aria-label="Add assets"><span>Add</span><Plus size={17} /></a>
      </div>
      {discovering && <div className="watch-intro">
        <strong>{watch.length ? 'Saved assets unavailable.' : 'Your watchlist is empty.'}</strong> Star an asset to save it here.
      </div>}
      {boardError && <p role="status">{boardError} <button className="underline" onClick={() => window.location.reload()}>Reload market</button></p>}
      <div className="watch-label"><span>{count}</span>Reference price</div>
      {shown.length ? <div className="watch-rows desk-scroll" tabIndex={0} role="region" aria-label={discovering ? 'Suggested assets' : 'Saved assets'}>
        {shown.map(item => <div className="watch-row" key={item.ticker} data-active={item === asset}>
          <button aria-pressed={item === asset} onClick={() => showTicker(item.ticker)} aria-controls="watch-prices">
            <AssetLogo ticker={item.ticker}/>
            <span className="watch-symbol"><strong>{item.ticker}</strong><small title={item.name}>{item.name}</small></span>
            <span className="watch-value"><ReferenceMark asset={item} board={board} boardLoading={boardLoading}/></span>
          </button>
          <SaveAsset ticker={item.ticker} saved={watch.includes(item.ticker)} toggle={toggleWatch}/>
        </div>)}
      </div> : <div className="desk-empty"><h2>No matching assets.</h2><p>Try a different search.</p>
        <button className="desk-outline" onClick={() => setSearch('')}>Clear search</button></div>}
    </div>
    {asset && <section className="watch-prices" id="watch-prices" ref={prices} tabIndex={-1} aria-label={asset.ticker + ' prices'}>
      <div className="watch-focus"><AssetLogo ticker={asset.ticker}/><h2>{asset.ticker}</h2><span>{asset.name}</span>
        <span className="watch-mobile"><ReferenceMark asset={asset} board={board} boardLoading={boardLoading}/></span></div>
      {hasHistory ? <WatchHistory key={asset.ticker} chart={chart} probe={board?.probeUsd}/> :
        <p className="watch-no-chart">Price history is available for stocks and ETFs. Open Compare for current {asset.ticker} offers.</p>}
      <a href={compareLink(asset.ticker)} className="desk-cta">Compare <span className="watch-desktop">issuers</span><span className="watch-mobile">{asset.ticker}</span></a>
    </section>}
  </section>;
}
