import { type Address } from 'viem';
import { ADDR } from '../config/constants';
import type { Listing, PoolRef, TickerEntry, V4PoolKey } from '../config/registry';

export type Side = 'buy' | 'sell';
export type Hop =
  | { kind: 'v3'; fee: number; pool: Address; tokenIn: Address; tokenOut: Address }
  | { kind: 'v4'; key: V4PoolKey; tokenIn: Address; tokenOut: Address };

export interface RoutePlan {
  side: Side;
  listing: Listing;
  tokenIn: Address;
  tokenOut: Address;
  hops: Hop[];
  /** Short human label, e.g. "v3 0.05%" or "v4 0.30% → Ondo StablePair". */
  label: string;
}

const pct = (fee: number) => `${(fee / 10_000).toFixed(2)}%`;

export function enumerateRoutes(t: TickerEntry, listing: Listing, side: Side): RoutePlan[] {
  const rh = t.listings.find((l) => l.issuer === 'robinhood')!;
  const plans: RoutePlan[] = [];
  for (const p of t.usdgPools) {
    const poolLabel = p.venue === 'uniswap-v3' ? `Uniswap v3 ${pct(p.fee)}` : `Uniswap v4 ${pct(p.key.fee)}`;
    if (listing.issuer === 'robinhood') {
      const hop = poolHop(p, side === 'buy' ? ADDR.usdg : rh.address, side === 'buy' ? rh.address : ADDR.usdg);
      plans.push({
        side, listing,
        tokenIn: side === 'buy' ? ADDR.usdg : listing.address,
        tokenOut: side === 'buy' ? listing.address : ADDR.usdg,
        hops: [hop],
        label: poolLabel,
      });
    } else if (listing.issuer === 'ondo') {
      const sp = listing.stablePair.key;
      const hops: Hop[] = side === 'buy'
        ? [poolHop(p, ADDR.usdg, rh.address), { kind: 'v4', key: sp, tokenIn: rh.address, tokenOut: listing.address }]
        : [{ kind: 'v4', key: sp, tokenIn: listing.address, tokenOut: rh.address }, poolHop(p, rh.address, ADDR.usdg)];
      plans.push({
        side, listing,
        tokenIn: side === 'buy' ? ADDR.usdg : listing.address,
        tokenOut: side === 'buy' ? listing.address : ADDR.usdg,
        hops,
        label: side === 'buy' ? `${poolLabel} → Ondo StablePair` : `Ondo StablePair → ${poolLabel}`,
      });
    }
  }
  return plans;
}

function poolHop(p: PoolRef, tokenIn: Address, tokenOut: Address): Hop {
  return p.venue === 'uniswap-v3'
    ? { kind: 'v3', fee: p.fee, pool: p.address, tokenIn, tokenOut }
    : { kind: 'v4', key: p.key, tokenIn, tokenOut };
}

/** Split hops into runs of the same venue version (v3 runs are single hops). */
export function segments(hops: Hop[]): { kind: 'v3' | 'v4'; hops: Hop[] }[] {
  const out: { kind: 'v3' | 'v4'; hops: Hop[] }[] = [];
  for (const h of hops) {
    const last = out[out.length - 1];
    if (last && last.kind === 'v4' && h.kind === 'v4') last.hops.push(h);
    else out.push({ kind: h.kind, hops: [h] });
  }
  return out;
}

export function v4PathKeys(hops: Extract<Hop, { kind: 'v4' }>[]) {
  return hops.map((h) => ({
    intermediateCurrency: h.tokenOut,
    fee: h.key.fee,
    tickSpacing: h.key.tickSpacing,
    hooks: h.key.hooks,
    hookData: '0x' as const,
  }));
}

/** Stable identifier for a route so a build can be matched to the quote it came from. */
export function routeKey(plan: RoutePlan): string {
  return [plan.side, plan.listing.address, ...plan.hops.map((h) => (h.kind === 'v3' ? `v3:${h.pool}` : `v4:${h.key.currency0}:${h.key.currency1}:${h.key.fee}:${h.key.tickSpacing}:${h.key.hooks}`))]
    .join('|').toLowerCase();
}
