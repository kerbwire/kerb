import { useRef, useState } from 'react';
import { Star } from 'lucide-react';
import { Dialog } from '../components/ui/dialog';
import { localize } from '../locale';
import { visibleAdditions } from './watchStorage';
import { useWatchReview, WatchActions } from './WatchReview';

export function SaveTickerList({ visible, hidden, unknown, watch, onSave }: {
  visible: string[]; hidden: number; unknown: number; watch: string[]; onSave: (next: string[]) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [result, setResult] = useState('');
  const review = useWatchReview(visible, watch, onSave);
  const { preview, issue } = review;
  const { additions, existing } = visibleAdditions(visible, preview?.watch ?? watch);
  const count = additions.length;
  function save() {
    if (preview && count && review.commit([...preview.watch, ...additions])) {
      setResult(localize('Added {count} to Watchlist.').replace('{count}', String(count)));
    }
  }
  return <>
    <button className="save-visible" type="button" ref={trigger} aria-haspopup="dialog"
      onClick={() => { setResult(''); review.load(); }}>
      <Star size={16} aria-hidden/>{localize("Save visible matches")}
    </button>
    {result && !count && <span role="status">{result}</span>}
    <Dialog open={!!preview} onOpenChange={open => { if (!open) review.close(); }} returnFocus={trigger}
      title={localize("Add to Watchlist")} description={localize("Only these visible tickers will be added, in the order shown.")}>
      <div className="watch-review">
        <div className="watch-counts">
          <strong>{localize("New tickers")} · {count}</strong>
          {existing > 0 && <span>{localize("Already saved")} · {existing}</span>}
          {hidden > 0 && <span>{hidden} {localize("hidden by filters")}</span>}
          {unknown > 0 && <span>{unknown} {localize("unknown")}</span>}
        </div>
        {count ? <ul tabIndex={0} aria-label={localize("New tickers")}>
          {additions.map(ticker => <li key={ticker}><Star size={15} aria-hidden/><strong dir="ltr">{ticker}</strong></li>)}
        </ul> : <p role="status">{localize("All visible matches are already saved.")}</p>}
        <WatchActions issue={issue} cancel={review.close} reload={() => review.load(true)} save={save}
          label={localize("Add to Watchlist")} disabled={!count}/>
      </div>
    </Dialog>
  </>;
}
