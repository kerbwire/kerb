/**
 * Read-only mainnet checks: one $1 reference buy and a paired sell for every configured path.
 * State overrides give a throwaway signer a simulated balance and allowance. Nothing is broadcast.
 */
import { parseEther, parseUnits } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { rhcClient } from '../src/chain/clients';
import { tokenOverride } from '../src/chain/overrides';
import { ADDR, RHC_CHAIN_ID, USDG_DECIMALS } from '../src/config/constants';
import { effectiveFeeBps, env } from '../src/config/env';
import { enabledTickers } from '../src/config/registry';
import { encodeSwap, permitTypedData, type PermitSingle } from '../src/build/encode';
import { validateTx } from '../src/build/validate';
import { enumerateRoutes, routeKey, type RoutePlan } from '../src/venues/plan';
import { quotePlan } from '../src/venues/routes';
import { applySlippage, feeOf } from '../src/normalize/units';

const client = rhcClient();
const account = privateKeyToAccount(generatePrivateKey());
const user = account.address;
const feeBps = effectiveFeeBps();
const feeRecipient = feeBps > 0 ? env().KERB_FEE_RECIPIENT ?? null : null;
const slippageBps = env().DEFAULT_SLIPPAGE_BPS;
const usdg = parseUnits('1', USDG_DECIMALS);
const gasBalance = parseEther('1');
let passed = 0, failed = 0;

async function simulate(plan: RoutePlan, totalIn: bigint): Promise<bigint | null> {
  const label = `${plan.side} ${plan.listing.symbol} via ${plan.label}`;
  let stage = 'quote';
  try {
    const side = plan.side;
    const swapIn = side === 'buy' ? totalIn - feeOf(totalIn, feeBps) : totalIn;
    const { amountOut } = await quotePlan(plan, swapIn);
    const feeRaw = feeOf(side === 'buy' ? totalIn : amountOut, feeBps);
    const minOut = applySlippage(side === 'buy' ? amountOut : amountOut - feeRaw, slippageBps);
    if (minOut <= 0n) throw new Error('minimum output rounds to zero');
    stage = 'prepare and validate calldata';
    const now = Math.floor(Date.now() / 1000);
    const permit: PermitSingle = {
      details: { token: plan.tokenIn, amount: totalIn, expiration: now + 1800, nonce: 0 },
      spender: ADDR.universalRouter, sigDeadline: BigInt(now + 1800),
    };
    const signature = await account.signTypedData(permitTypedData(permit));
    const { data } = encodeSwap({
      side, user, plan, totalIn, swapIn, minOut, feeBps, feeRaw, feeRecipient,
      deadline: BigInt(now + 600), permit: { permit, signature },
    });
    validateTx({ chainId: RHC_CHAIN_ID, to: ADDR.universalRouter, value: 0n, data }, {
      chainId: RHC_CHAIN_ID, user, side, plan, totalIn, minOut, feeBps, feeRaw, feeRecipient, maxDeadlineSeconds: 1800, nowSeconds: now,
    });
    stage = 'read token layout for simulation';
    const state = await tokenOverride(client, plan.tokenIn, user, totalIn, [{ spender: ADDR.permit2, amount: totalIn }]);
    stage = 'execute eth_call';
    await client.call({
      account: user, to: ADDR.universalRouter, data, value: 0n,
      stateOverride: [state, { address: user, balance: gasBalance }],
    });
    console.log(`✓ ${label}: min out ${minOut}`);
    passed++;
    return minOut;
  } catch {
    console.error(`✗ ${label}: ${stage} failed`);
    failed++;
    return null;
  }
}

for (const ticker of enabledTickers()) {
  for (const listing of ticker.listings) {
    const buys = enumerateRoutes(ticker, listing, 'buy');
    const sells = new Map(enumerateRoutes(ticker, listing, 'sell').map(plan => [routeKey(plan), plan]));
    if (!listing.verified || !buys.length || buys.length !== sells.size) {
      console.error(`✗ ${listing.symbol}: no complete set of verified buy/sell paths`);
      failed++;
      continue;
    }
    for (const buy of buys) {
      const sell = sells.get(routeKey({ ...buy, side: 'sell', hops: [...buy.hops].reverse() }));
      const bought = await simulate(buy, usdg);
      if (sell && bought !== null) await simulate(sell, bought);
      else {
        console.error(`✗ sell ${listing.symbol} via ${buy.label}: no verified paired input or route`);
        failed++;
      }
    }
  }
}

console.log(`${passed} simulations passed, ${failed} checks failed (read only)`);
process.exitCode = failed || !passed ? 1 : 0;
