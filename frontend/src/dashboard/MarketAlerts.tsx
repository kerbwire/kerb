import { useCallback, useContext, useEffect, useRef, useState, type FormEvent } from 'react';
import { Bell, BellRing, Plus, Trash2 } from 'lucide-react';
import { AssetLogo } from '../components/AssetLogo';
import type { Asset, Board } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import { Dialog } from '../components/ui/dialog';
import { ReferenceContext } from './references';
import { alertKey, alertValue, checkTargets, limit, parseAlerts, targetValue, toggleAlert,
  type AlertState, type Condition, type PriceAlert } from './alertRules';
import './market-alerts.css';

export function useAlertStore() {
  const [state, setState] = useState(() => {
    try { return parseAlerts(localStorage.getItem(alertKey)); } catch { return parseAlerts(null); }
  });
  const latest = useRef(state);
  const [temporary, setTemporary] = useState(false);
  const change = useCallback((update: (prior: AlertState) => AlertState) => {
    let previous = latest.current;
    try { if (!temporary) previous = parseAlerts(localStorage.getItem(alertKey)); } catch { /* use the tab copy */ }
    const next = update(previous);
    if (next === previous) return;
    latest.current = next;
    try { localStorage.setItem(alertKey, JSON.stringify(next)); setTemporary(false); }
    catch { setTemporary(true); }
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

const amount = (value: string, gap: boolean) => {
  const n = new Decimal(value);
  const rounded = n.toDecimalPlaces(gap ? 4 : 6, Decimal.ROUND_HALF_UP);
  const display = rounded.isZero() && n.gt(0) ? n.toSignificantDigits(3) : rounded;
  return gap ? display.toFixed() + '%' : '$' + display.toFixed();
};
const describe = (r: PriceAlert) => r.ticker + (r.condition === 'gap' ? ' gap ≥ ' :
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

export function MarketAlerts({ store, assets, board, watch, manage }: {
  store: Store; assets: Asset[]; board: Board | null; watch: string[]; manage: boolean;
}) {
  const { state, change, temporary } = store;
  const { prices, notice, toggleDesktop } = useTriggers(store, assets, board);
  const [open, setOpen] = useState(false);
  const [creating, create] = useState(false);
  const saved = useRef<HTMLButtonElement>(null);
  const stockPicker = useRef<HTMLSelectElement>(null);
  const listing = !creating && state.rules.length > 0;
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
  const choices = assets.filter(a => a.isin && (a.listings.length || 'referenceOnly' in a))
    .sort((a,b) => Number(watch.includes(b.ticker)) - Number(watch.includes(a.ticker)) || a.ticker.localeCompare(b.ticker));
  const asset = choices.find(a => a.ticker === picked) ?? choices[0];
  const canGap = new Set(asset?.listings.filter(l => l.verified).map(l => l.issuer)).size > 1;
  const condition = !canGap && kind === 'gap' ? 'above' : kind;
  const current = asset && alertValue(asset, condition, board, prices, now);
  const update = (transform: (r: PriceAlert) => PriceAlert | null) =>
    change(prev => ({ ...prev, rules: prev.rules.flatMap(r => transform(r) ?? []) }));
  const dismiss = () => update(r => r.hit ? { ...r, hit: { ...r.hit, read: true } } : r);
  function add(event: FormEvent) {
    event.preventDefault();
    const target = targetValue(input);
    if (!asset || !target) return fail('Enter a positive target with up to 8 decimal places.');
    change(prev => {
      if (prev.rules.length >= limit) { fail('Remove an alert before adding another.'); return prev; }
      if (prev.rules.some(r => r.isin === asset.isin && r.condition === condition && r.target === target)) {
        fail('That target already exists. Choose another value.'); return prev;
      }
      const rule: PriceAlert = { id: crypto.randomUUID(), ticker: asset.ticker, isin: asset.isin,
        target, condition, paused: false };
      fail(''); setInput(''); create(false);
      return { ...prev, rules: [rule, ...prev.rules] };
    });
  }
  return <div className="alert-toolbar">
    <button ref={trigger} title="Price and gap alerts" type="button" aria-expanded={open} aria-haspopup="dialog" onClick={() => { create(false); fail(''); setInput(''); setOpen(true); }}>
      {unread.length ? <BellRing size={19} aria-hidden/> : <Bell size={19} aria-hidden/>}
      <span className={manage ? 'sr-only' : ''}>Price and gap alerts</span>
      {state.rules.length > 0 && <span className="alert-count">{state.rules.length}</span>}
    </button>
    {!!unread.length && <div role="status"><strong>{outstanding}</strong>
      <button type="button" onClick={dismiss}>Dismiss</button></div>}
    <Dialog title="Price and gap alerts" open={open} onOpenChange={setOpen} returnFocus={trigger}
      description="Checks run while the dashboard is visible, except on Receipts. Each alert fires once.">
      <div className="alert-editor">
        {temporary && <p role="status">Storage unavailable. Changes last only in this tab.</p>}
        {listing ? <>
          <div className="alert-heading">
            <span>{temporary ? 'This tab' : 'This device'} · {state.rules.length}</span>
            {typeof Notification !== 'undefined' && <button type="button" onClick={toggleDesktop}
              aria-pressed={state.desktop} aria-label="System notifications">
              {state.desktop ? <BellRing size={15} aria-hidden/> : <Bell size={15} aria-hidden/>}
              Notifications {state.desktop ? Notification.permission === 'granted' ? 'on' : 'blocked' : 'off'}
            </button>}
          </div>
          <ul aria-label="Saved alerts">{state.rules.map(rule => {
            const stock = choices.find(a => a.ticker === rule.ticker && a.isin === rule.isin);
            const reading = stock && alertValue(stock, rule.condition, board, prices, now);
            const action = rule.hit ? 'Rearm' : rule.paused ? 'Resume' : 'Pause';
            return <li key={rule.id} data-reached={!!rule.hit}>
              <AssetLogo ticker={rule.ticker}/>
              <div>
                <strong>{describe(rule)}</strong>
                <small>{rule.hit ? 'Reached ' + amount(rule.hit.value, rule.condition === 'gap') + ' · ' +
                  new Date(rule.hit.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) :
                  rule.paused ? 'Paused' : !stock ? 'Listing unavailable' :
                    !reading || (rule.after && Date.parse(reading.at) <= Date.parse(rule.after)) ? 'Waiting for prices' :
                      (rule.condition === 'gap' ? 'Buy gap ' : 'Price ') + amount(reading.value.toFixed(), rule.condition === 'gap')}</small>
              </div>
              <button className={rule.hit ? 'alert-rearm' : 'alert-toggle'} type="button"
                aria-label={action + ' ' + describe(rule)} title={action}
                aria-pressed={rule.hit ? undefined : !rule.paused}
                onClick={() => update(r => r.id !== rule.id ? r : toggleAlert(r))}>
                {rule.hit ? 'Rearm' : <span aria-hidden="true"/>}
              </button>
              <button className="alert-remove" type="button" aria-label={'Remove ' + describe(rule)}
                onClick={() => { update(r => r.id === rule.id ? null : r); saved.current?.focus({ preventScroll: true }); }}>
                <Trash2 size={16} aria-hidden/>
              </button>
            </li>;
          })}</ul>
          <button className="alert-primary" type="button" ref={saved}
            onClick={() => { setInput(''); fail(''); create(true); }}>
            <Plus size={17} aria-hidden/> New alert
          </button>
        </> : asset ? <form onSubmit={add}>
          <label>Stock or ETF<span className="alert-stock">
            <AssetLogo ticker={asset.ticker}/>
            <select ref={stockPicker} value={asset.ticker} onChange={e => {
              select(e.target.value); setKind('above'); setInput(''); fail('');
            }}>
              {choices.map(a => <option key={a.ticker} value={a.ticker}>{a.ticker} · {a.name}</option>)}
            </select></span>
          </label>
          <div className="alert-conditions" role="group" aria-label="Trigger">
            {(['above', 'below', 'gap'] as const).map(c =>
              (c !== 'gap' || canGap) && <button key={c} type="button" aria-pressed={condition === c}
                onClick={() => { if (c !== condition) { setKind(c); setInput(''); fail(''); } }}>
                {c === 'gap' ? 'Issuer gap' : c === 'above' ? 'Price rises' : 'Price falls'}
              </button>)}
          </div>
          <label>{condition === 'gap' ? 'Buy gap at least (%)' : condition === 'above' ? 'Price at or above ($)' : 'Price at or below ($)'}
            <input required inputMode="decimal" maxLength={19} placeholder="0.00" value={input} autoComplete="off"
              onChange={e => { setInput(e.target.value); fail(''); }}/>
          </label>
          <p>{condition === 'gap' ? 'Buy gap on Robinhood Chain' : 'Share reference'} · {current ?
            amount(current.value.toFixed(), condition === 'gap') : 'Waiting for fresh prices'}</p>
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="alert-primary">Add alert</button>
          {state.rules.length > 0 && <button type="button" className="alert-cancel" onClick={() => create(false)}>Cancel</button>}
        </form> : <p>Waiting for the stock directory.</p>}
        {notice && <p role="status">{notice}</p>}
      </div>
    </Dialog>
  </div>;
}
