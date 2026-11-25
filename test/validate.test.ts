import { describe, expect, test } from 'bun:test';
import { concat, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, encodePacked, getAddress, toHex, type Address, type Hex } from 'viem';
import { ADDR, CMD, RHC_CHAIN_ID, V4_ACTION } from '../src/config/constants';
import { getRegistry, getTicker } from '../src/config/registry';
import { enumerateRoutes, type RoutePlan } from '../src/venues/plan';
import { OPEN_DELTA, encodeSwap, exactInputParamsAbi, payloadHash, permitTypedData, type SwapIntent } from '../src/build/encode';
import { validateTx, ValidationError, type ValidationIntent } from '../src/build/validate';
import { universalRouterAbi } from '../src/chain/abis';

const USER = getAddress('0x1000000000000000000000000000000000000001');
const ATTACKER = getAddress('0x2000000000000000000000000000000000000002');
const FEE_TO = getAddress('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
const NOW = 1_800_000_000;

function plans(ticker: string, side: 'buy' | 'sell') {
  const t = getRegistry().tickers.find((entry) => entry.ticker === ticker)!;
  return t.listings.flatMap((l) => enumerateRoutes(t, l, side));
}

function intentFor(plan: RoutePlan, side: 'buy' | 'sell'): SwapIntent {
  const totalIn = side === 'buy' ? 100_000_000n : 10n ** 17n;
  const feeRaw = side === 'buy' ? 100_000n : 0n;
  return {
    side, user: USER, plan, totalIn, swapIn: totalIn - feeRaw, minOut: side === 'buy' ? 10n ** 15n : 50_000_000n,
    feeBps: 10, feeRaw, feeRecipient: FEE_TO, deadline: BigInt(NOW + 600),
    permit: {
      permit: { details: { token: plan.tokenIn, amount: totalIn, expiration: NOW + 1800, nonce: 0 }, spender: ADDR.universalRouter, sigDeadline: BigInt(NOW + 1800) },
      signature: `0x${'11'.repeat(65)}` as Hex,
    },
  };
}

function vIntent(i: SwapIntent): ValidationIntent {
  return { chainId: RHC_CHAIN_ID, user: i.user, side: i.side, plan: i.plan, totalIn: i.totalIn, minOut: i.minOut, feeBps: i.feeBps, feeRaw: i.feeRaw, feeRecipient: i.feeRecipient, maxDeadlineSeconds: 1800, nowSeconds: NOW };
}

const tx = (data: Hex, over: Partial<{ chainId: number; to: Address; value: bigint }> = {}) => ({ chainId: RHC_CHAIN_ID, to: ADDR.universalRouter, value: 0n, data, ...over });

function rebuild(data: Hex, mutate: (cmds: number[], inputs: Hex[]) => void, deadline?: bigint): Hex {
  const d = decodeFunctionData({ abi: universalRouterAbi, data });
  const [cmdHex, inputs, dl] = d.args as [Hex, Hex[], bigint];
  const cmds = Array.from(Buffer.from(cmdHex.slice(2), 'hex'));
  const ins = [...inputs];
  mutate(cmds, ins);
  return encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: [toHex(new Uint8Array(cmds)), ins, deadline ?? dl] });
}

const expectCode = (fn: () => unknown, code: string) => {
  try { fn(); } catch (e) { expect(e).toBeInstanceOf(ValidationError); expect((e as ValidationError).code).toBe(code); return; }
  throw new Error(`expected ${code}`);
};

const V3_ABI = [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bool' }, { type: 'uint256[]' }] as const;
const V4_ABI = [{ type: 'bytes' }, { type: 'bytes[]' }] as const;
const ADDRESS_AMOUNT_ABI = [{ type: 'address' }, { type: 'uint256' }] as const;
const ADDRESS_ADDRESS_AMOUNT_ABI = [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }] as const;
const SETTLE_ABI = [{ type: 'address' }, { type: 'uint256' }, { type: 'bool' }] as const;
const FEE_TRANSFER_ABI = [{ type: 'address' }, { type: 'address' }, { type: 'uint160' }] as const;

function changeV4(data: Hex, change: (actions: number[], params: Hex[]) => void): Hex {
  return rebuild(data, (cmds, inputs) => {
    const k = cmds.indexOf(CMD.V4_SWAP);
    const [encoded, decoded] = decodeAbiParameters(V4_ABI, inputs[k]);
    const actions = Array.from(Buffer.from(encoded.slice(2), 'hex'));
    const params = [...decoded];
    change(actions, params);
    inputs[k] = encodeAbiParameters(V4_ABI, [toHex(new Uint8Array(actions)), params]);
  });
}

