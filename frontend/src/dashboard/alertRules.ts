import type { Asset, Board, ReferencePrice } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import { oldPrice, referenceStatus } from './priceAvailability';
import { isReference } from './references';

export const alertKey = 'kerb.market-alerts.v1';
export const limit = 32;
export type Condition = 'above' | 'below' | 'gap';
export type PriceAlert = {
  id: string; ticker: string; isin: string; condition: Condition; target: string;
  paused: boolean; after?: string; hit?: { value: string; at: string; read: boolean };
};
export type AlertState = { rules: PriceAlert[]; desktop: boolean };
type Prices = Record<string, ReferencePrice | null | undefined>;
type Observation = { value: Decimal; at: string };

export function targetValue(input: string) {
  if (!/^\d{1,10}(?:\.\d{1,8})?$/.test(input.trim())) return null;
  const d = new Decimal(input.trim());
  return d.isFinite() && d.gt(0) ? d.toFixed() : null;
}

export function parseAlerts(value: string | null): AlertState {
  const empty = { rules: [], desktop: false };
  if (!value || value.length > 32_768) return empty;
  try {
    const data = JSON.parse(value);
    if (!Array.isArray(data?.rules) || data.rules.length > limit) return empty;
    const ids = new Set<string>(), rules: PriceAlert[] = [];
    for (const r of data.rules) {
      if (!r || typeof r.id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(r.id) || ids.has(r.id) ||
          typeof r.ticker !== 'string' || !/^[A-Z0-9.-]{1,12}$/.test(r.ticker) ||
          typeof r.isin !== 'string' || !/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(r.isin) ||
          !['above','below','gap'].includes(r.condition) || typeof r.paused !== 'boolean' ||
          typeof r.target !== 'string' || targetValue(r.target) !== r.target) continue;
      if (r.after !== undefined && (typeof r.after !== 'string' || !Number.isFinite(Date.parse(r.after)))) continue;
      const hit = r.hit;
      if (hit !== undefined && (!hit || typeof hit.value !== 'string' || !/^\d{1,18}(?:\.\d{1,24})?$/.test(hit.value) ||
          typeof hit.read !== 'boolean' || typeof hit.at !== 'string' || !Number.isFinite(Date.parse(hit.at)))) continue;
      ids.add(r.id);
      rules.push({ id: r.id, ticker: r.ticker, isin: r.isin, condition: r.condition, target: r.target, paused: r.paused,
        ...(r.after && { after: r.after }), ...(hit && { hit: { value: hit.value, at: hit.at, read: hit.read } }) });
    }
    return { rules, desktop: data.desktop === true };
  } catch { return empty; }
}

export function needsAlertBoard(assets: Asset[], rules: PriceAlert[]) {
  return rules.some(r => !r.paused && !r.hit && assets.some(a => r.ticker === a.ticker &&
    r.isin === a.isin && a.listings.length > 0));
}

export function alertValue(asset: Asset, condition: Condition, board: Board | null, prices: Prices,
  now: number): Observation | null {
  if (isReference(asset)) {
    const p = prices[asset.ticker];
    if (!p || p.ticker !== asset.ticker || p.stale || p.halted || oldPrice(p.generatedAt, now) ||
        condition === 'gap' || !(Number(p.mid) > 0 && Number.isFinite(Number(p.mid)))) return null;
    return { value: new Decimal(p.mid), at: p.generatedAt };
  }
  if (!board || oldPrice(board.asOf, now)) return null;
  const row = board.rows.find(r => r.ticker === asset.ticker);
  if (!row?.reference || row.error || referenceStatus(row.reference, row.listings, now) ||
    row.listings.some(l => l.flags.includes('REFERENCE_SPREAD'))) return null;
  if (condition !== 'gap') return { value: new Decimal(row.reference.mid), at: row.reference.generatedAt };
  const values = new Map<string, Decimal>();
  for (const l of row.listings) {
    if (!asset.listings.some(a => a.listingId === l.listingId && a.issuer === l.issuer && a.verified) ||
        l.unavailable || !l.buyPerShare || l.flags.some(f => ['IMPACT_HIGH','CORPORATE_ACTION_PENDING','REFERENCE_UNAVAILABLE'].includes(f))) continue;
    const price = new Decimal(l.buyPerShare);
    if (!price.isFinite() || !price.gt(0)) continue;
    values.set(l.issuer, Decimal.min(values.get(l.issuer) ?? price, price));
  }
  if (values.size < 2) return null;
  const low = Decimal.min(...values.values()), high = Decimal.max(...values.values());
  return { value: high.minus(low).mul(100).div(low), at: board.asOf };
}

// Compare with the rule the editor opened, including a pause or hit in another tab.
export function saveAlert(state: AlertState, original: PriceAlert | null, asset: Asset,
  condition: Condition, input: string, now: number, observedAt?: string): AlertState | string {
  const target = targetValue(input);
  if (!target) return 'Enter a positive target with up to 8 decimal places.';
  if (original) {
    const latest = state.rules.find(r => r.id === original.id);
    if (!latest || JSON.stringify(latest) !== JSON.stringify(original)) {
      return 'This alert changed or was removed. Cancel and review your saved alerts.';
    }
  } else if (state.rules.length >= limit) return 'Remove an alert before adding another.';
  if (state.rules.some(r => r.id !== original?.id && r.isin === asset.isin &&
    r.condition === condition && r.target === target)) return 'That target already exists. Choose another value.';

  const fields = { ticker: asset.ticker, isin: asset.isin, condition, target };
  if (!original) {
    const rule = { id: crypto.randomUUID(), ...fields, paused: false };
    return { ...state, rules: [rule, ...state.rules] };
  }
  if (original.ticker === asset.ticker && original.isin === asset.isin &&
    original.condition === condition && original.target === target) return state;

  // Discard a previous hit only for a real edit. Never trigger on a cached reading.
  const cutoff = Math.max(now, ...[observedAt, original.after, original.hit?.at]
    .flatMap(time => time ? [Date.parse(time)] : []));
  const edited = { id: original.id, ...fields, paused: original.paused, after: new Date(cutoff).toISOString() };
  return { ...state, rules: state.rules.map(r => r.id === original.id ? edited : r) };
}

// A manual rearm can run on the next reading, never on the same price event.
export function toggleAlert(rule: PriceAlert): PriceAlert {
  if (!rule.hit) return { ...rule, paused: !rule.paused };
  return { ...rule, after: rule.hit.at, hit: undefined, paused: false };
}

// One shot per activation. Persist the reading so reloading a tab cannot replay it.
export function checkTargets(rules: PriceAlert[], assets: Asset[], board: Board | null, prices: Prices, now: number) {
  const hits: PriceAlert[] = [];
  const next = rules.map(r => {
    if (r.paused || r.hit) return r;
    const asset = assets.find(a => a.ticker === r.ticker && a.isin === r.isin);
    const sample = asset && alertValue(asset, r.condition, board, prices, now);
    if (!sample || (r.after && Date.parse(sample.at) <= Date.parse(r.after))) return r;
    if (!(r.condition === 'below' ? sample.value.lte(r.target) : sample.value.gte(r.target))) return r;
    const match = { ...r, hit: { value: sample.value.toDecimalPlaces(18).toFixed(), at: sample.at, read: false } };
    hits.push(match);
    return match;
  });
  return { rules: hits.length ? next : rules, hits };
}
