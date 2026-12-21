import { memo, useMemo, useState } from 'react';
import type { PremiumHistory } from '../../../src/client';
import { decimal } from '../live';
import { issuerName, relativeAge } from './presentation';
import { HistoryRanges, type PriceWindow } from './HistoryRanges';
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
type Observation = { time: number; iso: string; values: Map<string, { price: number; raw: string }> };
type Plot = {
  interval: PremiumHistory['interval'];
  observations: Observation[];
  series: { key: string; label: string; className: string; path: string; dots: { left: string; top: string }[] }[];
  x: (time: number) => number;
  y: (price: number) => number;
  yTicks: string[];
  xTicks: { x: number; text: string }[];
  start: number;
  span: number;
  flat: boolean;
};

function makePlot(history: PremiumHistory, rows: HistoryRow[], watch = false, recorded = watch): Plot | null {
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
      if (!Number.isFinite(price)) return;
      series.samples.push({ time, price, row: i });
      values.set(series.key, { price, raw });
      min = Math.min(min, price);
      max = Math.max(max, price);
    }

    add(reference, point.reference);
    for (const listing of point.listings) {
      if (listing.buyPerShare == null) continue;
      const key = `${listing.issuer}:${listing.symbol}`;
      let series = buySeries.get(key);
      if (!series) {
        series = { key, label: `${issuerName(listing.issuer)} ${listing.symbol} buy`, samples: [] };
        buySeries.set(key, series);
      }
      add(series, listing.buyPerShare);
    }
    if (values.size) observations.push({ time, iso: point.t, values });
  }
  if (!observations.length) return null;

  const first = observations[0].time;
  const last = observations[observations.length - 1].time;
  const interval = intervals[history.interval];
  const from = Date.parse(history.from);
  const to = Date.parse(history.to);
  const start = Number.isFinite(from) ? Math.min(from, first) : first;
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
  const maxStep = recorded && history.interval === '1m' ? 10 * minute : interval;
  function adjacent(a?: Sample, b?: Sample) {
    return !!a && !!b && a.row === b.row + 1 && b.time - a.time >= interval && b.time - a.time <= maxStep;
  }
  const series = [...buySeries.values(), reference].filter(line => line.samples.length).map((line, index) => {
    const className = `price-history-series price-history-${line === reference ? 'reference' : `buy-${index % 3}`}`;
    let path = '';
    const dots = [];
    for (const [i, { time, price }] of line.samples.entries()) {
      const joinsPrevious = adjacent(line.samples[i - 1], line.samples[i]);
      const joinsNext = adjacent(line.samples[i], line.samples[i + 1]);
      const left = x(time);
      const top = y(price);
      if (joinsPrevious || joinsNext) path += `${joinsPrevious ? 'L' : 'M'}${left.toFixed(3)} ${top.toFixed(3)}`;
      else dots.push({ left: `${left}%`, top: `${top}%` });
    }
    return { key: line.key, label: line.label, className, path, dots };
  });
  if (watch && series.at(-1)?.key === reference.key) series.unshift(series.pop()!);
  return { interval: history.interval, observations, series, x, y, yTicks, xTicks, start, span, flat: min === max };
}

