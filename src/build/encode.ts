/**
 * Universal Router 2.1.2 calldata for Kerb's route shapes, plus Permit2 typed data.
 * Encodings follow UR 2.1.2 Dispatcher.sol and v4-periphery @545a5d2 (IV4Router with minHopPriceX36).
 *
 * Fee policy: the Kerb fee is always taken in USDG.
 *   buy  (USDG in):  PERMIT2_TRANSFER_FROM(USDG, feeRecipient, fee) then swap (total - fee); output goes straight to the user.
 *   sell (USDG out): swap output to the router, PAY_PORTION(USDG, feeRecipient, bps), SWEEP(USDG, user, minNet).
 */
import { concat, encodeAbiParameters, encodeFunctionData, encodePacked, keccak256, toHex, type Address, type Hex } from 'viem';
import { ADDR, ADDRESS_THIS, CMD, RHC_CHAIN_ID, V4_ACTION } from '../config/constants';
import { universalRouterAbi } from '../chain/abis';
import { v4PathKeys, type Hop, type RoutePlan } from '../venues/routes';

export interface PermitSingle {
  details: { token: Address; amount: bigint; expiration: number; nonce: number };
  spender: Address;
  sigDeadline: bigint;
}

export const PERMIT2_DOMAIN = { name: 'Permit2', chainId: RHC_CHAIN_ID, verifyingContract: ADDR.permit2 } as const;
export const PERMIT_SINGLE_TYPES = {
  PermitSingle: [
    { name: 'details', type: 'PermitDetails' },
    { name: 'spender', type: 'address' },
    { name: 'sigDeadline', type: 'uint256' },
  ],
  PermitDetails: [
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint160' },
    { name: 'expiration', type: 'uint48' },
    { name: 'nonce', type: 'uint48' },
  ],
} as const;

export function permitTypedData(p: PermitSingle) {
  return { domain: PERMIT2_DOMAIN, types: PERMIT_SINGLE_TYPES, primaryType: 'PermitSingle' as const, message: p };
}

export interface SwapIntent {
  side: 'buy' | 'sell';
  user: Address;
  plan: RoutePlan;
  /** Raw amount leaving the wallet (buy: USDG incl. fee; sell: tokens). */
  totalIn: bigint;
  /** Raw amount entering the pools. */
  swapIn: bigint;
  /** Minimum the user receives (buy: tokens; sell: net USDG). */
  minOut: bigint;
  feeBps: number;
  feeRaw: bigint;      // buy: exact fee; sell: informational (PAY_PORTION computes on actual output)
  feeRecipient: Address | null;
  deadline: bigint;
  permit?: { permit: PermitSingle; signature: Hex };
}

const permitSingleAbi = {
  type: 'tuple',
  components: [
    { name: 'details', type: 'tuple', components: [
      { name: 'token', type: 'address' }, { name: 'amount', type: 'uint160' }, { name: 'expiration', type: 'uint48' }, { name: 'nonce', type: 'uint48' },
    ] },
    { name: 'spender', type: 'address' },
    { name: 'sigDeadline', type: 'uint256' },
  ],
} as const;

const pathKeyTuple = { type: 'tuple[]', components: [
  { name: 'intermediateCurrency', type: 'address' }, { name: 'fee', type: 'uint24' }, { name: 'tickSpacing', type: 'int24' },
  { name: 'hooks', type: 'address' }, { name: 'hookData', type: 'bytes' },
] } as const;

export const exactInputParamsAbi = { type: 'tuple', components: [
  { name: 'currencyIn', type: 'address' },
  { name: 'path', ...pathKeyTuple },
  { name: 'minHopPriceX36', type: 'uint256[]' },
  { name: 'amountIn', type: 'uint128' },
  { name: 'amountOutMinimum', type: 'uint128' },
] } as const;

export function encodeSwap(intent: SwapIntent): { commands: Hex; inputs: Hex[]; data: Hex } {
  const cmds: number[] = [];
  const inputs: Hex[] = [];
  const { plan, side } = intent;
  const hasFee = intent.feeBps > 0 && intent.feeRecipient;

  if (intent.permit) {
    cmds.push(CMD.PERMIT2_PERMIT);
    inputs.push(encodeAbiParameters([permitSingleAbi, { type: 'bytes' }], [intent.permit.permit as any, intent.permit.signature]));
  }
  if (side === 'buy' && hasFee && intent.feeRaw > 0n) {
    cmds.push(CMD.PERMIT2_TRANSFER_FROM);
    inputs.push(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint160' }], [plan.tokenIn, intent.feeRecipient!, intent.feeRaw]));
  }

  // buy: output straight to the user. sell: output to the router for the fee + sweep.
  const outToRouter = side === 'sell';
  const swapMinOut = side === 'buy' ? intent.minOut : intent.minOut; // sell: net minimum is also a safe lower bound on gross

  const isMixed = plan.hops.some((h) => h.kind === 'v3') && plan.hops.some((h) => h.kind === 'v4');
  if (isMixed) {
    encodeMixed(intent, cmds, inputs);
  } else if (plan.hops.every((h) => h.kind === 'v3')) {
    const h = plan.hops[0] as Extract<Hop, { kind: 'v3' }>;
    const path = encodePacked(['address', 'uint24', 'address'], [h.tokenIn, h.fee, h.tokenOut]);
    cmds.push(CMD.V3_SWAP_EXACT_IN);
    inputs.push(encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bool' }, { type: 'uint256[]' }],
      [outToRouter ? ADDRESS_THIS : intent.user, intent.swapIn, swapMinOut, path, true, []],
    ));
  } else {
    const hops = plan.hops as Extract<Hop, { kind: 'v4' }>[];
    const actions = outToRouter
      ? [V4_ACTION.SWAP_EXACT_IN, V4_ACTION.SETTLE_ALL, V4_ACTION.TAKE]
      : [V4_ACTION.SWAP_EXACT_IN, V4_ACTION.SETTLE_ALL, V4_ACTION.TAKE_ALL];
    const params: Hex[] = [
      encodeAbiParameters([exactInputParamsAbi], [{
        currencyIn: plan.tokenIn, path: v4PathKeys(hops), minHopPriceX36: [], amountIn: intent.swapIn, amountOutMinimum: swapMinOut,
      }]),
      encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [plan.tokenIn, intent.swapIn]),
      outToRouter
        ? encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [plan.tokenOut, ADDRESS_THIS, 0n])
        : encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [plan.tokenOut, intent.minOut]),
    ];
    cmds.push(CMD.V4_SWAP);
    inputs.push(encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], [toHex(new Uint8Array(actions)), params]));
  }

  if (side === 'sell') {
    if (hasFee) {
      cmds.push(CMD.PAY_PORTION);
      inputs.push(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [plan.tokenOut, intent.feeRecipient!, BigInt(intent.feeBps)]));
    }
    cmds.push(CMD.SWEEP);
    inputs.push(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [plan.tokenOut, intent.user, intent.minOut]));
  }

  const commands = toHex(new Uint8Array(cmds));
  const data = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: [commands, inputs, intent.deadline] });
  return { commands, inputs, data };
}

