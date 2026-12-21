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

export function useLandingBoard() {
  const [board, setBoard] = useState<Board | null>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      createKerbClient().board().then(
        data => { if (active) setBoard(data.rows.length ? data : null) },
        () => { if (active) setBoard(null) },
      );
    }, 0);
    return () => { active = false; window.clearTimeout(timer) };
  }, [attempt]);

  return { board, retry() { setBoard(undefined); setAttempt(i => i + 1) } };
}

type Props = ReturnType<typeof useLandingBoard> & {
  selection: string;
  select: (ticker: string) => void;
};

function amount(value: string | null, places: number, prefix = '') {
  if (value === null) return '—';
  const n = new Decimal(value);
  const rounded = n.toFixed(places, Decimal.ROUND_HALF_UP);
  return prefix + decimal(n.gt(0) && new Decimal(rounded).isZero() ? n.toSignificantDigits(3).toFixed() : rounded);
}

export function LandingComparison({ board, selection, select, retry }: Props) {
  const [expanded, setExpanded] = useState(false);
  const row = board?.rows.find(r => r.ticker === selection) ?? board?.rows[0];
  const quick = board?.rows.filter(r => ['AAPL', 'NVDA', 'TSLA'].includes(r.ticker)) ?? [];
  const count = row?.listings.length;
  const unavailable = row && (row.error || !row.listings.some(l => !l.unavailable && l.buyPerShare !== null));

  return <section id="example" className="issuer-comparison" aria-label="Issuer comparison" tabIndex={-1}>
    {!board || !row ? <>
      <h2>Compare issuers.</h2>
      <div className="comparison-actions">
        <span role="status">{board === undefined ? 'Loading prices…' : 'Prices are temporarily unavailable.'}</span>
        {board === null && <button onClick={retry}>Try again</button>}
        <a href="/dashboard">Explore markets</a>
      </div>
    </> : <>
      <div className="comparison-lead">
        <div className="comparison-title">
          <h2 aria-live="polite">{row.ticker}. <em>{count === 2 ? 'Two issuers.' : count === 1 ? 'One listing.' : 'Issuer prices.'}</em></h2>
          <p>{count === 1 ? 'One issuer is listed on this network.' : 'A token can represent more than one share. Compare the price per share to see the difference.'}</p>
        </div>
        <div className="ticker-options" role="group" aria-label="Stocks">
          {quick.map(({ticker}) => <button key={ticker} aria-pressed={row.ticker === ticker} onClick={() => select(ticker)}>
            <AssetLogo ticker={ticker} />{ticker}
          </button>)}
          {board.rows.length > quick.length && <label className="ticker-picker">
            {quick.some(item => item.ticker === row.ticker) ? 'More' : row.ticker}
            <select aria-label="Choose a stock" value={row.ticker} onChange={event => select(event.target.value)}>
              {board.rows.map(r => <option key={r.ticker} value={r.ticker}>{r.ticker} · {r.name}</option>)}
            </select>
          </label>}
        </div>
      </div>
      <div className="comparison-note">
        <span>Robinhood Chain</span>
        <time dateTime={board.asOf}>As of {new Date(board.asOf).toLocaleString()}</time>
      </div>
      {unavailable ? <div className="comparison-actions"><span role="status">Prices unavailable for {row.ticker}.</span><button onClick={retry}>Try again</button></div> :
        <table aria-label={row.ticker + ' issuer prices'}>
          <thead><tr><th>Issuer</th><th>Token</th><th>Shares per token</th><th>Price per share</th></tr></thead>
          <tbody>{row.listings.map(listing => {
            const name = issuerName(listing.issuer);
            return <tr key={listing.listingId}>
              <td><span className="issuer-field"><IssuerLogo issuer={name} /><span>{name}<small>{listing.symbol}</small></span></span></td>
              <td>{listing.symbol}</td>
              <td>{amount(listing.sharesPerToken, 5)}</td>
              <td>{listing.unavailable || listing.buyPerShare === null ? 'Unavailable' : amount(listing.buyPerShare, 3, '$')}</td>
            </tr>;
          })}</tbody>
        </table>}
      <div className="comparison-actions">
        <button onClick={() => setExpanded(!expanded)} aria-expanded={expanded} aria-controls="comparison-help">
          {expanded ? 'Hide details' : 'How to read this'}
        </button>
        <a href={'/dashboard/compare?ticker=' + encodeURIComponent(row.ticker)}>Compare {row.ticker}</a>
      </div>
      <p id="comparison-help" className="comparison-help" hidden={!expanded}>
        Shares per token measures exposure to {row.name}. Issuer terms and shareholder rights vary.
        Prices estimate the cost per share for a ${decimal(board.probeUsd)} purchase. Network fees are separate.
      </p>
    </>}
  </section>;
}
