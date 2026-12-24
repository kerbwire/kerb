import { localize } from '../locale';
import './after-hours.css';
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowRightLeft, ChevronDown, Clock3, FileSpreadsheet, RefreshCw, Star, TrendingDown, X } from 'lucide-react';
import type { Asset, Board } from '../../../src/client';
import { extraAssets } from '../../../src/markets/model';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import { DailyGapIndex } from './DailyGapIndex';
import { decimal } from '../live';
import { BoardNotice, compareLink, SearchBox } from './DirectoryControls';
import {
  buildAfterHoursTape,
  formatShareUsd,
  formatSignedBps,
  formatUsdSavings,
  getUsMarketSession,
  savedTape,
  selectTapeAssets,
  vsRefBarGeometry,
  type AfterHoursFilter,
  type AfterHoursTapeRow,
} from './afterHoursModel';
import { tapeSelection } from './tapeSelection';
import { TapeViews } from './TapeViews';
import { minimumGaps, tapeTabs } from './tapeViewStore';
import { downloadTape } from './tapeCsv';
import { KerbMark } from './KerbMark';
import { relativeAge } from './presentation';
import { oldPrice, useBoardClock } from './priceAvailability';

export type AfterHoursTapeProps = {
  assets: Asset[];
  watch?: readonly string[];
  board: Board | null;
  boardError?: string;
  boardLoading?: boolean;
  refreshBoard?: () => void;
  boardRefreshing?: boolean;
  /** Optional clock override (epoch ms or Date) for deterministic SSR and tests. */
  now?: number | Date;
};

const GOLD_ASSET = extraAssets.find((item) => item.ticker === 'XAU');
const MAPLE_ASSET = extraAssets.find((item) => item.ticker === 'syrupUSDC');
const USDY_ASSET = extraAssets.find((item) => item.ticker === 'USDY');

function ReferenceCell({ row, loading }: { row: AfterHoursTapeRow; loading: boolean }) {
  if (row.referenceStatus === 'Halted') {
    return <span className="ah-status-pill ah-status-warn">{localize("Halted")}</span>;
  }
  if (row.referenceStatus === 'Stale') {
    return <span className="ah-status-pill ah-status-muted">{localize("Stale")}</span>;
  }
  if (row.referenceMid) {
    return (
      <span className="ah-num ah-ref-price" title={`$${row.referenceMid}`}>
        {formatShareUsd(row.referenceMid)}
      </span>
    );
  }
  if (loading) {
    return <span className="price-placeholder" aria-label={localize("Loading reference price")} />;
  }
  return <span className="ah-muted">—</span>;
}

function VsWallStreetCell({ row }: { row: AfterHoursTapeRow }) {
  if (row.bestBuyVsRefBps === null || row.referenceStatus !== null) {
    return <span className="ah-muted">—</span>;
  }
  const bar = vsRefBarGeometry(row.bestBuyVsRefBps);
  const tone = row.status;

  return (
    <div className="ah-vs-cell">
      <div className="ah-vs-track" aria-hidden="true">
        <span className="ah-vs-axis" />
        {bar.direction === 'discount' && (
          <span
            className="ah-vs-fill ah-vs-fill-left"
            data-tone={tone}
            style={{ width: `${bar.widthPct}%` }}
          />
        )}
        {bar.direction === 'premium' && (
          <span
            className="ah-vs-fill ah-vs-fill-right"
            data-tone={tone}
            style={{ width: `${bar.widthPct}%` }}
          />
        )}
      </div>
      <span className="ah-bps-badge ah-num" data-tone={tone}>
        {formatSignedBps(row.bestBuyVsRefBps)}
      </span>
    </div>
  );
}