/** UR / v4 sentinels: CONTRACT_BALANCE = use the router's whole balance; OPEN_DELTA = use the full open credit. */
export const CONTRACT_BALANCE = 1n << 255n;
export const OPEN_DELTA = 0n;

const v3Input = (recipient: Address, amountIn: bigint, minOut: bigint, h: Extract<Hop, { kind: 'v3' }>, payerIsUser: boolean) =>
  encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bool' }, { type: 'uint256[]' }],
    [recipient, amountIn, minOut, encodePacked(['address', 'uint24', 'address'], [h.tokenIn, h.fee, h.tokenOut]), payerIsUser, []],
  );

/**
 * Two-hop mixed routes (MVP shapes only):
 *   buy:  USDG -v3-> RH token (to router) ; v4: SETTLE(RH, router balance) -> SWAP_EXACT_IN(open credit) -> TAKE_ALL(Ondo, min) to user
 *   sell: v4: SWAP_EXACT_IN(Ondo, amount) -> SETTLE_ALL(Ondo) -> TAKE(RH, router) ; RH -v3-> USDG (router balance, to router) ; fee ; sweep
 * Intermediate legs carry no minimum; the final minimum (TAKE_ALL / SWEEP) protects the whole route.
 */
function encodeMixed(intent: SwapIntent, cmds: number[], inputs: Hex[]) {
  const { plan, side } = intent;
  if (plan.hops.length !== 2) throw new Error('mixed routes must have exactly two hops');
  if (side === 'buy') {
    const [h1, h2] = plan.hops as [Extract<Hop, { kind: 'v3' }>, Extract<Hop, { kind: 'v4' }>];
    if (h1.kind !== 'v3' || h2.kind !== 'v4') throw new Error('mixed buy must be v3 then v4');
    cmds.push(CMD.V3_SWAP_EXACT_IN);
    inputs.push(v3Input(ADDRESS_THIS, intent.swapIn, 0n, h1, true));
    const params: Hex[] = [
      encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'bool' }], [h2.tokenIn, CONTRACT_BALANCE, false]),
      encodeAbiParameters([exactInputParamsAbi], [{ currencyIn: h2.tokenIn, path: v4PathKeys([h2]), minHopPriceX36: [], amountIn: OPEN_DELTA, amountOutMinimum: intent.minOut }]),
      encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [plan.tokenOut, intent.minOut]),
    ];
    cmds.push(CMD.V4_SWAP);
    inputs.push(encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], [toHex(new Uint8Array([V4_ACTION.SETTLE, V4_ACTION.SWAP_EXACT_IN, V4_ACTION.TAKE_ALL])), params]));
  } else {
    const [h1, h2] = plan.hops as [Extract<Hop, { kind: 'v4' }>, Extract<Hop, { kind: 'v3' }>];
    if (h1.kind !== 'v4' || h2.kind !== 'v3') throw new Error('mixed sell must be v4 then v3');
    const params: Hex[] = [
      encodeAbiParameters([exactInputParamsAbi], [{ currencyIn: plan.tokenIn, path: v4PathKeys([h1]), minHopPriceX36: [], amountIn: intent.swapIn, amountOutMinimum: 0n }]),
      encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [plan.tokenIn, intent.swapIn]),
      encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [h1.tokenOut, ADDRESS_THIS, OPEN_DELTA]),
    ];
    cmds.push(CMD.V4_SWAP);
    inputs.push(encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], [toHex(new Uint8Array([V4_ACTION.SWAP_EXACT_IN, V4_ACTION.SETTLE_ALL, V4_ACTION.TAKE])), params]));
    cmds.push(CMD.V3_SWAP_EXACT_IN);
    inputs.push(v3Input(ADDRESS_THIS, CONTRACT_BALANCE, intent.minOut, h2, false));
  }
}

/** Hash binding a signed transaction to the build Kerb approved. */
export function payloadHash(tx: { chainId: number; from: Address; to: Address; value: bigint; data: Hex }): Hex {
  return keccak256(encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'bytes' }],
    [BigInt(tx.chainId), tx.from, tx.to, tx.value, tx.data],
  ));
}

export const _concat = concat;
