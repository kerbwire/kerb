/**
 * Route plans and on-chain quoting against Uniswap's deployed quoters (no API key).
 *
 * Route shapes (MVP, same chain, USDG only):
 *   Robinhood listing  buy:  USDG -> RH token           (one v3 or v4 pool)
 *                      sell: RH token -> USDG
 *   Ondo listing       buy:  USDG -> RH token -> Ondo   (v4 pool, then the Ondo StablePair; one v4 multi-hop swap)
 *                      sell: Ondo -> RH token -> USDG
 * Only pools listed in the verified registry are used.
 */
import { type Address } from 'viem';
import { rhcClient } from '../chain/clients';
import { v3QuoterV2Abi, v4QuoterAbi } from '../chain/abis';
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
      // USDG <-> RH token on a v3 or v4 pool, then the Ondo StablePair (v4). A v3 first hop makes a mixed route.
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

export interface RawQuote { amountOut: bigint; gasEstimate: bigint }

/** Exact-input quote for a whole plan. Throws if the quoter reverts (no liquidity, paused hook, etc.). */
export async function quotePlan(plan: RoutePlan, amountIn: bigint): Promise<RawQuote> {
  const c = rhcClient();
  if (plan.hops.every((h) => h.kind === 'v3')) {
    if (plan.hops.length !== 1) throw new Error('multi-hop v3 not supported');
    const h = plan.hops[0] as Extract<Hop, { kind: 'v3' }>;
    const { result } = await c.simulateContract({
      address: ADDR.v3QuoterV2, abi: v3QuoterV2Abi, functionName: 'quoteExactInputSingle',
      args: [{ tokenIn: h.tokenIn, tokenOut: h.tokenOut, amountIn, fee: h.fee, sqrtPriceLimitX96: 0n }],
    });
    return { amountOut: result[0], gasEstimate: result[3] };
  }
  if (plan.hops.every((h) => h.kind === 'v4')) {
    return quoteV4(plan.tokenIn, plan.hops as Extract<Hop, { kind: 'v4' }>[], amountIn);
  }
  // Mixed route: quote each segment in order, feeding one segment's output into the next.
  let amount = amountIn, gas = 0n;
  for (const seg of segments(plan.hops)) {
    const q = seg.kind === 'v3' ? await quoteV3(seg.hops[0] as Extract<Hop, { kind: 'v3' }>, amount) : await quoteV4(seg.hops[0].tokenIn, seg.hops as Extract<Hop, { kind: 'v4' }>[], amount);
    amount = q.amountOut; gas += q.gasEstimate;
    if (amount === 0n) break;
  }
  return { amountOut: amount, gasEstimate: gas };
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

async function quoteV3(h: Extract<Hop, { kind: 'v3' }>, amountIn: bigint): Promise<RawQuote> {
  const { result } = await rhcClient().simulateContract({
    address: ADDR.v3QuoterV2, abi: v3QuoterV2Abi, functionName: 'quoteExactInputSingle',
    args: [{ tokenIn: h.tokenIn, tokenOut: h.tokenOut, amountIn, fee: h.fee, sqrtPriceLimitX96: 0n }],
  });
  return { amountOut: result[0], gasEstimate: result[3] };
}

async function quoteV4(currencyIn: Address, hops: Extract<Hop, { kind: 'v4' }>[], amountIn: bigint): Promise<RawQuote> {
  const { result } = await rhcClient().simulateContract({
    address: ADDR.v4Quoter, abi: v4QuoterAbi, functionName: 'quoteExactInput',
    args: [{ exactCurrency: currencyIn, path: v4PathKeys(hops), exactAmount: amountIn }],
  });
  return { amountOut: result[0], gasEstimate: result[1] };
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
