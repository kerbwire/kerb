import { describe, expect, spyOn, test } from 'bun:test';
import { encodeFunctionData, erc20Abi, toHex } from 'viem';
import { universalRouterAbi } from '../src/chain/abis';
import type { ApiConfig, Quote, RouteOption, Step } from '../src/client';
import { ADDR, RHC_CHAIN_ID } from '../src/config/constants';
import { getRegistry } from '../src/config/registry';
import { enumerateRoutes, routeKey, type RoutePlan } from '../src/venues/plan';
import { encodeSwap, payloadHash, PERMIT2_DOMAIN, PERMIT_SINGLE_TYPES } from '../src/build/encode';
import { assertApproval, assertPermit, assertSwap, reviewedIntent } from '../frontend/src/dashboard/tradeGuard';
import { assertSwapDeadline, connectWallet, ensureSession, getSwapDeadline, isWalletRejection, sendTransaction, signTypedData, SwapSimulationError, WalletSessionChangedError, type EIP1193Provider, type WalletSession } from '../frontend/src/wallet';
import { readTrackedBuilds, runTrackedSend } from '../frontend/src/storage';

const address = '0x1111111111111111111111111111111111111111';
const other = '0x2222222222222222222222222222222222222222';
const config: ApiConfig = {
  mode: 'trade', chainId: 4663, chainName: 'Robinhood Chain', rpcUrl: 'https://example.invalid',
  paymentToken: { symbol: 'USDG', address, decimals: 6 }, router: other, permit2: address,
  fee: { bps: 10, recipient: other, token: 'USDG' }, routingEnabled: true, receiptSigner: null,
  maxTradeUsd: 100, defaultSlippageBps: 50, quoteTtlMs: 30000, rulesVersion: '1', testerMode: false,
};

function fakeWallet(account: string, chainId: string) {
  const calls: string[] = [];
  const provider = { request: async ({ method }: { method: string }) => {
    calls.push(method);
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return chainId;
    throw new Error(`Unexpected wallet request: ${method}`);
  } } as unknown as EIP1193Provider;
  return { session: { address, chainId: 4663, provider } satisfies WalletSession, calls };
}

