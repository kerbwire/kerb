import { localize } from '../locale';
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { IssuerLogo } from '../components/AssetLogo';
import type { Asset } from '../../../src/client';
import { markSchema, markTickers, type Estimate, type MarkResult, type MarkTicker } from '../../../src/markets/mark-model';
import { formatShareUsd } from './afterHoursModel';
import './kerb-mark.css';

const unavailable = {
  regular: 'Regular market hours. Off-hours estimates resume after the close.',
  halted: 'Trading in the underlying share is halted.',
  insufficient: 'Waiting for two issuers with fresh buy and sell prices.',
  divergent: 'The available prices disagree too much for an estimate.',
};

function MarkRange({ mark, age }: { mark: Estimate; age: number }) {
  const low = Number(mark.low), high = Number(mark.high);
  const fraction = high > low ? (Number(mark.value) - low) / (high - low) : 0.5;
  const angle = fraction * Math.PI;
  return <div className="mark-spot">
    <span>{mark.ticker} {localize("· estimated USD per share")}</span>
    <div className="mark-dial">
      <svg viewBox="0 0 264 140" aria-hidden="true">
        <path className="mark-track" d="M12 131 A120 120 0 0 1 252 131"/>
        <path className="mark-progress" d="M12 131 A120 120 0 0 1 252 131"
          pathLength={100} strokeDasharray={fraction * 100 + ' 100'}/>
        <circle cx={132 - 120 * Math.cos(angle)} cy={131 - 120 * Math.sin(angle)} r={7}/>
      </svg>
      <strong>{formatShareUsd(mark.value)}</strong>
      <span>{localize("Bid to ask")}</span>
    </div>
    <div className="mark-bounds"><span>{formatShareUsd(mark.low)}</span><span>{formatShareUsd(mark.high)}</span></div>
    <small>{mark.sources.length} {localize("issuers · oldest input")} {Math.max(0,age)}{localize("s ago")}</small>
  </div>;
}

