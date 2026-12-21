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
import { segments, v4PathKeys, type Hop, type RoutePlan } from './plan';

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