describe('wallet session boundary', () => {
  test('connects only after explicit account access on the configured chain', async () => {
    const calls: string[] = [];
    const provider = { request: async ({ method }: { method: string }) => {
      calls.push(method);
      if (method === 'eth_requestAccounts') return [address];
      if (method === 'eth_chainId') return '0x1237';
      throw new Error(`Unexpected wallet request: ${method}`);
    } } as unknown as EIP1193Provider;
    const session = await connectWallet(config, provider);
    expect(session.address).toBe(address);
    expect(session.chainId).toBe(4663);
    expect(calls).toEqual(['eth_requestAccounts', 'eth_chainId']);
  });

  test('accepts the connected account on the configured chain', async () => {
    const { session } = fakeWallet(address, '0x1237');
    await expect(ensureSession(session, config)).resolves.toBeUndefined();
  });

  test('account or chain drift blocks transaction requests', async () => {
    for (const state of [fakeWallet(other, '0x1237'), fakeWallet(address, '0x1')]) {
      await expect(sendTransaction(state.session, config, { from: address, to: other, data: '0x', value: '0', chainId: 4663 })).rejects.toThrow();
      expect(state.calls).not.toContain('eth_sendTransaction');
    }
  });

  test('binds the chain in the wallet request and rejects a last-moment network change', async () => {
    const hash = `0x${'ab'.repeat(32)}` as const;
    let chainReads = 0;
    const sent: { chainId?: string }[] = [];
    let changeChain = false;
    const provider = { request: async ({ method, params }: { method: string; params?: readonly unknown[] }) => {
      if (method === 'eth_accounts') return [address];
      if (method === 'eth_chainId') return changeChain && ++chainReads > 1 ? '0x1' : '0x1237';
      if (method === 'eth_sendTransaction') { sent.push(params?.[0] as { chainId?: string }); return hash; }
      throw new Error(`Unexpected wallet request: ${method}`);
    } } as unknown as EIP1193Provider;
    const session = { address, chainId: 4663, provider };
    const tx = { from: address, to: address, data: '0x', value: '0', chainId: 4663 };
    await expect(sendTransaction(session, config, tx)).resolves.toBe(hash);
    expect(sent[0]?.chainId).toBe('0x1237');
    sent.length = 0; chainReads = 0; changeChain = true;
    await expect(sendTransaction(session, config, tx)).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });

  test('disconnect during viem chain read prevents the transaction request reaching the wallet', async () => {
    const chainRead = Promise.withResolvers<string>(), started = Promise.withResolvers<void>();
    const calls: string[] = [];
    let active = true, chainReads = 0;
    const provider = { request: async ({ method }: { method: string }) => {
      calls.push(method);
      if (method === 'eth_accounts') return [address];
      if (method === 'eth_chainId') {
        if (++chainReads === 1) return '0x1237';
        started.resolve();
        return await chainRead.promise;
      }
      if (method === 'eth_sendTransaction' || method === 'wallet_sendTransaction') return `0x${'ab'.repeat(32)}`;
      throw new Error(`Unexpected wallet request: ${method}`);
    } } as unknown as EIP1193Provider;
    const sending = sendTransaction({ address, chainId: 4663, provider, isActive: () => active }, config, { from: address, to: address, data: '0x', value: '0', chainId: 4663 });
    await started.promise;
    active = false;
    chainRead.resolve('0x1237');
    await expect(sending).rejects.toThrow('Wallet disconnected');
    expect(calls).not.toContain('eth_sendTransaction');
    expect(calls).not.toContain('wallet_sendTransaction');
  });

  test('disconnect blocks the wallet namespace fallback without claiming the first request was cancelled', async () => {
    const sent = Promise.withResolvers<void>(), result = Promise.withResolvers<string>();
    const calls: string[] = [];
    let active = true;
    const provider = { request: async ({ method }: { method: string }) => {
      calls.push(method);
      if (method === 'eth_accounts') return [address];
      if (method === 'eth_chainId') return '0x1237';
      if (method === 'eth_sendTransaction') { sent.resolve(); return await result.promise; }
      if (method === 'wallet_sendTransaction') return `0x${'ab'.repeat(32)}`;
      throw new Error(`Unexpected wallet request: ${method}`);
    } } as unknown as EIP1193Provider;
    const sending = sendTransaction({ address, chainId: 4663, provider, isActive: () => active }, config, { from: address, to: address, data: '0x', value: '0', chainId: 4663 });
    await sent.promise;
    active = false;
    result.reject(Object.assign(new Error('Method not found'), { code: -32601 }));
    const error = await sending.then(() => null, reason => reason);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(WalletSessionChangedError);
    expect(calls).toContain('eth_sendTransaction');
    expect(calls).not.toContain('wallet_sendTransaction');
  });

  test('disconnect before viem signs prevents typed-data requests reaching the wallet', async () => {
    let active = true;
    const calls: string[] = [];
    const provider = { request: async ({ method }: { method: string }) => {
      calls.push(method);
      if (method === 'eth_accounts') return [address];
      if (method === 'eth_chainId') return '0x1237';
      if (method === 'eth_signTypedData_v4') return `0x${'ab'.repeat(65)}`;
      throw new Error(`Unexpected wallet request: ${method}`);
    } } as unknown as EIP1193Provider;
    const data = {
      domain: { name: 'Test', version: '1', chainId: 4663 },
      types: { Message: [{ name: 'value', type: 'uint256' }] }, primaryType: 'Message',
      get message() { active = false; return { value: 1n }; },
    };
    await expect(signTypedData({ address, chainId: 4663, provider, isActive: () => active }, config, data)).rejects.toThrow('Wallet disconnected');
    expect(calls).not.toContain('eth_signTypedData_v4');
  });

  test('preserves wallet signing requests and does not reclassify a rejection after delivery', async () => {
    const signature = `0x${'ab'.repeat(65)}` as const;
    const requested = Promise.withResolvers<void>(), result = Promise.withResolvers<string>();
    let active = true, rejectAfterDelivery = false;
    const requests: unknown[] = [];
    const provider = {
      request: async function ({ method, params }: { method: string; params?: readonly unknown[] }) {
        expect(this).toBe(provider);
        if (method === 'eth_accounts') return [address];
        if (method === 'eth_chainId') return '0x1237';
        if (method === 'eth_signTypedData_v4') {
          requests.push(params);
          if (rejectAfterDelivery) { requested.resolve(); return await result.promise; }
          return signature;
        }
        throw new Error(`Unexpected wallet request: ${method}`);
      },
    } as unknown as EIP1193Provider;
    const session = { address, chainId: 4663, provider, isActive: () => active };
    const data = { domain: { name: 'Test', version: '1', chainId: 4663 }, types: { Message: [{ name: 'value', type: 'uint256' }] }, primaryType: 'Message', message: { value: 1n } };
    await expect(signTypedData(session, config, data)).resolves.toBe(signature);
    expect((requests[0] as unknown[])[0]).toBe(address);
    rejectAfterDelivery = true;
    const signing = signTypedData(session, config, data);
    await requested.promise;
    active = false;
    result.reject(Object.assign(new Error('User rejected'), { code: 4001 }));
    try { await signing; throw new Error('Expected wallet rejection'); }
    catch (error) { expect(isWalletRejection(error)).toBe(true); }
    expect(requests).toHaveLength(2);
  });

  test('decodes the finalized router deadline and rejects missing or malformed calldata', () => {
    const deadline = 1_700_000_600n;
    const data = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', [], deadline] });
    const noDeadline = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', []] });
    expect(getSwapDeadline(data)).toBe(deadline);
    expect(getSwapDeadline(noDeadline)).toBeUndefined();
    expect(() => getSwapDeadline('0x1234')).toThrow('could not be decoded');
  });

  test('rejects an expired swap before asking the wallet to send, even while the build is valid', async () => {
    const finalizedAt = 1_700_000_000;
    const clock = spyOn(Date, 'now').mockReturnValue((finalizedAt + 11 * 60) * 1000);
    const { session, calls } = fakeWallet(address, '0x1237');
    const data = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', [], BigInt(finalizedAt + 10 * 60)] });
    try {
      expect((finalizedAt + 30 * 60) * 1000).toBeGreaterThan(Date.now());
      const liveData = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', [], BigInt(finalizedAt + 12 * 60)] });
      expect(() => assertSwapDeadline(liveData)).not.toThrow();
      await expect(sendTransaction(session, config, { from: address, to: config.router, data, value: '0', chainId: config.chainId })).rejects.toThrow('Swap deadline');
      expect(calls).not.toContain('eth_sendTransaction');
      const noDeadline = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', []] });
      expect(getSwapDeadline(data)).toBe(BigInt(finalizedAt + 10 * 60));
      await expect(sendTransaction(session, config, { from: address, to: config.router, data: noDeadline, value: '0', chainId: config.chainId })).rejects.toThrow('Swap deadline');
      await expect(sendTransaction(session, config, { from: address, to: config.router, data: '0x1234', value: '0', chainId: config.chainId })).rejects.toThrow('could not be decoded');
      clock.mockReturnValue((finalizedAt + 12 * 60) * 1000);
      await expect(sendTransaction(session, config, { from: address, to: config.router, data: liveData, value: '0', chainId: config.chainId })).rejects.toThrow('Swap deadline');
      expect(calls).not.toContain('eth_sendTransaction');
      expect(() => assertSwapDeadline(noDeadline)).toThrow('Swap deadline');
    } finally {
      clock.mockRestore();
    }
  });

  test('blocks a swap that expires during the wallet chain read', async () => {
    const deadline = 1_700_000_600;
    const clock = spyOn(Date, 'now').mockReturnValue((deadline - 1) * 1000);
    const chainRead = Promise.withResolvers<string>(), started = Promise.withResolvers<void>();
    const calls: string[] = [];
    let chainReads = 0;
    const provider = { request: async ({ method }: { method: string }) => {
      calls.push(method);
      if (method === 'eth_accounts') return [address];
      if (method === 'eth_chainId') {
        if (++chainReads === 1) return '0x1237';
        started.resolve();
        return await chainRead.promise;
      }
      if (method === 'eth_sendTransaction' || method === 'wallet_sendTransaction') return `0x${'ab'.repeat(32)}`;
      throw new Error(`Unexpected wallet request: ${method}`);
    } } as unknown as EIP1193Provider;
    const data = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', [], BigInt(deadline)] });
    try {
      const sending = sendTransaction({ address, chainId: 4663, provider }, config, { from: address, to: config.router, data, value: '0', chainId: config.chainId });
      await started.promise;
      clock.mockReturnValue(deadline * 1000);
      chainRead.resolve('0x1237');
      await expect(sending).rejects.toThrow('Swap deadline');
      expect(calls).not.toContain('eth_sendTransaction');
      expect(calls).not.toContain('wallet_sendTransaction');
    } finally {
      clock.mockRestore();
    }
  });

  test('simulates the exact reviewed swap on the selected wallet before sending it', async () => {
    const requests: { method: string; params?: readonly unknown[] }[] = [];
    const hash = `0x${'ab'.repeat(32)}` as const;
    const provider = { request: async function (request: { method: string; params?: readonly unknown[] }) {
      expect(this).toBe(provider);
      requests.push(request);
      if (request.method === 'eth_accounts') return [address];
      if (request.method === 'eth_chainId') return '0x1237';
      if (request.method === 'eth_call') return '0x';
      if (request.method === 'eth_sendTransaction') return hash;
      throw new Error(`Unexpected wallet request: ${request.method}`);
    } } as unknown as EIP1193Provider;
    const data = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', [], BigInt(Math.floor(Date.now() / 1000) + 600)] });
    const tx = { from: address, to: other, data, value: '0', gas: '533241', chainId: config.chainId };
    await expect(sendTransaction({ address, chainId: config.chainId, provider }, config, tx)).resolves.toBe(hash);
    const calls = requests.filter(request => request.method === 'eth_call');
    const sends = requests.filter(request => request.method === 'eth_sendTransaction');
    expect(calls).toHaveLength(1);
    expect(sends).toHaveLength(1);
    const sent = sends[0].params?.[0] as Record<string, unknown>;
    expect(calls[0].params).toEqual([{ from: sent.from, to: sent.to, value: sent.value, data: sent.data, gas: sent.gas }, 'latest']);
    expect({ from: sent.from, to: sent.to, data: sent.data, value: sent.value, gas: sent.gas }).toEqual({
      from: tx.from, to: tx.to, data: tx.data, value: toHex(0n), gas: toHex(533241n),
    });
    expect(requests.indexOf(calls[0])).toBeLessThan(requests.indexOf(sends[0]));
    expect(requests.filter(request => request.method === 'wallet_sendTransaction')).toHaveLength(0);
  });

  test('fails closed on reverted, malformed, or unavailable wallet simulations without exposing payloads', async () => {
    const revert = `0x8b063d73${'0'.repeat(128)}`;
    const rpcError = Object.assign(new Error('private calldata and signature'), { code: -32000, data: { originalError: { data: revert } } });
    const transportError = Object.assign(new Error('private calldata and signature'), { code: 4001 });
    for (const failure of [rpcError, transportError, undefined, 'not hex', '0x1', null]) {
      const calls: string[] = [];
      const provider = { request: async ({ method }: { method: string }) => {
        calls.push(method);
        if (method === 'eth_accounts') return [address];
        if (method === 'eth_chainId') return '0x1237';
        if (method === 'eth_call') {
          if (failure instanceof Error) throw failure;
          return failure;
        }
        if (method === 'eth_sendTransaction' || method === 'wallet_sendTransaction') return `0x${'ab'.repeat(32)}`;
        throw new Error(`Unexpected wallet request: ${method}`);
      } } as unknown as EIP1193Provider;
      const data = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', [], BigInt(Math.floor(Date.now() / 1000) + 600)] });
      const error = await sendTransaction({ address, chainId: config.chainId, provider }, config, { from: address, to: other, data, value: '0', gas: '533241', chainId: config.chainId }).then(() => null, reason => reason);
      expect(error).toBeInstanceOf(SwapSimulationError);
      expect(error.message).not.toContain('private');
      expect(error.message).not.toContain(data);
      expect(error.message).toContain(failure === rpcError ? 'price moved below your reviewed minimum' : 'simulation failed or could not be completed');
      if (failure instanceof Error) expect(error.cause).toBe(failure);
      expect(calls.filter(method => method === 'eth_call')).toHaveLength(1);
      expect(calls).not.toContain('eth_sendTransaction');
      expect(calls).not.toContain('wallet_sendTransaction');
    }
  });

  test('blocks a swap if the wallet disconnects, changes account, or changes network during simulation', async () => {
    for (const change of ['disconnect', 'account', 'network']) {
      const result = Promise.withResolvers<string>(), started = Promise.withResolvers<void>();
      const calls: string[] = [];
      let active = true, account = address, chain = '0x1237';
      const provider = { request: async ({ method }: { method: string }) => {
        calls.push(method);
        if (method === 'eth_accounts') return [account];
        if (method === 'eth_chainId') return chain;
        if (method === 'eth_call') { started.resolve(); return await result.promise; }
        if (method === 'eth_sendTransaction' || method === 'wallet_sendTransaction') return `0x${'ab'.repeat(32)}`;
        throw new Error(`Unexpected wallet request: ${method}`);
      } } as unknown as EIP1193Provider;
      const data = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', [], BigInt(Math.floor(Date.now() / 1000) + 600)] });
      const sending = sendTransaction({ address, chainId: config.chainId, provider, isActive: () => active }, config, { from: address, to: other, data, value: '0', gas: '533241', chainId: config.chainId });
      await started.promise;
      if (change === 'disconnect') active = false;
      if (change === 'account') account = other;
      if (change === 'network') chain = '0x1';
      result.resolve('0x');
      await expect(sending).rejects.toBeInstanceOf(WalletSessionChangedError);
      expect(calls).not.toContain('eth_sendTransaction');
      expect(calls).not.toContain('wallet_sendTransaction');
    }
  });

  test('blocks a swap whose deadline expires while simulation is pending', async () => {
    const deadline = 1_700_000_600;
    const clock = spyOn(Date, 'now').mockReturnValue((deadline - 1) * 1000);
    const result = Promise.withResolvers<string>(), started = Promise.withResolvers<void>();
    const calls: string[] = [];
    const provider = { request: async ({ method }: { method: string }) => {
      calls.push(method);
      if (method === 'eth_accounts') return [address];
      if (method === 'eth_chainId') return '0x1237';
      if (method === 'eth_call') { started.resolve(); return await result.promise; }
      if (method === 'eth_sendTransaction' || method === 'wallet_sendTransaction') return `0x${'ab'.repeat(32)}`;
      throw new Error(`Unexpected wallet request: ${method}`);
    } } as unknown as EIP1193Provider;
    const data = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', [], BigInt(deadline)] });
    try {
      const sending = sendTransaction({ address, chainId: config.chainId, provider }, config, { from: address, to: other, data, value: '0', gas: '533241', chainId: config.chainId });
      await started.promise;
      clock.mockReturnValue(deadline * 1000);
      result.resolve('0x');
      await expect(sending).rejects.toThrow('Swap deadline');
      expect(calls).not.toContain('eth_sendTransaction');
      expect(calls).not.toContain('wallet_sendTransaction');
    } finally {
      clock.mockRestore();
    }
  });

  test('clears the tracked marker for a simulation failure but retains it for an uncertain send', async () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const locks = { request: async (_name: string, _options: unknown, action: (lock: object) => unknown) => action({}) } as unknown as LockManager;
    let failSimulation = true, rejectSend = false, sends = 0;
    const provider = { request: async ({ method }: { method: string }) => {
      if (method === 'eth_accounts') return [address];
      if (method === 'eth_chainId') return '0x1237';
      if (method === 'eth_call') {
        if (failSimulation) throw Object.assign(new Error('execution reverted'), { data: `0x8b063d73${'0'.repeat(128)}` });
        return '0x';
      }
      if (method === 'eth_sendTransaction') {
        sends++;
        if (rejectSend) throw Object.assign(new Error('private wallet rejection details'), { code: 4001 });
        throw new Error('network lost after delivery');
      }
      throw new Error(`Unexpected wallet request: ${method}`);
    } } as unknown as EIP1193Provider;
    const signature = `0x${'ab'.repeat(65)}` as const;
    const data = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', [signature], BigInt(Math.floor(Date.now() / 1000) + 600)] });
    const session = { address, chainId: config.chainId, provider };
    const tx = { from: address, to: other, data, value: '0', gas: '533241', chainId: config.chainId };
    const send = () => runTrackedSend(storage, locks, 'build-1', 'swap', () => sendTransaction(session, config, tx), error => error instanceof SwapSimulationError || error instanceof WalletSessionChangedError || isWalletRejection(error));
    await expect(send()).rejects.toBeInstanceOf(SwapSimulationError);
    expect(sends).toBe(0);
    expect(readTrackedBuilds(storage)[0].pending).toBeUndefined();
    failSimulation = false;
    rejectSend = true;
    const rejection = await send().then(() => null, reason => reason);
    expect(isWalletRejection(rejection)).toBe(true);
    expect(rejection.message).not.toContain('private');
    expect(rejection.message).not.toContain(data);
    expect(rejection.message).not.toContain(signature.slice(2));
    expect(readTrackedBuilds(storage)[0].pending).toBeUndefined();
    rejectSend = false;
    sends = 0;
    const error = await send().then(() => null, reason => reason);
    expect(error).toBeInstanceOf(Error);
    expect(isWalletRejection(error)).toBe(false);
    expect(error.message).not.toContain(data);
    expect(error.message).not.toContain(signature.slice(2));
    expect(error.message).toContain('do not send again');
    expect(sends).toBe(1);
    expect(readTrackedBuilds(storage)[0].pending).toBe('swap');
  });

  test('does not retry a delivered swap through the wallet namespace', async () => {
    const calls: string[] = [];
    const provider = { request: async ({ method }: { method: string }) => {
      calls.push(method);
      if (method === 'eth_accounts') return [address];
      if (method === 'eth_chainId') return '0x1237';
      if (method === 'eth_call') return '0x';
      if (method === 'eth_sendTransaction') throw Object.assign(new Error('Method not found'), { code: -32601 });
      if (method === 'wallet_sendTransaction') return `0x${'ab'.repeat(32)}`;
      throw new Error(`Unexpected wallet request: ${method}`);
    } } as unknown as EIP1193Provider;
    const data = encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: ['0x', [], BigInt(Math.floor(Date.now() / 1000) + 600)] });
    const error = await sendTransaction({ address, chainId: config.chainId, provider }, config, { from: address, to: other, data, value: '0', gas: '533241', chainId: config.chainId }).then(() => null, reason => reason);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(SwapSimulationError);
    expect(calls.filter(method => method === 'eth_call')).toHaveLength(1);
    expect(calls.filter(method => method === 'eth_sendTransaction')).toHaveLength(1);
    expect(calls).not.toContain('wallet_sendTransaction');
  });

  test('discards a typed-data signature if the account changes while the wallet prompt is open', async () => {
    let active = address;
    const provider = { request: async ({ method }: { method: string }) => {
      if (method === 'eth_accounts') return [active];
      if (method === 'eth_chainId') return '0x1237';
      if (method === 'eth_signTypedData_v4') { active = other; return `0x${'ab'.repeat(65)}`; }
      throw new Error(`Unexpected wallet request: ${method}`);
    } } as unknown as EIP1193Provider;
    const data = { domain: { name: 'Test', version: '1', chainId: 4663 }, types: { Message: [{ name: 'value', type: 'uint256' }] }, primaryType: 'Message', message: { value: 1n } };
    await expect(signTypedData({ address, chainId: 4663, provider }, config, data)).rejects.toThrow('Wallet account changed');
  });

  test('recognizes nested user rejection without treating network failures as cancellation', () => {
    expect(isWalletRejection({ cause: { code: 4001 } })).toBe(true);
    expect(isWalletRejection(new Error('network unavailable'))).toBe(false);
  });
});

