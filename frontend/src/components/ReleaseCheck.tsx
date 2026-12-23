import { localize } from '../locale';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, FileCheck2, FileSearch } from 'lucide-react';
import { compareRelease, maxRecordBytes, mirror, ReleaseError } from './release-record';
import './release-check.css';

type Result = Awaited<ReturnType<typeof compareRelease>>;

export function ReleaseCheck() {
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => { current.current?.abort(); current.current = null; }, []);

  async function choose(file: File) {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setResult(null); setBusy(true); setError('');
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    try {
      if (!file.size || file.size > maxRecordBytes) throw new ReleaseError('Choose a release record under 32 KB.');
      const verified = await compareRelease(await file.text(), controller.signal);
      if (current.current === controller) setResult(verified);
    } catch (err) {
      if (current.current === controller) setError(err instanceof ReleaseError
        ? err.message : 'Could not finish the check. Try again when the site is reachable.');
    } finally {
      window.clearTimeout(timeout);
      if (current.current === controller) { current.current = null; setBusy(false); }
    }
  }

  return <section id="verify">
    <h2>Check this release.</h2>
    <p>Download <code>kerb-release.json</code> from the latest GitHub release. Choose that file below to compare it with the running site. Your file stays in this browser.</p>
    <div className="release-actions">
      <a href={mirror + '/releases/latest'} target="_blank" rel="noopener noreferrer">1. Open release <ArrowUpRight size={15} aria-hidden/></a>
      <label className={busy ? 'checking' : ''}><FileSearch size={16} aria-hidden/>{busy ? localize("Checking…") : '2. Choose record'}
        <input aria-label="Choose release record" type="file" accept=".json,application/json" disabled={busy}
          onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (file) void choose(file); }} />
      </label>
    </div>
    <div className="release-result" role="status" aria-live="polite">
      {error && <p className="release-problem">{error}</p>}
      {result && <div className="doc-callout">
        <strong><FileCheck2 size={18} aria-hidden/> {result.version} matches the selected record</strong>
        <p>View only · Routing off · No Kerb fee</p>
        <p>This browser checked {result.files} files directly. The server reported matching source, image and build hashes covering {result.total} browser files.</p>
        <a href={mirror + '/tree/' + result.commit} className="text-link" target="_blank" rel="noopener noreferrer">Inspect source {result.commit?.slice(0, 9)} <ArrowUpRight size={15} aria-hidden/></a>
      </div>}
    </div>
    <p>Kerb supplies the hosting record. This check cannot authenticate the file you choose or replace an independent audit.</p>
    <div className="release-links">
      <a href={mirror + '/blob/main/docs/CONTROLS.md'}>Who can change Kerb</a>
      <a href={mirror + '/blob/main/docs/DEPLOY.md#verify-a-tagged-comparison-release'}>Verify from source</a>
    </div>
  </section>;
}
