import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { createKerbClient, type Asset, type ReferenceCatalog, type ReferencePrice } from '../../../src/client';
import { oldPrice } from './priceAvailability';
import { cleanSymbol } from '../../../src/markets/model';

export type { ReferencePrice };
export type ReferenceAsset = Asset & { referenceOnly: true; listings: [] };
export function isReference(asset?: Asset): asset is ReferenceAsset {
  return !!asset && 'referenceOnly' in asset && asset.referenceOnly === true && asset.listings.length === 0;
}

export function referenceAssets(native: Asset[], directory?: ReferenceCatalog): ReferenceAsset[] {
  if (!directory) return [];
  const blocked = new Set(native.flatMap(a => [
    a.ticker, a.isin, ...a.listings.map(l => l.symbol), a.ticker + 'ON', a.ticker + 'X',
  ]).map(t => t.toUpperCase()));
  return directory.tickers.filter(a => !blocked.has(a.ticker) && !blocked.has(a.isin))
    .map(({ ticker, name, isin }) => ({ ticker, name, isin, listings: [], referenceOnly: true }));
}

export function findReference(assets: ReferenceAsset[], query: string | null) {
  const key = cleanSymbol(query || '');
  if (!key) return;
  return assets.find(a => a.ticker === key) ?? assets.find(a => a.name.toUpperCase() === key || a.isin === key);
}

type Feed = {
  prices: Record<string, ReferencePrice | null | undefined>;
  pending: boolean;
  failed: boolean;
  refresh: () => void;
};
export const ReferenceContext = createContext<Feed>({ prices: {}, pending: false, failed: false, refresh: () => {} });
export function useReferencePrices(tickers: string[]) {
  const feed = useContext(ReferenceContext);
  return { ...feed, prices: Object.fromEntries(tickers.map(t => [t, feed.prices[t]])) };
}

const client = createKerbClient();
export function useReferenceCatalog(enabled: boolean) {
  const [catalog, setCatalog] = useState<ReferenceCatalog>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const refresh = useCallback(() => retry(n => n + 1), []);
  const [time, setTime] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let request: AbortController | undefined;
    async function load() {
      if (!active || request || document.hidden) return;
      const controller = new AbortController();
      request = controller;
      setPending(true);
      const timeout = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const result = await client.referenceCatalog(controller.signal);
        if (active) {
          setCatalog(result);
          setFailed(false);
        }
      } catch {
        // Retain names so a saved symbol stays reachable. Never present old prices as current.
        if (active) setFailed(true);
      } finally {
        window.clearTimeout(timeout);
        request = undefined;
        if (active) {
          setTime(Date.now());
          setPending(false);
        }
      }
    }
    function visible() { setTime(Date.now()); void load(); }
    void load();
    const timer = window.setInterval(load, 30_000);
    const age = window.setInterval(() => { if (!document.hidden) setTime(Date.now()); }, 10_000);
    document.addEventListener('visibilitychange', visible);
    return () => {
      active = false;
      request?.abort();
      window.clearInterval(timer);
      window.clearInterval(age);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [enabled, attempt]);
  const data = enabled ? catalog : undefined;
  const feed = useMemo<Feed>(() => {
    const prices: Feed['prices'] = Object.create(null);
    for (const row of data?.tickers ?? []) {
      const p = row.price;
      prices[row.ticker] = p && {
        ...p, stale: failed || p.stale || oldPrice(p.generatedAt, time),
      };
    }
    return { prices, refresh, pending: enabled && pending, failed: enabled && failed };
  }, [data, time, refresh, enabled, pending, failed]);
  return { data, feed };
}