describe('browser reviewed trade guard', () => {
  const now = 1_800_000_000;
  const feeRecipient = '0x3333333333333333333333333333333333333333';
  const trustedConfig: ApiConfig = {
    ...config, router: ADDR.universalRouter, permit2: ADDR.permit2,
    paymentToken: { symbol: 'USDG', address: ADDR.usdg, decimals: 6 },
    fee: { bps: 10, recipient: feeRecipient, token: 'USDG' },
  };

  function terms(plan: RoutePlan): { quote: Quote; route: RouteOption } {
    const buy = plan.side === 'buy';
    const totalIn = buy ? 1_000_000n : 1_000_000_000_000_000_000n;
    const expectedOut = buy ? 1_000_000_000_000_000_000n : 2_000_000n;
    const fee = (buy ? totalIn : expectedOut) / 1000n;
    const minOut = (buy ? expectedOut : expectedOut - fee) * 9950n / 10000n;
    const listing = plan.listing;
    const route: RouteOption = {
      routeId: 'route', listingId: `rhc:${listing.address}`, issuer: listing.issuer, symbol: listing.symbol,
      token: listing.address, decimals: listing.decimals, routeLabel: plan.label, routeKey: routeKey(plan),
      tokenIn: plan.tokenIn, tokenOut: plan.tokenOut, totalInRaw: totalIn.toString(),
      swapInRaw: (buy ? totalIn - fee : totalIn).toString(), expectedOutRaw: expectedOut.toString(), minOutRaw: minOut.toString(),
      kerbFee: { bps: 10, raw: fee.toString(), usd: buy ? '0.001000' : '0.002000', token: ADDR.usdg, recipient: feeRecipient },
      sharesPerToken: '1', expectedShares: '1', minShares: buy ? '0.995' : '1',
      expectedNetUsd: buy ? null : '1.998000', minNetUsd: buy ? null : '1.988010',
      execPricePerShare: '1', allInPricePerShare: null, gas: { units: '0', eth: '0', usd: null },
      premiumBps: null, impactBps: null, score: null, flags: [],
      conversion: { source: 'fixture', readAt: '', normalizationVersion: 'fixture', pending: null },
    };
    const ticker = getRegistry().tickers.find(item => item.listings.some(l => l.address === listing.address))!;
    return { route, quote: {
      quoteId: 'quote', ticker: ticker.ticker, name: ticker.name, side: plan.side, amount: '1', slippageBps: 50,
      createdAt: '', expiresAt: '', routes: [route], refusals: [], reference: null, chainlink: [], disclosures: [],
    } };
  }

  test('accepts generated approval, permit and swaps across the committed route allowlist', () => {
    for (const ticker of getRegistry().tickers) for (const listing of ticker.listings.filter(item => item.verified)) {
      for (const side of ['buy', 'sell'] as const) for (const plan of enumerateRoutes(ticker, listing, side)) {
        const { quote, route } = terms(plan);
        const intent = reviewedIntent(trustedConfig, quote, route, address, now);
        expect(routeKey(intent.plan)).toBe(route.routeKey);
        expect(intent.totalIn.toString()).toBe(route.totalInRaw);
        expect(intent.minOut.toString()).toBe(route.minOutRaw);
        const approve: Extract<Step, { kind: 'approve' }> = {
          kind: 'approve', description: '', tx: { chainId: RHC_CHAIN_ID, from: address, to: plan.tokenIn, value: '0',
            data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ADDR.permit2, intent.totalIn] }) },
        };
        const permit: Extract<Step, { kind: 'permit' }> = {
          kind: 'permit', description: '', typedData: { domain: PERMIT2_DOMAIN, types: {
            PermitSingle: [...PERMIT_SINGLE_TYPES.PermitSingle], PermitDetails: [...PERMIT_SINGLE_TYPES.PermitDetails],
          }, primaryType: 'PermitSingle',
            message: { details: { token: plan.tokenIn, amount: intent.totalIn.toString(), expiration: now + 1800, nonce: 0 },
              spender: ADDR.universalRouter, sigDeadline: String(now + 1800) } },
        };
        const data = encodeSwap({ side, user: address, plan, totalIn: intent.totalIn, swapIn: BigInt(route.swapInRaw),
          minOut: intent.minOut, feeBps: intent.feeBps, feeRaw: intent.feeRaw, feeRecipient, deadline: BigInt(now + 600) }).data;
        const tx = { chainId: RHC_CHAIN_ID, from: intent.user, to: ADDR.universalRouter, value: '0' as const, data, gas: null };
        const swap: Extract<Step, { kind: 'swap' }> = { kind: 'swap', description: '', tx,
          payloadHash: payloadHash({ ...tx, value: 0n }) };
        expect(() => assertApproval(approve, intent)).not.toThrow();
        expect(() => assertPermit(permit, intent)).not.toThrow();
        expect(() => assertSwap(swap, intent)).not.toThrow();
        expect(() => assertPermit(permit, { ...intent, nowSeconds: now + 1800 })).toThrow();
        expect(() => assertSwap(swap, { ...intent, nowSeconds: now + 600 })).toThrow();
      }
    }
  });

  test('accepts a fee-free fractional-token sell at the reviewed conversion', () => {
    const ticker = getRegistry().tickers[0];
    const plan = enumerateRoutes(ticker, ticker.listings[0], 'sell')[0];
    const { quote, route } = terms(plan);
    const freeConfig = { ...trustedConfig, fee: { bps: 0, recipient: null, token: 'USDG' } };
    const freeRoute = { ...route, totalInRaw: '500000000000000000', swapInRaw: '500000000000000000',
      minOutRaw: '1990000', sharesPerToken: '2', expectedNetUsd: '2.000000', minNetUsd: '1.990000',
      kerbFee: { bps: 0, raw: '0', usd: '0', token: ADDR.usdg, recipient: null } };
    const intent = reviewedIntent(freeConfig, quote, freeRoute, address, now);
    expect(intent.totalIn).toBe(500_000_000_000_000_000n);
    expect(intent.minOut).toBe(1_990_000n);
  });

  test('rejects an ordinary zero-amount quote before any wallet operation', () => {
    const ticker = getRegistry().tickers[0];
    const plan = enumerateRoutes(ticker, ticker.listings[0], 'buy')[0];
    const { quote, route } = terms(plan);
    expect(() => reviewedIntent(trustedConfig, { ...quote, amount: '0' }, route, address, now)).toThrow();
  });
});