function GapDetails({ row, asOf, stale, id, close }: {
  row: AfterHoursTapeRow; asOf: string; stale: boolean; id: string; close: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { panel.current?.focus(); }, []);
  return <tr className="ah-detail-row"><td colSpan={6}>
    <section className="ah-details" id={id} ref={panel} tabIndex={-1} aria-labelledby={id + '-title'}
      onKeyDown={e => { if (e.key === 'Escape') close(); }}>
      <header>
        <div>
          <h3 id={id + '-title'}>{row.ticker} · {localize("Buy quotes")}</h3>
          <p role="status">{stale ? localize("Stale snapshot") : localize("Snapshot")} · <time dateTime={asOf}>
            {new Date(asOf).toISOString().slice(0, 19).replace('T', ' ')} UTC
          </time></p>
        </div>
        <button type="button" onClick={close} aria-label={localize("Close gap details")}><X size={18} aria-hidden/></button>
      </header>
      <p>{localize("USD per share before fees and gas. Differences use the lowest buy quote as the baseline.")}</p>
      <ul>
        {row.gapQuotes.map((quote, i) => (
          <li key={quote.listingId + ':' + i}>
            <span className="ah-quote-label"><IssuerLogo issuer={quote.issuer}/>
              <span>{quote.symbol}<small>{quote.issuer}</small></span>
            </span>
            <span className="ah-quote-price">${decimal(quote.price)}</span>
            <span className="ah-quote-gap">
              {quote.lowest ? '0.0' : quote.bps === 0 ? '<0.1' : '+' + quote.bps.toFixed(1)} {localize("bps")}
              {quote.lowest && <small>{localize("Lowest buy")}</small>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  </td></tr>;
}

function TapeExport({ rows, boardTime }: { rows: AfterHoursTapeRow[]; boardTime?: string }) {
  const [failed, setFailed] = useState(false);
  function download() {
    if (!boardTime) return;
    try { downloadTape(rows, boardTime); setFailed(false); }
    catch { setFailed(true); }
  }
  return <>
    <button type="button" className="desk-outline" onClick={download}
      disabled={!boardTime || !rows.length} aria-describedby="tape-scope">
      <FileSpreadsheet size={17} aria-hidden/>{localize("Export Tape CSV")}
    </button>
    {failed && <p role="alert">{localize("Couldn’t export this selection safely. Try another filter.")}</p>}
  </>;
}

export function AfterHoursTape({
  assets,
  watch = [],
  board,
  boardError = '',
  boardLoading = false,
  refreshBoard,
  boardRefreshing = false,
  now,
}: AfterHoursTapeProps) {
  const fixedNow = now instanceof Date ? now.getTime() : now;
  const boardNow = useBoardClock(fixedNow === undefined ? board : null);
  const [clockNow, setClockNow] = useState(() => fixedNow ?? Date.now());
  const [search, setSearch] = useState('');
  const [minimumGap, setMinimumGap] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const detailsId = useId();
  const gapTrigger = useRef<HTMLButtonElement>(null);
  const gapSelect = useRef<HTMLSelectElement>(null);
  const searchArea = useRef<HTMLDivElement>(null);
  const [savedOnly, setSavedOnly] = useState(false);
  const [filter, setFilter] = useState<AfterHoursFilter>('all');

  useEffect(() => {
    if (fixedNow !== undefined) return;
    const sync = () => {
      if (!document.hidden) setClockNow(Date.now());
    };
    sync();
    const timer = window.setInterval(sync, 15_000);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [fixedNow]);

  const activeNow = fixedNow ?? Math.max(clockNow, boardNow);
  const session = useMemo(() => getUsMarketSession(new Date(activeNow)), [activeNow]);
  const stockAssets = useMemo(() => selectTapeAssets(assets), [assets]);

  const markets = useMemo(
    () => buildAfterHoursTape(board, stockAssets, { now: activeNow, boardError: !!boardError }),
    [board, stockAssets, activeNow, boardError],
  );

  const saved = useMemo(() => savedTape(markets.rows, watch), [markets.rows, watch]);
  const source = useMemo(() => ({ markets, saved }), [markets, saved]);
  const current = useMemo(() => ({ filter, savedOnly, search, minimumGap }), [filter, savedOnly, search, minimumGap]);
  const { tape, ranked, visibleRows } = useMemo(() => tapeSelection(source, current), [source, current]);
  function clearSearch() {
    setSearch('');
    searchArea.current?.querySelector('input')?.focus();
  }

  const discountSpot = tape.biggestDiscount;
  const isRealDiscount = discountSpot?.status === 'discount';
  const gapSpot = tape.widestGap;
  const hasAsOf = !!board?.asOf && Number.isFinite(Date.parse(board.asOf));
  const initialLoading = boardLoading && !board;
  const previewStatus = initialLoading && !boardError ? 'loading' : !board || !hasAsOf ? 'unavailable' :
    boardError || oldPrice(board.asOf, activeNow) ? 'stale' : 'ready';
  const detailRow = hasAsOf && expanded ? visibleRows.find(row =>
    row.ticker === expanded && Number.isFinite(row.gapBps)) : undefined;
  useEffect(() => {
    if (expanded && !detailRow) {
      setExpanded(null);
      if (document.activeElement === document.body) gapSelect.current?.focus();
    }
  }, [expanded, detailRow]);
  function closeDetails() {
    gapTrigger.current?.focus();
    setExpanded(null);
  }

  const filterCount = (key: AfterHoursFilter): number => {
    switch (key) {
      case 'all':
        return tape.totalCount;
      case 'discounts':
        return tape.discountCount;
      case 'gaps':
        return tape.gapCount;
      case 'tightest':
        return tape.rows.filter(row => row.tightestSpreadBps !== null).length;
    }
  };

  return (
    <section className="ah-tape" aria-label={localize("24/7 after-hours and weekend stock tape")}>
      <header className="ah-banner" data-closed={session.isClosed}>
        <div className="ah-banner-copy">
          <div className="ah-live-badge" role="status">
            <span className="ah-live-dot" aria-hidden="true" />
            <span>{localize(session.badge)}</span>
          </div>
          <h2 className="ah-headline">{localize(session.headline)}</h2>
          <p className="ah-subtitle">
            {localize("Watch live on-chain stock token prices vs Wall Street reference prices — updated continuously.")}
          </p>
        </div>

        <div className="ah-banner-meta">
          <div className="ah-clock-card" aria-label={`US market clock: ${session.etClock}, ${session.countdownLabel.replace(/^(Opens in |Closes in )/, part => localize(part))}`}>
            <div className="ah-clock-row">
              <span className="ah-clock-label">
                <Clock3 size={14} aria-hidden="true" />
                {localize("Wall Street ·")} {localize(session.sessionLabel)}
              </span>
              <time className="ah-clock-time ah-num">{session.etClock}</time>
            </div>
            <div className="ah-countdown-row">
              <span className="ah-countdown-pill ah-num" data-closed={session.isClosed}>
                {session.countdownLabel.replace(/^(Opens in |Closes in )/, part => localize(part))}
              </span>
              {hasAsOf && (
                <span className="ah-updated">
                  {localize("Updated")} {relativeAge(board.asOf, activeNow)}
                </span>
              )}
            </div>
          </div>

          {refreshBoard && (
            <button
              type="button"
              className="desk-outline ah-refresh-btn"
              onClick={refreshBoard}
              disabled={boardRefreshing}
              aria-label={localize("Refresh 24/7 live tape")}
            >
              <RefreshCw size={15} className={boardRefreshing ? 'ah-spin' : undefined} aria-hidden="true" />
              <span>{boardRefreshing ? localize("Refreshing…") : localize("Refresh")}</span>
            </button>
          )}
        </div>
      </header>

      <KerbMark assets={stockAssets}/>

      {stockAssets.length > 0 ? (
        <BoardNotice
          assets={stockAssets}
          board={board}
          boardError={boardError}
          refreshBoard={refreshBoard}
          boardRefreshing={boardRefreshing}
        />
      ) : boardError ? (
        <div className="market-availability ah-inline-notice">
          <span role="status">{boardError}</span>
          {refreshBoard && (
            <button type="button" onClick={refreshBoard} disabled={boardRefreshing}>
              {boardRefreshing ? localize("Checking…") : localize("Retry")}
            </button>
          )}
        </div>
      ) : null}

      <div className="ah-spotlights" aria-label={localize("Live tape highlights")}>
        <article className="ah-card" data-accent={isRealDiscount ? 'jade' : undefined}>
          <div className="ah-card-head">
            <span className="ah-card-label">
              <TrendingDown size={14} aria-hidden="true" />
              {isRealDiscount ? localize("Best On-Chain Discount") : localize("Closest to Wall Street")}
            </span>
          </div>
          {discountSpot ? (
            <>
              <div className="ah-card-asset">
                <AssetLogo ticker={discountSpot.ticker} />
                <div className="ah-card-asset-text">
                  <strong>{discountSpot.ticker}</strong>
                  <small>{discountSpot.name}</small>
                </div>
                <span className="ah-card-metric ah-num" data-tone={discountSpot.status}>
                  {formatSignedBps(discountSpot.bestBuyVsRefBps)}
                </span>
              </div>
              <div className="ah-card-foot">
                <span className="ah-num">
                  {formatShareUsd(discountSpot.bestBuyPerShare)} {localize("on")} {discountSpot.bestIssuerName}
                  {discountSpot.referenceMid ? ` vs ${formatShareUsd(discountSpot.referenceMid)} ref` : ''}
                </span>
                <a className="ah-card-link" href={compareLink(discountSpot.ticker)}>
                  {localize("Compare")} <ArrowRight size={14} aria-hidden="true" />
                </a>
              </div>
            </>
          ) : (
            <p className="ah-card-empty">
              {initialLoading ? localize("Loading live on-chain discounts…") : localize("No live Wall Street comparison available yet.")}
            </p>
          )}
        </article>

        <article className="ah-card">
          <div className="ah-card-head">
            <span className="ah-card-label">
              <ArrowRightLeft size={14} aria-hidden="true" />
              {localize("Biggest Cross-Issuer Gap")}
            </span>
          </div>
          {gapSpot && gapSpot.gapBps !== null ? (
            <>
              <div className="ah-card-asset">
                <AssetLogo ticker={gapSpot.ticker} />
                <div className="ah-card-asset-text">
                  <strong>{gapSpot.ticker}</strong>
                  <small>{gapSpot.name}</small>
                </div>
                <span className="ah-card-metric ah-num" data-tone="gap">
                  {gapSpot.gapBps.toFixed(1)} {localize("bps")}
                </span>
              </div>
              <div className="ah-card-foot">
                <span className="ah-num">
                  {gapSpot.savingsPer1k && gapSpot.savingsPer1k > 0
                    ? `Save ${formatUsdSavings(gapSpot.savingsPer1k)} per $1,000`
                    : gapSpot.gapQuotes.at(-1)?.lowest ? localize("Issuers at parity") : localize("Below 0.1 bps")}
                  {gapSpot.bestIssuerName ? ` · Best via ${gapSpot.bestIssuerName}` : ''}
                </span>
                <a className="ah-card-link" href={compareLink(gapSpot.ticker)}>
                  {localize("Compare")} <ArrowRight size={14} aria-hidden="true" />
                </a>
              </div>
            </>
          ) : (
            <p className="ah-card-empty">
              {initialLoading ? localize("Comparing issuers across pools…") : localize("Needs two live issuers on a ticker to measure a gap.")}
            </p>
          )}
        </article>

        <article className="ah-card ah-card-coverage">
          <div className="ah-card-head">
            <span className="ah-card-label">{savedOnly ? localize("Live Watchlist markets") : localize("Live 24/7 Markets")}</span>
          </div>
          <div className="ah-coverage-main">
            <strong className="ah-coverage-figure ah-num">
              {tape.activeCount}/{tape.totalCount}
            </strong>
            <div className="ah-coverage-copy">
              <span>{localize("Robinhood Chain stocks")}</span>
              <small>
                {tape.discountCount > 0
                  ? `${tape.discountCount} trading below Wall Street ref`
                  : localize("Continuous on-chain quotes")}
              </small>
            </div>
          </div>
          <div className="ah-quick-jumps" aria-label={localize("Jump to 24/7 gold and dollar yield")}>
            <a className="ah-jump-pill" href={compareLink(GOLD_ASSET?.ticker ?? 'XAU')}>
              <AssetLogo ticker="XAU" />
              <span>{localize("Gold · XAU")}</span>
              <ArrowRight size={13} aria-hidden="true" />
            </a>
            <a className="ah-jump-pill" href={compareLink(MAPLE_ASSET?.ticker ?? 'syrupUSDC')}>
              <AssetLogo ticker="syrupUSDC" />
              <span>{localize("Dollar Yield · syrupUSDC")}</span>
              <ArrowRight size={13} aria-hidden="true" />
            </a>
          </div>
        </article>
      </div>

      <DailyGapIndex watch={watch}/>

      <div className="ah-controls">
        <div className="ah-view-tools">
          <button type="button" className="ah-filter-pill ah-saved" aria-pressed={savedOnly}
            onClick={() => setSavedOnly(value => !value)}>
            <Star size={16} aria-hidden="true" fill={savedOnly ? 'currentColor' : 'none'}/>
            {localize("Watchlist only")} <span className="ah-filter-count ah-num">{saved.totalCount}</span>
          </button>
          <TapeViews current={current} source={source} status={previewStatus} apply={view => {
            setExpanded(null);
            setFilter(view.filter);
            setSavedOnly(view.savedOnly);
            setSearch(view.search);
            setMinimumGap(view.minimumGap);
          }}/>
        </div>
        <div className="ah-filters" role="group" aria-label={localize("Filter 24/7 stock tape")}>
          {tapeTabs.map(({ key, label }) => {
            const count = filterCount(key);
            return (
              <button
                key={key}
                type="button"
                className="ah-filter-pill"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                <span>{localize(label)}</span>
                <span className="ah-filter-count ah-num">{count}</span>
              </button>
            );
          })}
        </div>

        <p className="ah-probe-note" role="status">
          {savedOnly && <>{localize("Watchlist ·")} {visibleRows.length} {localize("of")} {saved.totalCount} {localize("shown ·")} </>}
          {board?.probeUsd
            ? localize('Live quotes for ~$') + decimal(board.probeUsd) + localize(' per underlying share')
            : localize("Per underlying share on Robinhood Chain")}
        </p>
      </div>

      <div className="ah-search" ref={searchArea}>
        <SearchBox value={search} onChange={setSearch} label="Search live Tape table" placeholder="Ticker, company or ticker list" />
        <label className="ah-min-gap">{localize("Minimum issuer gap")}
          <select ref={gapSelect} value={minimumGap} aria-describedby="tape-scope"
            onChange={event => setMinimumGap(Number(event.target.value))}>
            <option value="0">{localize("Any")}</option>
            {minimumGaps.map(bps => <option key={bps} value={bps}>≥ {bps} {localize("bps")}</option>)}
          </select>
        </label>
        <span id="tape-scope" role="status" aria-atomic="true">
          {localize("Live table only")} · <strong>{visibleRows.length} / {ranked.length}</strong> {localize("rows")}
        </span>
        <TapeExport key={JSON.stringify([filter, savedOnly, search, minimumGap])}
          rows={visibleRows} boardTime={hasAsOf ? board?.asOf : undefined} />
      </div>

      {minimumGap > 0 && !visibleRows.length && !initialLoading ? (
        <div className="ah-empty" role="status">
          <h3>{localize("No rows match this view with the minimum gap applied.")}</h3>
          <button type="button" className="desk-outline" onClick={() => {
            setMinimumGap(0);
            gapSelect.current?.focus();
          }}>{localize("Clear minimum gap")}</button>
        </div>
      ) : search.trim() && !visibleRows.length ? (
        <div className="ah-empty" role="status">
          <h3>{localize("No matching rows in this view.")}</h3>
          <button type="button" className="desk-outline" onClick={clearSearch}
            onKeyDown={event => { if (event.key === 'Escape') clearSearch(); }}>
            {localize("Clear search")}
          </button>
        </div>
      ) : savedOnly && !visibleRows.length ? (
        <div className="ah-empty" role="status">
          <h3>{!watch.length ? localize("Your watchlist is empty.") : !saved.totalCount ?
            localize("No saved stocks on this tape.") : localize("No saved stocks match this filter.")}</h3>
          <p>{!saved.totalCount ? localize("Star a stock or ETF in Overview to see it here.") :
            localize("Choose another filter or show all markets.")}</p>
          <button type="button" className="desk-outline" onClick={() => {
            setSavedOnly(false);
            setFilter('all');
          }}>{localize("Show all 24/7 markets")}</button>
        </div>
      ) : initialLoading && !tape.rows.length ? (
        <div className="ah-empty" role="status">
          <h3>{localize("Loading 24/7 stock tape…")}</h3>
          <p>{localize("Fetching live on-chain issuer quotes and Wall Street reference prices.")}</p>
        </div>
      ) : visibleRows.length > 0 ? (
        <div className="ah-table-wrap">
          <table className="ah-table" aria-label={localize("Live on-chain stock prices versus Wall Street reference")}>
            <thead>
              <tr>
                <th scope="col">{localize("Asset")}</th>
                <th scope="col" className="ah-col-right">{localize("Wall Street Ref")}</th>
                <th scope="col">{localize("Best On-Chain")}</th>
                <th scope="col" className="ah-col-right">{localize("vs Wall Street")}</th>
                <th scope="col" className="ah-col-right">{localize("Issuer Gap")}</th>
                <th scope="col" className="ah-col-right"><span className="sr-only">{localize("Action")}</span></th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => <Fragment key={row.ticker}>
                <tr data-status={row.status}>
                  <td data-label="Asset">
                    <div className="ah-asset-cell">
                      <AssetLogo ticker={row.ticker} />
                      <div className="ah-asset-name">
                        <strong>{row.ticker}</strong>
                        <small title={row.name}>{row.name}</small>
                      </div>
                    </div>
                  </td>
                  <td data-label={localize("Wall Street Ref")} className="ah-col-right">
                    <ReferenceCell row={row} loading={initialLoading} />
                  </td>
                  <td data-label={localize("Best On-Chain")}>
                    {row.bestBuyPerShare && row.bestIssuerName ? (
                      <div className="ah-best-cell">
                        <strong className="ah-num" title={`$${row.bestBuyPerShare} (${row.bestSymbol ?? row.ticker})`}>
                          {formatShareUsd(row.bestBuyPerShare)}
                        </strong>
                        <span className="ah-issuer-tag" title={`${row.bestIssuerName} · ${row.bestSymbol ?? row.ticker}`}>
                          <IssuerLogo issuer={row.bestIssuerName} />
                          <span>{row.bestIssuerName}</span>
                        </span>
                      </div>
                    ) : initialLoading ? (
                      <span className="price-placeholder" aria-label={localize("Loading on-chain price")} />
                    ) : (
                      <span className="ah-muted">{localize("Unavailable")}</span>
                    )}
                  </td>
                  <td data-label={localize("vs Wall Street")} className="ah-col-right">
                    <VsWallStreetCell row={row} />
                  </td>
                  <td data-label={localize("Issuer Gap")} className="ah-col-right">
                    {row.gapBps !== null && Number.isFinite(row.gapBps) ? (
                      <button type="button" className="ah-gap-cell ah-num" disabled={!hasAsOf}
                        ref={detailRow === row ? gapTrigger : undefined} aria-expanded={detailRow === row}
                        aria-controls={detailRow === row ? detailsId : undefined}
                        aria-label={localize("Issuer gap details") + ' · ' + row.ticker + ' · ' + row.gapBps.toFixed(1) + ' ' + localize("bps")}
                        onClick={() => setExpanded(detailRow === row ? null : row.ticker)}>
                        <strong>{row.gapBps.toFixed(1)} {localize("bps")}</strong>
                        <small>
                          {row.savingsPer1k && row.savingsPer1k > 0
                            ? localize("Save {n}/$1k").replace('{n}', formatUsdSavings(row.savingsPer1k))
                            : row.gapQuotes.at(-1)?.lowest ? localize("At parity") : localize("Below 0.1 bps")}
                        </small>
                        <ChevronDown size={15} aria-hidden/>
                      </button>
                    ) : row.liveIssuerCount === 1 ? (
                      <span className="ah-muted">{localize("Single issuer")}</span>
                    ) : (
                      <span className="ah-muted">—</span>
                    )}
                  </td>
                  <td data-label="Compare" className="ah-col-right ah-action-cell">
                    <a
                      className="ah-compare-btn"
                      href={compareLink(row.ticker)}
                      aria-label={`Compare ${row.ticker} issuers`}
                    >
                      {localize("Compare")} <ArrowRight size={14} aria-hidden="true" />
                    </a>
                  </td>
                </tr>
                {detailRow === row && board && <GapDetails row={row} asOf={board.asOf} id={detailsId}
                  stale={!!boardError || oldPrice(board.asOf, activeNow)} close={closeDetails}/>}
              </Fragment>)}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ah-empty" role="status">
          <h3>
            {filter === 'discounts'
              ? localize("No on-chain discounts right now.")
              : filter === 'gaps'
                ? localize("No cross-issuer gaps available.")
                : filter === 'tightest'
                  ? localize("No spread data available yet.")
                  : localize("No 24/7 stock quotes available.")}
          </h3>
          <p>
            {filter === 'discounts'
              ? localize("Every live stock token is currently trading near or above its Wall Street reference price.")
              : filter !== 'all'
                ? localize("Switch back to all 24/7 markets to see every tracked ticker.")
                : localize("Refresh prices to check Robinhood Chain pools again.")}
          </p>
          {filter !== 'all' ? (
            <button type="button" className="desk-outline" onClick={() => setFilter('all')}>
              {localize("Show all 24/7 markets")}
            </button>
          ) : refreshBoard ? (
            <button type="button" className="desk-outline" onClick={refreshBoard} disabled={boardRefreshing}>
              {boardRefreshing ? localize("Refreshing…") : localize("Retry")}
            </button>
          ) : null}
        </div>
      )}

      <aside className="ah-also-live" aria-label={localize("Also live 24/7 markets")}>
        <div className="ah-also-head">
          <span className="ah-also-eyebrow">{localize("Also Live 24/7")}</span>
          <p>{localize("Compare tokenized gold and dollar yield across chains any hour of the week.")}</p>
        </div>
        <div className="ah-also-cards">
          <a className="ah-also-card" href={compareLink(GOLD_ASSET?.ticker ?? 'XAU')}>
            <AssetLogo ticker="XAU" />
            <div className="ah-also-copy">
              <strong>{localize("Gold ·")} {GOLD_ASSET?.ticker ?? 'XAU'}</strong>
              <small>PAXG vs XAUt · Paxos Gold &amp; Tether Gold</small>
            </div>
            <span className="ah-also-action">
              {localize("Compare")} <ArrowRight size={14} aria-hidden="true" />
            </span>
          </a>

          <div className="ah-also-card ah-also-yield">
            <AssetLogo ticker={MAPLE_ASSET?.ticker ?? 'syrupUSDC'} />
            <div className="ah-also-copy">
              <strong>{localize("Dollar Yield ·")} {MAPLE_ASSET?.ticker ?? 'syrupUSDC'} {localize("vs")} {USDY_ASSET?.ticker ?? 'USDY'}</strong>
              <small>Maple USDC vault &amp; Ondo US Dollar Yield</small>
            </div>
            <div className="ah-also-links">
              <a className="ah-also-action" href={compareLink(MAPLE_ASSET?.ticker ?? 'syrupUSDC')}>
                syrupUSDC <ArrowRight size={13} aria-hidden="true" />
              </a>
              <a className="ah-also-secondary" href={compareLink(USDY_ASSET?.ticker ?? 'USDY')}>
                USDY
              </a>
            </div>
          </div>
        </div>
      </aside>
    </section>
  );
}
