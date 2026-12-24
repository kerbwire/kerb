import { localize } from '../locale';
import { useEffect, useRef, useState } from 'react';
import { CalendarDays, FileSpreadsheet, Star } from 'lucide-react';
import { compareGaps, previousDay, rankChanges, type GapComparison } from './gapChange';
import { Decimal } from '../../../src/normalize/units';
import { gapBps, gapDate, GapTrend } from './GapTrend';
import { downloadComparisons, downloadGaps } from './gapCsv';
import { gapSelection } from './gapSelection';
import { gapIndexSchema, type DailyGap, type GapIndex } from '../../../src/history/gap-model';
import { AssetLogo } from '../components/AssetLogo';
import { compareLink } from './DirectoryControls';
import { issuerName } from './presentation';
import './daily-gaps.css';

const percent = (bps: number) => (bps > 0 ? '+' : '') + (bps / 100).toFixed(3).replace(/0$/, '') + '%';

const reasons = {
  current_below_minimum: 'Current below minimum',
  missing_prior: 'No prior data', prior_below_minimum: 'Prior below minimum',
  ambiguous_current: 'Duplicate current rows', ambiguous_prior: 'Duplicate prior rows',
  ambiguous_both: 'Duplicates on both days',
};

function ChangeCell({ comparison }: { comparison: GapComparison }) {
  const { change, prior, status } = comparison;
  return <td className="daily-change">
    {change ? <strong data-sign={change.comparedTo(0)}>{gapBps(change)}</strong>
      : <span>{status !== 'compared' && localize(reasons[status])}</span>}
    {prior && <small>{localize("Prior")} {gapBps(new Decimal(prior.median))} {localize("bps")}</small>}
  </td>;
}

function GapExport({ rows, comparisons }: { rows: GapIndex['rows']; comparisons: GapComparison[] | null }) {
  const [failed, setFailed] = useState(false);
  const count = rows.length;
  function download() {
    try {
      if (comparisons) downloadComparisons(comparisons);
      else downloadGaps(rows);
      setFailed(false);
    } catch { setFailed(true); }
  }
  return <>
    <button type="button" onClick={download} disabled={!count}
      title={count ? localize("Download gaps in basis points") : localize("No rows to export")}>
      <FileSpreadsheet size={17} aria-hidden/>{localize(comparisons ? "Export comparison CSV" : "Export CSV")}
      {count > 0 && <span>{count}<span className="sr-only"> {count === 1 ? localize("row") : localize("rows")}</span></span>}
    </button>
    {failed && <p role="alert">{localize("Couldn’t export this selection safely. Try another filter.")}</p>}
  </>;
}