const dayLabel = new Intl.DateTimeFormat('en-US', { month:'short', day:'numeric', timeZone:'UTC' });
const time = (iso: string) => dayLabel.format(Date.parse(iso)) + ' · ' + iso.slice(11,16);
type Readings = MarkResult['recent'];
function MarkHistory({ records }: { records: Readings }) {
  const [focus, pick] = useState<string>();
  const rows = [...records].sort((a,b) => Date.parse(a.time) - Date.parse(b.time));
  if (rows.length < 2) return <div className="mark-empty">
    <strong>{localize("Recorded estimates")}</strong>
    <span>{rows.length === 1 ? localize("One reading saved. The chart starts at two.") : localize("No recorded estimates yet.")}</span>
  </div>;
  const start = Date.parse(rows[0].time);
  const end = Date.parse(rows[rows.length - 1].time);
  const highest = Math.max(...rows.map(r => Number(r.value)));
  const lowest = Math.min(...rows.map(r => Number(r.value)));
  const points = rows.map(r => ({
    left: (Date.parse(r.time) - start) / Math.max(1, end - start) * 100,
    top: highest === lowest ? 50 : 9 + 82 * (highest - Number(r.value)) / (highest - lowest),
  }));
  // The recorder rotates through five stocks at five-minute intervals.
  // Break the trace across missed readings and between separate sessions.
  const trace = points.map((p,i) => {
    const elapsed = i ? Date.parse(rows[i].time) - Date.parse(rows[i-1].time) : 0;
    return (elapsed > 0 && elapsed <= 30 * 60_000 ? 'L' : 'M') + p.left.toFixed(3) + ' ' + p.top.toFixed(3);
  }).join('');
  const index = rows.findIndex(row => row.time === focus);
  const active = index < 0 ? rows.length - 1 : index;
  const current = rows[active];
  const sameDay = rows[0].time.slice(0,10) === rows[rows.length - 1].time.slice(0,10);
  const tick = (iso: string) => sameDay ? iso.slice(11,16) : time(iso);
  function inspect(el: HTMLDivElement, clientX: number) {
    const { left, width } = el.getBoundingClientRect();
    const value = (clientX - left) * 100 / width;
    let best = 0;
    for (let i = 1; i < points.length; i++)
      if (Math.abs(value - points[i].left) < Math.abs(value - points[best].left)) best = i;
    pick(rows[best].time);
  }
  return <section className="mark-chart" aria-label={localize("Recorded estimates")}>
    <div className="mark-chart-heading">
      <strong>{localize("Recorded estimates")}</strong><span>{rows.length} {localize("readings")}</span>
    </div>
    <div className="mark-sample">
      <b>{formatShareUsd(current.value)}</b>
      <time dateTime={current.time}>{time(current.time)} UTC</time>
    </div>
    <div className="mark-plot" onPointerMove={event => {
      if (event.pointerType === 'mouse' || event.buttons === 1) inspect(event.currentTarget, event.clientX);
    }} onPointerDown={event => {
      if (event.isPrimary && event.button === 0) inspect(event.currentTarget, event.clientX);
    }} onPointerLeave={event => { if (event.pointerType === 'mouse') pick(undefined); }}>
      <input type="range" aria-label={localize("Inspect recorded estimates")} min={0} max={rows.length-1} value={active}
        aria-valuetext={time(current.time) + ' UTC · ' + formatShareUsd(current.value) + ' · ' + current.sources + ' issuers'}
        onBlur={() => pick(undefined)} onChange={e => pick(rows[Number(e.target.value)].time)}/>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 9H100M0 50H100M0 91H100" vectorEffect="non-scaling-stroke"/>
        <path className="mark-trace" d={trace} vectorEffect="non-scaling-stroke"/>
      </svg>
      <span className="mark-ceiling" style={highest === lowest ? { top: '50%' } : undefined}>{formatShareUsd(String(highest))}</span>
      {highest !== lowest && <span className="mark-floor">{formatShareUsd(String(lowest))}</span>}
      {points.map((p,i) => <i key={rows[i].time} data-active={active === i} aria-hidden
        style={{ left: p.left + '%', top: p.top + '%' }}/>)}
    </div>
    <div className="mark-times"><span>{tick(rows[0].time)}</span><span>{tick(rows[rows.length-1].time)}</span></div>
  </section>;
}

