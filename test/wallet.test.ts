import { describe, expect, spyOn, test } from 'bun:test';
import { encodeFunctionData } from 'viem';
import { universalRouterAbi } from '../src/chain/abis';
import type { ApiConfig } from '../src/client';
import { assertSwapDeadline, connectWallet, ensureSession, isWalletRejection, sendTransaction, signTypedData, type EIP1193Provider, type WalletSession } from '../frontend/src/wallet';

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
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'ethereum');
    const calls: string[] = [];
    Object.defineProperty(globalThis, 'ethereum', { configurable: true, value: { request: async ({ method }: { method: string }) => {
      calls.push(method);
      if (method === 'eth_requestAccounts') return [address];
      if (method === 'eth_chainId') return '0x1237';
      throw new Error(`Unexpected wallet request: ${method}`);
    } } });
    try {
      const session = await connectWallet(config);
      expect(session.address).toBe(address);
      expect(session.chainId).toBe(4663);
      expect(calls).toEqual(['eth_requestAccounts', 'eth_chainId']);
    } finally {
      if (previous) Object.defineProperty(globalThis, 'ethereum', previous);
      else Reflect.deleteProperty(globalThis, 'ethereum');
    }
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
      expect(() => assertSwapDeadline(noDeadline)).toThrow('Swap deadline');
    } finally {
      clock.mockRestore();
    }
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
