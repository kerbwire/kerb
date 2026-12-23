import { localize } from '../locale';
import { useRef, useState } from 'react';
import { Check, Copy, Files } from 'lucide-react';
import { Dialog } from '../components/ui/dialog';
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
      {open && <BackupEditor {...props}/>}
    </Dialog>
  </>;
}

function BackupEditor({ assets, watch, loading, onSave }: Props) {
  const [text, setText] = useState('');
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle');
  const [result, setResult] = useState('');
  const { saved, rows, additions, tooLong } = watchBackup(assets, watch, text);
  const list = saved.join('\n');
  const count = additions.length;
  const label = (n: number) => n === 1 ? '1 ticker' : n + ' tickers';

  async function copyTickers() {
    try { await navigator.clipboard.writeText(list); setCopy('copied'); }
    catch { setCopy('manual'); }
  }
  function add() {
    if (loading || count === 0) return;
    try {
      onSave(addToWatchlist(watch, additions, localStorage));
      setText('');
      setCopy('idle');
      setResult('Added ' + label(count) + ' on this device.');
    } catch {
      setResult('Couldn’t save. Check browser storage and try again.');
    }
  }

  return <div className="backup-editor">
    <div className="backup-source">
      <div><strong>{loading ? localize("Checking tickers…") : label(saved.length)}</strong>
        <small>{saved.length < new Set(watch).size ? localize("Unavailable symbols excluded") : localize("Saved on this device")}</small>
      </div>
      <button type="button" onClick={copyTickers} disabled={loading || !list} aria-live="polite">
        {copy === 'copied' ? <><Check size={16}/>{localize("Copied")}</> : <><Copy size={16}/>{localize("Copy list")}</>}
      </button>
    </div>
    {copy === 'manual' && <label>{localize("Copy these tickers manually")}
      <textarea readOnly value={list} onFocus={event => event.currentTarget.select()} rows={3}/>
    </label>}
    <label>{localize("Paste tickers")}
      <textarea value={text} onChange={e => { setText(e.target.value); setResult(''); }}
        rows={3} placeholder="AAPL, NVDA, SPY" autoComplete="off" autoCorrect="off" spellCheck={false}/>
    </label>
    <p role="status">{result || (tooLong ? 'List too long. Paste up to 600 short tickers at a time.'
      : loading ? 'Checking the directory…' : rows.length ? count + ' new · ' + (rows.length - count) + ' skipped'
      : 'Separate with spaces, commas or new lines.')}</p>
    {!loading && rows.length > 0 && <ul aria-label={localize("Import preview")} tabIndex={0}>
      {rows.map(({ label, status }, i) => <li key={i} data-status={status}>
        <strong dir="ltr">{label}</strong><span>{status === 'New' && <Check size={15}/>}{status}</span>
      </li>)}
    </ul>}
    <button type="button" className="backup-add" disabled={loading || !count} onClick={add}>
      {count ? 'Add ' + label(count) : localize("Add tickers")}
    </button>
  </div>;
}
