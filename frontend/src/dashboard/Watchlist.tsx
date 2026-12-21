import { useEffect, useState } from 'react';
import { Info, Plus, Search } from 'lucide-react';
import { createKerbClient, type Asset, type PremiumHistory } from '../../../src/client';
import { AssetLogo } from '../components/AssetLogo';
import { matchesAsset } from './Markets';
import { WatchPlot } from './PriceHistory';
import { compareLink, type DirectoryProps, extraMarket, ReferenceMark, SaveAsset, SearchBox } from './DirectoryControls';

const client = createKerbClient();

function WatchHistory({ asset, probe }: { asset: Asset; probe?: string }) {
  const [data, setData] = useState<PremiumHistory | null>();
  const [retry, setRetry] = useState(0);
  const unavailable = !!extraMarket(asset);
  useEffect(() => {
    if (unavailable) return;
    let active = true;
    let loading = false;
    const update = async () => {
      if (loading || document.hidden) return;
      loading = true;
      try {
        const from = new Date(Date.now() - 4 * 3600_000).toISOString();
        const next = await client.history(asset.ticker, { interval: '5m', from });
        if (active) setData(next.ticker === asset.ticker ? next : null);
      } catch { if (active) setData(null); }
      finally { loading = false; }
    };
    void update();
    const timer = setInterval(update, 60_000);
    document.addEventListener('visibilitychange', update);
    return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, [asset.ticker, unavailable, retry]);

  if (unavailable) return <p className="watch-no-chart">Price history is available for stocks and ETFs. Open Compare for current {asset.ticker} offers.</p>;
  return <>
    <div className="watch-chart-head"><h3>Price per share</h3><span>Robinhood Chain <span>/</span> Last 4 hours<span className="watch-mobile"> (UTC)</span></span></div>
    {data ? <WatchPlot history={data} /> : <div className="watch-no-chart" role="status">
      {data === undefined ? 'Loading price history…' : <>Price history unavailable.
        <button className="underline" onClick={() => { setData(undefined); setRetry(n => n + 1); }}>Retry</button></>}
    </div>}
    <p className="watch-chart-note"><Info size={16} /><span>5-minute samples{probe && ' for a $' + probe + ' order'} before fees<span className="watch-desktop">. Times in UTC.</span></span></p>
  </>;
}

export function Watchlist({ assets, board, boardError, boardLoading, watch, toggleWatch }: DirectoryProps) {
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [selection, setSelection] = useState('');
  const saved = watch.flatMap(t => assets.filter(asset => asset.ticker === t));
  // Show a real, explorable market before the first save. Never seed local storage.
  const discovering = saved.length === 0;
  const candidates = discovering ? assets : saved;
  const shown = candidates.filter(a => matchesAsset(a, search));
  const asset = shown.find(a => a.ticker === selection)
    ?? (discovering ? shown.find(a => a.ticker === 'NVDA') : undefined)
    ?? shown[0] ?? candidates[0];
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
          <button aria-pressed={item === asset} onClick={() => setSelection(item.ticker)} aria-controls="watch-prices">
            <AssetLogo ticker={item.ticker}/>
            <span className="watch-symbol"><strong>{item.ticker}</strong><small title={item.name}>{item.name}</small></span>
            <span className="watch-value"><ReferenceMark asset={item} board={board} boardLoading={boardLoading}/></span>
          </button>
          <SaveAsset ticker={item.ticker} saved={watch.includes(item.ticker)} toggle={toggleWatch}/>
        </div>)}
      </div> : <div className="desk-empty"><h2>No matching assets.</h2><p>Try a different search.</p>
        <button className="desk-outline" onClick={() => setSearch('')}>Clear search</button></div>}
    </div>
    {asset && <section className="watch-prices" id="watch-prices" aria-label={asset.ticker + ' prices'}>
      <div className="watch-focus"><AssetLogo ticker={asset.ticker}/><h2>{asset.ticker}</h2><span>{asset.name}</span>
        <span className="watch-mobile"><ReferenceMark asset={asset} board={board} boardLoading={boardLoading}/></span></div>
      <WatchHistory key={asset.ticker} asset={asset} probe={board?.probeUsd}/>
      <a href={compareLink(asset.ticker)} className="desk-cta">Compare <span className="watch-desktop">issuers</span><span className="watch-mobile">{asset.ticker}</span></a>
    </section>}
  </section>;
}
