/**
 * Independent transaction validator. Decodes Universal Router calldata (whoever built it) and refuses anything that
 * does not match the approved intent: chain, router, value, deadline, command set and order, tokens, pools,
 * spending cap, recipients, minimum out and fee. It does not trust the encoder; tests feed it tampered payloads.
 *
 * Accepted shapes (route = one or two segments, a segment being one v3 hop or a run of v4 hops):
 *   [PERMIT2_PERMIT] [PERMIT2_TRANSFER_FROM fee (buy)] <segment swaps in route order> [PAY_PORTION fee (sell)] [SWEEP (sell)]
 * Between segments, value moves through the router only: the first segment outputs to the router and the next one
 * spends the router's whole balance (v3 CONTRACT_BALANCE / v4 SETTLE from router + OPEN_DELTA).
 */
import { decodeAbiParameters, decodeFunctionData, getAddress, hexToBytes, type Address, type Hex } from 'viem';
import { ADDR, ADDRESS_THIS, CMD, MSG_SENDER, RHC_CHAIN_ID, V4_ACTION } from '../config/constants';
import { universalRouterAbi } from '../chain/abis';
import { exactInputParamsAbi, CONTRACT_BALANCE, OPEN_DELTA } from './encode';
import { segments, type Hop, type RoutePlan } from '../venues/routes';

export interface ValidationIntent {
  chainId: number;
  user: Address;
  side: 'buy' | 'sell';
  plan: RoutePlan;
  /** Max raw tokenIn that may leave the wallet (permit cap). */
  totalIn: bigint;
  /** Minimum the user must receive (buy: tokenOut; sell: net USDG). */
  minOut: bigint;
  feeBps: number;
  feeRaw: bigint;
  feeRecipient: Address | null;
  maxDeadlineSeconds: number;
  nowSeconds: number;
}

export class ValidationError extends Error {
  constructor(public code: string, message: string) { super(`${code}: ${message}`); }
}

const fail = (code: string, msg: string): never => { throw new ValidationError(code, msg); };
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export interface DecodedPlan {
  commands: number[];
  deadline: bigint;
  pulledFromUser: bigint;
  feePaid: bigint;
  feeBips: number | null;
  userMinOut: bigint;
}

