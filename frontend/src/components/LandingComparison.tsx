import { localize } from '../locale';
import { useEffect, useState } from 'react';
import { createKerbClient, type Board } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import { issuerName } from '../dashboard/presentation';
import { decimal } from '../live';
import { AssetLogo, IssuerLogo } from './AssetLogo';

export function IssuerLine() {
  return <div className="issuer-line">
    {['Robinhood', 'Ondo GM', 'xStocks'].map(name =>
      <span key={name}><IssuerLogo issuer={name} />{name === 'Ondo GM' ? 'Ondo' : name}</span>)}
  </div>;
}

const REFRESH_MS = 45_000;

export function isStaleBoard(asOf: string, now = Date.now()) {
  const age = now - Date.parse(asOf);
  return !Number.isFinite(age) || age >= 2 * REFRESH_MS;
}

export function useLandingBoard(enabled = true) {
  const [board, setBoard] = useState<Board | null>();
  const [attempt, setAttempt] = useState(0);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let request: AbortController | undefined;
    let timer: number;

    async function load() {
      if (!active || document.hidden || request) return;
      const controller = new AbortController();
      request = controller;
      setRefreshing(true);
      const timeout = window.setTimeout(() => controller.abort(), REFRESH_MS);
      try {
        const boundedFetch = Object.assign(
          (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: controller.signal }),
          { preconnect: fetch.preconnect },
        );
        const data = await createKerbClient('', boundedFetch).board();
        if (!data.rows.length || !Number.isFinite(Date.parse(data.asOf))) throw new Error('Missing board data');
        if (active) {
          setBoard(data);
          setRefreshFailed(false);
        }
      } catch {
        if (active) {
          setBoard(previous => previous ?? null);
          setRefreshFailed(true);
        }
      } finally {
        window.clearTimeout(timeout);
        request = undefined;
        if (active) {
          setRefreshing(false);
          if (!document.hidden) timer = window.setTimeout(load, REFRESH_MS);
        }
      }
    }

    function onVisibility() {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(load, 0);
    }
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      request?.abort();
    };
  }, [attempt, enabled]);

  return {
    board: enabled ? board : undefined, refreshing: enabled && refreshing, refreshFailed: enabled && refreshFailed,
    retry() { setAttempt(i => i + 1) },
  };
}

type Props = {
  board: Board | null | undefined;
  retry: () => void;
  refreshing?: boolean;
  refreshFailed?: boolean;
  selection: string;
  select: (ticker: string) => void;
};

function amount(value: string | null, places: number, prefix = '') {
  if (value === null) return '—';
  const n = new Decimal(value);
  const rounded = n.toFixed(places, Decimal.ROUND_HALF_UP);
  return prefix + decimal(n.gt(0) && new Decimal(rounded).isZero() ? n.toSignificantDigits(3).toFixed() : rounded);
}

export function LandingComparison({ board, selection, select, retry, refreshing, refreshFailed }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!board) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setTimeout(tick, Math.max(0, Date.parse(board.asOf) + 2 * REFRESH_MS - Date.now()));
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [board]);
  const row = board?.rows.find(r => r.ticker === selection) ?? board?.rows[0];
  const quick = board?.rows.filter(r => ['AAPL', 'NVDA', 'TSLA'].includes(r.ticker)) ?? [];
  const count = row?.listings.length;
  const unavailable = row && (row.error || !row.listings.some(l => !l.unavailable && l.buyPerShare !== null));

  return <section id="example" className="issuer-comparison" aria-label={localize("Issuer comparison")} tabIndex={-1}>
    {!board || !row ? <>
      <h2>{localize("Compare issuers.")}</h2>
      <div className="comparison-actions">
        <span role="status">{board === undefined || refreshing ? localize("Loading prices…") : localize("Prices are temporarily unavailable.")}</span>
        {board === null && !refreshing && <button onClick={retry}>{localize("Try again")}</button>}
        <a href="/dashboard">{localize("Explore markets")}</a>
      </div>
    </> : <>
      <div className="comparison-lead">
        <div className="comparison-title">
          <h2 aria-live="polite">{row.ticker}. <em>{count === 2 ? localize("Two issuers.") : count === 1 ? localize("One listing.") : localize("Issuer prices.")}</em></h2>
          <p>{count === 1 ? localize("One issuer is listed on this network.") : localize("A token can represent more than one share. Compare the price per share to see the difference.")}</p>
        </div>
        <div className="ticker-options" role="group" aria-label={localize("Stocks")}>
          {quick.map(({ticker}) => <button key={ticker} aria-pressed={row.ticker === ticker} onClick={() => select(ticker)}>
            <AssetLogo ticker={ticker} />{ticker}
          </button>)}
          {board.rows.length > quick.length && <label className="ticker-picker">
            {quick.some(item => item.ticker === row.ticker) ? localize("More") : row.ticker}
            <select aria-label={localize("Choose a stock")} value={row.ticker} onChange={event => select(event.target.value)}>
              {board.rows.map(r => <option key={r.ticker} value={r.ticker}>{r.ticker} · {r.name}</option>)}
            </select>
          </label>}
        </div>
      </div>
      <div className="comparison-note">
        <span>Robinhood Chain</span>
        <time dateTime={board.asOf}>{localize("As of")} {new Date(board.asOf).toLocaleString()}</time>
      </div>
      {!unavailable && (refreshFailed || isStaleBoard(board.asOf, now)) && <div className="comparison-actions">
        <span role="status">{localize("Last known prices.")} {refreshing ? localize("Refreshing…") : refreshFailed ? localize("Update failed.") : localize("Prices may be stale.")}</span>
        <button disabled={refreshing} onClick={retry}>{localize("Refresh prices")}</button>
      </div>}
      {unavailable ? <div className="comparison-actions"><span role="status">{localize("Prices unavailable for")} {row.ticker}.</span><button disabled={refreshing} onClick={retry}>{localize("Try again")}</button></div> :
        <table aria-label={row.ticker + ' issuer prices'}>
          <thead><tr><th>{localize("Issuer")}</th><th>{localize("Token")}</th><th>{localize("Shares per token")}</th><th>{localize("Price per share")}</th></tr></thead>
          <tbody>{row.listings.map(listing => {
            const name = issuerName(listing.issuer);
            return <tr key={listing.listingId}>
              <td><span className="issuer-field"><IssuerLogo issuer={name} /><span>{name}<small>{listing.symbol}</small></span></span></td>
              <td>{listing.symbol}</td>
              <td>{amount(listing.sharesPerToken, 5)}</td>
              <td>{listing.unavailable || listing.buyPerShare === null ? localize("Unavailable") : amount(listing.buyPerShare, 3, '$')}</td>
            </tr>;
          })}</tbody>
        </table>}
      <div className="comparison-actions">
        <button onClick={() => setExpanded(!expanded)} aria-expanded={expanded} aria-controls="comparison-help">
          {expanded ? localize("Hide details") : localize("How to read this")}
        </button>
        <a href={'/dashboard/compare?ticker=' + encodeURIComponent(row.ticker)}>{localize("Compare")} {row.ticker}</a>
      </div>
      <p id="comparison-help" className="comparison-help" hidden={!expanded}>
        {localize("Shares per token measures exposure to")} {row.name}{localize(". Issuer terms and shareholder rights vary. Prices estimate the cost per share for a $")}{decimal(board.probeUsd)} {localize("purchase. Network fees are separate.")}
      </p>
    </>}
  </section>;
}