type V4Swap = {
  currencyIn: Address;
  path: readonly { intermediateCurrency: Address; fee: number; tickSpacing: number; hooks: Address; hookData: Hex }[];
  minHopPriceX36: readonly bigint[];
  amountIn: bigint;
  amountOutMinimum: bigint;
};

function changeV4Swap(data: Hex, change: (p: V4Swap) => V4Swap): Hex {
  return changeV4(data, (actions, params) => {
    const k = actions.indexOf(V4_ACTION.SWAP_EXACT_IN);
    const [swap] = decodeAbiParameters([exactInputParamsAbi], params[k]);
    params[k] = encodeAbiParameters([exactInputParamsAbi], [change(swap)]);
  });
}

test('route labels follow Ondo buy and sell hops without changing Robinhood labels', () => {
  const t = getTicker('TSLA')!;
  const rh = t.listings.find((l) => l.issuer === 'robinhood')!;
  const ondo = t.listings.find((l) => l.issuer === 'ondo')!;
  for (const [kind, poolLabel] of [['v3', 'Uniswap v3 0.05%'], ['v4', 'Uniswap v4 0.30%']] as const) {
    for (const side of ['buy', 'sell'] as const) {
      const poolIndex = side === 'buy' ? 0 : 1;
      const plan = enumerateRoutes(t, ondo, side).find((p) => p.hops[poolIndex].kind === kind)!;
      expect(plan.label).toBe(side === 'buy' ? `${poolLabel} → Ondo StablePair` : `Ondo StablePair → ${poolLabel}`);
      expect(plan.hops.map((h) => [h.tokenIn, h.tokenOut])).toEqual(side === 'buy'
        ? [[ADDR.usdg, rh.address], [rh.address, ondo.address]]
        : [[ondo.address, rh.address], [rh.address, ADDR.usdg]]);
      expect(plan.hops[1 - poolIndex]).toMatchObject({ kind: 'v4', key: ondo.stablePair.key });
      expect(enumerateRoutes(t, rh, side).find((p) => p.hops[0].kind === kind)!.label).toBe(poolLabel);
    }
  }
});