export function validateTx(tx: { chainId: number; to: Address; value: bigint; data: Hex }, intent: ValidationIntent): DecodedPlan {
  if (tx.chainId !== RHC_CHAIN_ID || intent.chainId !== RHC_CHAIN_ID) fail('WRONG_CHAIN', `chain ${tx.chainId}`);
  if (!eq(tx.to, ADDR.universalRouter)) fail('WRONG_ROUTER', `to ${tx.to}`);
  if (tx.value !== 0n) fail('NONZERO_VALUE', 'native value must be 0');

  let decoded;
  try { decoded = decodeFunctionData({ abi: universalRouterAbi, data: tx.data }); } catch { return fail('UNDECODABLE', 'not a Universal Router execute call'); }
  if (decoded.functionName !== 'execute' || decoded.args.length !== 3) fail('NO_DEADLINE', 'execute must carry a deadline');
  const [commandsHex, inputs, deadline] = decoded.args as [Hex, Hex[], bigint];
  if (deadline <= BigInt(intent.nowSeconds) || deadline > BigInt(intent.nowSeconds + intent.maxDeadlineSeconds)) fail('BAD_DEADLINE', `deadline ${deadline}`);

  const commands = Array.from(hexToBytes(commandsHex));
  if (commands.length !== inputs.length) fail('MALFORMED', 'commands/inputs length mismatch');

  const { plan, user, side } = intent;
  const segs = segments(plan.hops);
  if (segs.length > 2) fail('PATH', 'at most two route segments');
  let segIdx = 0;
  let permitSeen = false, sweepSeen = false;
  let pulled = 0n, feePaid = 0n, feeBips: number | null = null, userMinOut = 0n;

  commands.forEach((raw, i) => {
    if (raw & 0x80) fail('ALLOW_REVERT', 'commands may not be allowed to revert');
    const input = inputs[i];
    const swapsDone = segIdx;
    switch (raw) {
      case CMD.PERMIT2_PERMIT: {
        if (permitSeen || swapsDone) fail('COMMAND_ORDER', 'one permit, before the swap');
        permitSeen = true;
        const [p] = decodeAbiParameters([{ type: 'tuple', components: [
          { name: 'details', type: 'tuple', components: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint160' }, { name: 'expiration', type: 'uint48' }, { name: 'nonce', type: 'uint48' }] },
          { name: 'spender', type: 'address' }, { name: 'sigDeadline', type: 'uint256' }] }, { type: 'bytes' }], input) as any;
        if (!eq(p.details.token, plan.tokenIn)) fail('PERMIT_TOKEN', `permit token ${p.details.token}`);
        if (!eq(p.spender, ADDR.universalRouter)) fail('PERMIT_SPENDER', `spender ${p.spender}`);
        if (p.details.amount > intent.totalIn) fail('PERMIT_CAP', `permit ${p.details.amount} > cap ${intent.totalIn}`);
        if (Number(p.details.expiration) <= intent.nowSeconds || Number(p.details.expiration) > intent.nowSeconds + intent.maxDeadlineSeconds ||
            p.sigDeadline <= BigInt(intent.nowSeconds) || p.sigDeadline > BigInt(intent.nowSeconds + intent.maxDeadlineSeconds)) fail('PERMIT_EXPIRY', 'permit validity outside the approved window');
        break;
      }
      case CMD.PERMIT2_TRANSFER_FROM: {
        if (side !== 'buy' || swapsDone) fail('UNEXPECTED_TRANSFER', 'transfers only allowed for the buy-side fee, before the swap');
        const [token, recipient, amount] = decodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint160' }], input);
        if (!eq(token, ADDR.usdg)) fail('FEE_TOKEN', `fee token ${token}`);
        if (!intent.feeRecipient || !eq(recipient, intent.feeRecipient)) fail('FEE_RECIPIENT', `fee recipient ${recipient}`);
        if (amount !== intent.feeRaw) fail('FEE_AMOUNT', `fee ${amount} != disclosed ${intent.feeRaw}`);
        feePaid += amount; pulled += amount;
        break;
      }
      case CMD.V3_SWAP_EXACT_IN: {
        const seg = segs[segIdx];
        if (!seg) fail('MULTIPLE_SWAPS', 'more swaps than route segments');
        if (seg.kind !== 'v3') fail('POOL_NOT_ALLOWED', `segment ${segIdx} is not a v3 hop`);
        const first = segIdx === 0, last = segIdx === segs.length - 1;
        const [recipient, amountIn, amountOutMin, path, payerIsUser, hopMins] = decodeAbiParameters(
          [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bool' }, { type: 'uint256[]' }], input);
        if (hopMins.length !== 0) fail('MALFORMED', 'unexpected per-hop limits');
        const pb = hexToBytes(path);
        if (pb.length !== 43) fail('PATH', 'only single-hop v3 paths');
        const h = seg.hops[0] as Extract<Hop, { kind: 'v3' }>;
        const tIn = getAddress(bytesHex(pb.slice(0, 20))), fee = (pb[20] << 16) | (pb[21] << 8) | pb[22], tOut = getAddress(bytesHex(pb.slice(23, 43)));
        if (!eq(tIn, h.tokenIn) || !eq(tOut, h.tokenOut)) fail('PATH_TOKENS', `${tIn}->${tOut}`);
        if (fee !== h.fee) fail('POOL_NOT_ALLOWED', `v3 fee ${fee}`);
        if (first) {
          if (!payerIsUser) fail('PAYER', 'first leg must be paid by the user');
          pulled += amountIn;
        } else if (payerIsUser || amountIn !== CONTRACT_BALANCE) {
          fail('PAYER', 'later legs must spend only the router balance');
        }
        // Output: straight to the user only on the final leg of a buy; otherwise to the router.
        if (side === 'buy' && last) {
          if (!eq(recipient, user) && !eq(recipient, MSG_SENDER)) fail('RECIPIENT_MISMATCH', `swap output to ${recipient}`);
          userMinOut = amountOutMin;
        } else if (!eq(recipient, ADDRESS_THIS)) {
          fail('RECIPIENT_MISMATCH', 'intermediate and sell output must go to the router');
        }
        segIdx++;
        break;
      }
      case CMD.V4_SWAP: {
        const seg = segs[segIdx];
        if (!seg) fail('MULTIPLE_SWAPS', 'more swaps than route segments');
        if (seg.kind !== 'v4') fail('POOL_NOT_ALLOWED', `segment ${segIdx} is not a v4 run`);
        const first = segIdx === 0, last = segIdx === segs.length - 1;
        const segIn = seg.hops[0].tokenIn, segOut = seg.hops[seg.hops.length - 1].tokenOut;
        const [actionsHex, params] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], input);
        const actions = Array.from(hexToBytes(actionsHex));
        if (actions.length !== params.length) fail('MALFORMED', 'actions/params mismatch');
        const expectedActions = first
          ? [V4_ACTION.SWAP_EXACT_IN, V4_ACTION.SETTLE_ALL, side === 'buy' && last ? V4_ACTION.TAKE_ALL : V4_ACTION.TAKE]
          : [V4_ACTION.SETTLE, V4_ACTION.SWAP_EXACT_IN, side === 'buy' && last ? V4_ACTION.TAKE_ALL : V4_ACTION.TAKE];
        if (actions.length !== expectedActions.length || actions.some((action, index) => action !== expectedActions[index])) fail('ACTION_ORDER', 'unexpected v4 action sequence');
        let swapIn: bigint | null = null, settled = false, taken = false, routerFunded = false;
        actions.forEach((a, j) => {
          const p = params[j];
          if (a === V4_ACTION.SETTLE) {
            // Only for a later segment: pay the pool from the router's balance of the intermediate token.
            const [cur, amount, payerIsUser] = decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'bool' }], p);
            if (first || payerIsUser || amount !== CONTRACT_BALANCE || !eq(cur, segIn)) fail('SETTLE_SOURCE', 'settle must spend the router balance of the intermediate token');
            routerFunded = true; settled = true;
          } else if (a === V4_ACTION.SWAP_EXACT_IN) {
            const [ep] = decodeAbiParameters([exactInputParamsAbi], p) as any;
            if (!eq(ep.currencyIn, segIn)) fail('PATH_TOKENS', `currencyIn ${ep.currencyIn}`);
            if (ep.path.length !== seg.hops.length) fail('PATH', 'hop count differs from the approved route');
            ep.path.forEach((pk: any, k: number) => {
              const h = seg.hops[k] as Extract<Hop, { kind: 'v4' }>;
              if (!eq(pk.intermediateCurrency, h.tokenOut) || pk.fee !== h.key.fee || pk.tickSpacing !== h.key.tickSpacing || !eq(pk.hooks, h.key.hooks)) fail('POOL_NOT_ALLOWED', `hop ${k}`);
              if (pk.hookData !== '0x') fail('HOOK_DATA', 'hook data not allowed');
            });
            if (ep.minHopPriceX36.length) fail('MALFORMED', 'unexpected per-hop limits');
            if (first) {
              if (ep.amountIn === OPEN_DELTA) fail('PAYER', 'first leg must state its input');
              swapIn = ep.amountIn;
            } else {
              if (!routerFunded || ep.amountIn !== OPEN_DELTA) fail('PAYER', 'later legs must spend only the router balance');
            }
            if (side === 'buy' && last && ep.amountOutMinimum > userMinOut) userMinOut = ep.amountOutMinimum;
          } else if (a === V4_ACTION.SETTLE_ALL) {
            if (!first) fail('SETTLE_SOURCE', 'only the first leg is paid by the user');
            const [cur, max] = decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], p);
            if (!eq(cur, segIn)) fail('SETTLE_TOKEN', `${cur}`);
            if (swapIn === null || max !== swapIn) fail('SETTLE_AMOUNT', 'settle must equal swap input');
            settled = true;
          } else if (a === V4_ACTION.TAKE_ALL) {
            if (!(side === 'buy' && last)) fail('TAKE_RECIPIENT', 'only the final leg of a buy pays the user directly');
            const [cur, min] = decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], p);
            if (!eq(cur, plan.tokenOut)) fail('TAKE_TOKEN', `${cur}`);
            if (min > userMinOut) userMinOut = min;
            taken = true;
          } else if (a === V4_ACTION.TAKE) {
            if (side === 'buy' && last) fail('TAKE_RECIPIENT', 'buy output must go to the user');
            const [cur, recipient, amount] = decodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], p);
            if (!eq(cur, segOut)) fail('TAKE_TOKEN', `${cur}`);
            if (!eq(recipient, ADDRESS_THIS)) fail('TAKE_RECIPIENT', `take recipient ${recipient}`);
            if (amount !== OPEN_DELTA) fail('TAKE_AMOUNT', 'take must take the full delta');
            taken = true;
          } else {
            fail('ACTION_NOT_ALLOWED', `v4 action 0x${a.toString(16)}`);
          }
        });
        if (!settled || !taken) fail('MALFORMED', 'swap must settle input and take output');
        if (first && swapIn !== null) pulled += swapIn;
        segIdx++;
        break;
      }
      case CMD.PAY_PORTION: {
        if (side !== 'sell' || segIdx !== segs.length || feeBips !== null || sweepSeen) fail('UNEXPECTED_FEE', 'one portion fee is allowed after a completed sell and before the sweep');
        const [token, recipient, bips] = decodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], input);
        if (!eq(token, ADDR.usdg)) fail('FEE_TOKEN', `${token}`);
        if (!intent.feeRecipient || !eq(recipient, intent.feeRecipient)) fail('FEE_RECIPIENT', `${recipient}`);
        if (bips !== BigInt(intent.feeBps)) fail('FEE_AMOUNT', `bips ${bips} != disclosed ${intent.feeBps}`);
        feeBips = Number(bips);
        break;
      }
      case CMD.SWEEP: {
        if (side !== 'sell' || segIdx !== segs.length || sweepSeen) fail('UNEXPECTED_SWEEP', 'one sweep is allowed after a completed sell');
        const [token, recipient, amountMin] = decodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], input);
        if (!eq(token, plan.tokenOut)) fail('SWEEP_TOKEN', `${token}`);
        if (!eq(recipient, user)) fail('RECIPIENT_MISMATCH', `sweep to ${recipient}`);
        userMinOut = amountMin;
        sweepSeen = true;
        break;
      }
      default:
        fail('COMMAND_NOT_ALLOWED', `command 0x${raw.toString(16)}`);
    }
  });

  if (segIdx === 0) fail('NO_SWAP', 'no swap command');
  if (segIdx !== segs.length) fail('PATH', 'transaction does not complete the approved route');
  if (side === 'sell' && !sweepSeen) fail('NO_SWEEP', 'sell must sweep proceeds to the user');
  if (side === 'sell' && intent.feeBps > 0 && feeBips === null) fail('FEE_MISSING', 'disclosed fee not applied');
  if (side === 'buy' && intent.feeBps > 0 && intent.feeRaw > 0n && feePaid !== intent.feeRaw) fail('FEE_MISSING', 'disclosed fee not applied');
  if (pulled > intent.totalIn) fail('SPEND_CAP', `pulls ${pulled} > cap ${intent.totalIn}`);
  if (userMinOut < intent.minOut) fail('MIN_OUT', `guaranteed ${userMinOut} < approved minimum ${intent.minOut}`);
  return { commands, deadline, pulledFromUser: pulled, feePaid, feeBips, userMinOut };
}

function bytesHex(b: Uint8Array): Hex {
  return `0x${Buffer.from(b).toString('hex')}` as Hex;
}
