import { localize } from '../locale';
import { useCallback, useContext, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Bell, BellRing, ChevronDown, CornerDownRight, FileSpreadsheet, Pencil, Plus, Search, Star, Trash2 } from 'lucide-react';
import { AssetLogo } from '../components/AssetLogo';
import type { Asset, Board } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import { Dialog } from '../components/ui/dialog';
import { ReferenceContext } from './references';
import { alertKey, alertValue, checkTargets, parseAlerts, saveAlert, toggleAlert,
  type AlertState, type Condition, type PriceAlert } from './alertRules';
import { downloadAlerts } from './alertCsv';
import { alertProgress, closestTargets, type AlertRow } from './alertDistance';
import { alertFilters, filterAlerts, type AlertCondition, type AlertFilter } from './alertFilters';
import './market-alerts.css';

export function useAlertStore() {
  const [state, setState] = useState(() => {
    try { return parseAlerts(localStorage.getItem(alertKey)); } catch { return parseAlerts(null); }
  });
  const latest = useRef(state);
  const [temporary, setTemporary] = useState(false);
  const change = useCallback((update: (prior: AlertState) => AlertState) => {
    let previous = latest.current;
    // A tab-only copy cannot safely replace alerts saved elsewhere.
    let persistent = !temporary;
    try { if (persistent) previous = parseAlerts(localStorage.getItem(alertKey)); }
    catch { persistent = false; }
    const next = update(previous);
    if (next === previous) {
      if (JSON.stringify(previous) !== JSON.stringify(latest.current)) {
        latest.current = previous;
        setState(previous);
      }
      return;
    }
    latest.current = next;
    if (persistent) {
      try { localStorage.setItem(alertKey, JSON.stringify(next)); }
      catch { persistent = false; }
    }
    setTemporary(!persistent);
    setState(next);
  }, [temporary]);
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if ((e.key === alertKey || e.key === null) && !temporary) {
        latest.current = parseAlerts(e.newValue);
        setState(latest.current);
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [temporary]);
  return { state, change, temporary };
}
type Store = ReturnType<typeof useAlertStore>;

const digits = (n: Decimal, gap: boolean) => {
  const rounded = n.toDecimalPlaces(gap ? 4 : 6, Decimal.ROUND_HALF_UP);
  const display = rounded.isZero() && n.gt(0) ? n.toSignificantDigits(3) : rounded;
  return display.toFixed();
};
const amount = (value: string, gap: boolean) => {
  const display = digits(new Decimal(value), gap);
  return gap ? display + '%' : '$' + display;
};
function distanceLabel(condition: Condition, remaining: Decimal) {
  const template = condition === 'gap' ? localize("Increase of {n} pp needed") :
    condition === 'below' ? localize("Fall of ${n} needed") : localize("Rise of ${n} needed");
  return template.replace('{n}', digits(remaining, condition === 'gap'));
}
const describe = (r: PriceAlert, gap = 'gap') => r.ticker + (r.condition === 'gap' ? ' ' + gap + ' ≥ ' :
  r.condition === 'above' ? ' ≥ ' : ' ≤ ') + (r.condition === 'gap' ? r.target + '%' : '$' + r.target);

function useTriggers(store: Store, assets: Asset[], board: Board | null) {
  const { prices } = useContext(ReferenceContext);
  const { state, change } = store;
  const [notice, notify] = useState('');
  useEffect(() => {
    if (!state.rules.some(r => !r.paused && !r.hit)) return;
    const observe = () => {
      if (document.hidden) return;
      change(previous => {
        const { rules, hits } = checkTargets(previous.rules, assets, board, prices, Date.now());
        if (!hits.length) return previous;
        if (previous.desktop && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try {
            new Notification('Kerb · market alert', { tag: 'kerb-' + hits[0].id, body:
              hits.length === 1 ? describe(hits[0]) : hits.length + ' targets reached. Open Watchlist to see them.' });
          } catch { notify('System alerts unavailable. Alerts will still appear here.'); }
        }
        return { ...previous, rules };
      });
    };
    observe();
    document.addEventListener('visibilitychange', observe);
    return () => document.removeEventListener('visibilitychange', observe);
  }, [assets, prices, board, state.rules, change]);
  async function toggleDesktop() {
    if (state.desktop) { change(prev => ({ ...prev, desktop: false })); notify(''); return; }
    try {
      if (typeof Notification !== 'undefined' && await Notification.requestPermission() === 'granted') {
        change(prev => ({ ...prev, desktop: true })); notify(''); return;
      }
    } catch { /* in-app alerts remain available */ }
    notify('System alerts unavailable. Alerts will still appear here.');
  }
  return { prices, notice, toggleDesktop };
}

