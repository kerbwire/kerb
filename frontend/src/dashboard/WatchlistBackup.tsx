import { localize } from '../locale';
import { useRef, useState } from 'react';
import { Check, Copy, Files } from 'lucide-react';
import { Dialog } from '../components/ui/dialog';
import { readStars, sameStars } from './watchStorage';
import { addToWatchlist, watchBackup } from './watchBackup';
import './watch-backup.css';

type Props = { assets: { ticker: string }[]; watch: string[]; loading?: boolean; onSave: (next: string[]) => void };

export function WatchlistBackup(props: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="watch-backup" aria-label={localize("Watchlist backup")} title={localize("Watchlist backup")}
      ref={trigger} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Files size={16} aria-hidden/><span>{localize("Backup")}</span>
    </button>
    <Dialog open={open} onOpenChange={setOpen} title={localize("Watchlist backup")} returnFocus={trigger}
      description={localize("Tickers only. Your stars and alerts stay in place.")}>
      {open && <BackupEditor {...props} cancel={() => setOpen(false)}/>}
    </Dialog>
  </>;
}

function BackupEditor({ assets, watch, loading, onSave, cancel }: Props & { cancel: () => void }) {
  const [text, setText] = useState('');
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle');
  const [result, setResult] = useState('');
  const [snapshot, setSnapshot] = useState(watch);
  const [stale, setStale] = useState(false);
  const [excluded, setExcluded] = useState(new Set<string>());
  const changed = stale || !sameStars(snapshot, watch);
  const { saved, rows, additions, tooLong } = watchBackup(assets, snapshot, text);
  const list = saved.join('\n');
  const selected = additions.filter(t => !excluded.has(t));
  const count = selected.length;
  const label = (n: number) => localize(n === 1 ? '1 ticker' : '{n} tickers').replace('{n}', String(n));

  function edit(value: string) {
    const preview = watchBackup(assets, snapshot, value);
    if (!preview.tooLong) setExcluded(new Set(preview.additions.filter(t => excluded.has(t))));
    setText(value);
    setResult('');
  }
  function toggle(ticker: string) {
    const next = new Set(excluded);
    if (next.has(ticker)) next.delete(ticker);
    else next.add(ticker);
    setExcluded(next);
  }
  function reload() {
    try {
      const current = readStars(localStorage);
      // A removed star may now be eligible. Require a fresh opt-in for it.
      const previous = new Set(snapshot.map(t => t.toUpperCase()));
      const preview = watchBackup(assets, current, text);
      setExcluded(new Set(preview.additions.filter(t => previous.has(t.toUpperCase()) || excluded.has(t))));
      setSnapshot(current);
      if (!sameStars(current, watch)) onSave(current);
      setResult('');
      setCopy('idle');
      setStale(false);
    } catch { setResult(localize("Couldn’t save. Check browser storage and try again.")); }
  }
  async function copyTickers() {
    try { await navigator.clipboard.writeText(list); setCopy('copied'); }
    catch { setCopy('manual'); }
  }
  function add() {
    if (loading || changed || !count) return;
    try {
      const next = addToWatchlist(snapshot, selected, localStorage);
      if (!next) { setStale(true); return; }
      onSave(next);
      setSnapshot(next);
      edit('');
      setCopy('idle');
      setResult(localize('Added {tickers} on this device.').replace('{tickers}', label(count)));
    } catch {
      setResult(localize("Couldn’t save. Check browser storage and try again."));
    }
  }

  return <div className="backup-editor">
    <div className="backup-source">
      <div><strong>{loading ? localize("Checking tickers…") : label(saved.length)}</strong>
        <small>{saved.length < new Set(snapshot).size ? localize("Unavailable symbols excluded") : localize("Saved on this device")}</small>
      </div>
      <button type="button" onClick={copyTickers} disabled={loading || changed || !list} aria-live="polite">
        {copy === 'copied' ? <><Check size={16}/>{localize("Copied")}</> : <><Copy size={16}/>{localize("Copy list")}</>}
      </button>
    </div>
    {copy === 'manual' && <label>{localize("Copy these tickers manually")}
      <textarea readOnly value={list} onFocus={event => event.currentTarget.select()} rows={3}/>
    </label>}
    <label>{localize("Paste tickers")}
      <textarea value={text} onChange={e => edit(e.target.value)}
        rows={2} placeholder="AAPL, NVDA, SPY" autoComplete="off" autoCorrect="off" spellCheck={false}/>
    </label>
    <p role="status">{result || (tooLong ? localize("List too long. Paste up to 600 short tickers at a time.")
      : loading ? localize("Checking the market directory…") : rows.length ?
        localize("{n} selected · {new} new · {skipped} skipped").replace('{n}', String(count))
          .replace('{new}', String(additions.length)).replace('{skipped}', String(rows.length - additions.length))
      : localize("Separate with spaces, commas or new lines."))}</p>
    {!loading && additions.length > 0 && <div className="backup-select">
      <button type="button" disabled={changed || count === additions.length} onClick={() => setExcluded(new Set())}>{localize("Select all")}</button>
      <button type="button" disabled={changed || !count} onClick={() => setExcluded(new Set(additions))}>{localize("Clear selection")}</button>
    </div>}
    {!loading && rows.length > 0 && <ul aria-label={localize("Import preview")} tabIndex={0}>
      {rows.map(({ label, status }, i) => <li key={i} data-status={status}>
        {status === 'New' ? <label>
          <input type="checkbox" checked={!excluded.has(label)} disabled={changed} onChange={() => toggle(label)}/>
          <strong dir="ltr">{label}</strong>
        </label> : <strong dir="ltr">{label === 'Invalid entry' ? localize(label) : label}</strong>}
        <span>{localize(status)}</span>
      </li>)}
    </ul>}
    {changed && <p role="alert">{localize("The Watchlist or selection changed. Reload and review before saving.")}</p>}
    <div className="backup-actions">
      <button type="button" onClick={cancel}>{localize("Cancel")}</button>
      {changed ? <button type="button" className="backup-add" onClick={reload}>{localize("Reload preview")}</button> :
        <button type="button" className="backup-add" disabled={loading || !count} onClick={add}>
          {count ? localize("Add {tickers}").replace('{tickers}', label(count)) : localize("Add tickers")}
        </button>}
    </div>
  </div>;
}
