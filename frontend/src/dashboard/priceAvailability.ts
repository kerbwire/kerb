import { useEffect, useState } from 'react';
import type { Asset, Board, BoardRow, Quote } from '../../../src/client';
import { REFERENCE_STALE_MS } from '../../../src/markets/model';
import { boardRow } from '../live';

type Reference = NonNullable<Quote['reference']>;
type Flagged = { flags: string[] };
const positive = (value: string | null) => Number.isFinite(Number(value)) && Number(value) > 0;
const driftMs = 5_000;

export function oldPrice(generatedAt: string, now: number) {
  const age = now - Date.parse(generatedAt);
  return !Number.isFinite(age) || age < -driftMs || age >= REFERENCE_STALE_MS;
}

// A current board timestamp does not guarantee a current underlying observation.
// This is a display rule only. It cannot change a quote or a wallet calculation.
export function referenceStatus(price: Reference | null | undefined, entries: Flagged[], now: number, failed = false) {
  if (entries.some(e => e.flags.includes('TRADING_HALT'))) return 'Halted';
  if (!price || ![price.bid, price.mid, price.ask].every(positive) ||
    Number(price.bid) > Number(price.mid) || Number(price.mid) > Number(price.ask) ||
    !Number.isFinite(Date.parse(price.generatedAt)) || !Number.isFinite(price.staleSeconds) || price.staleSeconds < 0) return 'Unavailable';
  if (failed || price.staleSeconds * 1000 >= REFERENCE_STALE_MS || oldPrice(price.generatedAt, now) ||
    entries.some(e => e.flags.includes('REFERENCE_STALE'))) return 'Stale';
  return null;
}

// One local timer for the board, even on a long watchlist. No additional network reads.
export function useBoardClock(board: Board | null) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!board) return;
    const deadlines = [board.asOf, ...board.rows.flatMap(r => r.reference ? [r.reference.generatedAt] : [])]
      .map(s => Date.parse(s) + REFERENCE_STALE_MS);
    let timer: number;
    const update = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const now = Date.now();
      tick(n => n + 1);
      const next = Math.min(...deadlines.filter(t => t > now && t <= now + REFERENCE_STALE_MS + driftMs));
      if (Number.isFinite(next)) timer = window.setTimeout(update, next - now);
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [board]);
  return Date.now();
}

function available(row: BoardRow | undefined, listingId: string) {
  if (!row || row.error) return;
  return row.listings.find(l => l.listingId === listingId);
}

// Count only the requested Robinhood Chain listings. Reference-only entries and
// other networks have no board prices. A sell can still exist when a buy is refused.
export function boardCoverage(assets: Asset[], board: Board) {
  let total = 0, buys = 0, sells = 0;
  for (const asset of assets) {
    if (!asset.listings.length) continue;
    const row = boardRow(board, asset.ticker);
    for (const { listingId } of asset.listings) {
      total++;
      const listing = available(row, listingId);
      if (!listing) continue;
      if (!listing.unavailable && positive(listing.buyPerShare)) buys++;
      if (positive(listing.sellPerShare)) sells++;
    }
  }
  return { total, buys, sells };
}

export function coverageMessage({ total, buys, sells }: ReturnType<typeof boardCoverage>) {
  if (!total || (buys === total && sells === total)) return '';
  if (!buys && !sells) return 'Robinhood Chain prices unavailable.';
  return 'Robinhood Chain · ' + buys + '/' + total + ' buy prices · ' + sells + '/' + total + ' sell prices';
}
