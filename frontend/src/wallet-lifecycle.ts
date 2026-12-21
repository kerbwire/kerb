import { getAddress, isAddress } from 'viem';
import type { ApiConfig } from '../../src/client';
import { connectWallet, ensureSession, type EIP1193Provider, type WalletSession } from './wallet';

export type DiscoveredWallet = { uuid: string; rdns: string; name: string; icon: string; provider: EIP1193Provider };
type RememberedWallet = { rdns: string; address: string; chainId: number };
export type WalletView = { wallets: DiscoveredWallet[]; wallet: WalletSession | null; pending: boolean; busy: boolean; message: string };
export const walletStorageKey = 'kerb-wallet-session-v1';

function validRdns(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 253 && /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(value);
}

function announced(value: unknown): DiscoveredWallet | null {
  try {
    const detail = value as { info?: Record<string, unknown>; provider?: EIP1193Provider } | null;
    const info = detail?.info, provider = detail?.provider;
    if (!info || !provider || typeof provider.request !== 'function' || typeof provider.on !== 'function' || typeof provider.removeListener !== 'function') return null;
    if (typeof info.uuid !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(info.uuid) || !validRdns(info.rdns)) return null;
    if (typeof info.name !== 'string' || !info.name.trim() || info.name.length > 80 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(info.name)) return null;
    const icon = typeof info.icon === 'string' && info.icon.length <= 100000 && /^data:image\/(?:png|webp|svg\+xml)(?:;base64)?,/i.test(info.icon) ? info.icon : '';
    return { uuid: info.uuid.toLowerCase(), rdns: info.rdns.toLowerCase(), name: info.name.trim(), icon, provider };
  } catch { return null; }
}

export class WalletLifecycle {
  private view: WalletView = { wallets: [], wallet: null, pending: false, busy: false, message: '' };
  private listeners = new Set<(view: WalletView) => void>();
  private remembered: RememberedWallet | null = null;
  private config: ApiConfig | null = null;
  private generation = 0;
  private detach: (() => void) | null = null;
  private started = false;
  private invalidUuids = new Set<string>();
  private selectedRdns = '';

