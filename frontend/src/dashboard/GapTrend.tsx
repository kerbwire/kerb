import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { indexDays, type DailyGap, type GapIndex } from '../../../src/history/gap-model';
import { Decimal } from '../../../src/normalize/units';
import { issuerName } from './presentation';

export const gapDate = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', {
  timeZone: 'UTC', month: 'short', day: 'numeric',
});

const bps = (value: Decimal) => {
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
    from: first.day, to: last.day, bps: bps(new Decimal(last.median).minus(first.median)),
  } : null;
  return { days, change, scale: Math.max(0, ...observed.map(r => Math.abs(r.median))) || 1 };
}

export function GapTrend({ data, listing, close }: {
  data: GapIndex; listing: DailyGap; close: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [listing]);
  const { days, change, scale } = gapTrend(data, listing);
  return <section ref={panel} id="gap-trend" className="gap-trend" tabIndex={-1}
    aria-labelledby="gap-trend-title" onKeyDown={e => { if (e.key === 'Escape') close(); }}>
    <header>
      <div>
        <h3 id="gap-trend-title">{listing.symbol} · {issuerName(listing.issuer)} · {listing.side === 'buy' ? 'Buy' : 'Sell'}</h3>
        <p>{listing.ticker} · 7 days UTC · Through {gapDate(data.asOf.slice(0, 10))} at {data.asOf.slice(11, 16)}</p>
      </div>
      <button type="button" aria-label="Close gap trend" onClick={close}><X size={18} aria-hidden/></button>
    </header>
    <div className="trend-change">
      {change ? <>Median change · {gapDate(change.from)} to {gapDate(change.to)}
        <strong>{change.bps} bps</strong></> : 'Median change needs two days with samples.'}
    </div>
    <table aria-label="Daily median gaps in basis points">
      <thead><tr><th scope="col">Day UTC</th><th scope="col">Daily median (bps)</th><th scope="col">Samples</th></tr></thead>
      <tbody>{days.map(({ day, row, partial, ambiguous }) =>
        <tr key={day}>
          <th scope="row"><time dateTime={day}>{gapDate(day)}</time>{partial && <small>Partial</small>}</th>
          {row ? <>
            <td data-sign={Math.sign(row.median)}>
              <span className="trend-axis" aria-hidden="true"><i style={{ width: Math.abs(row.median) / scale * 50 + '%' }}/></span>
              {bps(new Decimal(row.median))}
            </td>
            <td>{row.samples.toLocaleString('en-US')}</td>
          </> : <><td>{ambiguous ? 'Conflicting data' : 'No data'}</td><td>—</td></>}
        </tr>)}</tbody>
    </table>
  </section>;
}
