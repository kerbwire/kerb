import { useEffect, useState } from 'react';
import { localize } from '../locale';
import { key, readStars, sameStars, saveStars } from './watchStorage';
import './watch-review.css';

type Snapshot = { watch: string[]; selection: string[] };
type Issue = 'storage' | 'changed' | null;

export function useWatchReview(selection: string[], watch: string[], onSave: (next: string[]) => void) {
  const [preview, setPreview] = useState<Snapshot | null>(null);
  const [error, setError] = useState<Issue>(null);
  const issue = preview && !sameStars(preview.selection, selection) ? 'changed' : error;
  useEffect(() => {
    if (!preview) return;
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setError('changed');
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [preview]);

  function load(reload = false) {
    try {
      const current = readStars(localStorage);
      setPreview({ watch: current, selection });
      setError(!reload && !sameStars(current, watch) ? 'changed' : null);
    } catch {
      setPreview({ watch, selection });
      setError('storage');
    }
  }
  function commit(next: string[]) {
    if (!preview || issue) return false;
    try {
      if (!saveStars(preview.watch, next, localStorage)) { setError('changed'); return false; }
    } catch { setError('storage'); return false; }
    onSave(next);
    setPreview(null);
    return true;
  }
  return { preview, issue, load, commit, close: () => setPreview(null) };
}

export function WatchActions({ issue, cancel, reload, save, label, disabled }: {
  issue: Issue; cancel: () => void; reload: () => void; save: () => void; label: string; disabled: boolean;
}) {
  return <>
    {issue && <p role="alert">{localize(issue === 'storage' ? 'Couldn’t save. Check browser storage and try again.'
      : 'The Watchlist or selection changed. Reload and review before saving.')}</p>}
    <div className="watch-actions">
      <button type="button" onClick={cancel}>{localize("Cancel")}</button>
      {issue ? <button type="button" onClick={reload}>{localize("Reload preview")}</button>
        : <button type="button" disabled={disabled} onClick={save}>{label}</button>}
    </div>
  </>;
}
