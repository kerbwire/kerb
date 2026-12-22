import { useEffect, useState } from 'react';
import { Pin } from 'lucide-react';
import type { QuoteRequest } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import { IssuerLogo } from '../components/AssetLogo';
import { decimal } from '../live';
import { capturePin, matchesPin, pinStorageName, priceChanges, readPin, type Baseline, type Ranking } from './pinnedPrices';
import './pinned-comparison.css';

const utc = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC',
});
const stamp = (ms: number) => utc.format(ms) + ' UTC';
function money(raw: string | Decimal, places: number, signed = false) {
  const value = new Decimal(raw);
  const rounded = value.abs().toDecimalPlaces(places, Decimal.ROUND_HALF_UP);
  const sign = !signed || value.isZero() ? '' : value.isNegative() ? '−' : '+';
  return sign + '$' + decimal((rounded.isZero() ? value.abs().toSignificantDigits(3) : rounded).toFixed());
}

function PinTable({ pin, request, data, now }: {
  pin: Baseline; request: QuoteRequest; data?: Ranking; now: number;
}) {
  const matches = priceChanges(pin, request, data, now);
  if (!matches) return <p role="status">Match the pinned stock, side and size to see changes.</p>;
  const perShare = pin.side === 'buy' ? 'Cost' : 'Return';
  return <table className="pin-table" aria-label="Pinned estimates and changes since pin">
    <thead><tr><th>Issuer and network</th><th>Pinned {perShare.toLowerCase()} / share</th>
      <th>Change / share</th><th>Pinned gas</th><th>Gas change</th></tr></thead>
    <tbody>{matches.map(({ saved, change }) => {
      const available = typeof change !== 'string';
      return <tr key={saved.issuer + saved.network}>
        <th scope="row"><span className="rank-issuer"><IssuerLogo issuer={saved.issuer}/>
          <span>{saved.issuer}<small>{saved.network}</small></span></span></th>
        <td><small>Pinned {perShare.toLowerCase()} / share</small>{money(saved.price, 4)}</td>
        <td className="pin-change"><small>Change / share</small>{available ?
          <span title={stamp(change.observed)}>{money(change.price, 4, true)}</span> : <span className="pin-status">{change}</span>}</td>
        <td><small>Pinned gas</small>{money(saved.gas, 6)}</td>
        <td className="pin-change"><small>Gas change</small>{available ? money(change.gas, 6, true) : '—'}</td>
      </tr>;
    })}</tbody>
  </table>;
}

function storedPin() {
  try {
    const raw = localStorage.getItem(pinStorageName);
    return raw === null ? null : readPin(raw) ?? 'invalid';
  } catch { return null; }
}

export function usePinnedComparison(request: QuoteRequest, data: Ranking | undefined, now: number, busy: boolean) {
  const [pin, setPin] = useState<Baseline | 'invalid' | null>(storedPin);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const ready = !busy && !!capturePin(request, data, now);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== null && event.key !== pinStorageName) return;
      setPin(storedPin());
      setError('');
      setOpen(false);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  function save(clear = false) {
    const next = clear ? null : capturePin(request, data, Date.now());
    if (!clear && !next) { setError('Refresh prices before pinning.'); return; }
    try {
      if (next) localStorage.setItem(pinStorageName, JSON.stringify(next));
      else localStorage.removeItem(pinStorageName);
      setPin(next);
      setOpen(!!next);
      setError('');
    } catch { setError('Browser storage unavailable. Your pin hasn’t changed.'); }
  }
  const button = <button type="button" className="pin-action" disabled={!pin && !ready}
    title={!pin && !ready ? 'Wait for a fresh estimate with known gas' : 'One comparison on this device'}
    aria-expanded={open} onClick={() => pin ? setOpen(!open) : save()}>
    <Pin size={16} aria-hidden/>{!pin ? 'Pin comparison' : open ? 'Show ranking' : 'View pin'}
  </button>;
  const panel = open && pin ? <section className="pin-panel" aria-label="Pinned comparison">
    <div className="pin-heading">
      {pin === 'invalid' ? <span>Saved comparison unreadable</span> :
        <div>{!matchesPin(pin, request) && <strong>{pin.ticker} · {pin.side === 'buy' ? 'Buy $' + decimal(pin.amount) : 'Sell ' + decimal(pin.amount) + ' shares'}</strong>}
          <span>Pinned <time dateTime={new Date(pin.at).toISOString()}>{stamp(pin.at)}</time></span>
        </div>}
      <div className="pin-actions">
        <button type="button" onClick={() => save()} disabled={!ready}>Replace pin</button>
        <button type="button" onClick={() => save(true)}>Clear pin</button>
      </div>
    </div>
    {pin !== 'invalid' && <PinTable pin={pin} request={request} data={data} now={now}/>}
    {pin !== 'invalid' && <p>Saved on this device · Only fresh estimates with known gas were pinned.</p>}
  </section> : null;
  return { button, panel, error };
}
