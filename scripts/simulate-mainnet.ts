/**
 * End-to-end simulation against LIVE Robinhood Chain state, with nothing broadcast:
 *   quote -> intent -> Permit2 signature (throwaway key) -> encode -> independent validation -> eth_call execute()
 * from the throwaway address, with state overrides giving it the input token balance and the ERC-20 approval to
 * Permit2. A successful call means the deployed Universal Router accepted Kerb's exact calldata and every minimum
 * (amountOutMinimum / TAKE_ALL / SWEEP) and the fee transfer held on current pools.
 *
 *   bun scripts/simulate-mainnet.ts                # all enabled tickers, buy $50 and sell of what that bought
 */
import { encodeFunctionData, parseEther, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { rhcClient } from '../src/chain/clients';
import { tokenOverride } from '../src/chain/overrides';
import { ADDR, RHC_CHAIN_ID } from '../src/config/constants';
import { env } from '../src/config/env';
import { enabledTickers } from '../src/config/registry';
import { getQuote, type RouteOption } from '../src/quote/engine';
import { encodeSwap, permitTypedData, type PermitSingle } from '../src/build/encode';
import { validateTx } from '../src/build/validate';
import { planFromOption } from '../src/build/builder';
import { enumerateRoutes, quotePlan, routeKey } from '../src/venues/routes';
import { listingId } from '../src/config/registry';
import { applySlippage, feeOf } from '../src/normalize/units';
import { parseUnits } from 'viem';

const c = rhcClient();
const account = privateKeyToAccount(generatePrivateKey());
const user = account.address;
let passed = 0, failed = 0;

async function simulate(opt: RouteOption, side: 'buy' | 'sell', label: string) {
  const plan = planFromOption(opt);
  const now = Math.floor(Date.now() / 1000);
  const totalIn = BigInt(opt.totalInRaw);
  const permit: PermitSingle = {
    details: { token: plan.tokenIn, amount: totalIn, expiration: now + 1800, nonce: 0 },
    spender: ADDR.universalRouter,
    sigDeadline: BigInt(now + 1800),
  };
  const signature = await account.signTypedData(permitTypedData(permit) as any);
  const intent = {
    side, user, plan, totalIn, swapIn: BigInt(opt.swapInRaw), minOut: BigInt(opt.minOutRaw),
    feeBps: opt.kerbFee.bps, feeRaw: BigInt(opt.kerbFee.raw), feeRecipient: env().KERB_FEE_RECIPIENT ?? null,
    deadline: BigInt(now + 600), permit: { permit, signature },
  };
  const { data } = encodeSwap(intent);
  validateTx({ chainId: RHC_CHAIN_ID, to: ADDR.universalRouter, value: 0n, data }, {
    chainId: RHC_CHAIN_ID, user, side, plan, totalIn, minOut: intent.minOut, feeBps: intent.feeBps, feeRaw: intent.feeRaw,
    feeRecipient: intent.feeRecipient, maxDeadlineSeconds: 1800, nowSeconds: now,
  });
  const override = await tokenOverride(c, plan.tokenIn, user, totalIn, [{ spender: ADDR.permit2, amount: totalIn }]);
  try {
    await c.call({
      account: user, to: ADDR.universalRouter, data, value: 0n,
      stateOverride: [override, { address: user, balance: parseEther('1') }],
    });
    const gas = await c.estimateGas({
      account: user, to: ADDR.universalRouter, data, value: 0n,
      stateOverride: [override, { address: user, balance: parseEther('1') }],
    }).catch(() => null);
    console.log(`  ✓ ${label} ${opt.symbol} via ${opt.routeLabel}: executes (gas ${gas ?? 'n/a'}), min out ${opt.minOutRaw}`);
    passed++;
  } catch (e: any) {
    console.log(`  ✗ ${label} ${opt.symbol} via ${opt.routeLabel}: ${e.shortMessage ?? e.message}`);
    failed++;
  }
}

for (const t of enabledTickers()) {
  console.log(`\n${t.ticker}`);
  const buy = await getQuote({ ticker: t.ticker, side: 'buy', amount: '50' });
  for (const r of buy.routes) await simulate(r, 'buy', 'buy  $50');
  const shares = buy.routes[0] ? (Number(buy.routes[0].minShares) * 0.98).toFixed(6) : null;
  if (!shares) continue;
  const sell = await getQuote({ ticker: t.ticker, side: 'sell', amount: shares });
  for (const r of sell.routes) await simulate(r, 'sell', `sell ${shares} sh`);
}
// Mixed v3 -> v4 routes (USDG -v3-> RH token -v4 StablePair-> Ondo token, and back), exercised directly so they are
// covered even when a v4-only route ranks best.
console.log('\nMixed v3/v4 Ondo routes');
for (const t of enabledTickers()) {
  const ondo = t.listings.find((l) => l.issuer === 'ondo' && l.verified);
  if (!ondo) continue;
  for (const plan of enumerateRoutes(t, ondo, 'buy').filter((p) => p.hops[0].kind === 'v3')) {
    const usd = parseUnits('50', 6);
    const fee = feeOf(usd, env().KERB_FEE_BPS);
    const q = await quotePlan(plan, usd - fee).catch(() => null);
    if (!q || q.amountOut === 0n) { console.log(`  - ${ondo.symbol} ${plan.label}: no quote`); continue; }
    const opt = fakeOption(plan, usd, usd - fee, applySlippage(q.amountOut, 50), fee);
    await simulate(opt, 'buy', 'buy  $50');
    const sellPlan = enumerateRoutes(t, ondo, 'sell').find((p) => routeKey(p) === routeKey(plan).replace(/^buy/, 'sell') || (p.hops[1]?.kind === 'v3' && (p.hops[1] as any).fee === (plan.hops[0] as any).fee));
    if (!sellPlan) continue;
    const tokens = applySlippage(q.amountOut, 200);
    const sq = await quotePlan(sellPlan, tokens).catch(() => null);
    if (!sq || sq.amountOut === 0n) { console.log(`  - ${ondo.symbol} ${sellPlan.label}: no sell quote`); continue; }
    const net = sq.amountOut - feeOf(sq.amountOut, env().KERB_FEE_BPS);
    await simulate(fakeOption(sellPlan, tokens, tokens, applySlippage(net, 50), 0n), 'sell', 'sell');
  }
}

function fakeOption(plan: ReturnType<typeof enumerateRoutes>[number], totalIn: bigint, swapIn: bigint, minOut: bigint, fee: bigint) {
  return {
    listingId: listingId(plan.listing), routeKey: routeKey(plan), symbol: plan.listing.symbol, routeLabel: plan.label,
    totalInRaw: totalIn.toString(), swapInRaw: swapIn.toString(), minOutRaw: minOut.toString(),
    kerbFee: { bps: env().KERB_FEE_BPS, raw: fee.toString() },
  } as unknown as RouteOption;
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
