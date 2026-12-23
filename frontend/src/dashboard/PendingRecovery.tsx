import { localize } from '../locale';
import { useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { isTransactionHash, resolveTrackedSend } from '../storage';
import { errorMessage, type TrackedBuild } from '../live';

type Props = { item: TrackedBuild; onResolved: (items: TrackedBuild[], message: string) => void };

// Each build has its own input. Never reuse a hash typed in a different row or in a trade dialog.
export function PendingRecovery({ item, onResolved }: Props) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const approval = item.pending === 'approval';
  const field = 'pending-' + item.id;
  async function resolve(saved?: string) {
    if (!item.pending || busy) return;
    if (saved !== undefined && !isTransactionHash(saved)) {
      setError('Enter the original transaction hash from your wallet.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const updated = await resolveTrackedSend(localStorage, navigator.locks, item.id, saved, item.pending);
      onResolved(updated, !saved ? 'Warning cleared. You confirmed nothing was sent.'
        : approval ? 'Approval hash saved. Check the approval in your wallet.'
        : 'Trade hash saved. Open the trade to report it. Do not send again.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return <section className="desk-recovery" aria-labelledby={field + '-title'}>
    <h2 id={field + '-title'}><CircleAlert size={19} aria-hidden/>{approval ? localize("Approval") : localize("Trade")} {localize("status unknown")}</h2>
    <code>{item.id}</code>
    <p>{localize("Check your wallet before sending again.")}</p>
    <form onSubmit={e => { e.preventDefault(); void resolve(value.trim()) }}>
      <label htmlFor={field}>{localize("Original")} {approval ? localize("approval") : localize("trade")} {localize("transaction hash")}</label>
      <div className="recovery-action-row">
        <input id={field} value={value} onChange={e => { setValue(e.target.value); setError(''); setConfirm(false); }}
          autoComplete="off" spellCheck={false} placeholder="0x…" disabled={busy}/>
        <button type="submit" className="desk-cta" disabled={busy}>{localize("Save original hash")}</button>
      </div>
    </form>
    {error && <p role="alert" className="field-error">{error}</p>}
    {confirm ? <>
      <p role="status">{localize("Only clear this if your wallet shows nothing was sent.")}</p>
      <div className="recovery-action-row">
        <button className="desk-outline" disabled={busy} onClick={() => setConfirm(false)}>{localize("Cancel")}</button>
        <button className="desk-outline" disabled={busy} onClick={() => void resolve()}>{localize("Confirm nothing was sent")}</button>
      </div>
    </> : <button className="recovery-clear" disabled={busy} onClick={() => setConfirm(true)}>{localize("I checked my wallet. Nothing was sent.")}</button>}
  </section>;
}
