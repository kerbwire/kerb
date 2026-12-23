import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { Dialog } from '../components/ui/dialog';
import { localize } from '../locale';
import { useWatchReview, WatchActions } from './WatchReview';
import { sameStars } from './watchStorage';
import { applyOrder, moveStar } from './watchOrder';

export function WatchReorder({ assets, watch, onSave, disabled }: {
  assets: { ticker: string }[]; watch: string[]; onSave: (next: string[]) => void; disabled: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [message, announce] = useState('');
  const review = useWatchReview(assets.map(a => a.ticker), watch, onSave);
  const { preview, issue } = review;
  const known = new Set(preview?.selection);
  const saved = [...new Set(preview?.watch)].filter(t => known.has(t));
  const order = draft ?? saved;
  const unavailable = preview?.watch.filter(t => !known.has(t)).length ?? 0;

  function start(reload: boolean) {
    setDraft(null);
    announce('');
    review.load(reload);
  }
  function move(index: number, direction: -1 | 1) {
    const next = moveStar(order, index, direction);
    if (issue || next === order) return;
    setDraft(next);
    const position = index + direction;
    announce(localize('{ticker} moved to position {number}.')
      .replace('{ticker}', order[index]).replace('{number}', String(position + 1)));
    requestAnimationFrame(() => {
      const row = list.current?.children[position];
      const buttons = row?.querySelectorAll('button');
      const action = buttons?.[direction === -1 ? 0 : 1];
      const focus = action?.disabled ? row?.querySelector('button:enabled') : action;
      if (focus instanceof HTMLButtonElement) focus.focus();
      row?.scrollIntoView({ block: 'nearest' });
    });
  }
  function save() {
    if (!preview || issue || sameStars(saved, order)) return;
    review.commit(applyOrder(preview.watch, preview.selection, order));
  }

  return <>
    <button type="button" className="watch-reorder" disabled={disabled} aria-haspopup="dialog"
      ref={trigger} onClick={() => start(false)}><ArrowUpDown size={16} aria-hidden/>{localize("Reorder")}</button>
    <Dialog open={!!preview} onOpenChange={open => { if (!open) review.close(); }} returnFocus={trigger}
      title={localize("Reorder Watchlist")} description={localize("Changes apply only to Saved order. Search and temporary sorts stay the same.")}>
      <div className="watch-review">
        {unavailable > 0 && <p>{localize("Unavailable stars stay in place.")} · {unavailable}</p>}
        {order.length < 2 && <p role="status">{localize("Save at least two available tickers to reorder.")}</p>}
        <ol className="watch-positions" ref={list} aria-label={localize("Saved order")}>
          {order.map((ticker, index) => <li key={ticker}>
            <span>{index + 1}</span><strong dir="ltr">{ticker}</strong>
            <button type="button" disabled={!!issue || index === 0}
              aria-label={localize("Move {ticker} up").replace('{ticker}', ticker)} onClick={() => move(index, -1)}>
              <ArrowUp size={18} aria-hidden/>
            </button>
            <button type="button" disabled={!!issue || index === order.length - 1}
              aria-label={localize("Move {ticker} down").replace('{ticker}', ticker)} onClick={() => move(index, 1)}>
              <ArrowDown size={18} aria-hidden/>
            </button>
          </li>)}
        </ol>
        <span className="sr-only" role="status">{message}</span>
        <WatchActions issue={issue} cancel={review.close} reload={() => start(true)} save={save}
          label={localize("Save order")} disabled={sameStars(saved, order)}/>
      </div>
    </Dialog>
  </>;
}
