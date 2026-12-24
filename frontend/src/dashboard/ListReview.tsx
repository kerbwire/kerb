import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Dialog } from '../components/ui/dialog';
import { localize } from '../locale';
import { unknownPreview, type reviewTickerList } from './tickerList';

const pageSize = 6;

export function ListReview({ list, visible, clearFilters }: {
  list: NonNullable<ReturnType<typeof reviewTickerList>>; visible: Set<string>; clearFilters: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(0);
  const total = list.entries.length;
  const end = Math.min(start + pageSize, total);
  const hidden = list.matched.size - visible.size;
  return <>
    <button className="review-list" type="button" aria-haspopup="dialog" ref={trigger}
      onClick={() => { setStart(0); setOpen(true); }}>{localize("Review list")}</button>
    <Dialog open={open} onOpenChange={setOpen} returnFocus={trigger} title={localize("Review list")}
      description={localize("Each ticker appears once, in input order. Unknown entries aren’t in the current directory.")}>
      <div className="watch-review list-review">
        <div className="watch-counts" role="status" aria-atomic="true">
          <strong>{localize("Visible")} · {visible.size}</strong>
          <span>{localize("Hidden")} · {hidden}</span>
          <span>{localize("Unknown")} · {list.unknown}</span>
          <span>{localize("Repeated entries")} · {list.repeated}</span>
        </div>
        <ol key={start} start={start + 1} tabIndex={0} aria-label={localize("Ticker list")}>
          {list.entries.slice(start, end).map(({ input, ticker }, i) =>
            <li key={i}>
              <span aria-hidden>{start + i + 1}</span>
              <strong><bdi dir="ltr">{ticker ?? unknownPreview(input)}</bdi></strong>
              <span>{ticker === undefined ? localize("Unknown") : visible.has(ticker) ? localize("Visible") : localize("Hidden by filters")}</span>
            </li>)}
        </ol>
        {total > pageSize && <div className="review-pages">
          <button type="button" aria-label={localize("Previous page")} aria-disabled={!start}
            onClick={() => setStart(Math.max(0, start - pageSize))}><ChevronLeft size={18} aria-hidden/></button>
          <span role="status" aria-atomic="true">{start + 1}–{end} / {total}</span>
          <button type="button" aria-label={localize("Next page")} aria-disabled={end === total}
            onClick={() => { if (end < total) setStart(end); }}><ChevronRight size={18} aria-hidden/></button>
        </div>}
        {hidden > 0 && <div className="watch-actions">
          <button type="button" onClick={() => { clearFilters(); setOpen(false); }}>{localize("Clear category and issuer filters")}</button>
        </div>}
      </div>
    </Dialog>
  </>;
}