export function MarkReading({ data, now }: { data: MarkResult; now: number }) {
  const { estimate: mark } = data;
  const recent = data.recent.filter(r => Date.parse(r.time) <= now);
  const age = Math.floor((now - Date.parse(mark.asOf)) / 1000);
  const expired = age < -2 || age >= 60 || Date.parse(mark.expiresAt) <= now;
  const valid = mark.status === 'available' && !expired && mark.value && mark.low && mark.high &&
    Number(mark.low) <= Number(mark.value) && Number(mark.value) <= Number(mark.high) &&
    mark.sources.every(s => Date.parse(s.expiresAt) > now && Date.parse(s.asOf) <= now + 2000 &&
      now - Date.parse(s.asOf) < 60_000 && Number(s.bid) <= Number(s.ask)) &&
    mark.sources.length > 1 && new Set(mark.sources.map(s => s.issuer)).size === mark.sources.length;
  return <>
    {valid ? <div className="kerb-mark-reading">
      <MarkRange mark={mark} age={age}/>
      <MarkHistory records={recent}/>
      <table>
        <caption className="sr-only">{localize("Accepted markets and tested trade sizes")}</caption>
        <thead><tr><th>{localize("Source")}</th><th>{localize("Bid")}</th><th>{localize("Ask")}</th><th>{localize("Tested")}</th></tr></thead>
        <tbody>{mark.sources.map(s => <tr key={s.issuer}>
          <th scope="row"><div><IssuerLogo issuer={s.issuer}/><span>{s.issuer}<small>{s.network}</small></span></div></th>
          <td>{formatShareUsd(s.bid)}</td><td>{formatShareUsd(s.ask)}</td><td>{s.depth === 10000 ? '$10k' : '$1k'}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p role="status">{mark.status === 'available' ?
      (expired ? 'Estimate expired. Refresh to check again.' : 'Estimate unavailable. Refresh to check again.') : unavailable[mark.status]}</p>}
    <p>{localize("For comparison only. Reopening accuracy is unverified.")}</p>
    <details className="kerb-mark-method"><summary>{localize("How it works")}</summary>
      <p>{localize("Kerb compares bids and asks for about $1,000 of the same stock across verified tokens. It drops stale prices, wide spreads and outliers. Each issuer contributes once. A market that also passes the $10,000 test gets double weight in the median. The estimate assumes $1 per stablecoin and excludes gas.")}</p>
    </details>
    {recent.length > 0 && <details className="kerb-mark-method"><summary>{localize("Recent observations ·")} {recent.length}</summary>
      <div className="kerb-mark-history" tabIndex={0} role="region" aria-label={localize("Stored estimates")}>
        {recent.map(r => <div key={r.time}><time dateTime={r.time}>{time(r.time)} UTC</time>
          <span>{r.sources} {localize("issuers")}</span><strong>{formatShareUsd(r.value)}</strong></div>)}
      </div>
    </details>}
  </>;
}

export function KerbMark({ assets }: { assets: Asset[] }) {
  const options = markTickers.filter(t => assets.some(a => a.ticker === t && a.listings.length));
  const [open, setOpen] = useState(false);
  const [picked, pick] = useState<MarkTicker>('NVDA');
  const [attempt, reload] = useState(0);
  const [now, tick] = useState(Date.now);
  const [response, setResponse] = useState<{ key: string; data: MarkResult | null }>();
  const ticker = options.includes(picked) ? picked : options[0];
  const key = ticker + '/' + attempt;
  const result = key === response?.key ? response.data : undefined;
  useEffect(() => {
    if (!open || !ticker) return;
    let active = true;
    const controller = new AbortController();
    const timer = setInterval(() => { if (!document.hidden) tick(Date.now()); }, 1000);
    const timeout = setTimeout(() => controller.abort(), 25_000);
    const sync = () => { if (!document.hidden) tick(Date.now()); };
    document.addEventListener('visibilitychange', sync);
    fetch('/v1/marks/' + ticker, { signal: controller.signal, redirect: 'error', cache: 'no-store' })
      .then(async r => {
        if (!r.ok) throw Error('Unavailable');
        const data = markSchema.parse(await r.json());
        if (data.estimate.ticker !== ticker) throw Error('Wrong ticker');
        if (active) { tick(Date.now()); setResponse({ key, data }); }
      }).catch(() => { if (active) setResponse({ key, data: null }); })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false; controller.abort(); clearTimeout(timeout); clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [open, key, ticker]);
  if (!ticker) return null;
  return <details className="kerb-mark" onToggle={e => {
    setOpen(e.currentTarget.open);
    if (!e.currentTarget.open) setResponse(undefined);
  }}>
    <summary>Kerb Mark <span>{localize("Off-hours estimates · experimental")}</span></summary>
    {open && <>
      <div className="kerb-mark-choices">
        {options.map(t => <button type="button" key={t} aria-pressed={ticker === t} onClick={() => pick(t)}>{t}</button>)}
        <button type="button" aria-label={localize("Refresh mark")} title={localize("Refresh mark")} disabled={result === undefined}
          onClick={() => reload(n => n + 1)}><RefreshCw size={15} aria-hidden/><span>{localize("Refresh mark")}</span></button>
      </div>
      {result ? <MarkReading data={result} now={now}/> :
        <p role="status">{result === undefined ? localize("Checking verified markets…") : localize("Estimate unavailable. Refresh in a moment.")}</p>}
    </>}
  </details>;
}
