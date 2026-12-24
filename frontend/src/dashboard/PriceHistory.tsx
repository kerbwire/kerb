import { localize } from '../locale';
import { memo, useId, useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, FileSpreadsheet, MoveHorizontal } from 'lucide-react';
import type { PremiumHistory } from '../../../src/client';
import { decimal } from '../live';
import { issuerName, relativeAge } from './presentation';
import { HistoryPair, PairBreakdown, initialPair, pairDifference, pairNavigation, pairSummary, pairTimeline, type Observation, type Pair, type PairView } from './HistoryPair';
import { HistoryRanges, type PriceWindow } from './HistoryRanges';
import { pairCsv, type PairHistory } from './pairCsv';
import { downloadCsv } from './csv';
import './price-history.css';

const minute = 60_000;
const intervals = { '1m': minute, '5m': 5 * minute, '1h': 60 * minute, '1d': 1_440 * minute };
const tickSteps = [1, 2, 5, 10, 15, 30, 60, 120, 360, 720, 1440, 2880, 7200, 14400, 43200];
const utc = { timeZone: 'UTC', hourCycle: 'h23' } as const;
const clock = new Intl.DateTimeFormat('en-US', { ...utc, hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { ...utc, month: 'short', day: 'numeric' });
const month = new Intl.DateTimeFormat('en-US', { ...utc, month: 'short', year: '2-digit' });
const observationTime = new Intl.DateTimeFormat('en-US', { ...utc, month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const usd = (amount: string | null | undefined) => amount == null ? '—' : `$${decimal(amount)}`;

type HistoryRow = { point: PremiumHistory['points'][number]; time: number };
type Sample = { time: number; price: number; row: number };
type Series = { key: string; label: string; samples: Sample[] };
type Plot = {
  interval: PremiumHistory['interval'];
  observations: Observation[];
  series: { key: string; label: string; className: string; path: string; area: string; dots: { left: string; top: string }[] }[];
  x: (time: number) => number;
  y: (price: number) => number;
  yTicks: string[];
  xTicks: { x: number; text: string }[];
  start: number;
  span: number;
  flat: boolean;
};

type Side = 'buy' | 'sell';
const labelFor = (issuer: string) => issuer === 'xstocks' ? 'xStocks' : issuerName(issuer);
function makePlot(history: PremiumHistory, rows: HistoryRow[], watch = false, recorded = watch,
  side: Side = 'buy', hidden: readonly string[] = [], colors?: Map<string, string>, paired = false): Plot | null {
  const reference: Series = { key: 'reference', label: 'Reference', samples: [] };
  const buySeries = new Map<string, Series>();
  const observations: Observation[] = [];
  let min = Infinity;
  let max = -Infinity;

  for (let i = rows.length - 1; i >= 0; i--) {
    const { point, time } = rows[i];
    if (!Number.isFinite(time)) continue;
    const values = new Map<string, { price: number; raw: string }>();
    function add(series: Series, raw: string | null) {
      if (raw == null) return;
      const price = Number(raw);
      if (!Number.isFinite(price) || price <= 0 || hidden.includes(series.key)) return;
      series.samples.push({ time, price, row: i });
      values.set(series.key, { price, raw });
      min = Math.min(min, price);
      max = Math.max(max, price);
    }

    add(reference, point.reference);
    for (const listing of point.listings) {
      const price = side === 'buy' ? listing.buyPerShare : listing.sellPerShare;
      if (price == null || !(Number(price) > 0)) continue;
      const key = `${listing.issuer}:${listing.symbol}`;
      let series = buySeries.get(key);
      if (!series) {
        series = { key, label: `${labelFor(listing.issuer)} ${listing.symbol} ${side}`, samples: [] };
        buySeries.set(key, series);
      }
      add(series, price);
    }
    if (values.size) observations.push({ time, iso: point.t, values });
  }
  if (!observations.length) return null;

  const first = observations[0].time;
  const last = observations[observations.length - 1].time;
  const interval = intervals[history.interval];
  const from = Date.parse(history.from);
  const to = Date.parse(history.to);
  const left = Number.isFinite(from) ? Math.min(from, first) : first;
  const start = paired ? Math.floor(left / interval) * interval : left;
  const end = Math.max(Number.isFinite(to) ? to : last, last, start + interval);
  const span = end - start;
  const x = (time: number) => (time - start) / span * 100;
  const padding = Math.max((max - min) * 0.12, Math.max(Math.abs(min), Math.abs(max)) * 0.00005, 0.00000002);
  const low = min >= 0 ? Math.max(0, min - padding) : min - padding;
  const high = max + padding;
  const y = (price: number) => (high - price) / (high - low) * 100;
  const precision = Math.min(8, Math.max(2, Math.ceil(-Math.log10((high - low) / (watch ? 6 : 2)))));
  const axisPrice = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: precision, maximumFractionDigits: precision });
  const yTicks = Array.from({ length: watch ? 7 : 3 }, (_, i) => {
    const price = high - i * (high - low) / (watch ? 6 : 2);
    return watch ? axisPrice.format(price).replace('$','') : axisPrice.format(price);
  });
  const step = (tickSteps.find(step => step * minute >= span / 4) ?? Math.ceil(span / (4 * 1_440 * minute)) * 1_440) * minute;
  const xTicks = [];
  if (watch || recorded) {
    for (let i = 0; i <= 4; i++) {
      const tick = start + i * span / 4;
      const text = span >= 150 * intervals['1d'] ? month.format(tick).replace(' ', ' ’')
        : span >= 4 * intervals['1d'] ? day.format(tick) : clock.format(tick);
      xTicks.push({ x: i * 25, text });
    }
  } else for (let time = Math.ceil(start / step) * step; time <= end; time += step) {
    xTicks.push({ x: x(time), text: step >= intervals['1d'] || (span >= 18 * intervals['1h'] && time % intervals['1d'] === 0) ? day.format(time) : clock.format(time) });
  }

  // The information service records snapshots up to ten minutes apart (docs/DEPLOY.md).
  // A missing quote in an intervening snapshot always breaks that issuer's line.
  const maxStep = !paired && recorded && history.interval === '1m' ? 10 * minute : interval;
  function adjacent(a?: Sample, b?: Sample) {
    return !!a && !!b && a.row === b.row + 1 && b.time - a.time >= interval && b.time - a.time <= maxStep;
  }
  const series = [...buySeries.values(), reference].filter(line => line.samples.length).map((line, index) => {
    const className = colors?.get(line.key) ?? `price-history-series price-history-${line === reference ? 'reference' : line.key.startsWith('xstocks:') ? 'solana' : `buy-${index % 3}`}`;
    let path = '', area = '', firstX = '';
    const dots = [];
    for (const [i, { time, price }] of line.samples.entries()) {
      const joinsPrevious = adjacent(line.samples[i - 1], line.samples[i]);
      const joinsNext = adjacent(line.samples[i], line.samples[i + 1]);
      const left = x(time);
      const top = y(price);
      if (joinsPrevious || joinsNext) {
        const position = `${joinsPrevious ? 'L' : 'M'}${left.toFixed(3)} ${top.toFixed(3)}`;
        path += position;
        // Close each run separately. An unobserved interval also breaks the fill.
        if (!joinsPrevious) firstX = left.toFixed(3);
        area += position;
        if (!joinsNext) area += 'V100H' + firstX + 'Z';
      } else dots.push({ left: `${left}%`, top: `${top}%` });
    }
    return { key: line.key, label: line.label, className, path, area, dots };
  });
  if (watch && series.at(-1)?.key === reference.key) series.unshift(series.pop()!);
  const timeline = paired ? pairTimeline(observations, start, end, interval) : observations;
  if (!timeline) return null;
  return { interval: history.interval, observations: timeline, series, x, y, yTicks, xTicks, start, span, flat: min === max };
}

const watchCurrency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
type Trace = Plot['series'][number];
function PairExport({ history, disabled }: { history: PairHistory; disabled: boolean }) {
  const [failed, setFailed] = useState(false);
  function download() {
    try {
      const csv = pairCsv(history);
      if (csv) downloadCsv(csv, 'kerb-pair-' + history.side + '-' + history.interval + '.csv');
      setFailed(!csv);
    } catch { setFailed(true); }
  }
  return <>
    <button type="button" className="pair-export" disabled={disabled} onClick={download}
      aria-label={localize("Export CSV for selected pair")}
      title={disabled ? localize("No paired intervals in this range") : localize("Includes all displayed UTC intervals and gaps")}>
      <FileSpreadsheet size={16} aria-hidden/>{localize("Export CSV")}
    </button>
    {failed && <p role="alert">{localize("Couldn’t export this pair safely. Try another selection.")}</p>}
  </>;
}

function HistoryPlot({ plot, watch, lines, toggle, pair, ticker, side }: {
  ticker: string; side: Side;
  pair?: PairView & { expanded: boolean; expand: (open: boolean) => void };
  plot: Plot; watch: boolean; lines: Trace[]; toggle: (key: string) => void;
}) {
  const shade = useId();
  const [selectedTime, select] = useState<number>();
  const { observations, series, x, y, yTicks, xTicks, start, span, flat } = plot;
  const lastIndex = observations.length - 1;
  const index = observations.findIndex(point => point.time === selectedTime);
  const activeIndex = index < 0 ? lastIndex : index;
  const sample = observations[activeIndex];
  const { time, iso, values } = sample;
  const delta = pair && pairDifference(sample, pair.keys);
  const navigation = pair && pairNavigation(observations, pair.keys, time);
  const latestPair = navigation?.latest;
  const keys = pair?.keys;
  const summary = useMemo(() => keys && pairSummary(observations, keys, intervals[plot.interval]), [observations, keys, plot.interval]);
  const primary = series.find(line => line.key !== 'reference') ?? series[0];
  const issuerSamples = new Map<string, number>();
  for (const [key, sample] of values) {
    if (key !== 'reference') issuerSamples.set(key.split(':')[0], sample.price);
  }
  const inspected = [...issuerSamples.values()];
  const gap = inspected.length >= 2 ? (Math.max(...inspected) / Math.min(...inspected) - 1) * 100 : null;
  const average = pair ? plot.interval + ' average' : plot.interval === '1d' ? 'Daily average' : plot.interval === '1h' ? 'Hourly average' : '';
  const timestamp = (average ? average + ' · ' : '') + observationTime.format(time) + ' UTC';
  const sampleTime = plot.interval === '1d' ? day.format(time) + ' daily avg'
    : plot.interval === '1h' ? day.format(time) + ' ' + clock.format(time) + ' UTC avg'
    : span >= intervals['1d'] ? day.format(time) + ' ' + clock.format(time) + ' UTC'
    : localize(index < 0 ? 'Last sample ' : 'Sample ') + clock.format(time) + ' UTC';
  const visible = pair ? pair.keys.map(key => series.find(s => s.key === key)!) : series;
  const valueText = `${timestamp}; ${visible.map(({ key, label }) => `${label}: ${values.has(key) ? `${usd(values.get(key)?.raw)} per share` : 'unavailable'}`).join('; ')}` +
    (pair ? (delta ? ' · Difference ' + delta.usd + ', ' + delta.percent : ' · No paired price') : '');

  function inspect(plotArea: HTMLDivElement, clientX: number) {
    const { left, width } = plotArea.getBoundingClientRect();
    if (!width) return;
    const target = start + ((clientX - left) / width) * span;
    let nearest = observations[0].time;
    for (const point of observations) {
      if (Math.abs(point.time - target) > Math.abs(nearest - target)) break;
      nearest = point.time;
    }
    select(nearest);
  }

  return <>
    {pair ? <HistoryPair view={pair} sample={sample}/> : <div className="trace-controls" role="group" aria-label={localize("Chart issuers")}>
      {lines.map(({ key, label, className }) => {
        const active = series.some(s => s.key === key);
        const locked = active && series.length === 1;
        const value = values.get(key);
        const shortLabel = label.replace(/ [^ ]+ (buy|sell)$/, '');
        const full = value ? usd(value.raw) : 'No sample';
        return <button type="button" className={className} key={key} aria-pressed={active} aria-disabled={locked}
          aria-label={label + (active ? ' · ' + full : ' · hidden')}
          title={locked ? localize("Keep one line visible") : (active ? 'Hide ' + label + ' · ' + full : 'Show ' + label)}
          onClick={() => { if (!locked) toggle(key); }}>
          <span><i aria-hidden/>{watch ? shortLabel : label}<span aria-hidden>{locked ? '' : active ? '×' : '+'}</span></span>
          <strong>{!active ? localize("Show") : watch && value ? watchCurrency.format(value.price) : usd(value?.raw)}</strong>
        </button>;
      })}
    </div>}
    <div className="price-history-chart">
      <div className="price-history-y" aria-hidden="true">{yTicks.map((text, i) => <span key={i}>{text}</span>)}</div>
      <div className={`price-history-plot${flat || lastIndex === 0 ? ' price-history-plot-compact' : ''}`}
        onPointerLeave={watch && !pair ? event => { if (event.pointerType === 'mouse') select(undefined); } : undefined}
        onBlur={watch && !pair ? () => select(undefined) : undefined}
        onPointerMove={event => { if (event.pointerType === 'mouse' || event.buttons === 1) inspect(event.currentTarget, event.clientX); }}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          if (watch && event.pointerType !== 'mouse') {
            // Keep the touched sample readable after release and clear it on blur.
            event.currentTarget.querySelector('input')?.focus({ preventScroll: true });
          }
          inspect(event.currentTarget, event.clientX);
        }}>
        {lastIndex > 0 && <input className="price-history-inspector" type="range" min={0} max={lastIndex} value={activeIndex}
          aria-label={localize("Inspect price history")} aria-valuetext={valueText}
          onChange={event => select(observations[Number(event.currentTarget.value)].time)} />}
        <svg className="price-history-traces" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {watch && primary?.area && <>
            <defs><linearGradient id={shade} x1="0" y1="0" x2="0" y2="1" className={primary.className}>
              <stop stopColor="var(--history-series)" stopOpacity="0.18"/>
              <stop offset="1" stopColor="var(--history-series)" stopOpacity="0"/>
            </linearGradient></defs>
            <path className="trace-shade" d={primary.area} fill={'url(#' + shade + ')'}/>
          </>}
          <path className="price-history-grid" d={yTicks.map((_,i) => 'M0 ' + (i * 100 / (yTicks.length - 1)) + 'H100').join('')} vectorEffect="non-scaling-stroke" />
          {series.map(({ key, className, path }) => path && <path key={key} className={className} d={path} vectorEffect="non-scaling-stroke" />)}
        </svg>
        <span className="price-history-cursor" style={{ left: `${x(time)}%` }} aria-hidden="true" />
        {series.map(({ key, className, dots }) => {
          const sample = values.get(key);
          return <div key={key} className={className} aria-hidden="true">
            {dots.map((dot, i) => <span key={i} className="price-history-dot" style={dot} />)}
            {sample && <span className="price-history-dot price-history-active" style={{ left: `${x(time)}%`, top: `${y(sample.price)}%` }} />}
          </div>;
        })}
      </div>
      <div className="price-history-x" aria-hidden="true">{xTicks.map(tick => <span key={tick.x} style={{ left: `${tick.x}%`, transform: `translateX(-${tick.x}%)` }}>{tick.text}</span>)}</div>
    </div>
    <div className="issuer-sample">
    <time className="price-history-timestamp" aria-live={pair ? 'polite' : undefined} dateTime={iso} title={timestamp} data-inspecting={index >= 0}>
      {pair ? plot.interval + ' ' + localize("avg") + ' · ' + day.format(time) + ' ' + clock.format(time) + ' UTC' : watch ? sampleTime : timestamp}
    </time>
    {pair && (latestPair ? latestPair.time !== time &&
      <button className="pair-latest" type="button" onClick={() => select(latestPair.time)}>{localize("Latest pair")}</button> :
      <span>{localize("No paired intervals in this range")}</span>)}
    {!pair && gap !== null && Number.isFinite(gap) && <span className="issuer-history-gap">
      {average ? localize("Gap between averages") : localize("Issuer gap")} · {gap.toFixed(3)}{localize("% across")} {inspected.length} {localize("issuers")}
    </span>}
    </div>
    {pair && navigation && <div className="pair-navigation" role="group" aria-label={localize("Paired intervals")}>
      <span role="status">{localize("Paired intervals")} <strong>{navigation.count} / {observations.length}</strong></span>
      <PairExport key={JSON.stringify(pair.keys)} disabled={!navigation.count}
        history={{ ticker, side, interval: plot.interval, keys: pair.keys, observations }}/>
      <div>
        <button type="button" disabled={!navigation.previous} onClick={() => select(navigation.previous?.time)}>
          <ChevronLeft size={16} aria-hidden/>{localize("Previous pair")}
        </button>
        <button type="button" disabled={!navigation.next} onClick={() => select(navigation.next?.time)}>
          {localize("Next pair")}<ChevronRight size={16} aria-hidden/>
        </button>
      </div>
    </div>}
    {pair && summary && <div className="pair-highlights">
      <button type="button" className="pair-widest" disabled={!summary.widest}
        aria-describedby={shade + '-widest'} aria-current={summary.widest?.time === time ? 'time' : undefined}
        onClick={() => select(summary.widest?.time)}>
        <MoveHorizontal size={16} aria-hidden/>{localize("Widest pair")}
      </button>
      <span id={shade + '-widest'}>{localize("Largest absolute USD difference per share. Latest interval on ties.")}</span>
      <button type="button" className="pair-expand" aria-expanded={pair.expanded}
        aria-controls={pair.expanded ? shade + '-groups' : undefined} onClick={() => pair.expand(!pair.expanded)}>
        {localize("Pair breakdown")}<ChevronDown size={16} aria-hidden/>
      </button>
      {pair.expanded && <PairBreakdown id={shade + '-groups'} view={pair} groups={summary.groups} runs={summary.runs} jump={select}/>}
    </div>}
  </>;
}