function AlertExport({ rules }: { rules: PriceAlert[] }) {
  const [failed, setFailed] = useState(false);
  const hint = useId();
  function download() {
    try {
      downloadAlerts(rules);
      setFailed(false);
    } catch { setFailed(true); }
  }
  return <>
    <button type="button" className="alert-export" aria-describedby={hint} disabled={!rules.length} onClick={download}>
      <FileSpreadsheet size={16} aria-hidden/>{localize("Export CSV")}
      <span>{rules.length}<span className="sr-only"> {localize(rules.length === 1 ? "row" : "rows")}</span></span>
    </button>
    <p id={hint}>{localize("Snapshot of visible alerts. The CSV doesn’t monitor prices.")}</p>
    {failed && <p role="alert">{localize("Couldn’t download alerts. Check the visible rules and try again.")}</p>}
  </>;
}

function ClosestTargets({ rows, jump }: { rows: AlertRow[]; jump: (rule: PriceAlert) => void }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const closest = expanded ? closestTargets(rows) : null;
  return <div className="alert-closest">
    <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
      {localize("Closest targets")}<ChevronDown size={16} aria-hidden/>
    </button>
    <div id={id} hidden={!expanded}>
      {closest && (['price', 'gap'] as const).map(unit => {
        const target = closest[unit];
        return <button type="button" key={unit} aria-disabled={!target} tabIndex={target ? 0 : -1}
          onClick={() => { if (target) jump(target.rule); }}>
          <span>{localize(unit === 'price' ? "Reference price" : "Buy gap")}
            {target && <><span className="sr-only"> · {localize("Jump to saved alert")}</span><CornerDownRight size={14} aria-hidden/></>}
          </span>
          {target ? <>
            <strong>{describe(target.rule, localize("gap"))}</strong>
            <span>{distanceLabel(target.rule.condition, target.remaining)}</span>
          </> : <span>{localize("No eligible target")}</span>}
        </button>;
      })}
    </div>
  </div>;
}

