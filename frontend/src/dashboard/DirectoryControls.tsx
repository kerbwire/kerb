import { useContext } from 'react';
import { isReference, ReferenceContext } from './references';
import { ChevronDown, Search, Star, X } from 'lucide-react';
import type { Asset, Board } from '../../../src/client';
import { extraAssets } from '../../../src/markets/model';
import { boardRow } from '../live';
import { issuerName, referencePriceLabel } from './presentation';

export type DirectoryProps = {
  assets: Asset[]; board: Board | null; boardError: string; boardLoading: boolean;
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

export function ReferenceMark({ asset, board, boardLoading }: Pick<DirectoryProps,'board'|'boardLoading'> & { asset: Asset }) {
  const feed = useContext(ReferenceContext);
  if (isReference(asset)) {
    const p = feed.prices[asset.ticker];
    if (!p || p.ticker !== asset.ticker) return <span className="desk-missing" aria-label="Reference price unavailable">—</span>;
    if (p.halted || p.stale) return <small>{p.halted ? 'Halted' : 'Stale'}</small>;
    const label = 'Robinhood reference price · $' + p.mid + ' · ' + p.generatedAt;
    return <span className="desk-price" title={label} aria-label={label}>${prices.format(Number(p.mid))}</span>;
  }
  if (extraMarket(asset)) return <small>View quotes</small>;
  const r = boardRow(board, asset.ticker)?.reference;
  if (!r) return <span className="desk-missing" aria-label={boardLoading ? 'Loading prices' : 'Reference price unavailable'}>
    {boardLoading ? <span className="price-placeholder" /> : '—'}
  </span>;
  const source = referencePriceLabel(r.source) + ' · $' + r.mid + ' · ' + r.generatedAt;
  return <span className="desk-price" title={source} aria-label={source}>${prices.format(Number(r.mid))}</span>;
}

export function SearchBox({ value, onChange, label, placeholder, id }: {
  value: string; onChange: (next: string) => void; label: string; placeholder: string; id?: string;
}) {
  return <div className="desk-search">
    <Search size={18} aria-hidden="true" />
    <input id={id} type="text" autoComplete="off" aria-label={label} placeholder={placeholder}
      value={value} onChange={event => onChange(event.target.value)}
      onKeyDown={e => { if (e.key === 'Escape') onChange(''); }} />
    {value && <button type="button" aria-label="Clear search" onClick={e => {
      onChange(''); e.currentTarget.parentElement?.querySelector('input')?.focus();
    }}><X size={16}/></button>}
  </div>;
}

export function Filter({ label, value, values, onChange }: {
  label: string; value: string; values: readonly string[]; onChange: (next: string) => void;
}) {
  return <label className="desk-filter">
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {values.map(option => <option key={option} value={option}>{option}</option>)}
    </select>
    <ChevronDown size={16} aria-hidden="true" />
  </label>;
}

export function SaveAsset({ ticker, saved, toggle }: { ticker: string; saved: boolean; toggle: (t: string) => void }) {
  return <button className="desk-star" onClick={() => toggle(ticker)}
    aria-label={saved ? 'Remove ' + ticker + ' from watchlist' : 'Add ' + ticker + ' to watchlist'}
    aria-pressed={saved}><Star size={19} aria-hidden="true" /></button>;
}
