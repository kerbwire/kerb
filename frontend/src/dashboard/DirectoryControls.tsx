import { localize } from '../locale';
import { useContext } from 'react';
import { isReference, ReferenceContext } from './references';
import { ChevronDown, Search, Star, X } from 'lucide-react';
import type { Asset, Board } from '../../../src/client';
import { extraAssets } from '../../../src/markets/model';
import { boardRow } from '../live';
import { boardCoverage, coverageMessage, referenceStatus } from './priceAvailability';
import { issuerName, referencePriceLabel } from './presentation';

export type DirectoryProps = {
  assets: Asset[]; board: Board | null; boardError: string; boardLoading: boolean;
  refreshBoard?: () => void; boardRefreshing?: boolean;
  watch: string[]; toggleWatch: (ticker: string) => void;
};

export const groups = ['All assets', 'Stocks', 'Gold', 'Credit'] as const;
const prices = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
export const utc = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' });
export const compareLink = (ticker: string) => '/dashboard/compare?ticker=' + encodeURIComponent(ticker);
export const extraMarket = (asset: Asset) => extraAssets.find(a => a.ticker === asset.ticker);
export const categoryOf = (asset: Asset) => extraMarket(asset)?.category ?? 'Stocks';
export const typeOf = (asset: Asset) => isReference(asset) ? 'Share' : extraMarket(asset)?.category ?? (['SPY','QQQ'].includes(asset.ticker) ? 'ETF' : 'Stock');
export function marketIssuers(asset: Asset) {
  if (isReference(asset)) return [];
  if (asset.ticker === 'XAU') return ['Paxos Gold','Tether Gold'];
  if (asset.ticker === 'syrupUSDC') return ['Maple'];
  if (asset.ticker === 'USDY') return ['Ondo GM'];
  return Array.from(new Set([...asset.listings.map(l => issuerName(l.issuer)), 'xStocks', ...(asset.ticker === 'COIN' ? [] : ['Ondo GM'])]));
}

export type DirectoryMark = {
  label: string;
  time?: string;
  value?: string;
  status?: 'Loading' | 'Stale' | 'Halted' | 'View quotes';
};

// Use the same state for price cells, timestamps, watchlist and accessible link names.
export function useDirectoryMarks({ board, boardLoading, boardError }: Pick<DirectoryProps, 'board'|'boardLoading'|'boardError'>) {
  const feed = useContext(ReferenceContext);
  const now = Date.now();
  const missing: DirectoryMark = { label: 'Reference price unavailable' };
  return (asset: Asset): DirectoryMark => {
    if (extraMarket(asset)) return { label: 'View quotes', status: 'View quotes' };
    if (isReference(asset)) {
      const p = feed.prices[asset.ticker];
      if (!p || p.ticker !== asset.ticker) return missing;
      const status = p.halted ? 'Halted' : feed.failed || p.stale ? 'Stale' : null;
      if (status) return { label: status + ' reference price', time: p.generatedAt, status };
      return { label: 'Robinhood reference price · $' + p.mid + ' · ' + p.generatedAt, time: p.generatedAt, value: p.mid };
    }
    const row = boardRow(board, asset.ticker);
    const price = row?.reference;
    if (!price && boardLoading) return { label: 'Loading prices', status: 'Loading' };
    const status = referenceStatus(price, row?.listings ?? [], now, !!boardError);
    if (status === 'Unavailable') return missing;
    if (status) return { label: status + ' reference price', time: price?.generatedAt, status };
    if (!price) return missing;
    return { label: referencePriceLabel(price.source) + ' · $' + price.mid + ' · ' + price.generatedAt,
      time: price.generatedAt, value: price.mid };
  };
}

export function ReferenceMark({ mark }: { mark: DirectoryMark }) {
  if (mark.value) return <span className="desk-price" title={mark.label} aria-label={mark.label}>${prices.format(Number(mark.value))}</span>;
  if (mark.status && mark.status !== 'Loading') return <small>{localize(mark.status)}</small>;
  return <span className="desk-missing" aria-label={mark.label}>{mark.status === 'Loading' ? <span className="price-placeholder"/> : '—'}</span>;
}

export function BoardNotice({ assets, board, boardError, refreshBoard, boardRefreshing }: Pick<DirectoryProps,
  'assets'|'board'|'boardError'|'refreshBoard'|'boardRefreshing'>) {
  if (!assets.some(a => !isReference(a) && !extraMarket(a))) return null;
  const coverage = !boardError && board ? boardCoverage(assets, board) : undefined;
  const message = boardError || (coverage && coverageMessage(coverage));
  if (!message) return null;
  return <div className="market-availability">
    <span role="status">{coverage && (coverage.buys || coverage.sells) ?
      <><span className="sr-only">{message}</span><span aria-hidden="true" className="price-counts"><span>Robinhood Chain</span>
        <span>{localize("Buy")} {coverage.buys}/{coverage.total} {localize("· Sell")} {coverage.sells}/{coverage.total}</span></span></> : message}</span>
    {refreshBoard && <button type="button" onClick={refreshBoard} disabled={boardRefreshing} aria-label={localize("Refresh Robinhood Chain prices")}>
      {boardRefreshing ? localize("Checking…") : localize("Refresh")}
    </button>}
  </div>;
}

export function SearchBox({ value, onChange, label, placeholder, id }: {
  value: string; onChange: (next: string) => void; label: string; placeholder: string; id?: string;
}) {
  return <div className="desk-search">
    <Search size={18} aria-hidden="true" />
    <input id={id} type="text" autoComplete="off" aria-label={localize(label)} placeholder={localize(placeholder)}
      value={value} onChange={event => onChange(event.target.value)}
      onKeyDown={e => { if (e.key === 'Escape') onChange(''); }} />
    {value && <button type="button" aria-label={localize("Clear search")} onClick={e => {
      onChange(''); e.currentTarget.parentElement?.querySelector('input')?.focus();
    }}><X size={16}/></button>}
  </div>;
}

export function Filter({ label, value, values, onChange }: {
  label: string; value: string; values: readonly string[]; onChange: (next: string) => void;
}) {
  return <label className="desk-filter">
    <select aria-label={localize(label)} value={value} onChange={event => onChange(event.target.value)}>
      {values.map(option => <option key={option} value={option}>{localize(option)}</option>)}
    </select>
    <ChevronDown size={16} aria-hidden="true" />
  </label>;
}

export function SaveAsset({ ticker, saved, toggle }: { ticker: string; saved: boolean; toggle: (t: string) => void }) {
  return <button className="desk-star" onClick={() => toggle(ticker)}
    aria-label={localize(saved ? 'Remove {ticker} from watchlist' : 'Add {ticker} to watchlist').replace('{ticker}', ticker)}
    aria-pressed={saved}><Star size={19} aria-hidden="true" /></button>;
}