describe('validator accepts every route shape Kerb builds', () => {
  for (const { ticker } of getRegistry().tickers) for (const side of ['buy', 'sell'] as const) {
    test(`${ticker} ${side}`, () => {
      for (const p of plans(ticker, side)) {
        const i = intentFor(p, side);
        const r = validateTx(tx(encodeSwap(i).data), vIntent(i));
        expect(r).toMatchObject({
          deadline: i.deadline,
          pulledFromUser: i.totalIn,
          feePaid: side === 'buy' ? i.feeRaw : 0n,
          feeBips: side === 'sell' ? i.feeBps : null,
          userMinOut: i.minOut,
        });
      }
    });
  }

  test('a zero raw buy fee or disabled sell fee emits no fee command', () => {
    const buy = intentFor(plans('TSLA', 'buy')[0], 'buy');
    const sell = intentFor(plans('TSLA', 'sell')[0], 'sell');
    const smallBuy = { ...buy, totalIn: 500n, swapIn: 500n, feeRaw: 0n, minOut: 1n, permit: undefined };
    const noFeeSell = { ...sell, feeBps: 0 };
    for (const i of [smallBuy, noFeeSell]) {
      const result = validateTx(tx(encodeSwap(i).data), vIntent(i));
      expect(result.commands).not.toContain(CMD.PERMIT2_TRANSFER_FROM);
      expect(result.commands).not.toContain(CMD.PAY_PORTION);
      expect(result.pulledFromUser).toBe(i.totalIn);
      expect(result.userMinOut).toBe(i.minOut);
    }
  });

  test('a reviewed buy exposes the exact wallet permit and a new deadline changes its payload hash', () => {
    const i = intentFor(plans('TSLA', 'buy')[0], 'buy');
    expect(permitTypedData(i.permit!.permit)).toMatchObject({
      domain: { name: 'Permit2', chainId: RHC_CHAIN_ID, verifyingContract: ADDR.permit2 },
      primaryType: 'PermitSingle',
      message: {
        details: { token: ADDR.usdg, amount: i.totalIn, expiration: NOW + 1800, nonce: 0 },
        spender: ADDR.universalRouter,
        sigDeadline: BigInt(NOW + 1800),
      },
    });
    const hash = (intent: SwapIntent) => payloadHash({ ...tx(encodeSwap(intent).data), from: intent.user });
    expect(hash(i)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(hash(i)).not.toBe(hash({ ...i, deadline: i.deadline + 60n }));
  });
});

describe('validator refuses tampered transactions', () => {
  const buyV3 = plans('AAPL', 'buy').find((p) => p.hops[0].kind === 'v3')!;
  const buyOndo = plans('TSLA', 'buy').find((p) => p.listing.issuer === 'ondo')!;
  const sellV4 = plans('SPY', 'sell').find((p) => p.hops[0].kind === 'v4' && p.listing.issuer === 'robinhood')!;

  test('wrong chain, router or value', () => {
    const i = intentFor(buyV3, 'buy'); const d = encodeSwap(i).data;
    expectCode(() => validateTx(tx(d, { chainId: 1 }), vIntent(i)), 'WRONG_CHAIN');
    expectCode(() => validateTx(tx(d), { ...vIntent(i), chainId: 1 }), 'WRONG_CHAIN');
    expectCode(() => validateTx(tx(d, { to: ATTACKER }), vIntent(i)), 'WRONG_ROUTER');
    expectCode(() => validateTx(tx(d, { value: 1n }), vIntent(i)), 'NONZERO_VALUE');
  });

  test('buy output redirected to another address (v3)', () => {
    const i = intentFor(buyV3, 'buy');
    const bad = encodeSwap({ ...i, user: ATTACKER }).data; // swap recipient = attacker
    expectCode(() => validateTx(tx(bad), vIntent(i)), 'RECIPIENT_MISMATCH');
  });

  test('sell proceeds swept to another address', () => {
    const i = intentFor(sellV4, 'sell');
    const d = rebuild(encodeSwap(i).data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.SWEEP);
      ins[k] = encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [ADDR.usdg, ATTACKER, i.minOut]);
    });
    expectCode(() => validateTx(tx(d), vIntent(i)), 'RECIPIENT_MISMATCH');
  });

  test('fee sent to a different recipient or larger than disclosed', () => {
    const i = intentFor(buyOndo, 'buy');
    expectCode(() => validateTx(tx(encodeSwap({ ...i, feeRecipient: ATTACKER }).data), vIntent(i)), 'FEE_RECIPIENT');
    expectCode(() => validateTx(tx(encodeSwap({ ...i, feeRaw: i.feeRaw + 1n }).data), vIntent(i)), 'FEE_AMOUNT');
    const s = intentFor(sellV4, 'sell');
    expectCode(() => validateTx(tx(encodeSwap({ ...s, feeBps: 30 }).data), vIntent(s)), 'FEE_AMOUNT');
  });

  test('disclosed fee silently dropped', () => {
    const s = intentFor(sellV4, 'sell');
    expectCode(() => validateTx(tx(encodeSwap({ ...s, feeRecipient: null }).data), vIntent(s)), 'FEE_MISSING');
  });

  test('a sell cannot charge the disclosed percentage twice or after the sweep', () => {
    const i = intentFor(sellV4, 'sell');
    const data = encodeSwap(i).data;
    const duplicate = rebuild(data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.PAY_PORTION);
      cmds.splice(k, 0, cmds[k]); ins.splice(k, 0, ins[k]);
    });
    expectCode(() => validateTx(tx(duplicate), vIntent(i)), 'UNEXPECTED_FEE');
    const afterSweep = rebuild(data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.PAY_PORTION);
      cmds.push(...cmds.splice(k, 1)); ins.push(...ins.splice(k, 1));
    });
    expectCode(() => validateTx(tx(afterSweep), vIntent(i)), 'UNEXPECTED_FEE');
  });

  test('v4 actions cannot repeat a swap while accounting for only one input', () => {
    const i = intentFor(sellV4, 'sell');
    const data = rebuild(encodeSwap(i).data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.V4_SWAP);
      const [actions, params] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], ins[k]);
      const bytes = Array.from(Buffer.from(actions.slice(2), 'hex'));
      const swap = bytes.indexOf(V4_ACTION.SWAP_EXACT_IN);
      bytes.splice(swap, 0, bytes[swap]);
      const changed = [...params]; changed.splice(swap, 0, changed[swap]);
      ins[k] = encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], [toHex(new Uint8Array(bytes)), changed]);
    });
    expectCode(() => validateTx(tx(data), vIntent(i)), 'ACTION_ORDER');
  });

  test('the reviewed permit must remain valid for both the allowance and signature', () => {
    const i = intentFor(buyV3, 'buy');
    const permit = i.permit!.permit;
    for (const boundary of [NOW, NOW + 1801]) {
      for (const invalid of [
        { ...permit, sigDeadline: BigInt(boundary) },
        { ...permit, details: { ...permit.details, expiration: boundary } },
      ]) {
        expectCode(() => validateTx(tx(encodeSwap({ ...i, permit: { ...i.permit!, permit: invalid } }).data), vIntent(i)), 'PERMIT_EXPIRY');
      }
    }
  });

  test('extra TRANSFER command smuggled in', () => {
    const i = intentFor(buyV3, 'buy');
    const d = rebuild(encodeSwap(i).data, (cmds, ins) => {
      cmds.push(0x05);
      ins.push(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [ADDR.usdg, ATTACKER, 1n]));
    });
    expectCode(() => validateTx(tx(d), vIntent(i)), 'COMMAND_NOT_ALLOWED');
  });

  test('allow-revert flag set on a command', () => {
    const i = intentFor(buyV3, 'buy');
    const d = rebuild(encodeSwap(i).data, (cmds) => { cmds[cmds.length - 1] |= 0x80; });
    expectCode(() => validateTx(tx(d), vIntent(i)), 'ALLOW_REVERT');
  });

  test('pool not in the approved route', () => {
    const i = intentFor(buyV3, 'buy');
    const other = plans('AAPL', 'buy').find((p) => p.hops[0].kind === 'v3' && (p.hops[0] as any).fee !== (buyV3.hops[0] as any).fee)!;
    const d = encodeSwap({ ...i, plan: other }).data;
    expectCode(() => validateTx(tx(d), vIntent(i)), 'POOL_NOT_ALLOWED');
  });

  test('minimum received lowered below the approved minimum', () => {
    const i = intentFor(buyOndo, 'buy');
    expectCode(() => validateTx(tx(encodeSwap({ ...i, minOut: i.minOut - 1n }).data), vIntent(i)), 'MIN_OUT');
    const s = intentFor(sellV4, 'sell');
    expectCode(() => validateTx(tx(encodeSwap({ ...s, minOut: 0n }).data), vIntent(s)), 'MIN_OUT');
  });

  test('spending more than the approved cap', () => {
    const i = intentFor(buyV3, 'buy');
    const greedy = { ...i, swapIn: i.swapIn + 1n, permit: { ...i.permit!, permit: { ...i.permit!.permit, details: { ...i.permit!.permit.details, amount: i.totalIn } } } };
    expectCode(() => validateTx(tx(encodeSwap(greedy).data), vIntent(i)), 'SPEND_CAP');
    const bigPermit = { ...i, permit: { ...i.permit!, permit: { ...i.permit!.permit, details: { ...i.permit!.permit.details, amount: i.totalIn * 2n } } } };
    expectCode(() => validateTx(tx(encodeSwap(bigPermit).data), vIntent(i)), 'PERMIT_CAP');
  });

  test('permit spender other than the router', () => {
    const i = intentFor(buyV3, 'buy');
    const bad = { ...i, permit: { ...i.permit!, permit: { ...i.permit!.permit, spender: ATTACKER } } };
    expectCode(() => validateTx(tx(encodeSwap(bad).data), vIntent(i)), 'PERMIT_SPENDER');
  });

  test('deadline in the past or too far out', () => {
    const i = intentFor(buyV3, 'buy');
    expectCode(() => validateTx(tx(encodeSwap({ ...i, deadline: BigInt(NOW) }).data), vIntent(i)), 'BAD_DEADLINE');
    expectCode(() => validateTx(tx(encodeSwap({ ...i, deadline: BigInt(NOW + 86_400) }).data), vIntent(i)), 'BAD_DEADLINE');
    const lastValid = BigInt(NOW + vIntent(i).maxDeadlineSeconds);
    expect(validateTx(tx(encodeSwap({ ...i, deadline: lastValid }).data), vIntent(i)).deadline).toBe(lastValid);
  });

  test('mixed route: intermediate leg redirected or paid from the user is refused', () => {
    const mixedBuy = plans('AAPL', 'buy').find((p) => p.listing.issuer === 'ondo' && p.hops[0].kind === 'v3')!;
    const mixedSell = plans('AAPL', 'sell').find((p) => p.listing.issuer === 'ondo' && p.hops[1]?.kind === 'v3')!;
    expect(mixedBuy && mixedSell).toBeTruthy();
    const ib = intentFor(mixedBuy, 'buy');
    // first leg output sent to an attacker instead of the router
    const d1 = rebuild(encodeSwap(ib).data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.V3_SWAP_EXACT_IN);
      const [, amt, min, path, payer, hops] = decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bool' }, { type: 'uint256[]' }], ins[k]);
      ins[k] = encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bool' }, { type: 'uint256[]' }], [ATTACKER, amt, min, path, payer, hops]);
    });
    expectCode(() => validateTx(tx(d1), vIntent(ib)), 'RECIPIENT_MISMATCH');
    // second leg made to pull more from the user instead of the router balance
    const is = intentFor(mixedSell, 'sell');
    const d2 = rebuild(encodeSwap(is).data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.V3_SWAP_EXACT_IN);
      const [r, , min, path, , hops] = decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bool' }, { type: 'uint256[]' }], ins[k]);
      ins[k] = encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bool' }, { type: 'uint256[]' }], [r, 10n ** 18n, min, path, true, hops]);
    });
    expectCode(() => validateTx(tx(d2), vIntent(is)), 'PAYER');
    // a route that stops half-way (second leg dropped)
    const d3 = rebuild(encodeSwap(ib).data, (cmds, ins) => { const k = cmds.indexOf(CMD.V4_SWAP); cmds.splice(k, 1); ins.splice(k, 1); });
    expectCode(() => validateTx(tx(d3), vIntent(ib)), 'PATH');
  });

  test('garbage calldata', () => {
    const i = intentFor(buyV3, 'buy');
    expectCode(() => validateTx(tx(concat(['0xdeadbeef', '0x00'])), vIntent(i)), 'UNDECODABLE');
  });
});