export function DailyGaps({ data, watch = [] }: { data: GapIndex; watch?: readonly string[] }) {
  const [mode, setMode] = useState<'off' | 'median' | 'change'>('off');
  const compare = mode !== 'off';
  const byChange = mode === 'change';
  const [savedOnly, setSavedOnly] = useState(false);
  const filter = useRef<HTMLButtonElement>(null);
  const days = [...new Set(data.rows.map(r => r.day))].sort().reverse();
  const [picked, pick] = useState('');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [sort, setSort] = useState<'discount' | 'premium'>('discount');
  const [minimum, setMinimum] = useState(0);
  const sampleFilter = useRef<HTMLSelectElement>(null);
  const [ticker, setTicker] = useState('');
  const [expanded, expand] = useState<DailyGap | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  function closeTrend() {
    expand(null);
    trigger.current?.focus();
  }
  const day = days.includes(picked) ? picked : days[0];
  const { baseline, ranked, selected, tickers } = gapSelection(data.rows, day, side, sort, ticker, savedOnly ? watch : undefined, minimum);
  useEffect(() => { if (ticker !== selected) setTicker(selected); }, [ticker, selected]);
  const trend = expanded && ranked.includes(expanded) ? expanded : null;
  if (!day) return <p>{localize("No paired prices in the past seven days.")}</p>;
  const matched = compare ? compareGaps(data.rows, ranked, day, minimum) : null;
  const comparisons = byChange && matched ? rankChanges(matched) : matched;
  const displayed = comparisons?.map(c => c.current) ?? ranked;
  const discounts = baseline.filter(r => r.median < 0);
  const premiums = baseline.filter(r => r.median > 0);
  const edges = [discounts[0], premiums.at(-1)];
  const max = Math.max(1, ...baseline.map(r => Math.abs(r.median)));
  const position = (gap: number) => (50 + gap / max * 47) + '%';
  // Use the same symmetric scale on every row. Every issuer is plotted,
  // with the two extremes labelled so a sparse day is still interpretable.
  return <>
    <div className="daily-overview">
      <div className="daily-legend">
        <div role="status"><span>{gapDate(day)} UTC{data.asOf.startsWith(day) && localize(' · so far')}</span>
          <strong>{baseline.length} {baseline.length === 1 ? localize("listing") : localize("listings")}</strong>
        </div>
        <button type="button" className="daily-saved" ref={filter} aria-pressed={savedOnly}
          aria-label={localize('Watchlist only · Daily Gap Index')}
          onClick={() => { expand(null); setSavedOnly(!savedOnly); }}>
          <Star size={15} aria-hidden fill={savedOnly ? 'currentColor' : 'none'}/>
          {localize('Watchlist only')}
        </button>
        <div className="daily-days" role="group" aria-label={localize("Choose a UTC day")}>
          {days.slice().reverse().map(d => <button key={d} type="button" aria-pressed={day === d}
            onClick={() => { expand(null); pick(d); }}>{gapDate(d)}</button>)}
        </div>
      </div>
      {!!baseline.length && <>
        <div className="daily-extremes">{edges.map((r,i) =>
          <div key={i}><span>{i ? localize("Largest premium") : localize("Largest discount")}</span>
            {r ? <strong><AssetLogo ticker={r.ticker}/>{r.symbol}
              <span data-sign={Math.sign(r.median)}>{percent(r.median)}</span></strong> : <strong>—</strong>}
          </div>)}
        </div>
        <div className="daily-scale" aria-hidden="true">
          {baseline.map((r,i) => <i key={i} data-sign={Math.sign(r.median)}
            style={{ left: position(r.median) }} title={r.symbol + ' · ' + percent(r.median)} />)}
        </div>
        <div className="daily-distribution"><span>{discounts.length} {localize("below")}</span><span>{localize("Reference")}</span><span>{premiums.length} {localize("above")}</span></div>
      </>}
    </div>
    <div className="daily-controls" onChange={() => expand(null)}>
      <label>{localize("UTC day")}<select value={day} onChange={e => pick(e.target.value)}>
        {days.map(d => <option key={d} value={d}>{gapDate(d)}{data.asOf.startsWith(d) && localize(' · so far')}</option>)}
      </select></label>
      <label>{localize("Stock")}<select value={selected} onChange={e => setTicker(e.target.value)}>
        <option value="">{localize(savedOnly ? 'All saved' : 'All tickers')}</option>
        {tickers.map(t => <option key={t}>{t}</option>)}
      </select></label>
      <label>{localize("Side")}<select value={side} onChange={e => setSide(e.target.value === 'buy' ? 'buy' : 'sell')}>
        <option value="buy">{localize("Buy")}</option><option value="sell">{localize("Sell")}</option>
      </select></label>
      <label className="daily-sort">{localize("Sort by")}<select value={byChange ? 'change' : sort} onChange={e => {
        if (e.target.value === 'change') setMode('change');
        else {
          if (compare) setMode('median');
          setSort(e.target.value === 'discount' ? 'discount' : 'premium');
        }
      }}>
        <option value="discount">{localize("Discount first")}</option><option value="premium">{localize("Premium first")}</option>
        {compare && <option value="change">{localize("Largest change")}</option>}
      </select></label>
      <label className="daily-minimum">{localize("Minimum samples")}
        <select ref={sampleFilter} value={minimum} onChange={e => setMinimum(Number(e.target.value))}>
          <option value={0}>{localize("Any")}</option>
          {[5, 30, 60].map(n => <option key={n} value={n}>{n}+</option>)}
        </select>
      </label>
      <button type="button" className="daily-compare" aria-pressed={compare} onClick={() => setMode(compare ? 'off' : 'median')}>
        <CalendarDays size={16} aria-hidden/>{localize("Compare previous day")}
      </button>
    </div>
    <div className="daily-export">
      {compare ? <p className="daily-dates" role="status">
        <strong>{localize("Median")} {localize(side)} {localize("gap")} · {day} UTC{data.asOf.startsWith(day) && <> · {localize("Partial")}</>}</strong>
        <small>{localize("Change from")} {previousDay(day)} UTC · {localize("Both days must meet the sample minimum.")}</small>
        {byChange && <small>{localize("Largest absolute change first. Missing changes last.")}</small>}
      </p> : <p>{localize("Median")} {localize(side)} {localize("gap")}<span> {localize("to the share reference")}</span> · {gapDate(day)} UTC</p>}
      <GapExport key={[data.asOf, day, selected, side, sort, savedOnly, minimum, mode].join(':')} rows={displayed} comparisons={comparisons}/>
    </div>
    {trend && <GapTrend data={data} listing={trend} minimum={minimum} close={closeTrend}/>}
    {ranked.length ? <div className="daily-table" data-comparing={compare} role="region" aria-label={localize("Daily issuer rankings")} tabIndex={0}>
      <table>
        <thead><tr><th>{localize("Listing")}</th>
          {compare && <th scope="col" aria-sort={byChange ? 'other' : undefined}
            aria-label={byChange ? localize("Change (bps) by absolute value, largest first") : undefined}>{localize("Change (bps)")}</th>}
          <th aria-sort={byChange ? undefined : sort === 'discount' ? 'ascending' : 'descending'}>{localize("Median")}</th><th>{localize("Low / high")}</th><th>{localize("Samples")}</th><th>{localize("Latest UTC")}</th></tr></thead>
        <tbody>{displayed.map((r,i) => <tr key={JSON.stringify([r.ticker, r.symbol, r.issuer, i])}>
          <th scope="row"><div className="daily-listing">
            <a href={compareLink(r.ticker)}>
              <span className="daily-rank">{i+1}</span><AssetLogo ticker={r.ticker}/><span>{r.symbol}<small>{issuerName(r.issuer)}</small></span>
            </a>
            <button type="button" aria-expanded={trend === r} aria-controls={trend === r ? 'gap-trend' : undefined}
              aria-label={localize('7-day {side} gap for {symbol}').replace('{side}', localize(r.side)).replace('{symbol}', r.symbol) + ' · ' + issuerName(r.issuer)}
              onClick={event => {
                trigger.current = event.currentTarget;
                expand(trend === r ? null : r);
              }}>{localize("7d")}</button>
          </div></th>
          {comparisons && <ChangeCell comparison={comparisons[i]}/>}
          <td data-sign={Math.sign(r.median)}>
            <span className="daily-bar" aria-hidden="true"><i style={{ width: Math.abs(r.median) * 50 / max + '%' }}/></span>
            {percent(r.median)}
          </td>
          <td>{percent(r.low)} <span>/</span> {percent(r.high)}</td>
          <td>{r.samples.toLocaleString('en-US')}</td>
          <td><time dateTime={r.last}>{r.last.slice(11, 16)}</time></td>
        </tr>)}</tbody>
      </table>
    </div> : minimum > 0 ? <div className="daily-empty">
      <p role="status">{localize("No listings match these filters.")}</p>
      <button type="button" className="daily-reset" onClick={() => {
        expand(null); setMinimum(0); sampleFilter.current?.focus();
      }}>{localize("Clear sample minimum")}</button>
    </div> : savedOnly ? <div className="daily-empty">
      <p role="status">{!watch.length ? localize('Your watchlist is empty.') :
        localize('No saved listings match these filters.')}</p>
      <button type="button" className="daily-reset" onClick={() => {
        expand(null); setTicker(''); setSavedOnly(false); filter.current?.focus();
      }}>{localize('Show all tickers')}</button>
    </div> : <p role="status">{localize("No paired")} {localize(side)} {localize("prices for this selection.")}</p>}
    <details className="daily-method"><summary>{localize("How the index works")}</summary>
      <p>{localize("Robinhood Chain · before fees and gas. Each minute counts once with a reference under 90 seconds old. Negative means a discount, positive means a premium. The overview follows the side, Watchlist and minimum samples filters. The minimum applies to each listing on the selected UTC day. The stock filter narrows the table and CSV. Samples can cover only part of the day. Through")} {data.asOf.slice(0, 16).replace('T', ' ')} {localize("UTC.")}</p>
    </details>
  </>;
}

