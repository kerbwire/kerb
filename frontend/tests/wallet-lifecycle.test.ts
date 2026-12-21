import { describe, expect, test } from 'bun:test';
import type { ApiConfig } from '../../src/client';
import { WalletLifecycle, walletStorageKey, type WalletView } from '../src/wallet-lifecycle';
import { ensureSession, type EIP1193Provider } from '../src/wallet';

const address = '0x1111111111111111111111111111111111111111';
const other = '0x2222222222222222222222222222222222222222';
const config: ApiConfig = {
  mode: 'trade', chainId: 4663, chainName: 'Robinhood Chain', rpcUrl: 'https://example.invalid',
  paymentToken: { symbol: 'USDG', address, decimals: 6 }, router: other, permit2: address,
  fee: { bps: 10, recipient: other, token: 'USDG' }, routingEnabled: true, receiptSigner: null,
  maxTradeUsd: 100, defaultSlippageBps: 50, quoteTtlMs: 30000, rulesVersion: '1', testerMode: false,
};
const meta = { uuid: '11111111-1111-4111-8111-111111111111', rdns: 'io.metamask', name: 'MetaMask', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' };
const rainbow = { uuid: '22222222-2222-4222-8222-222222222222', rdns: 'me.rainbow', name: 'Rainbow', icon: 'data:image/png;base64,AA==' };

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) { this.data.set(key, value); }
}
function fakeProvider(account = address, grantEvent?: string[]) {
  const calls: string[] = [];
  const listeners = new Map<string, Set<(value?: unknown) => void>>();
  let accountRead: Promise<string[]> | null = null;
  let requestedAccounts: Promise<string[]> | null = null;
  let chain = '0x1237';
  const provider = {
    request: async ({ method }: { method: string }) => {
      calls.push(method);
      if (method === 'eth_requestAccounts') {
        if (grantEvent) listeners.get('accountsChanged')?.forEach(listener => listener(grantEvent));
        return requestedAccounts ? await requestedAccounts : [account];
      }
      if (method === 'eth_accounts') return accountRead ? await accountRead : account ? [account] : [];
      if (method === 'eth_chainId') return chain;
      throw new Error(`Unexpected wallet request: ${method}`);
    },
    on: (event: string, listener: (value?: unknown) => void) => { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event)!.add(listener); },
    removeListener: (event: string, listener: (value?: unknown) => void) => { listeners.get(event)?.delete(listener); },
  } as unknown as EIP1193Provider;
  return { provider, calls, emit: (event: string, value?: unknown) => listeners.get(event)?.forEach(listener => listener(value)), capture: (event: string) => [...(listeners.get(event) || [])], delayAccounts: (promise: Promise<string[]>) => { accountRead = promise; }, delayRequestedAccounts: (promise: Promise<string[]>) => { requestedAccounts = promise; }, setChain: (value: string) => { chain = value; } };
}
function setup(storage = new MemoryStorage()) {
  const target = new EventTarget() as Window;
  const lifecycle = new WalletLifecycle(target, () => storage);
  let view!: WalletView;
  lifecycle.subscribe(value => { view = value; });
  lifecycle.start();
  lifecycle.setConfig(config);
  return { target, lifecycle, storage, view: () => view, announce: (info: object, provider: EIP1193Provider) => target.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { info, provider } })) };
}
const flush = () => { const { promise, resolve } = Promise.withResolvers<void>(); setImmediate(resolve); return promise; };

