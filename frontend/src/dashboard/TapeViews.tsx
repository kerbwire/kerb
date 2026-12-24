import { memo, useEffect, useId, useRef, useState } from 'react';
import { Bookmark, Trash2 } from 'lucide-react';
import { Dialog } from '../components/ui/dialog';
import { localize } from '../locale';
import { viewMatches, type TapeSource } from './tapeSelection';
import { addView, maxViews, parseViews, tapeTabs, validSearch, viewKey, writeViews, type TapeSettings, type TapeView } from './tapeViewStore';
import './tape-views.css';

type Preview = { source: TapeSource; status: 'ready' | 'loading' | 'unavailable' | 'stale' };
type Props = Preview & { current: TapeSettings; apply: (view: TapeView) => void };
const changed = 'Views changed in another tab. Reload before continuing.';

function readViews() {
  try {
    const raw = localStorage.getItem(viewKey);
    const views = parseViews(raw);
    return { raw, views, issue: views ? '' : 'Saved views are invalid. Stored data was left untouched.' };
  } catch {
    return { raw: null, views: null, issue: 'Saved views are unavailable in this browser.' };
  }
}

function summary({ filter, savedOnly, search, minimumGap }: TapeSettings) {
  return [localize(tapeTabs.find(tab => tab.key === filter)!.label), savedOnly && localize("Watchlist only"),
    minimumGap > 0 && '≥ ' + minimumGap + ' ' + localize("bps"),
    validSearch(search) && search && '“' + search + '”'].filter(Boolean).join(' · ');
}

const ViewMatches = memo(function ViewMatches({ view, source, status, id }: Preview & { view: TapeView; id: string }) {
  if (status === 'loading' || status === 'unavailable') {
    return <div className="view-matches" id={id}>{localize(status === 'loading' ? "Loading prices…" : "Tape unavailable")}</div>;
  }
  const { count, tickers, more, missing } = viewMatches(source, view);
  return <div className="view-matches" id={id}>
    {status === 'stale' && <span>{localize("Stale snapshot")}</span>}
    <strong>{count} {localize(count === 1 ? "row" : "rows")}</strong>
    <span>{count ? tickers.join(', ') : localize("No matches")}</span>
    {more > 0 && <span>{localize("+{n} more").replace('{n}', String(more))}</span>}
    {missing > 0 && <span>{localize("{n} without a buy quote").replace('{n}', String(missing))}</span>}
  </div>;
});

function ViewEditor({ current, apply, source, status }: Props) {
  const id = useId();
  const [snapshot, setSnapshot] = useState(readViews);
  const { views, raw, issue } = snapshot;
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const remove = useRef<HTMLLIElement | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onChange = (event: StorageEvent) => {
      if (event.key === viewKey || event.key === null) {
        setConfirm('');
        setSnapshot(prior => ({ ...prior, issue: changed }));
      }
    };
    window.addEventListener('storage', onChange);
    return () => window.removeEventListener('storage', onChange);
  }, []);
  useEffect(() => { if (confirm) cancel.current?.focus(); }, [confirm]);

  function reload() {
    setSnapshot(readViews());
    setError(''); setNotice(''); setConfirm('');
    requestAnimationFrame(() => input.current?.focus());
  }
  function choose(view: TapeView) {
    try {
      if (localStorage.getItem(viewKey) !== raw) {
        setSnapshot({ ...snapshot, issue: changed });
        return;
      }
      apply(view);
    } catch { setSnapshot({ ...snapshot, issue: 'Saved views are unavailable in this browser.' }); }
  }
  async function commit(next: TapeView[], removing: boolean) {
    if (busy || issue) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const saved = await writeViews(localStorage, navigator.locks, raw, next);
      if (saved === null) {
        setSnapshot({ ...snapshot, issue: changed });
        return;
      }
      setSnapshot({ raw: saved, views: next, issue: '' });
      setConfirm('');
      if (!removing) setName('');
      setNotice(removing ? 'View removed.' : 'View saved.');
      requestAnimationFrame(() => input.current?.focus());
    } catch { setError('Couldn’t update views. Check browser storage and try again.'); }
    finally { setBusy(false); }
  }
  return <div className="tape-views">
    {issue ? <>
      <p role="alert">{localize(issue)}</p>
      <button type="button" onClick={reload}>{localize("Reload views")}</button>
    </> : views && <>
      <div className="view-current"><strong>{localize("Current filters")}</strong> {summary(current)}</div>
      <form onSubmit={e => {
        e.preventDefault();
        if (busy || confirm) return;
        const next = addView(views, name, current);
        if (typeof next === 'string') { setError(next); setNotice(''); input.current?.focus(); }
        else void commit(next, false);
      }}>
        <input ref={input} value={name} aria-label={localize("View name")} placeholder={localize("View name")}
          autoComplete="off" disabled={busy} onChange={e => { setName(e.target.value); setError(''); setNotice(''); }}/>
        <button type="submit" disabled={busy || !!confirm}>{localize("Save view")}</button>
      </form>
      {error && <p role="alert">{localize(error)}</p>}
      <div className="view-status" role="status">
        <span>{localize("Saved views")} · {views.length} / {maxViews}</span>
        {notice && <span>{localize(notice)}</span>}
      </div>
      {!views.length ? <p>{localize("No saved views yet.")}</p> : <ul>
        {views.map((view, index) => <li key={view.name}>
          <div className="view-summary"><strong>{view.name}</strong><small>{summary(view)}</small></div>
          {confirm === view.name ? <div className="view-confirm">
            <span>{localize("Remove this view?")}</span>
            <button type="button" ref={cancel} disabled={busy} onClick={() => {
              setConfirm(''); setError(''); requestAnimationFrame(() => remove.current?.querySelector<HTMLButtonElement>('.view-actions button:last-child')?.focus());
            }}>{localize("Cancel")}</button>
            <button type="button" disabled={busy} onClick={() => void commit(views.filter(v => v !== view), true)}>
              {localize("Remove")}
            </button>
          </div> : <div className="view-actions">
            <button type="button" disabled={busy || !!confirm} aria-describedby={id + '-' + index}
              aria-label={localize("Apply") + ' ' + view.name}
              onClick={() => choose(view)}>{localize("Apply")}</button>
            <button type="button" disabled={busy || !!confirm} aria-label={localize("Remove") + ' ' + view.name}
              onClick={e => { remove.current = e.currentTarget.closest('li'); setError(''); setNotice(''); setConfirm(view.name); }}>
              <Trash2 size={16} aria-hidden/>
            </button>
          </div>}
          <ViewMatches id={id + '-' + index} source={source} status={status} view={view}/>
        </li>)}
      </ul>}
    </>}
  </div>;
}

export function TapeViews({ current, apply, source, status }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    <button className="ah-filter-pill view-trigger" type="button" ref={trigger}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Bookmark size={16} aria-hidden/>{localize("Saved views")}
    </button>
    <Dialog title={localize("Saved views")} open={open} onOpenChange={setOpen} returnFocus={trigger}
      description={localize("This browser stores the live tab, Watchlist only switch, search and minimum gap. Prices, stars and alerts stay separate. Apply a view to use it.")}>
      <ViewEditor current={current} source={source} status={status} apply={view => { apply(view); setOpen(false); }}/>
    </Dialog>
  </>;
}