export function MarketAlerts({ store, assets, board, watch, manage }: {
  store: Store; assets: Asset[]; board: Board | null; watch: string[]; manage: boolean;
}) {
  const { state, change, temporary } = store;
  const { prices, notice, toggleDesktop } = useTriggers(store, assets, board);
  const [open, setOpen] = useState(false);
  const [creating, create] = useState(false);
  const [editing, edit] = useState<PriceAlert | null>(null);
  const [filter, setFilter] = useState<AlertFilter>('All');
  const [ticker, setTicker] = useState('');
  const [triggerFilter, setTriggerFilter] = useState<AlertCondition>('all');
  const [watchOnly, setWatchOnly] = useState(false);
  function resetFilters() {
    setFilter('All'); setTicker(''); setTriggerFilter('all'); setWatchOnly(false);
  }
  const savedList = useRef<HTMLUListElement>(null);
  const activeFilter = useRef<HTMLButtonElement>(null);
  const allFilter = useRef<HTMLButtonElement>(null);
  const saved = useRef<HTMLButtonElement>(null);
  const stockPicker = useRef<HTMLSelectElement>(null);
  const listing = !creating && !editing && state.rules.length > 0;
  useEffect(() => {
    if (open) (listing ? saved : stockPicker).current?.focus({ preventScroll: true });
  }, [listing, open]);
  const [picked, select] = useState('');
  const [kind, setKind] = useState<Condition>('above');
  const [input, setInput] = useState('');
  const [error, fail] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    const sync = () => { if (!document.hidden) tick(Date.now()); };
    sync();
    const timer = setInterval(sync, 1000);
    document.addEventListener('visibilitychange', sync);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', sync); };
  }, [open]);
  const unread = state.rules.filter(r => r.hit && !r.hit.read);
  const outstanding = unread.length === 1 ? describe(unread[0]) + ' reached' : unread.length + ' targets reached';
  if (!manage && !unread.length && !open) return null;
  const { counts, visible } = filterAlerts(state.rules, filter, ticker, triggerFilter, watchOnly ? watch : undefined);
  const hidden = state.rules.length - visible.length;
  const narrowed = watchOnly || !!ticker.trim() || triggerFilter !== 'all';
  const choices = assets.filter(a => a.isin && (a.listings.length || 'referenceOnly' in a))
    .sort((a,b) => Number(watch.includes(b.ticker)) - Number(watch.includes(a.ticker)) || a.ticker.localeCompare(b.ticker));
  const rows = open && listing ? visible.map(rule => {
    const stock = choices.find(a => a.ticker === rule.ticker && a.isin === rule.isin);
    const reading = stock && alertValue(stock, rule.condition, board, prices, now);
    return { rule, stock, progress: alertProgress(rule, reading) };
  }) : [];
  function jump(rule: PriceAlert) {
    const item = savedList.current?.children.item(visible.indexOf(rule));
    if (item instanceof HTMLElement) {
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  }
  const selected = choices.find(a => a.ticker === picked);
  const asset = editing ? selected : selected ?? choices[0];
  const unavailable = editing && (!asset || (picked === editing.ticker && asset.isin !== editing.isin));
  const canGap = new Set(asset?.listings.filter(l => l.verified).map(l => l.issuer)).size > 1;
  const condition = !editing && !canGap && kind === 'gap' ? 'above' : kind;
  const current = asset && alertValue(asset, condition, board, prices, now);
  const update = (transform: (r: PriceAlert) => PriceAlert | null) =>
    change(prev => ({ ...prev, rules: prev.rules.flatMap(r => transform(r) ?? []) }));
  const dismiss = () => update(r => r.hit ? { ...r, hit: { ...r.hit, read: true } } : r);
  function cancel() {
    edit(null); create(false); fail(''); setInput(''); select(''); setKind('above');
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (!asset || unavailable || (condition === 'gap' && !canGap)) return;
    change(prev => {
      const next = saveAlert(prev, editing, asset, condition, input, Date.now(), current?.at);
      if (typeof next === 'string') { fail(next); return prev; }
      resetFilters();
      cancel();
      return next;
    });
  }
  return <div className="alert-toolbar">
    <button ref={trigger} title={localize("Price and gap alerts")} type="button" aria-expanded={open} aria-haspopup="dialog" onClick={() => { cancel(); resetFilters(); setOpen(true); }}>
      {unread.length ? <BellRing size={19} aria-hidden/> : <Bell size={19} aria-hidden/>}
      <span className={manage ? 'sr-only' : ''}>{localize("Price and gap alerts")}</span>
      {state.rules.length > 0 && <span className="alert-count">{state.rules.length}</span>}
    </button>
    {!!unread.length && <div role="status"><strong>{outstanding}</strong>
      <button type="button" onClick={dismiss}>{localize("Dismiss")}</button></div>}
    <Dialog title={editing ? localize("Edit alert") : localize("Price and gap alerts")} open={open} onOpenChange={setOpen} returnFocus={trigger}
      description={editing ? describe(editing) + (editing.paused ? ' · Stays paused after editing.' :
        ' · Changes take effect on the next fresh reading.') :
        localize("Checks run while the dashboard is visible, except on Receipts. Each alert fires once.")}>
      <div className="alert-editor">
        {temporary && <p role="status">{localize("Storage unavailable. Changes last only in this tab.")}</p>}
        {listing ? <>
          <div className="alert-heading">
            <span>{temporary ? localize("This tab") : localize("This device")} · {state.rules.length}</span>
            <button type="button" className="alert-watch" aria-pressed={watchOnly} onClick={() => setWatchOnly(!watchOnly)}>
              <Star size={15} aria-hidden fill={watchOnly ? 'currentColor' : 'none'}/>{localize("Watchlist only")}
            </button>
            {typeof Notification !== 'undefined' && <button type="button" onClick={toggleDesktop}
              aria-pressed={state.desktop} aria-label={localize("System notifications")}>
              {state.desktop ? <BellRing size={15} aria-hidden/> : <Bell size={15} aria-hidden/>}
              {localize("Notifications")} {state.desktop ? Notification.permission === 'granted' ? localize("on") : localize("blocked") : localize("off")}
            </button>}
          </div>
          <div className="alert-search">
            <label><Search size={16} aria-hidden/>
              <input type="search" aria-label={localize("Search alerts by ticker")} placeholder={localize("Ticker")}
                autoComplete="off" spellCheck={false} value={ticker} onChange={e => setTicker(e.target.value)}/>
            </label>
            <select aria-label={localize("Alert condition")} value={triggerFilter}
              onChange={e => setTriggerFilter(e.target.value as AlertCondition)}>
              <option value="all">{localize("All conditions")}</option>
              <option value="above">{localize("At or above")}</option>
              <option value="below">{localize("At or below")}</option>
              <option value="gap">{localize("Buy gap")}</option>
            </select>
          </div>
          <div className="alert-filters" role="group" aria-label={localize("Alert status")}>
            {alertFilters.map(status => <button type="button" key={status} aria-pressed={filter === status}
              ref={status === 'All' ? allFilter : filter === status ? activeFilter : undefined}
              onClick={() => setFilter(status)}>
              {localize(status)} <strong>{counts[status]}</strong>
            </button>)}
          </div>
          {(hidden > 0 || narrowed || filter !== 'All') && <div className="alert-results">
            <p role="status">{watchOnly && !watch.length ? localize("No starred tickers yet.") :
              !visible.length ? localize(narrowed ? "No matching alerts." : "No alerts with this status.") :
              hidden + ' ' + localize("hidden by filters")}</p>
            <button type="button" onClick={() => { resetFilters(); allFilter.current?.focus(); }}>
              {localize("Show all alerts")}
            </button>
          </div>}
          {visible.some(rule => !rule.paused && !rule.hit) &&
            <p className="alert-units">{localize("Moves to target use USD for prices and percentage points (pp) for buy gaps.")}</p>}
          <ClosestTargets rows={rows} jump={jump}/>
          {visible.length > 0 && <ul ref={savedList} key={JSON.stringify([filter, ticker, triggerFilter, watchOnly])} aria-label={localize("Saved alerts")}>{rows.map(({ rule, stock, progress }) => {
            const label = describe(rule, localize("gap"));
            const action = rule.hit ? 'Rearm' : rule.paused ? 'Resume' : 'Pause';
            return <li key={rule.id} tabIndex={-1} data-reached={!!rule.hit}>
              <AssetLogo ticker={rule.ticker}/>
              <div>
                <strong>{label}</strong>
                <small>{rule.hit ? localize("Reached") + ' ' + amount(rule.hit.value, rule.condition === 'gap') + ' · ' +
                  new Date(rule.hit.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) :
                  rule.paused ? localize("Paused") : !stock ? localize("Listing unavailable") :
                    !progress ? localize("Waiting for prices") :
                      localize(rule.condition === 'gap' ? "Buy gap" : "Price") + ' ' + amount(progress.value.toFixed(), rule.condition === 'gap')}</small>
                {progress?.remaining && <small className="alert-distance">
                  {distanceLabel(rule.condition, progress.remaining)}
                </small>}
              </div>
              <button className="alert-edit" type="button" aria-label={localize("Edit") + ' ' + label} title={localize("Edit alert")}
                onClick={() => {
                  edit(rule); select(rule.ticker); setKind(rule.condition); setInput(rule.target); fail('');
                }}>
                <Pencil size={16} aria-hidden/>
              </button>
              <button className={rule.hit ? 'alert-rearm' : 'alert-toggle'} type="button"
                aria-label={localize(action) + ' ' + label} title={localize(action)}
                aria-pressed={rule.hit ? undefined : !rule.paused}
                onClick={() => {
                  update(r => r.id !== rule.id ? r : toggleAlert(r));
                  activeFilter.current?.focus();
                }}>
                {rule.hit ? localize("Rearm") : <span aria-hidden="true"/>}
              </button>
              <button className="alert-remove" type="button" aria-label={localize("Remove") + ' ' + label}
                onClick={() => { update(r => r.id === rule.id ? null : r); (activeFilter.current ?? saved.current)?.focus(); }}>
                <Trash2 size={16} aria-hidden/>
              </button>
            </li>;
          })}</ul>}
          <div className="alert-actions">
            <button className="alert-primary" type="button" ref={saved}
              onClick={() => { setInput(''); fail(''); create(true); }}>
              <Plus size={17} aria-hidden/> {localize("New alert")}
            </button>
            <AlertExport key={JSON.stringify([filter, ticker, triggerFilter, watchOnly])} rules={visible}/>
          </div>
        </> : unavailable ? <>
          <p role="alert">{localize("This listing is unavailable. Your alert has not changed.")}</p>
          <button type="button" className="alert-cancel" onClick={cancel}>{localize("Cancel")}</button>
        </> : asset ? <form onSubmit={save}>
          <label>{localize("Stock or ETF")}<span className="alert-stock">
            <AssetLogo ticker={asset.ticker}/>
            <select ref={stockPicker} value={asset.ticker} onChange={e => {
              select(e.target.value); setKind('above'); setInput(''); fail('');
            }}>
              {choices.map(a => <option key={a.ticker} value={a.ticker}>{a.ticker} · {a.name}</option>)}
            </select></span>
          </label>
          <div className="alert-conditions" role="group" aria-label={localize("Trigger")}>
            {(['above', 'below', 'gap'] as const).map(c =>
              (c !== 'gap' || canGap || condition === 'gap') && <button key={c} type="button" aria-pressed={condition === c}
                onClick={() => { if (c !== condition) { setKind(c); setInput(''); fail(''); } }}>
                {c === 'gap' ? localize("Issuer gap") : c === 'above' ? localize("Price rises") : localize("Price falls")}
              </button>)}
          </div>
          <label>{condition === 'gap' ? localize("Buy gap at least (%)") : condition === 'above' ? localize("Price at or above ($)") : localize("Price at or below ($)")}
            <input required inputMode="decimal" maxLength={19} placeholder="0.00" value={input} autoComplete="off"
              onChange={e => { setInput(e.target.value); fail(''); }}/>
          </label>
          <p>{condition === 'gap' ? localize("Buy gap on Robinhood Chain") : localize("Share reference")} · {current ?
            amount(current.value.toFixed(), condition === 'gap') : localize("Waiting for fresh prices")}</p>
          {error && <p role="alert">{error}</p>}
          {condition === 'gap' && !canGap && <p role="alert">{localize("Issuer gap unavailable. Choose a price or cancel.")}</p>}
          <button type="submit" disabled={condition === 'gap' && !canGap} className="alert-primary">
            {editing ? localize("Save changes") : localize("Add alert")}
          </button>
          {(editing || state.rules.length > 0) && <button type="button" className="alert-cancel" onClick={cancel}>{localize("Cancel")}</button>}
        </form> : <p>{localize("Waiting for the stock directory.")}</p>}
        {notice && <p role="status">{notice}</p>}
      </div>
    </Dialog>
  </div>;
}