describe('wallet discovery and lifecycle', () => {
  test('selects the announced provider, not the conflicting legacy injection, and restores with read-only calls', async () => {
    const a = fakeProvider(), b = fakeProvider(other), first = setup();
    Object.assign(first.target, { ethereum: b.provider });
    first.announce(meta, a.provider); first.announce(rainbow, b.provider);
    expect(first.lifecycle.legacyWallet()).toBeNull();
    await first.lifecycle.connect(first.view().wallets[0]);
    expect(first.view().wallet?.provider).toBe(a.provider);
    expect(first.view().wallet?.walletIcon).toBe(meta.icon);
    expect(b.calls).toEqual([]);
    expect(JSON.parse(first.storage.getItem(walletStorageKey)!)).toEqual({ rdns: meta.rdns, address, chainId: 4663 });
    const restored = setup(first.storage), next = fakeProvider();
    restored.announce(meta, next.provider);
    await flush();
    expect(restored.view().wallet?.provider).toBe(next.provider);
    expect(next.calls.sort()).toEqual(['eth_accounts', 'eth_chainId']);
    restored.lifecycle.disconnect();
    expect(restored.storage.getItem(walletStorageKey)).toBeNull();
    expect(setup(restored.storage).view().wallet).toBeNull();
  });

  test('ignores invalid announcements and never restores an ambiguous legacy provider', async () => {
    const first = setup(), provider = fakeProvider();
    first.announce({ ...meta, name: 'Bad\u202ewallet' }, provider.provider);
    expect(first.view().wallets).toHaveLength(0);
    Object.assign(first.target, { ethereum: provider.provider });
    const legacy = first.lifecycle.legacyWallet()!;
    await first.lifecycle.connect(legacy);
    expect(first.view().wallet?.provider).toBe(provider.provider);
    expect(first.storage.getItem(walletStorageKey)).toBeNull();
    expect(first.view().message).toContain('visit only');
  });

  test('does not load remote wallet icons', () => {
    const state = setup(), wallet = fakeProvider();
    state.announce({ ...meta, icon: 'https://example.invalid/tracker.svg' }, wallet.provider);
    expect(state.view().wallets[0].icon).toBe('');
  });

  test('all provider invalidation events clear the remembered session', async () => {
    for (const event of ['accountsChanged', 'chainChanged', 'disconnect']) {
      const state = setup(), wallet = fakeProvider();
      state.announce(meta, wallet.provider);
      await state.lifecycle.connect(state.view().wallets[0]);
      wallet.emit(event);
      expect(state.view().wallet).toBeNull();
      expect(state.storage.getItem(walletStorageKey)).toBeNull();
    }
  });

  test('rejects changed or locked accounts and wrong chains without prompting', async () => {
    for (const [account, chain] of [[other, '0x1237'], ['', '0x1237'], [address, '0x1']]) {
      const storage = new MemoryStorage();
      storage.setItem(walletStorageKey, JSON.stringify({ rdns: meta.rdns, address, chainId: 4663 }));
      const state = setup(storage), wallet = fakeProvider(account);
      wallet.setChain(chain); state.announce(meta, wallet.provider);
      await flush();
      expect(state.view().wallet).toBeNull();
      expect(storage.getItem(walletStorageKey)).toBeNull();
      expect(wallet.calls).not.toContain('eth_requestAccounts');
    }
  });

  test('disconnect and provider changes invalidate a session and prevent an in-flight restore from winning', async () => {
    const storage = new MemoryStorage();
    storage.setItem(walletStorageKey, JSON.stringify({ rdns: meta.rdns, address, chainId: 4663 }));
    const state = setup(storage), wallet = fakeProvider();
    const delayed = Promise.withResolvers<string[]>();
    wallet.delayAccounts(delayed.promise);
    state.announce(meta, wallet.provider);
    expect(state.view().busy).toBe(true);
    state.lifecycle.disconnect(); delayed.resolve([address]); await flush();
    expect(state.view().wallet).toBeNull();
    expect(storage.getItem(walletStorageKey)).toBeNull();
    const fresh = setup(); fresh.announce(meta, wallet.provider);
    await fresh.lifecycle.connect(fresh.view().wallets[0]);
    const session = fresh.view().wallet!;
    wallet.emit('chainChanged');
    expect(fresh.view().wallet).toBeNull();
    await expect(ensureSession(session, config)).rejects.toThrow('disconnected');
    expect(fresh.storage.getItem(walletStorageKey)).toBeNull();
  });

  test('a deliberate selection supersedes a slow restoration', async () => {
    const storage = new MemoryStorage();
    storage.setItem(walletStorageKey, JSON.stringify({ rdns: meta.rdns, address, chainId: 4663 }));
    const state = setup(storage), a = fakeProvider(), b = fakeProvider(other);
    const delayed = Promise.withResolvers<string[]>();
    a.delayAccounts(delayed.promise);
    state.announce(meta, a.provider); state.announce(rainbow, b.provider);
    await state.lifecycle.connect(state.view().wallets[1]);
    delayed.resolve([address]); await flush();
    expect(state.view().wallet?.provider).toBe(b.provider);
    expect(JSON.parse(storage.getItem(walletStorageKey)!).rdns).toBe(rainbow.rdns);
  });

  test('accepts the initial account grant event but rejects a different or empty grant', async () => {
    for (const [grant, accepted] of [[[address], true], [[other], false], [[], false]] as const) {
      const state = setup(), wallet = fakeProvider(address, [...grant]);
      state.announce(meta, wallet.provider);
      await state.lifecycle.connect(state.view().wallets[0]);
      expect(state.view().wallet?.address ?? null).toBe(accepted ? address : null);
      expect(state.storage.getItem(walletStorageKey) !== null).toBe(accepted);
      if (accepted) {
        wallet.emit('accountsChanged', [other]);
        expect(state.view().wallet).toBeNull();
      }
    }
  });

  test('chain or provider disconnect during an account grant still cancels the connection', async () => {
    for (const event of ['chainChanged', 'disconnect']) {
      const state = setup(), wallet = fakeProvider(address, [address]), delayed = Promise.withResolvers<string[]>();
      wallet.delayRequestedAccounts(delayed.promise);
      state.announce(meta, wallet.provider);
      const connecting = state.lifecycle.connect(state.view().wallets[0]);
      wallet.emit(event);
      delayed.resolve([address]);
      await connecting;
      expect(state.view().wallet).toBeNull();
      expect(state.storage.getItem(walletStorageKey)).toBeNull();
    }
  });

  test('account changes during post-grant validation cancel the connection', async () => {
    const state = setup(), wallet = fakeProvider(address, [address]), delayed = Promise.withResolvers<string[]>();
    wallet.delayAccounts(delayed.promise);
    state.announce(meta, wallet.provider);
    const connecting = state.lifecycle.connect(state.view().wallets[0]);
    await flush();
    wallet.emit('accountsChanged', [other]);
    delayed.resolve([address]);
    await connecting;
    expect(state.view().wallet).toBeNull();
    expect(state.storage.getItem(walletStorageKey)).toBeNull();
  });

  test('post-grant account and chain reads must still match the connected session', async () => {
    const state = setup(), wallet = fakeProvider(address, [address]);
    wallet.delayAccounts(Promise.resolve([other]));
    state.announce(meta, wallet.provider);
    await state.lifecycle.connect(state.view().wallets[0]);
    expect(state.view().wallet).toBeNull();
    expect(state.storage.getItem(walletStorageKey)).toBeNull();

    const wrongChain = setup(), otherWallet = fakeProvider(address, [address]);
    otherWallet.setChain('0x1');
    wrongChain.announce(meta, otherWallet.provider);
    await wrongChain.lifecycle.connect(wrongChain.view().wallets[0]);
    expect(wrongChain.view().wallet).toBeNull();
    expect(wrongChain.storage.getItem(walletStorageKey)).toBeNull();
  });

  test('disconnect wins over an in-flight explicit connection', async () => {
    const state = setup(), wallet = fakeProvider(), delayed = Promise.withResolvers<string[]>();
    wallet.delayRequestedAccounts(delayed.promise);
    state.announce(meta, wallet.provider);
    const connecting = state.lifecycle.connect(state.view().wallets[0]);
    state.lifecycle.disconnect();
    delayed.resolve([address]);
    await connecting;
    expect(state.view().wallet).toBeNull();
    expect(state.storage.getItem(walletStorageKey)).toBeNull();
  });

  test('an old session cannot invalidate a newer selected wallet', async () => {
    const state = setup(), a = fakeProvider(), b = fakeProvider(other);
    state.announce(meta, a.provider); state.announce(rainbow, b.provider);
    await state.lifecycle.connect(state.view().wallets[0]);
    const old = state.view().wallet!, staleEvents = a.capture('accountsChanged');
    await state.lifecycle.connect(state.view().wallets[1]);
    state.lifecycle.invalidate(old);
    staleEvents.forEach(listener => listener());
    expect(state.view().wallet?.provider).toBe(b.provider);
    expect(JSON.parse(state.storage.getItem(walletStorageKey)!).rdns).toBe(rainbow.rdns);
  });

  test('fails closed on storage errors and conflicting remembered identities', async () => {
    const broken = setup();
    broken.storage.removeItem = () => { throw new Error('denied'); };
    const wallet = fakeProvider(); broken.announce(meta, wallet.provider);
    await broken.lifecycle.connect(broken.view().wallets[0]);
    expect(broken.view().wallet).toBeNull();
    expect(wallet.calls).toEqual([]);
    expect(broken.view().message).toContain('storage');
    const duplicate = setup();
    duplicate.announce(meta, wallet.provider);
    await duplicate.lifecycle.connect(duplicate.view().wallets[0]);
    duplicate.announce({ ...meta, uuid: rainbow.uuid }, fakeProvider().provider);
    expect(duplicate.view().wallet).toBeNull();
    expect(duplicate.storage.getItem(walletStorageKey)).toBeNull();
  });
});