const watchCurrency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
function HistoryPlot({ plot, watch = false }: { plot: Plot; watch?: boolean }) {
  const [selectedTime, select] = useState<number>();
  const { observations, series, x, y, yTicks, xTicks, start, span, flat } = plot;
  const lastIndex = observations.length - 1;
  const index = observations.findIndex(point => point.time === selectedTime);
  const activeIndex = index < 0 ? lastIndex : index;
  const { time, iso, values } = observations[activeIndex];
  const average = plot.interval === '1d' ? 'Daily average' : plot.interval === '1h' ? 'Hourly average' : '';
  const timestamp = (average ? average + ' · ' : '') + observationTime.format(time) + ' UTC';
  const sampleTime = plot.interval === '1d' ? day.format(time) + ' daily avg'
    : plot.interval === '1h' ? day.format(time) + ' ' + clock.format(time) + ' UTC avg'
    : span >= intervals['1d'] ? day.format(time) + ' ' + clock.format(time) + ' UTC'
    : (index < 0 ? 'Last sample ' : 'Sample ') + clock.format(time) + ' UTC';
  const valueText = `${timestamp}; ${series.map(({ key, label }) => `${label}: ${values.has(key) ? `${usd(values.get(key)?.raw)} per share` : 'unavailable'}`).join('; ')}`;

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
    <dl className="price-history-legend" aria-label="Prices at the inspected time in USD per share">
      {series.map(({ key, label, className }) => <div key={key} className={className}>
        <dt><svg viewBox="0 0 18 4" aria-hidden="true"><path d="M0 2H18" /></svg>{watch ? label.replace(/ [^ ]+ buy$/, ' buy') : label}</dt>
        <dd title={usd(values.get(key)?.raw)}>{watch && values.has(key) ? watchCurrency.format(values.get(key)!.price) : usd(values.get(key)?.raw)}</dd>
      </div>)}
    </dl>
    <div className="price-history-chart">
      <div className="price-history-y" aria-hidden="true">{yTicks.map((text, i) => <span key={i}>{text}</span>)}</div>
      <div className={`price-history-plot${flat || lastIndex === 0 ? ' price-history-plot-compact' : ''}`}
        onPointerLeave={watch ? event => { if (event.pointerType === 'mouse') select(undefined); } : undefined}
        onBlur={watch ? () => select(undefined) : undefined}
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
          aria-label="Inspect price history" aria-valuetext={valueText}
          onChange={event => select(observations[Number(event.currentTarget.value)].time)} />}
        <svg className="price-history-traces" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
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
    <time className="price-history-timestamp" dateTime={iso} title={timestamp} data-inspecting={index >= 0}>
      {watch ? sampleTime : timestamp}
    </time>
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
    <summary>Price table</summary>
    <div className="market-table-scroll price-history-table" role="region" aria-label="Historical prices" tabIndex={0}>
      <table aria-label="Historical prices in USD per share">
        <thead><tr>
          <th scope="col" aria-sort="descending">{daily ? 'Date (UTC)' : 'Time (UTC)'}</th>
          <th scope="col">Reference</th>
          {columns.map(({ label }) => <th key={label} scope="col">{label}</th>)}
        </tr></thead>
        <tbody>{tableRows.map(({ point, time, prices }) => <tr key={point.t}>
          <th scope="row">{Number.isFinite(time)
            ? <time dateTime={point.t}>{daily ? day.format(time) : spansDays ? `${day.format(time)} ${clock.format(time)}` : clock.format(time)}</time>
            : 'Unavailable'}</th>
          <td>{usd(point.reference)}</td>
          {columns.map(({ symbol, label, field }) => <td key={label}>{usd(prices.get(symbol)?.[field])}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}

const StableTable = memo(PriceTable);

export function PriceHistory({ history, chart }: { history: PremiumHistory | null | undefined; chart?: PriceWindow }) {
  const recorded = !!chart;
  const data = useMemo(() => {
    if (!history?.points.length) return null;
    const rows = history.points.map(point => {
      const time = Date.parse(point.t);
      return { point, time: Number.isNaN(time) ? -Infinity : time };
    }).sort((a, b) => b.time - a.time);
    return { rows, plot: makePlot(history, rows, false, recorded) };
  }, [history, recorded]);
  return <section className="market-section price-history">
    <header className="price-history-heading">
      <h4>Price history</h4>
      {chart && <HistoryRanges range={chart.range} select={chart.select}/>}
      {chart ? <span aria-live="polite">{chart.since && chart.since + ' · '}USD/share</span>
        : history && data && <span>{history.interval} interval · USD/share</span>}
    </header>
    {history === undefined ? <p role="status">Loading price history…</p> : !history ?
      <p role="status">History unavailable. {chart && <button className="underline" onClick={chart.retry}>Retry</button>}</p>
      : !data ? <p>No history observations for this period · {history.interval} interval · through {relativeAge(history.to)}.</p> : <>
      {data.plot ? <HistoryPlot key={`${history.ticker}:${chart?.range ?? history.interval}`} plot={data.plot} /> : <p>No reference or buy prices for this period.</p>}
      <StableTable history={history} rows={data.rows} />
    </>}
  </section>;
}

export function WatchPlot({ history }: { history: PremiumHistory }) {
  const plot = useMemo(() => {
    const rows = history.points.map(point => ({ point, time: Date.parse(point.t) })).sort((a,b) => b.time - a.time);
    return makePlot(history, rows, true);
  }, [history]);
  if (!plot) return <p role="status" className="watch-no-chart">No price samples in this range.</p>;
  return <div className="price-history watch-chart"><HistoryPlot plot={plot} watch /></div>;
}