export function DailyGapIndex({ watch }: { watch?: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const [refresh, reload] = useState(0);
  const [data, setData] = useState<GapIndex | null>(null);
  const [failed, fail] = useState(false);
  const [busy, loading] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fail(false); loading(true);
    const timer = setTimeout(() => controller.abort(), 15_000);
    let active = true;
    fetch('/v1/history/gap-index', { signal: controller.signal, cache: 'no-store', redirect: 'error' })
      .then(async r => {
        if (!r.ok) throw Error('Unavailable');
        const result = gapIndexSchema.parse(await r.json());
        if (active) setData(result);
      }).catch(() => { if (active) fail(true); })
      .finally(() => { clearTimeout(timer); if (active) loading(false); });
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [open, refresh]);
  return <details className="daily-gaps" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{localize("Daily Gap Index")}<span>{localize("7 days · by issuer")}</span></summary>
    <div className="daily-status">
      <p role="status">{busy ? localize("Loading daily prices…") : failed ?
        localize(data ? "Couldn’t refresh the index. Showing the last snapshot." : "Couldn’t refresh the index.") : localize("Robinhood Chain · by issuer")}</p>
      <button type="button" disabled={busy} onClick={() => reload(n => n + 1)}>{localize("Refresh index")}</button>
    </div>
    {data && <DailyGaps data={data} watch={watch}/>}
  </details>;
}
