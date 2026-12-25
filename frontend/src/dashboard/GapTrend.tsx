import { localize } from '../locale';
import { useEffect, useRef, useState } from 'react';
import { FileSpreadsheet, X } from 'lucide-react';
import { indexDays, type DailyGap, type GapIndex } from '../../../src/history/gap-model';
import { Decimal } from '../../../src/normalize/units';
import { downloadTrend } from './gapCsv';
import { issuerName } from './presentation';

export const gapDate = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', {
  timeZone: 'UTC', month: 'short', day: 'numeric',
});

export const gapBps = (value: Decimal) => {
  const rounded = value.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
  const amount = rounded.isZero() ? value.toSignificantDigits(3) : rounded;
  return (amount.gt(0) ? '+' : '') + amount.toFixed();
};

export function gapTrend(data: GapIndex, listing: DailyGap) {
  const today = data.asOf.slice(0, 10);
  const end = Date.parse(today + 'T00:00:00Z');
  const matches = data.rows.filter(r => r.ticker === listing.ticker && r.symbol === listing.symbol &&
    r.issuer === listing.issuer && r.side === listing.side);
  const days = Array.from({ length: indexDays }, (_, i) => {
    const day = new Date(end - (indexDays - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    const rows = matches.filter(r => r.day === day);
    // Two medians for one day cannot be combined without the underlying samples.
    return { day, partial: day === today, row: rows.length === 1 ? rows[0] : null, ambiguous: rows.length > 1 };
  });
  const observed = days.flatMap(d => d.row ? [d.row] : []);
  const first = observed[0], last = observed.at(-1);
  const change = first && last && first !== last ? {
    from: first.day, to: last.day, bps: gapBps(new Decimal(last.median).minus(first.median)),
  } : null;
  // Days are chronological, so replacing on equality keeps the latest tied date.
  const coverage = {
    observed: observed.length,
    missing: days.filter(d => !d.row && !d.ambiguous).length,
    conflicting: days.filter(d => d.ambiguous).length,
    below: observed.filter(r => r.median < 0).length,
    at: observed.filter(r => r.median === 0).length,
    above: observed.filter(r => r.median > 0).length,
    lowest: observed.length ? observed.reduce((a, b) => b.median <= a.median ? b : a) : null,
    highest: observed.length ? observed.reduce((a, b) => b.median >= a.median ? b : a) : null,
  };
  return { days, change, coverage, scale: Math.max(0, ...observed.map(r => Math.abs(r.median))) || 1 };
}

function TrendCoverage({ coverage, today }: {
  coverage: ReturnType<typeof gapTrend>['coverage']; today: string;
}) {
  const { observed, missing, conflicting, below, at, above, lowest, highest } = coverage;
  const metric = (label: string, row: DailyGap) => <div className="trend-metric">
    <span>{label}</span>
    <strong>{gapBps(new Decimal(row.median))} {localize("bps")}</strong>
    <span><time dateTime={row.day}>{gapDate(row.day)}</time>{row.day === today && <> · {localize("Partial")}</>}</span>
  </div>;
  return <div className="trend-coverage">
    <div className="trend-counts">
      <div><strong>{localize("Days observed")} · {observed}/{indexDays}</strong>
        <span>{localize("Missing")} {missing}</span><span>{localize("Conflicting")} {conflicting}</span>
      </div>
      <div>{localize("Daily medians vs reference")}</div>
      <div><span>{localize("Below")} <b>{below}</b></span><span>{localize("At reference")} <b>{at}</b></span>
        <span>{localize("Above")} <b>{above}</b></span></div>
    </div>
    {lowest && highest && (observed === 1 ? metric(localize("Only median"), lowest) : <>
      {metric(localize("Lowest median"), lowest)}
      {metric(localize("Highest median"), highest)}
    </>)}
  </div>;
}

export function GapTrend({ data, listing, close, minimum = 0 }: {
  data: GapIndex; listing: DailyGap; close: () => void; minimum?: number;
}) {
  const panel = useRef<HTMLElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [listing]);
  const { days, change, coverage, scale } = gapTrend(data, listing);
  function download() {
    try {
      downloadTrend(data.asOf, listing, days);
      setFailed(false);
    } catch { setFailed(true); }
  }
  return <section ref={panel} id="gap-trend" className="gap-trend" tabIndex={-1}
    aria-labelledby="gap-trend-title" onKeyDown={e => { if (e.key === 'Escape') close(); }}>
    <header>
      <div>
        <h3 id="gap-trend-title">{listing.symbol} · {issuerName(listing.issuer)} · {listing.side === 'buy' ? localize("Buy") : localize("Sell")}</h3>
        <p>{listing.ticker} {localize("· 7 days UTC · Through")} {gapDate(data.asOf.slice(0, 10))} {localize("at")} {data.asOf.slice(11, 16)}</p>
      </div>
      <button type="button" className="trend-download" onClick={download}>
        <FileSpreadsheet size={17} aria-hidden/>{localize("Download trend CSV")}
      </button>
      <button type="button" aria-label={localize("Close gap trend")} onClick={close}><X size={18} aria-hidden/></button>
    </header>
    {failed && <p role="alert">{localize("Couldn’t download this trend safely. Check the listing and try again.")}</p>}
    {minimum > 0 && <p>{localize("The seven-day view includes days below the sample minimum.")}</p>}
    <TrendCoverage coverage={coverage} today={data.asOf.slice(0, 10)}/>
    <div className="trend-change">
      {change ? <>{localize("Median change ·")} {gapDate(change.from)} {localize("to")} {gapDate(change.to)}
        <strong>{change.bps} {localize("bps")}</strong></> : localize("Median change needs two days with samples.")}
    </div>
    <table aria-label={localize("Daily median gaps in basis points")}>
      <thead><tr><th scope="col">{localize("Day UTC")}</th><th scope="col">{localize("Daily median (bps)")}</th><th scope="col">{localize("Samples")}</th></tr></thead>
      <tbody>{days.map(({ day, row, partial, ambiguous }) =>
        <tr key={day}>
          <th scope="row"><time dateTime={day}>{gapDate(day)}</time>{partial && <small>{localize("Partial")}</small>}</th>
          {row ? <>
            <td data-sign={Math.sign(row.median)}>
              <span className="trend-axis" aria-hidden="true"><i style={{ width: Math.abs(row.median) / scale * 50 + '%' }}/></span>
              {gapBps(new Decimal(row.median))}
            </td>
            <td>{row.samples.toLocaleString('en-US')}</td>
          </> : <><td>{ambiguous ? localize("Conflicting data") : localize("No data")}</td><td>—</td></>}
        </tr>)}</tbody>
    </table>
  </section>;
}
