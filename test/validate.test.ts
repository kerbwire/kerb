import { describe, expect, test } from 'bun:test';
import { concat, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, getAddress, toHex, type Address, type Hex } from 'viem';
import { ADDR, CMD, RHC_CHAIN_ID, V4_ACTION } from '../src/config/constants';
import { getRegistry, getTicker } from '../src/config/registry';
import { enumerateRoutes, type RoutePlan } from '../src/venues/plan';
import { encodeSwap, payloadHash, permitTypedData, type SwapIntent } from '../src/build/encode';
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
