import { localize } from '../locale';
import { useEffect, useRef } from 'react';
import { Wallet } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog } from './ui/dialog';
import type { WalletLifecycle, WalletView } from '../wallet-lifecycle';

export function WalletControl({ lifecycle, view, open, onOpenChange }: { lifecycle: WalletLifecycle; view: WalletView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const { wallet, wallets, busy, pending, message } = view;
  const legacy = lifecycle.legacyWallet();
  const close = () => { onOpenChange(false); requestAnimationFrame(() => trigger.current?.focus()); };
  useEffect(() => { if (open && wallet) close(); }, [wallet]);
  return <div className="wallet-control">
    <Button ref={trigger} variant="outline" size="sm" onClick={() => { lifecycle.requestDiscovery(); onOpenChange(true); }}>
      {wallet?.walletIcon ? <img className="wallet-icon" src={wallet.walletIcon} alt=""/> : <Wallet size={14}/>}
      {wallet ? `${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}` : pending ? localize("Checking wallet…") : localize("Wallet")}
    </Button>
    <p className="wallet-error" role="status">{!open ? message : ''}</p>
    <Dialog open={open} onOpenChange={next => next ? onOpenChange(true) : close()} title={wallet ? localize("Connected wallet") : localize("Choose a wallet")} description={wallet ? localize("Disconnecting signs out of this app only. It does not lock your wallet or revoke its site permissions.") : localize("Choose an installed wallet. Wallet names and icons are supplied by extensions and are not verified.")}>
      {wallet ? <><p className="wallet-selection">{wallet.walletIcon && <img className="wallet-icon" src={wallet.walletIcon} alt=""/>}{wallet.walletName || 'Wallet'} · {wallet.address}</p><Button className="full-width" onClick={() => { lifecycle.disconnect(); close(); }}>{localize("Disconnect")}</Button></> : <>
        <div className="wallet-list">
          {wallets.map(item => <Button key={item.uuid} variant="outline" disabled={busy && !pending} onClick={() => void lifecycle.connect(item)}>{item.icon ? <img className="wallet-icon" src={item.icon} alt=""/> : <Wallet size={18}/>}<span>{item.name}</span></Button>)}
        </div>
        {!wallets.length && <p className="wallet-discovery">{localize("Waiting for installed wallets to announce themselves. If your wallet does not appear, unlock it or refresh discovery.")}</p>}
        {!wallets.length && <Button variant="outline" size="sm" onClick={() => lifecycle.requestDiscovery()}>{localize("Refresh wallet discovery")}</Button>}
        {legacy && <><p className="wallet-discovery">{localize("A legacy injected wallet is available, but its identity cannot be verified or restored automatically.")}</p><Button variant="outline" disabled={busy && !pending} onClick={() => void lifecycle.connect(legacy)}>{localize("Use browser injected wallet (legacy)")}</Button></>}
        {(pending || busy) && <Button variant="ghost" onClick={() => lifecycle.disconnect()}>{localize("Cancel wallet restoration or connection")}</Button>}
      </>}
      <p className="wallet-dialog-message" role="status">{message}</p>
    </Dialog>
  </div>;
}
