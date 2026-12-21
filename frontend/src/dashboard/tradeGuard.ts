import { decodeFunctionData, erc20Abi, getAddress } from 'viem';
import type { ApiConfig, Quote, RouteOption, Step } from '../../../src/client';
import { ADDR, RHC_CHAIN_ID, USDG_DECIMALS } from '../../../src/config/constants';
import registryJson from '../../../src/config/registry.rhc.json';
import type { Registry } from '../../../src/config/registry';
import { enumerateRoutes, routeKey } from '../../../src/venues/plan';
import { validateTx, type ValidationIntent } from '../../../src/build/validate';
import { Decimal, applySlippage, feeOf, fromTokenAmount, raw, sharesPerToken, sharesToRaw, toShares, toTokenAmount, type Shares } from '../../../src/normalize/units';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const reject = (): never => { throw new Error('Trade terms do not match the locally verified route and reviewed amounts. Request a fresh quote.'); };

export function assertTradingConfig(config: ApiConfig) {
  if (config.chainId !== RHC_CHAIN_ID || !same(config.router, ADDR.universalRouter) || !same(config.permit2, ADDR.permit2) ||
      !same(config.paymentToken.address, ADDR.usdg) || config.paymentToken.decimals !== USDG_DECIMALS || config.paymentToken.symbol !== 'USDG') reject();
}

export function reviewedIntent(config: ApiConfig, quote: Quote, route: RouteOption, user: string, nowSeconds: number): ValidationIntent {
  assertTradingConfig(config);
  const registry = registryJson as unknown as Registry;
  const ticker = registry.tickers.find(item => item.ticker === quote.ticker);
  const listing = ticker?.listings.find(item => same(item.address, route.token));
  if (registry.chainId !== RHC_CHAIN_ID || !ticker || !listing || !listing.verified ||
      route.listingId.toLowerCase() !== `rhc:${listing.address.toLowerCase()}` || route.issuer !== listing.issuer ||
      route.symbol !== listing.symbol || route.decimals !== listing.decimals) return reject();
  const plans = enumerateRoutes(ticker, listing, quote.side).filter(plan => routeKey(plan) === route.routeKey.toLowerCase());
  if (plans.length !== 1) return reject();
  const plan = plans[0];
  if (!same(route.tokenIn, plan.tokenIn) || !same(route.tokenOut, plan.tokenOut) || route.routeLabel !== plan.label ||
      !same(route.kerbFee.token, ADDR.usdg) || !Number.isInteger(route.kerbFee.bps) || route.kerbFee.bps < 0 || route.kerbFee.bps > 100 ||
      route.kerbFee.bps !== config.fee.bps || (route.kerbFee.bps > 0 && (!route.kerbFee.recipient || !config.fee.recipient || !same(route.kerbFee.recipient, config.fee.recipient))) ||
      !Number.isInteger(quote.slippageBps) || quote.slippageBps < 1 || quote.slippageBps > 500) return reject();

  const amount = new Decimal(quote.amount);
  const multiplier = sharesPerToken(route.sharesPerToken);
  if (!amount.isFinite() || amount.lte(0)) return reject();
  const totalIn = BigInt(route.totalInRaw), swapIn = BigInt(route.swapInRaw), expectedOut = BigInt(route.expectedOutRaw), minOut = BigInt(route.minOutRaw), feeRaw = BigInt(route.kerbFee.raw);
  const expectedInput = quote.side === 'buy' ? fromTokenAmount(amount, USDG_DECIMALS) : sharesToRaw(amount as Shares, listing.decimals, multiplier);
  const expectedFee = feeOf(quote.side === 'buy' ? totalIn : expectedOut, route.kerbFee.bps);
  const expectedMinimum = applySlippage(quote.side === 'buy' ? expectedOut : expectedOut - expectedFee, quote.slippageBps);
  const shares = (value: bigint) => toShares(raw(value), listing.decimals, multiplier).toSignificantDigits(12);
  if (totalIn <= 0n || expectedOut <= 0n || minOut <= 0n || totalIn !== expectedInput || feeRaw !== expectedFee ||
      swapIn !== (quote.side === 'buy' ? totalIn - feeRaw : totalIn) || minOut !== expectedMinimum ||
      !new Decimal(route.kerbFee.usd).eq(toTokenAmount(raw(feeRaw), USDG_DECIMALS)) ||
      !new Decimal(route.expectedShares).eq(shares(quote.side === 'buy' ? expectedOut : totalIn)) ||
      !new Decimal(route.minShares).eq(shares(quote.side === 'buy' ? minOut : totalIn)) ||
      (quote.side === 'sell' && (route.expectedNetUsd === null || route.minNetUsd === null ||
        !new Decimal(route.expectedNetUsd).eq(toTokenAmount(raw(expectedOut - expectedFee), USDG_DECIMALS)) ||
        !new Decimal(route.minNetUsd).eq(toTokenAmount(raw(minOut), USDG_DECIMALS))))) return reject();
  return { chainId: RHC_CHAIN_ID, user: getAddress(user), side: quote.side, plan, totalIn, minOut, feeBps: route.kerbFee.bps, feeRaw,
    feeRecipient: route.kerbFee.bps > 0 ? route.kerbFee.recipient : null, maxDeadlineSeconds: 1800, nowSeconds };
}
export function assertApproval(step: Extract<Step, { kind: 'approve' }>, intent: ValidationIntent) {
  const { tx } = step;
  const decoded = decodeFunctionData({ abi: erc20Abi, data: tx.data });
  if (tx.chainId !== RHC_CHAIN_ID || !same(tx.from, intent.user) || !same(tx.to, intent.plan.tokenIn) || tx.value !== '0' ||
      decoded.functionName !== 'approve' || !same(decoded.args[0], ADDR.permit2) || decoded.args[1] !== intent.totalIn) reject();
}
export function assertPermit(step: Extract<Step, { kind: 'permit' }>, intent: ValidationIntent) {
  const typed = step.typedData, p = typed.message, now = intent.nowSeconds;
  if (typed.domain.name !== 'Permit2' || typed.domain.chainId !== RHC_CHAIN_ID || !same(typed.domain.verifyingContract, ADDR.permit2) ||
      typed.primaryType !== 'PermitSingle' || !same(p.details.token, intent.plan.tokenIn) || !same(p.spender, ADDR.universalRouter) ||
      BigInt(p.details.amount) !== intent.totalIn || intent.totalIn >= 2n ** 160n || !Number.isSafeInteger(p.details.nonce) || p.details.nonce < 0 || p.details.nonce >= 2 ** 48 ||
      !Number.isSafeInteger(p.details.expiration) || p.details.expiration <= now || p.details.expiration > now + 1800 ||
      BigInt(p.sigDeadline) <= BigInt(now) || BigInt(p.sigDeadline) > BigInt(now + 1800)) reject();
}
export function assertSwap(step: Extract<Step, { kind: 'swap' }>, intent: ValidationIntent) {
  const tx = step.tx;
  if (!same(tx.from, intent.user)) reject();
  validateTx({ chainId: tx.chainId, to: tx.to, value: BigInt(tx.value), data: tx.data }, intent);
}