  constructor(private target: Window, private storage: () => Storage) {}
  subscribe(listener: (view: WalletView) => void) { this.listeners.add(listener); listener(this.view); return () => { this.listeners.delete(listener); }; }
  private update(next: Partial<WalletView>) { this.view = { ...this.view, ...next }; this.listeners.forEach(listener => listener(this.view)); }
  private clearStorage(): boolean { try { this.storage().removeItem(walletStorageKey); return true; } catch { return false; } }
  private cancel() { this.generation++; this.detach?.(); this.detach = null; }
  private watch(provider: EIP1193Provider, onAccountsChanged?: (accounts: unknown) => void) {
    const generation = this.generation;
    const changed = () => { if (generation === this.generation) this.disconnect('Wallet account or network changed. Reconnect before continuing.'); };
    const accountsChanged = (accounts: unknown) => {
      if (generation !== this.generation) return;
      if (onAccountsChanged) onAccountsChanged(accounts);
      else changed();
    };
    provider.on('accountsChanged', accountsChanged); provider.on('chainChanged', changed); provider.on('disconnect', changed);
    this.detach = () => { provider.removeListener('accountsChanged', accountsChanged); provider.removeListener('chainChanged', changed); provider.removeListener('disconnect', changed); };
  }
  start() {
    if (this.started) return;
    this.started = true;
    try {
      const raw = this.storage().getItem(walletStorageKey);
      if (raw) {
        const value = JSON.parse(raw) as RememberedWallet;
        if (!value || !validRdns(value.rdns) || typeof value.address !== 'string' || !isAddress(value.address) || !Number.isSafeInteger(value.chainId) || value.chainId <= 0) throw new Error('Invalid remembered wallet');
        this.remembered = { rdns: value.rdns.toLowerCase(), address: getAddress(value.address), chainId: value.chainId };
        this.update({ pending: true, message: 'Waiting for the remembered wallet to announce itself.' });
      }
    } catch {
      this.clearStorage();
      this.update({ message: 'Wallet storage is unavailable or invalid. Connect again to continue.' });
    }
    this.target.addEventListener('eip6963:announceProvider', this.announce);
    this.requestDiscovery();
  }
  requestDiscovery() { this.target.dispatchEvent(new Event('eip6963:requestProvider')); }
  private announce = (event: Event) => {
    const wallet = announced((event as CustomEvent).detail);
    if (!wallet || this.invalidUuids.has(wallet.uuid)) return;
    const previous = this.view.wallets.find(item => item.uuid === wallet.uuid);
    if (previous) {
      if (previous.provider !== wallet.provider || previous.rdns !== wallet.rdns) {
        this.invalidUuids.add(wallet.uuid);
        this.update({ wallets: this.view.wallets.filter(item => item.uuid !== wallet.uuid) });
        if (this.view.wallet?.provider === previous.provider || this.remembered?.rdns === previous.rdns || this.selectedRdns === previous.rdns) this.disconnect('Conflicting wallet announcements. Select a wallet again.');
      }
      return;
    }
    if (this.view.wallets.some(item => item.provider === wallet.provider)) return;
    this.update({ wallets: [...this.view.wallets, wallet] });
    if ((this.remembered?.rdns === wallet.rdns || this.selectedRdns === wallet.rdns) && this.view.wallets.filter(item => item.rdns === wallet.rdns).length > 1) {
      this.disconnect('Multiple wallets claimed the remembered identity. Select a wallet again.');
      return;
    }
    void this.restore();
  };
  setConfig(config: ApiConfig | null) {
    this.config = config && config.mode === 'trade' && Number.isSafeInteger(config.chainId) && config.chainId > 0 ? config : null;
    if (!this.config) { if (this.remembered || this.view.wallet || this.view.busy) this.disconnect('Wallet restoration requires valid trade configuration.'); else this.update({ message: 'Wallet configuration is unavailable. Reload to try again.' }); return; }
    if (this.view.wallet && this.view.wallet.chainId !== this.config.chainId) this.disconnect('The configured network changed. Reconnect before continuing.');
    else void this.restore();
  }
  legacyWallet(): DiscoveredWallet | null {
    if (this.view.wallets.length) return null;
    try {
      const provider = (this.target as Window & { ethereum?: EIP1193Provider }).ethereum;
      if (!provider || typeof provider.request !== 'function' || typeof provider.on !== 'function' || typeof provider.removeListener !== 'function') return null;
      return { uuid: 'legacy', rdns: '', name: 'Browser injected wallet (legacy)', icon: '', provider };
    } catch { return null; }
  }
  async connect(wallet: DiscoveredWallet) {
    if (!this.config) { this.update({ message: 'Wallet configuration is not available yet.' }); return; }
    if (this.view.busy && !this.view.pending) return;
    if (wallet.uuid === 'legacy' ? this.legacyWallet()?.provider !== wallet.provider : !this.view.wallets.includes(wallet)) return;
    this.cancel();
    this.remembered = null;
    this.selectedRdns = '';
    if (!this.clearStorage()) { this.update({ wallet: null, pending: false, busy: false, message: 'Wallet storage is unavailable. Connection was not started.' }); return; }
    const generation = this.generation, config = this.config;
    this.update({ wallet: null, pending: false, busy: true, message: '' });
    let grants: unknown[] | null = [];
    try {
      this.watch(wallet.provider, accounts => {
        if (grants) grants.push(accounts);
        else this.disconnect('Wallet account or network changed. Reconnect before continuing.');
      });
      const session = await connectWallet(config, wallet.provider);
      if (generation !== this.generation) return;
      const observed = grants;
      grants = null;
      if (observed.some(accounts => !Array.isArray(accounts) || !accounts[0] || !isAddress(accounts[0]) || getAddress(accounts[0]) !== session.address)) {
        this.disconnect('Wallet account or network changed. Reconnect before continuing.');
        return;
      }
      await ensureSession(session, config);
      if (generation !== this.generation) return;
      const canRemember = !!wallet.rdns && this.view.wallets.filter(item => item.rdns === wallet.rdns).length === 1;
      if (canRemember) {
        try { this.storage().setItem(walletStorageKey, JSON.stringify({ rdns: wallet.rdns, address: session.address, chainId: session.chainId })); }
        catch { this.cancel(); this.update({ busy: false, message: 'Wallet storage is unavailable. Connection was not saved; connect again.' }); return; }
      }
      this.selectedRdns = wallet.rdns;
      this.update({ wallet: { ...session, walletName: wallet.name, walletIcon: wallet.icon, isActive: () => generation === this.generation }, busy: false, message: canRemember ? '' : 'Wallet connected for this visit only; its identity cannot be safely restored.' });
    } catch (error) {
      if (generation !== this.generation) return;
      this.cancel();
      this.update({ busy: false, message: error instanceof Error ? error.message : 'Wallet connection failed.' });
    }
  }
  private async restore() {
    const remembered = this.remembered, config = this.config;
    if (!remembered || !config || this.view.busy) return;
    if (remembered.chainId !== config.chainId) { this.disconnect('The remembered wallet network does not match the configured network.'); return; }
    const matches = this.view.wallets.filter(item => item.rdns === remembered.rdns);
    if (matches.length !== 1) return;
    const wallet = matches[0], generation = this.generation;
    this.update({ busy: true, message: 'Checking the remembered wallet…' });
    const session: WalletSession = { address: remembered.address, chainId: remembered.chainId, provider: wallet.provider, walletName: wallet.name, walletIcon: wallet.icon, isActive: () => generation === this.generation };
    try {
      this.watch(wallet.provider);
      if (generation !== this.generation) return;
      await ensureSession(session, config);
      if (generation !== this.generation) return;
      this.remembered = null;
      this.selectedRdns = wallet.rdns;
      this.update({ wallet: session, pending: false, busy: false, message: '' });
    } catch {
      if (generation !== this.generation) return;
      this.disconnect('The remembered wallet is locked, unavailable, or its account or network changed. Connect again.');
    }
  }
  invalidate(session: WalletSession) {
    if (this.view.wallet === session) this.disconnect('Wallet account or network changed. Reconnect before continuing.');
  }
  disconnect(message = 'Disconnected from this app in this tab. This does not lock your wallet or revoke its site permissions.') {
    this.cancel();
    this.remembered = null;
    this.selectedRdns = '';
    const cleared = this.clearStorage();
    this.update({ wallet: null, pending: false, busy: false, message: cleared ? message : 'Disconnected from this app, but wallet storage could not be cleared. Clear site storage before reloading.' });
  }
}
