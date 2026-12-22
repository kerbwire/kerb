import './after-hours.css';
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ArrowRightLeft, Clock3, RefreshCw, Star, TrendingDown } from 'lucide-react';
import type { Asset, Board } from '../../../src/client';
import { extraAssets } from '../../../src/markets/model';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import { DailyGapIndex } from './DailyGapIndex';
import { decimal } from '../live';
import { BoardNotice, compareLink } from './DirectoryControls';
import {
  buildAfterHoursTape,
  filterAndSortTape,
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
import { KerbMark } from './KerbMark';
import { relativeAge } from './presentation';
import { useBoardClock } from './priceAvailability';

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

const FILTER_TABS: readonly { key: AfterHoursFilter; label: string }[] = [
  { key: 'all', label: 'All 24/7' },
  { key: 'discounts', label: 'Discounts' },
  { key: 'gaps', label: 'Biggest Gaps' },
  { key: 'tightest', label: 'Tightest Spreads' },
];

const GOLD_ASSET = extraAssets.find((item) => item.ticker === 'XAU');
const MAPLE_ASSET = extraAssets.find((item) => item.ticker === 'syrupUSDC');
const USDY_ASSET = extraAssets.find((item) => item.ticker === 'USDY');

function ReferenceCell({ row, loading }: { row: AfterHoursTapeRow; loading: boolean }) {
  if (row.referenceStatus === 'Halted') {
    return <span className="ah-status-pill ah-status-warn">Halted</span>;
  }
  if (row.referenceStatus === 'Stale') {
    return <span className="ah-status-pill ah-status-muted">Stale</span>;
  }
  if (row.referenceMid) {
    return (
      <span className="ah-num ah-ref-price" title={`$${row.referenceMid}`}>
        {formatShareUsd(row.referenceMid)}
      </span>
    );
  }
  if (loading) {
    return <span className="price-placeholder" aria-label="Loading reference price" />;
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
  const tape = savedOnly ? saved : markets;
  const visibleRows = useMemo(() => filterAndSortTape(tape.rows, filter), [tape.rows, filter]);

  const discountSpot = tape.biggestDiscount;
  const isRealDiscount = discountSpot?.status === 'discount';
  const gapSpot = tape.widestGap;
  const hasAsOf = !!board?.asOf && Number.isFinite(Date.parse(board.asOf));
  const initialLoading = boardLoading && !board;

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
    <section className="ah-tape" aria-label="24/7 after-hours and weekend stock tape">
      <header className="ah-banner" data-closed={session.isClosed}>
        <div className="ah-banner-copy">
          <div className="ah-live-badge" role="status">
            <span className="ah-live-dot" aria-hidden="true" />
            <span>{session.badge}</span>
          </div>
          <h2 className="ah-headline">{session.headline}</h2>
          <p className="ah-subtitle">
            Watch live on-chain stock token prices vs Wall Street reference prices — updated continuously.
          </p>
        </div>

        <div className="ah-banner-meta">
          <div className="ah-clock-card" aria-label={`US market clock: ${session.etClock}, ${session.countdownLabel}`}>
            <div className="ah-clock-row">
              <span className="ah-clock-label">
                <Clock3 size={14} aria-hidden="true" />
                Wall Street · {session.sessionLabel}
              </span>
              <time className="ah-clock-time ah-num">{session.etClock}</time>
            </div>
            <div className="ah-countdown-row">
              <span className="ah-countdown-pill ah-num" data-closed={session.isClosed}>
                {session.countdownLabel}
              </span>
              {hasAsOf && (
                <span className="ah-updated">
                  Updated {relativeAge(board.asOf, activeNow)}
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
              aria-label="Refresh 24/7 live tape"
            >
              <RefreshCw size={15} className={boardRefreshing ? 'ah-spin' : undefined} aria-hidden="true" />
              <span>{boardRefreshing ? 'Refreshing…' : 'Refresh'}</span>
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
              {boardRefreshing ? 'Checking…' : 'Retry'}
            </button>
          )}
        </div>
      ) : null}

      <div className="ah-spotlights" aria-label="Live tape highlights">
        <article className="ah-card" data-accent={isRealDiscount ? 'jade' : undefined}>
          <div className="ah-card-head">
            <span className="ah-card-label">
              <TrendingDown size={14} aria-hidden="true" />
              {isRealDiscount ? 'Best On-Chain Discount' : 'Closest to Wall Street'}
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
                  {formatShareUsd(discountSpot.bestBuyPerShare)} on {discountSpot.bestIssuerName}
                  {discountSpot.referenceMid ? ` vs ${formatShareUsd(discountSpot.referenceMid)} ref` : ''}
                </span>
                <a className="ah-card-link" href={compareLink(discountSpot.ticker)}>
                  Compare <ArrowRight size={14} aria-hidden="true" />
                </a>
              </div>
            </>
          ) : (
            <p className="ah-card-empty">
              {initialLoading ? 'Loading live on-chain discounts…' : 'No live Wall Street comparison available yet.'}
            </p>
          )}
        </article>

        <article className="ah-card">
          <div className="ah-card-head">
            <span className="ah-card-label">
              <ArrowRightLeft size={14} aria-hidden="true" />
              Biggest Cross-Issuer Gap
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
                  {gapSpot.gapBps.toFixed(1)} bps
                </span>
              </div>
              <div className="ah-card-foot">
                <span className="ah-num">
                  {gapSpot.savingsPer1k && gapSpot.savingsPer1k > 0
                    ? `Save ${formatUsdSavings(gapSpot.savingsPer1k)} per $1,000`
                    : 'Issuers at parity'}
                  {gapSpot.bestIssuerName ? ` · Best via ${gapSpot.bestIssuerName}` : ''}
                </span>
                <a className="ah-card-link" href={compareLink(gapSpot.ticker)}>
                  Compare <ArrowRight size={14} aria-hidden="true" />
                </a>
              </div>
            </>
          ) : (
            <p className="ah-card-empty">
              {initialLoading ? 'Comparing issuers across pools…' : 'Needs two live issuers on a ticker to measure a gap.'}
            </p>
          )}
        </article>

        <article className="ah-card ah-card-coverage">
          <div className="ah-card-head">
            <span className="ah-card-label">{savedOnly ? 'Live Watchlist markets' : 'Live 24/7 Markets'}</span>
          </div>
          <div className="ah-coverage-main">
            <strong className="ah-coverage-figure ah-num">
              {tape.activeCount}/{tape.totalCount}
            </strong>
            <div className="ah-coverage-copy">
              <span>Robinhood Chain stocks</span>
              <small>
                {tape.discountCount > 0
                  ? `${tape.discountCount} trading below Wall Street ref`
                  : 'Continuous on-chain quotes'}
              </small>
            </div>
          </div>
          <div className="ah-quick-jumps" aria-label="Jump to 24/7 gold and dollar yield">
            <a className="ah-jump-pill" href={compareLink(GOLD_ASSET?.ticker ?? 'XAU')}>
              <AssetLogo ticker="XAU" />
              <span>Gold · XAU</span>
              <ArrowRight size={13} aria-hidden="true" />
            </a>
            <a className="ah-jump-pill" href={compareLink(MAPLE_ASSET?.ticker ?? 'syrupUSDC')}>
              <AssetLogo ticker="syrupUSDC" />
              <span>Dollar Yield · syrupUSDC</span>
              <ArrowRight size={13} aria-hidden="true" />
            </a>
          </div>
        </article>
      </div>

      <DailyGapIndex/>

      <div className="ah-controls">
        <button type="button" className="ah-filter-pill ah-saved" aria-pressed={savedOnly}
          onClick={() => setSavedOnly(value => !value)}>
          <Star size={16} aria-hidden="true" fill={savedOnly ? 'currentColor' : 'none'}/>
          Watchlist only <span className="ah-filter-count ah-num">{saved.totalCount}</span>
        </button>
        <div className="ah-filters" role="group" aria-label="Filter 24/7 stock tape">
          {FILTER_TABS.map(({ key, label }) => {
            const count = filterCount(key);
            return (
              <button
                key={key}
                type="button"
                className="ah-filter-pill"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                <span>{label}</span>
                <span className="ah-filter-count ah-num">{count}</span>
              </button>
            );
          })}
        </div>

        <p className="ah-probe-note" role="status">
          {savedOnly && <>Watchlist · {visibleRows.length} of {saved.totalCount} shown · </>}
          {board?.probeUsd
            ? `Live quotes for ~$${decimal(board.probeUsd)} per underlying share`
            : 'Per underlying share on Robinhood Chain'}
        </p>
      </div>

      {savedOnly && !visibleRows.length ? (
        <div className="ah-empty" role="status">
          <h3>{!watch.length ? 'Your watchlist is empty.' : !saved.totalCount ?
            'No saved stocks on this tape.' : 'No saved stocks match this filter.'}</h3>
          <p>{!saved.totalCount ? 'Star a stock or ETF in Overview to see it here.' :
            'Choose another filter or show all markets.'}</p>
          <button type="button" className="desk-outline" onClick={() => {
            setSavedOnly(false);
            setFilter('all');
          }}>Show all 24/7 markets</button>
        </div>
      ) : initialLoading && !tape.rows.length ? (
        <div className="ah-empty" role="status">
          <h3>Loading 24/7 stock tape…</h3>
          <p>Fetching live on-chain issuer quotes and Wall Street reference prices.</p>
        </div>
      ) : visibleRows.length > 0 ? (
        <div className="ah-table-wrap">
          <table className="ah-table" aria-label="Live on-chain stock prices versus Wall Street reference">
            <thead>
              <tr>
                <th scope="col">Asset</th>
                <th scope="col" className="ah-col-right">Wall Street Ref</th>
                <th scope="col">Best On-Chain</th>
                <th scope="col" className="ah-col-right">vs Wall Street</th>
                <th scope="col" className="ah-col-right">Issuer Gap</th>
                <th scope="col" className="ah-col-right"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr key={row.ticker} data-status={row.status}>
                  <td data-label="Asset">
                    <div className="ah-asset-cell">
                      <AssetLogo ticker={row.ticker} />
                      <div className="ah-asset-name">
                        <strong>{row.ticker}</strong>
                        <small title={row.name}>{row.name}</small>
                      </div>
                    </div>
                  </td>
                  <td data-label="Wall Street Ref" className="ah-col-right">
                    <ReferenceCell row={row} loading={initialLoading} />
                  </td>
                  <td data-label="Best On-Chain">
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
                      <span className="price-placeholder" aria-label="Loading on-chain price" />
                    ) : (
                      <span className="ah-muted">Unavailable</span>
                    )}
                  </td>
                  <td data-label="vs Wall Street" className="ah-col-right">
                    <VsWallStreetCell row={row} />
                  </td>
                  <td data-label="Issuer Gap" className="ah-col-right">
                    {row.gapBps !== null ? (
                      <div className="ah-gap-cell ah-num">
                        <strong>{row.gapBps.toFixed(1)} bps</strong>
                        <small>
                          {row.savingsPer1k && row.savingsPer1k > 0
                            ? `Save ${formatUsdSavings(row.savingsPer1k)}/$1k`
                            : 'At parity'}
                        </small>
                      </div>
                    ) : row.liveIssuerCount === 1 ? (
                      <span className="ah-muted">Single issuer</span>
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
                      Compare <ArrowRight size={14} aria-hidden="true" />
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ah-empty" role="status">
          <h3>
            {filter === 'discounts'
              ? 'No on-chain discounts right now.'
              : filter === 'gaps'
                ? 'No cross-issuer gaps available.'
                : filter === 'tightest'
                  ? 'No spread data available yet.'
                  : 'No 24/7 stock quotes available.'}
          </h3>
          <p>
            {filter === 'discounts'
              ? 'Every live stock token is currently trading near or above its Wall Street reference price.'
              : filter !== 'all'
                ? 'Switch back to all 24/7 markets to see every tracked ticker.'
                : 'Refresh prices to check Robinhood Chain pools again.'}
          </p>
          {filter !== 'all' ? (
            <button type="button" className="desk-outline" onClick={() => setFilter('all')}>
              Show all 24/7 markets
            </button>
          ) : refreshBoard ? (
            <button type="button" className="desk-outline" onClick={refreshBoard} disabled={boardRefreshing}>
              {boardRefreshing ? 'Refreshing…' : 'Retry'}
            </button>
          ) : null}
        </div>
      )}

      <aside className="ah-also-live" aria-label="Also live 24/7 markets">
        <div className="ah-also-head">
          <span className="ah-also-eyebrow">Also Live 24/7</span>
          <p>Compare tokenized gold and dollar yield across chains any hour of the week.</p>
        </div>
        <div className="ah-also-cards">
          <a className="ah-also-card" href={compareLink(GOLD_ASSET?.ticker ?? 'XAU')}>
            <AssetLogo ticker="XAU" />
            <div className="ah-also-copy">
              <strong>Gold · {GOLD_ASSET?.ticker ?? 'XAU'}</strong>
              <small>PAXG vs XAUt · Paxos Gold &amp; Tether Gold</small>
            </div>
            <span className="ah-also-action">
              Compare <ArrowRight size={14} aria-hidden="true" />
            </span>
          </a>

          <div className="ah-also-card ah-also-yield">
            <AssetLogo ticker={MAPLE_ASSET?.ticker ?? 'syrupUSDC'} />
            <div className="ah-also-copy">
              <strong>Dollar Yield · {MAPLE_ASSET?.ticker ?? 'syrupUSDC'} vs {USDY_ASSET?.ticker ?? 'USDY'}</strong>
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