function PriceTable({ history, rows }: { history: PremiumHistory; rows: HistoryRow[] }) {
  const daily = history.interval === '1d';
  const utcDayIndex = (iso: string) => Math.floor(Date.parse(iso) / intervals['1d']);
  const spansDays = utcDayIndex(history.from) !== utcDayIndex(history.to);
  const symbols = new Set<string>();
  const tableRows = rows.map(({ point, time }) => {
    const prices = new Map<string, HistoryRow['point']['listings'][number]>();
    for (const listing of point.listings) {
      symbols.add(listing.symbol);
      prices.set(listing.symbol, listing);
    }
    return { point, time, prices };
  });
  const columns = [...symbols].flatMap(symbol => [
    { symbol, label: `${symbol} buy`, field: 'buyPerShare' },
    { symbol, label: `${symbol} sell`, field: 'sellPerShare' },
  ] as const);

  return <details className="market-disclosure">
    <summary>{localize("Price table")}</summary>
    <div className="market-table-scroll price-history-table" role="region" aria-label={localize("Historical prices")} tabIndex={0}>
      <table aria-label={localize("Historical prices in USD per share")}>
        <thead><tr>
          <th scope="col" aria-sort="descending">{daily ? localize("Date (UTC)") : localize("Time (UTC)")}</th>
          <th scope="col">{localize("Reference")}</th>
          {columns.map(({ label }) => <th key={label} scope="col">{label}</th>)}
        </tr></thead>
        <tbody>{tableRows.map(({ point, time, prices }) => <tr key={point.t}>
          <th scope="row">{Number.isFinite(time)
            ? <time dateTime={point.t}>{daily ? day.format(time) : spansDays ? `${day.format(time)} ${clock.format(time)}` : clock.format(time)}</time>
            : localize("Unavailable")}</th>
          <td>{usd(point.reference)}</td>
          {columns.map(({ symbol, label, field }) => <td key={label}>{usd(prices.get(symbol)?.[field])}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}

const StableTable = memo(PriceTable);

// Keep the selection while a new range loads, but never reuse its old observations.
function useComparison() {
  const [side, chooseSide] = useState<Side>('buy');
  const [pair, choosePair] = useState<Pair | null>(null);
  const [expanded, expand] = useState(false);
  return { side, chooseSide, pair, choosePair, expanded, expand };
}

function IssuerChart({ history, rows, watch, recorded, comparison }: {
  history: PremiumHistory; rows: HistoryRow[]; watch: boolean; recorded: boolean;
  comparison: ReturnType<typeof useComparison>;
}) {
  const { side, chooseSide, pair, choosePair, expanded, expand } = comparison;
  const [hidden, hide] = useState<string[]>([]);
  const complete = useMemo(() => makePlot(history, rows, watch, recorded, side),
    [history, rows, watch, recorded, side]);
  const plot = useMemo(() => {
    if (!hidden.length || !complete) return complete;
    const colors = new Map(complete.series.map(s => [s.key, s.className]));
    return makePlot(history, rows, watch, recorded, side, hidden, colors) ?? complete;
  }, [history, rows, watch, recorded, side, complete, hidden]);
  const choices = plot?.series.filter(line => line.key !== 'reference') ?? [];
  const firstPair = initialPair(choices);
  const paired = useMemo(() => {
    if (!pair || !plot || !complete || !pair.every(key => plot.series.some(line => line.key === key))) return null;
    const others = complete.series.filter(line => !pair.includes(line.key)).map(line => line.key);
    const colors = new Map(complete.series.map(s => [s.key, s.className]));
    return makePlot(history, rows, watch, recorded, side, others, colors, true);
  }, [complete, plot, pair, history, rows, watch, recorded, side]);
  const solana = useMemo(() => rows.filter(r => r.point.listings.some(l =>
    l.issuer === 'xstocks' && Number(l.buyPerShare) > 0)).length, [rows]);
  function toggle(key: string) {
    if (!complete || !plot) return;
    hide(complete.series.filter(line => line.key === key ?
      plot.series.some(s => s.key === key) : !plot.series.some(s => s.key === line.key)).map(line => line.key));
  }
  return <>
    <div className="issuer-history-tools">
      <div role="group" aria-label={localize("Historical quote side")}>
        {(['buy','sell'] as const).map(s => <button key={s} type="button" aria-pressed={side === s}
          onClick={() => { if (s !== side) { chooseSide(s); hide([]); } }}>{s === 'buy' ? localize("Buy") : localize("Sell")}</button>)}
      </div>
      {firstPair && <button className="pair-toggle" type="button" aria-pressed={!!paired}
        onClick={() => { expand(false); choosePair(paired ? null : firstPair); }}>{paired ? localize("Close comparison") : localize("Compare two")}</button>}
      {!paired && complete && plot && (complete.series.length > plot.series.length ?
        <button type="button" className="show-traces" onClick={() => hide([])}>{localize("Show all lines")}</button>
        : <span>{complete.series.length > 1 ? localize("Select a line to hide it") : localize("One line available")}</span>)}
    </div>
    {plot && complete ? <HistoryPlot key={side} side={side} ticker={history.ticker} plot={paired ?? plot} watch={watch} lines={complete.series} toggle={toggle}
      pair={paired && pair ? { choices, keys: pair, select: choosePair, expanded, expand } : undefined}/> :
      <p role="status">{watch ? localize("No price samples in this range.") : 'No reference or ' + side + ' prices for this period.'}</p>}
    <details className="issuer-history-source">
      <summary>{localize("Price sources and gaps")}</summary>
      {side === 'buy' ? <p>{solana ?
        'xStocks on Solana · ' + solana + (solana === 1 ? ' interval' : ' intervals') + ' · USDC at $1. Other issuers on Robinhood Chain.' :
        localize("Robinhood Chain · no xStocks samples in this range.")} {localize("Gaps indicate missing observations.")}</p> :
        <p>{localize("Robinhood Chain sell prices only. xStocks history covers buys.")}</p>}
    </details>
  </>;
}

export function PriceHistory({ history, chart }: { history: PremiumHistory | null | undefined; chart?: PriceWindow }) {
  const comparison = useComparison();
  const recorded = !!chart;
  const data = useMemo(() => {
    if (!history?.points.length) return null;
    const rows = history.points.map(point => {
      const time = Date.parse(point.t);
      return { point, time: Number.isNaN(time) ? -Infinity : time };
    }).sort((a, b) => b.time - a.time);
    return { rows };
  }, [history]);
  return <section className="market-section price-history">
    <header className="price-history-heading">
      <h4>{localize("Price history")}</h4>
      {chart && <HistoryRanges range={chart.range} select={chart.select}/>}
      {chart ? <span aria-live="polite">{chart.since && chart.since + ' · '}{localize("USD/share")}</span>
        : history && data && <span>{history.interval} {localize("interval · USD/share")}</span>}
    </header>
    {history === undefined ? <p role="status">{localize("Loading price history…")}</p> : !history ?
      <p role="status">{localize("History unavailable.")} {chart && <button className="underline" onClick={chart.retry}>{localize("Retry")}</button>}</p>
      : !data ? <p>{localize("No history observations for this period ·")} {history.interval} {localize("interval · through")} {relativeAge(history.to)}.</p> : <>
      <IssuerChart key={history.ticker} history={history} rows={data.rows} watch={false} recorded={recorded} comparison={comparison}/>
      <StableTable history={history} rows={data.rows} />
    </>}
  </section>;
}

export function WatchPlot({ history }: { history: PremiumHistory | null | undefined }) {
  const comparison = useComparison();
  const rows = useMemo(() => history?.points.map(point => ({ point, time: Date.parse(point.t) }))
    .sort((a,b) => b.time - a.time), [history]);
  if (!history || !rows) return null;
  if (!rows.length) return <p role="status" className="watch-no-chart">{localize("No price samples in this range.")}</p>;
  return <div className="price-history watch-chart">
    <IssuerChart key={history.ticker} history={history} rows={rows} watch recorded comparison={comparison}/>
  </div>;
}
