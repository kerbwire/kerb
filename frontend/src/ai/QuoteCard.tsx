import { localize } from '../locale';
import { useEffect, useId, useState, type CSSProperties } from 'react';
import { Bell, Check, ChevronDown, RefreshCw } from 'lucide-react';
import { Decimal } from '../../../src/normalize/units';
import type { QuoteIntent } from '../../../src/ai/contract';
import { AssetLogo } from '../components/AssetLogo';
import {
  assetName, dollars, maxAlerts, perShare, shares, targetFor, targetId, type Estimate, type Target,
} from './market';
import type { TargetStore } from './useTargets';

function Meter({ output, target }: { output: Decimal; target: Decimal }) {
  const count = Math.min(20, Math.ceil(target.toNumber()));
  const fill = Math.min(100, output.div(target).mul(100).toNumber());
  return <div className="kai-meter" role="progressbar" aria-label={localize("Share target")} aria-valuenow={Math.floor(fill)}
    aria-valuemin={0} aria-valuemax={100}>
    {Array.from({ length: count }, (_, i) =>
      <i key={i} style={{ '--pct': Math.max(0, Math.min(100, fill * count - 100 * i)) + '%' } as CSSProperties} />)}
  </div>;
}

export function Description({ rule }: { rule: Target }) {
  const q = rule.intent;
  return <>{dollars(q.amount)} {localize("for")} {q.target} {q.ticker} {Number(q.target) === 1 ? localize("share") : localize("shares")}
    <small>{q.issuer} · {q.network}</small></>;
}

export function QuoteCard({ intent, result, refresh, store }: {
  intent: QuoteIntent; result: Estimate; refresh: () => void; store: TargetStore;
}) {
  const { selected: row, target, threshold, short, quotes, wide } = result;
  const { ticker, amount } = intent;
  const [expanded, setExpanded] = useState(false);
  const [saved, setSaved] = useState<Target | null>(null);
  const [message, setMessage] = useState('');
  const [now, tick] = useState(Date.now);
  const control = useId();
  useEffect(() => {
    const update = () => tick(Date.now());
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, []);
  useEffect(() => {
    if (expanded) document.getElementById(control)?.scrollIntoView({ block: 'nearest' });
  }, [expanded, control]);
  const active = quotes.filter(q => q.validUntil > now);
  const existing = saved && store.rules.find(r => targetId(r) === targetId(saved));
  if (existing) return <>
    <div className="kai-copy" role="status">{existing.hit ? localize("Your target was reached.") : <>{localize("I’ll watch for")} <b>{intent.target} {ticker} {target?.eq(1) ? localize("share") : localize("shares")}</b> {localize("within")} <b>{dollars(amount)}</b>.</>}</div>
    <section className="kai-card kai-notification">
      <div className="kai-row"><span><Bell />{existing.hit ? localize("Alert reached") : localize("Alert created")}</span><span>{ticker}</span></div>
      <h2>{threshold && perShare(threshold, true)} <span>{localize("per share")}</span></h2>
      <p>{existing.intent.issuer} · {existing.intent.network}</p>
      <p>{existing.hit ? localize("This one-time alert is complete.") : localize("I’ll check the exact share count once a minute while this dashboard is visible.")}
        {store.temporary && ' Storage unavailable. This alert lasts only in this tab.'}</p>
      <button className="kai-primary" onClick={() => setSaved(null)}>{localize("Return to quote")}</button>
      <button className="kai-text" onClick={() => { store.remove(existing); setSaved(null); }}>{localize("Remove alert")}</button>
    </section>
  </>;
  const budget = dollars(amount);
  const scope = [intent.issuer, intent.network].filter(v => v !== 'any').join(' · ');
  if (!row || row.validUntil <= now) return <>
    <div className="kai-copy">{row ? <>{localize("This")} <b>{ticker}</b> {localize("quote has expired.")}</> : <>
      {localize("I couldn’t verify a fresh")} {ticker} {localize("quote for")} <b>{budget}</b>{scope && ' on ' + scope}.</>}</div>
    <section className="kai-card kai-expired">
      <div className="kai-asset"><AssetLogo ticker={ticker}/><div><b>{assetName(ticker)}</b><span>{ticker} · {budget}</span></div></div>
      <button className="kai-primary" onClick={refresh}><RefreshCw/>{localize("Refresh quotes")}</button>
    </section>
  </>;
  const rule = targetFor(intent, row, now);
  const match = rule && store.rules.find(r => targetId(r) === targetId(rule));
  function createAlert() {
    const fresh = targetFor(intent, row, Date.now());
    if (!fresh) { tick(Date.now()); return; }
    if (match || store.add(fresh)) setSaved(match || fresh);
    else setMessage('You can keep ' + maxAlerts + ' alerts. Review them in History.');
  }
  const button = rule ? <button className="kai-primary" onClick={createAlert}>
    {match ? <><Check/>{localize("View alert")}</> : <><Bell/>{localize("Create alert")}</>}</button> :
    <button className="kai-primary" onClick={refresh}><RefreshCw/>{localize("Refresh quotes")}</button>;
  return <>
    <div className="kai-copy">{target && short && threshold ? short.isZero()
      ? <>{localize("This quote covers")} <b>{intent.target} {ticker} {target.eq(1) ? localize("share") : localize("shares")}</b> {localize("with")} {budget} {localize("before network fees.")}</>
      : <>{localize("At this rate, you’re")} <b>{perShare(row.rate.mul(target).minus(amount))} {localize("short.")}</b> {localize("Your target is about")} <b>{perShare(threshold)} {localize("per share.")}</b></>
      : <>{localize("For")} <b>{budget}</b>{localize(", here’s the")} {ticker} {localize("share equivalent on")} {row.network}.</>}</div>
    <section className="kai-card" aria-label={localize("Share quote")}>
      <div className="kai-asset"><AssetLogo ticker={ticker}/><div><b>{assetName(ticker)}</b><span>{ticker} · {budget}</span></div>
        <div className="kai-price"><b>{perShare(row.rate)}</b><span>{localize("per share")}</span></div></div>
      <div className="kai-result"><strong>{shares(row.output)}</strong><span>{target ? 'of ' + intent.target + (target.eq(1) ? ' share' : ' shares') : localize("share equivalents")}</span></div>
      {target && <Meter output={row.output} target={target}/>}
      <div className="kai-venue"><span>{row.issuer} <i>·</i> {row.network}</span>
        <button className="kai-fold" aria-expanded={expanded} aria-controls={control}
          onClick={() => setExpanded(!expanded)}>{active.length} {active.length === 1 ? localize("quote") : localize("quotes")}<ChevronDown/></button></div>
      <div className="kai-breakdown" id={control} hidden={!expanded}>
        {active.map(q => <div className="kai-rate" key={q.network + '/' + q.issuer}>
          <span>{q.issuer} <small>· {q.network}</small></span><b>{perShare(q.rate)}</b></div>)}
        <p>{localize("Estimates for")} {budget} {localize("assuming $1 per stablecoin. Network fees excluded.")}
          {wide && ' Quotes vary by over 3%.'} {active.some(q => !q.gas) && 'Some network fees are unknown.'}
          {rule && ' Alerts check once per minute on a visible dashboard.'}</p>
        <button className="kai-text" onClick={refresh}><RefreshCw size={14}/>{localize("Refresh quotes")}</button>
      </div>
      {row.reason && <p className="kai-warning">{localize("Network cost unknown. Alerts are unavailable for this quote.")}</p>}
      {button}
      {message && <p className="kai-warning" role="status">{message}</p>}
    </section>
  </>;
}
