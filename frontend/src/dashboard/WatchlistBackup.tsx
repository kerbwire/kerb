import { localize } from '../locale';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Files, FolderOpen } from 'lucide-react';
import { Dialog } from '../components/ui/dialog';
import { readStars, sameStars } from './watchStorage';
import { downloadText } from './downloadText';
import { readWatchFile } from './watchFile';
import { addToWatchlist, backupEntries, watchBackup } from './watchBackup';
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
      description={localize("Supported tickers in saved order. Files stay on this device. Alerts are excluded.")}>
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
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState('');
  const fits = !!backupEntries(list);
  const unavailable = new Set(snapshot).size - saved.length;
  const selected = additions.filter(t => !excluded.has(t));
  const count = selected.length;
  const label = (n: number) => localize(n === 1 ? '1 ticker' : '{n} tickers').replace('{n}', String(n));

  // Later text, checkbox and file choices take precedence over in-flight reads.
  function invalidateRead() {
    request.current++;
    setReading(false);
    setFileError('');
  }
  useEffect(() => {
    if (changed) invalidateRead();
    return () => { request.current++; };
  }, [changed]);

  async function read(file: File) {
    const id = ++request.current;
    setReading(true);
    setResult('');
    setFileError('');
    const result = await readWatchFile(file);
    if (id !== request.current) return;
    setReading(false);
    if ('error' in result) {
      setFileError(localize(result.error) + ' ' + localize("Preview unchanged."));
    } else {
      edit(result.text);
    }
  }
  function download() {
    if (!list || !fits || changed || loading) return;
    setFileError('');
    try { downloadText(list, 'kerb-watchlist.txt', 'text/plain'); }
    catch { setFileError(localize("Couldn’t download. Try Copy list.")); }
  }
  function edit(value: string) {
    invalidateRead();
    const preview = watchBackup(assets, snapshot, value);
    if (!preview.tooLong) setExcluded(new Set(preview.additions.filter(t => excluded.has(t))));
    setText(value);
    setResult('');
  }
  function select(exclusions: Set<string>) {
    invalidateRead();
    setExcluded(exclusions);
  }
  function toggle(ticker: string) {
    const next = new Set(excluded);
    if (next.has(ticker)) next.delete(ticker);
    else next.add(ticker);
    select(next);
  }
  function reload() {
    invalidateRead();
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
    if (loading || reading || changed || !count) return;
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
        <small>{!loading && (unavailable ?
          localize("{n} unavailable excluded").replace('{n}', String(unavailable)) :
          localize("Saved on this device"))}</small>
      </div>
      <div className="backup-tools">
        <button type="button" onClick={copyTickers} disabled={loading || changed || !list} aria-live="polite">
          {copy === 'copied' ? <><Check size={16}/>{localize("Copied")}</> : <><Copy size={16}/>{localize("Copy list")}</>}
        </button>
        <button type="button" className="backup-download" onClick={download} disabled={loading || changed || !list || !fits}>
          <Download size={16} aria-hidden/>{localize("Download .txt")}
        </button>
      </div>
    </div>
    {!loading && !fits && <p>{localize("Too many tickers for one file. Copy the list and split it before importing.")}</p>}
    {copy === 'manual' && <label>{localize("Copy these tickers manually")}
      <textarea readOnly value={list} onFocus={event => event.currentTarget.select()} rows={3}/>
    </label>}
    <div className="backup-input">
      <label htmlFor="backup-text">{localize("Paste tickers")}</label>
      <input type="file" ref={picker} hidden accept=".txt,text/plain" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void read(file);
      }}/>
      <button type="button" className="backup-file" aria-describedby="backup-limits" disabled={loading || changed}
        onClick={() => picker.current?.click()}>
        <FolderOpen size={16} aria-hidden/>{localize("Open .txt")}
      </button>
    </div>
    <small id="backup-limits">{localize("UTF-8 .txt · Up to 32 KiB, 16,384 characters and 600 entries.")}</small>
    <textarea id="backup-text" value={text} onChange={e => edit(e.target.value)}
      rows={2} placeholder="AAPL, NVDA, SPY" autoComplete="off" autoCorrect="off" spellCheck={false}/>
    {fileError && <p role="alert" className="backup-file-error">{fileError}</p>}
    <p role="status">{reading ? localize("Reading file…") : result || (tooLong ? localize("List too long. Paste up to 600 short tickers at a time.")
      : loading ? localize("Checking the market directory…") : rows.length ?
        localize("{n} selected · {new} new · {skipped} skipped").replace('{n}', String(count))
          .replace('{new}', String(additions.length)).replace('{skipped}', String(rows.length - additions.length))
      : localize("Separate with spaces, commas or new lines."))}</p>
    {!loading && additions.length > 0 && <div className="backup-select">
      <button type="button" disabled={changed || count === additions.length} onClick={() => select(new Set())}>{localize("Select all")}</button>
      <button type="button" disabled={changed || !count} onClick={() => select(new Set(additions))}>{localize("Clear selection")}</button>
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
        <button type="button" className="backup-add" disabled={loading || reading || !count} onClick={add}>
          {count ? localize("Add {tickers}").replace('{tickers}', label(count)) : localize("Add tickers")}
        </button>}
    </div>
  </div>;
}