describe('validator command and route contracts', () => {
  const buyV3 = intentFor(plans('AAPL', 'buy').find((p) => p.listing.issuer === 'robinhood' && p.hops[0].kind === 'v3')!, 'buy');
  const buyV4 = intentFor(plans('SPY', 'buy').find((p) => p.listing.issuer === 'robinhood' && p.hops[0].kind === 'v4')!, 'buy');
  const sellV4 = intentFor(plans('SPY', 'sell').find((p) => p.listing.issuer === 'robinhood' && p.hops[0].kind === 'v4')!, 'sell');
  const mixedBuy = intentFor(plans('AAPL', 'buy').find((p) => p.listing.issuer === 'ondo' && p.hops[0].kind === 'v3')!, 'buy');
  const mixedSell = intentFor(plans('AAPL', 'sell').find((p) => p.listing.issuer === 'ondo' && p.hops[1]?.kind === 'v3')!, 'sell');
  const multiV4 = intentFor(plans('TSLA', 'buy').find((p) => p.listing.issuer === 'ondo' && p.hops.every((h) => h.kind === 'v4'))!, 'buy');

  test('execute needs a deadline and matching command and input counts', () => {
    const { data, commands, inputs } = encodeSwap(buyV3);
    const noDeadline = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: [commands, inputs] });
    expectCode(() => validateTx(tx(noDeadline), vIntent(buyV3)), 'NO_DEADLINE');
    for (const bad of [
      rebuild(data, (cmds) => { cmds.push(CMD.SWEEP); }),
      rebuild(data, (_, ins) => { ins.push('0x'); }),
    ]) expectCode(() => validateTx(tx(bad), vIntent(buyV3)), 'MALFORMED');
  });

  test.each([buyV3, buyV4])('requires exactly the approved swap family', (i) => {
    const data = encodeSwap(i).data;
    const swap = i.plan.hops[0].kind === 'v3' ? CMD.V3_SWAP_EXACT_IN : CMD.V4_SWAP;
    const other = swap === CMD.V3_SWAP_EXACT_IN ? CMD.V4_SWAP : CMD.V3_SWAP_EXACT_IN;
    const missing = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(swap); cmds.splice(k, 1); ins.splice(k, 1); });
    const extra = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(swap); cmds.push(swap); ins.push(ins[k]); });
    const wrong = rebuild(data, (cmds) => { cmds[cmds.indexOf(swap)] = other; });
    expectCode(() => validateTx(tx(missing), vIntent(i)), 'NO_SWAP');
    expectCode(() => validateTx(tx(extra), vIntent(i)), 'MULTIPLE_SWAPS');
    expectCode(() => validateTx(tx(wrong), vIntent(i)), 'POOL_NOT_ALLOWED');
  });

  test('permit token, repetition and position remain bound to the reviewed swap', () => {
    const permit = buyV3.permit!;
    const wrongToken = { ...buyV3, permit: { ...permit, permit: { ...permit.permit, details: { ...permit.permit.details, token: ATTACKER } } } };
    expectCode(() => validateTx(tx(encodeSwap(wrongToken).data), vIntent(buyV3)), 'PERMIT_TOKEN');
    const data = encodeSwap(buyV3).data;
    const duplicate = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(CMD.PERMIT2_PERMIT); cmds.splice(k, 0, cmds[k]); ins.splice(k, 0, ins[k]); });
    const late = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(CMD.PERMIT2_PERMIT); cmds.push(...cmds.splice(k, 1)); ins.push(...ins.splice(k, 1)); });
    for (const bad of [duplicate, late]) expectCode(() => validateTx(tx(bad), vIntent(buyV3)), 'COMMAND_ORDER');
  });

  test('buy fee must use USDG, be present and precede the swap', () => {
    const data = encodeSwap(buyV3).data;
    const wrongToken = rebuild(data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.PERMIT2_TRANSFER_FROM);
      const [, recipient, amount] = decodeAbiParameters(FEE_TRANSFER_ABI, ins[k]);
      ins[k] = encodeAbiParameters(FEE_TRANSFER_ABI, [ATTACKER, recipient, amount]);
    });
    const missing = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(CMD.PERMIT2_TRANSFER_FROM); cmds.splice(k, 1); ins.splice(k, 1); });
    const late = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(CMD.PERMIT2_TRANSFER_FROM); cmds.push(...cmds.splice(k, 1)); ins.push(...ins.splice(k, 1)); });
    expectCode(() => validateTx(tx(wrongToken), vIntent(buyV3)), 'FEE_TOKEN');
    expectCode(() => validateTx(tx(missing), vIntent(buyV3)), 'FEE_MISSING');
    expectCode(() => validateTx(tx(late), vIntent(buyV3)), 'UNEXPECTED_TRANSFER');
    const duplicate = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(CMD.PERMIT2_TRANSFER_FROM); cmds.splice(k, 0, cmds[k]); ins.splice(k, 0, ins[k]); });
    expectCode(() => validateTx(tx(duplicate), vIntent(buyV3)), 'FEE_MISSING');
    const sellTransfer = rebuild(encodeSwap(sellV4).data, (cmds, ins) => {
      cmds.unshift(CMD.PERMIT2_TRANSFER_FROM); ins.unshift(encodeAbiParameters(FEE_TRANSFER_ABI, [ADDR.usdg, FEE_TO, 1n]));
    });
    expectCode(() => validateTx(tx(sellTransfer), vIntent(sellV4)), 'UNEXPECTED_TRANSFER');
  });

  test('sell fee must use USDG and the disclosed recipient after the swap', () => {
    const data = encodeSwap(sellV4).data;
    for (const [token, recipient, code] of [[ATTACKER, FEE_TO, 'FEE_TOKEN'], [ADDR.usdg, ATTACKER, 'FEE_RECIPIENT']] as const) {
      const bad = rebuild(data, (cmds, ins) => {
        const k = cmds.indexOf(CMD.PAY_PORTION);
        ins[k] = encodeAbiParameters(ADDRESS_ADDRESS_AMOUNT_ABI, [token, recipient, BigInt(sellV4.feeBps)]);
      });
      expectCode(() => validateTx(tx(bad), vIntent(sellV4)), code);
    }
    expectCode(() => validateTx(tx(data), { ...vIntent(sellV4), feeRecipient: null }), 'FEE_RECIPIENT');
    const early = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(CMD.PAY_PORTION); cmds.unshift(...cmds.splice(k, 1)); ins.unshift(...ins.splice(k, 1)); });
    expectCode(() => validateTx(tx(early), vIntent(sellV4)), 'UNEXPECTED_FEE');
    const buyFee = rebuild(encodeSwap(buyV3).data, (cmds, ins) => {
      cmds.push(CMD.PAY_PORTION); ins.push(encodeAbiParameters(ADDRESS_ADDRESS_AMOUNT_ABI, [ADDR.usdg, FEE_TO, 10n]));
    });
    expectCode(() => validateTx(tx(buyFee), vIntent(buyV3)), 'UNEXPECTED_FEE');
  });

  test('sell sweep must use the output currency, occur once after swaps and be present', () => {
    const data = encodeSwap(sellV4).data;
    const wrongToken = rebuild(data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.SWEEP);
      ins[k] = encodeAbiParameters(ADDRESS_ADDRESS_AMOUNT_ABI, [ATTACKER, USER, sellV4.minOut]);
    });
    const missing = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(CMD.SWEEP); cmds.splice(k, 1); ins.splice(k, 1); });
    const early = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(CMD.SWEEP); cmds.unshift(...cmds.splice(k, 1)); ins.unshift(...ins.splice(k, 1)); });
    const duplicate = rebuild(data, (cmds, ins) => { const k = cmds.indexOf(CMD.SWEEP); cmds.push(cmds[k]); ins.push(ins[k]); });
    expectCode(() => validateTx(tx(wrongToken), vIntent(sellV4)), 'SWEEP_TOKEN');
    expectCode(() => validateTx(tx(missing), vIntent(sellV4)), 'NO_SWEEP');
    for (const bad of [early, duplicate]) expectCode(() => validateTx(tx(bad), vIntent(sellV4)), 'UNEXPECTED_SWEEP');
    const buySweep = rebuild(encodeSwap(buyV3).data, (cmds, ins) => {
      cmds.push(CMD.SWEEP); ins.push(encodeAbiParameters(ADDRESS_ADDRESS_AMOUNT_ABI, [buyV3.plan.tokenOut, USER, buyV3.minOut]));
    });
    expectCode(() => validateTx(tx(buySweep), vIntent(buyV3)), 'UNEXPECTED_SWEEP');
  });

  test.each(['input', 'output', 'length', 'hop limits', 'first payer'] as const)('v3 rejects wrong %s', (field) => {
    const data = rebuild(encodeSwap(buyV3).data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.V3_SWAP_EXACT_IN);
      const [recipient, amount, min, path, payer, limits] = decodeAbiParameters(V3_ABI, ins[k]);
      const hop = buyV3.plan.hops[0];
      if (hop.kind !== 'v3') throw new Error('expected v3 fixture');
      const changedPath = field === 'input' ? encodePacked(['address', 'uint24', 'address'], [ATTACKER, hop.fee, hop.tokenOut])
        : field === 'output' ? encodePacked(['address', 'uint24', 'address'], [hop.tokenIn, hop.fee, ATTACKER])
          : field === 'length' ? concat([path, '0x00']) : path;
      ins[k] = encodeAbiParameters(V3_ABI, [recipient, amount, min, changedPath, field === 'first payer' ? false : payer, field === 'hop limits' ? [1n] : limits]);
    });
    const code = field === 'length' ? 'PATH' : field === 'hop limits' ? 'MALFORMED' : field === 'first payer' ? 'PAYER' : 'PATH_TOKENS';
    expectCode(() => validateTx(tx(data), vIntent(buyV3)), code);
  });

  test.each(['payer', 'amount'] as const)('later v3 leg rejects an independent %s change', (field) => {
    const data = rebuild(encodeSwap(mixedSell).data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.V3_SWAP_EXACT_IN);
      const [recipient, amount, min, path, payer, limits] = decodeAbiParameters(V3_ABI, ins[k]);
      ins[k] = encodeAbiParameters(V3_ABI, [recipient, field === 'amount' ? 1n : amount, min, path, field === 'payer' ? true : payer, limits]);
    });
    expectCode(() => validateTx(tx(data), vIntent(mixedSell)), 'PAYER');
  });

  test.each(['currency', 'payer', 'amount'] as const)('later v4 settle independently binds %s', (field) => {
    const data = changeV4(encodeSwap(mixedBuy).data, (actions, params) => {
      const k = actions.indexOf(V4_ACTION.SETTLE);
      const [currency, amount, payer] = decodeAbiParameters(SETTLE_ABI, params[k]);
      params[k] = encodeAbiParameters(SETTLE_ABI, [field === 'currency' ? ATTACKER : currency, field === 'amount' ? 1n : amount, field === 'payer' ? true : payer]);
    });
    expectCode(() => validateTx(tx(data), vIntent(mixedBuy)), 'SETTLE_SOURCE');
  });

  test('later v4 swap must use the open delta', () => {
    const data = changeV4Swap(encodeSwap(mixedBuy).data, (p) => ({ ...p, amountIn: 1n }));
    expectCode(() => validateTx(tx(data), vIntent(mixedBuy)), 'PAYER');
  });

  test.each(['input currency', 'hop count', 'intermediate currency', 'fee', 'tick spacing', 'hooks', 'hook data', 'hop limits'] as const)(
    'v4 route rejects wrong %s', (field) => {
      const data = changeV4Swap(encodeSwap(multiV4).data, (p) => ({
        ...p,
        currencyIn: field === 'input currency' ? ATTACKER : p.currencyIn,
        path: field === 'hop count' ? p.path.slice(0, 1) : p.path.map((key, index) => index !== 0 ? key : {
          ...key,
          intermediateCurrency: field === 'intermediate currency' ? ATTACKER : key.intermediateCurrency,
          fee: field === 'fee' ? key.fee + 1 : key.fee,
          tickSpacing: field === 'tick spacing' ? key.tickSpacing + 1 : key.tickSpacing,
          hooks: field === 'hooks' ? ATTACKER : key.hooks,
          hookData: field === 'hook data' ? '0x01' : key.hookData,
        }),
        minHopPriceX36: field === 'hop limits' ? [1n] : p.minHopPriceX36,
      }));
      const code = field === 'input currency' ? 'PATH_TOKENS' : field === 'hop count' ? 'PATH'
        : field === 'hook data' ? 'HOOK_DATA' : field === 'hop limits' ? 'MALFORMED' : 'POOL_NOT_ALLOWED';
      expectCode(() => validateTx(tx(data), vIntent(multiV4)), code);
    },
  );

  test('v4 actions and parameters have the required count and order', () => {
    const data = encodeSwap(buyV4).data;
    const mismatch = changeV4(data, (_, params) => { params.pop(); });
    const missing = changeV4(data, (actions, params) => { actions.pop(); params.pop(); });
    const reordered = changeV4(data, (actions, params) => { [actions[0], actions[1]] = [actions[1], actions[0]]; [params[0], params[1]] = [params[1], params[0]]; });
    expectCode(() => validateTx(tx(mismatch), vIntent(buyV4)), 'MALFORMED');
    for (const bad of [missing, reordered]) expectCode(() => validateTx(tx(bad), vIntent(buyV4)), 'ACTION_ORDER');
  });

  test('first v4 leg states its input and settles that exact input currency and amount', () => {
    const data = encodeSwap(buyV4).data;
    const openInput = changeV4Swap(data, (p) => ({ ...p, amountIn: OPEN_DELTA }));
    expectCode(() => validateTx(tx(openInput), vIntent(buyV4)), 'PAYER');
    for (const field of ['currency', 'amount'] as const) {
      const bad = changeV4(data, (actions, params) => {
        const k = actions.indexOf(V4_ACTION.SETTLE_ALL);
        const [currency, amount] = decodeAbiParameters(ADDRESS_AMOUNT_ABI, params[k]);
        params[k] = encodeAbiParameters(ADDRESS_AMOUNT_ABI, [field === 'currency' ? ATTACKER : currency, field === 'amount' ? amount + 1n : amount]);
      });
      expectCode(() => validateTx(tx(bad), vIntent(buyV4)), field === 'currency' ? 'SETTLE_TOKEN' : 'SETTLE_AMOUNT');
    }
  });

  test.each(['currency', 'recipient', 'amount'] as const)('v4 intermediate TAKE binds %s', (field) => {
    const data = changeV4(encodeSwap(mixedSell).data, (actions, params) => {
      const k = actions.indexOf(V4_ACTION.TAKE);
      const [currency, recipient, amount] = decodeAbiParameters(ADDRESS_ADDRESS_AMOUNT_ABI, params[k]);
      params[k] = encodeAbiParameters(ADDRESS_ADDRESS_AMOUNT_ABI, [field === 'currency' ? ATTACKER : currency, field === 'recipient' ? ATTACKER : recipient, field === 'amount' ? 1n : amount]);
    });
    const code = field === 'currency' ? 'TAKE_TOKEN' : field === 'recipient' ? 'TAKE_RECIPIENT' : 'TAKE_AMOUNT';
    expectCode(() => validateTx(tx(data), vIntent(mixedSell)), code);
  });

  test('v4 final TAKE_ALL must name the approved output token', () => {
    const data = changeV4(encodeSwap(buyV4).data, (actions, params) => {
      const k = actions.indexOf(V4_ACTION.TAKE_ALL);
      params[k] = encodeAbiParameters(ADDRESS_AMOUNT_ABI, [ATTACKER, buyV4.minOut]);
    });
    expectCode(() => validateTx(tx(data), vIntent(buyV4)), 'TAKE_TOKEN');
  });

  test.each(['swap', 'take'] as const)('final v4 %s minimum independently protects the user', (floor) => {
    let data = changeV4Swap(encodeSwap(buyV4).data, (p) => ({ ...p, amountOutMinimum: floor === 'swap' ? buyV4.minOut : 1n }));
    data = changeV4(data, (actions, params) => {
      const k = actions.indexOf(V4_ACTION.TAKE_ALL);
      params[k] = encodeAbiParameters(ADDRESS_AMOUNT_ABI, [buyV4.plan.tokenOut, floor === 'take' ? buyV4.minOut : 1n]);
    });
    expect(validateTx(tx(data), vIntent(buyV4)).userMinOut).toBe(buyV4.minOut);
  });

  test('an intermediate v3 raw-unit floor cannot protect final buy output', () => {
    let data = rebuild(encodeSwap(mixedBuy).data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.V3_SWAP_EXACT_IN);
      const [recipient, amount, , path, payer, limits] = decodeAbiParameters(V3_ABI, ins[k]);
      ins[k] = encodeAbiParameters(V3_ABI, [recipient, amount, mixedBuy.minOut + 1n, path, payer, limits]);
    });
    data = changeV4Swap(data, (p) => ({ ...p, amountOutMinimum: 0n }));
    data = changeV4(data, (actions, params) => {
      const k = actions.indexOf(V4_ACTION.TAKE_ALL);
      params[k] = encodeAbiParameters(ADDRESS_AMOUNT_ABI, [mixedBuy.plan.tokenOut, 0n]);
    });
    expectCode(() => validateTx(tx(data), vIntent(mixedBuy)), 'MIN_OUT');
  });

  test('an intermediate v4 raw-unit floor cannot protect final sell proceeds', () => {
    let data = changeV4Swap(encodeSwap(mixedSell).data, (p) => ({ ...p, amountOutMinimum: mixedSell.minOut + 1n }));
    data = rebuild(data, (cmds, ins) => {
      const k = cmds.indexOf(CMD.SWEEP);
      ins[k] = encodeAbiParameters(ADDRESS_ADDRESS_AMOUNT_ABI, [mixedSell.plan.tokenOut, USER, 0n]);
    });
    expectCode(() => validateTx(tx(data), vIntent(mixedSell)), 'MIN_OUT');
  });
});
