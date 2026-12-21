import type { Board } from '../../src/client';
import { cleanSymbol } from '../../src/markets/model.ts';

export type TrackedBuild = { id: string; txHash?: string; approvalHash?: string; pending?: 'approval' | 'swap' };

// Match exact catalog data even when the slower price board hasn't arrived.
export function findAsset<T extends { ticker: string; name?: string; listings?: { symbol: string }[] }>(
  assets: T[], term: string | null,
): T | undefined {
  const key = cleanSymbol(term ?? '');
  if (!key) return;
  return assets.find(asset => asset.ticker.toUpperCase() === key)
    ?? assets.find(asset => asset.name?.toUpperCase() === key ||
      asset.listings?.some(listing => listing.symbol.toUpperCase() === key));
}

export function boardRow(board: Board | null, ticker: string) {
  return board?.rows.find(row => row.ticker.toUpperCase() === ticker.toUpperCase());
}

export function decimal(value: string | null | undefined) {
  if (value == null || !/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(value)) return '—';
  const [mantissa, exponent] = value.split(/e/i);
  const [whole, fraction] = mantissa.split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? `.${fraction}` : '') + (exponent === undefined ? '' : `e${exponent}`);
}

export function rawUnits(value: string, decimals: number) {
  if (!/^\d+$/.test(value) || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return '—';
  const padded = value.padStart(decimals + 1, '0');
  if (!decimals) return decimal(padded);
  const fraction = padded.slice(-decimals).replace(/0+$/, '');
  return decimal(padded.slice(0, -decimals) + (fraction ? `.${fraction}` : ''));
}

export function age(timestamp: string | null | undefined, now = Date.now()) {
  if (!timestamp) return 'time unavailable';
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) return 'time unavailable';
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  return `${new Date(time).toLocaleString()} · ${seconds}s ago`;
}

export function errorMessage(error: unknown) {
  if (!(error instanceof Error)) return 'The service is unavailable. Please try again.';
  return 'code' in error && typeof error.code === 'string' ? `${error.code}: ${error.message}` : error.message;
}

export function exportRecord(record: unknown, id: string) {
  const blob = new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `kerb-${id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
