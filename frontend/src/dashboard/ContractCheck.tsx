import { useRef, useState } from 'react';
import { AlertTriangle, CircleCheck, ScanSearch, Search, X } from 'lucide-react';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import type { Asset } from '../../../src/client';
import { Dialog } from '../components/ui/dialog';
import { checkContract, networks, stockContracts, type Network } from './contractDirectory';
import './contract-check.css';

const messages = {
  empty: '',
  invalid: 'Enter a full contract address or Solana mint.',
  checksum: 'The address checksum failed. Copy it again from the issuer.',
  format: 'This address format belongs to a different network.',
  unknown: 'No match in Kerb’s stock directory. Check with the issuer before you proceed.',
  ambiguous: 'Conflicting listings. Verify this address directly with the issuer.',
};

export function ContractLookup({ assets, initial = '' }: { assets: Asset[]; initial?: string }) {
  const [network, setNetwork] = useState<Network>('Robinhood Chain');
  const [expected, setExpected] = useState('');
  const [input, setInput] = useState(initial);
  const field = useRef<HTMLTextAreaElement>(null);
  const registry = stockContracts(assets);
  const result = checkContract(registry, network, input, expected);
  const tickers = Array.from(new Set(registry.map(r => r.ticker))).sort();
  const entry = result.state === 'match' || result.state === 'mismatch' ? result.entry : null;
  const security = assets.find(a => a.ticker === entry?.ticker);
  return <div className="contract-lookup">
    <div className="contract-search">
      <Search size={18} aria-hidden="true"/>
      <textarea ref={field} aria-label="Token address or mint" rows={2} spellCheck={false}
        autoCapitalize="none" autoComplete="off" value={input} placeholder="Paste a contract or Solana mint"
        onChange={e => setInput(e.target.value)}/>
      {input && <button type="button" aria-label="Clear address" onClick={() => {
        setInput(''); field.current?.focus();
      }}><X size={17}/></button>}
    </div>
    <div role="group" aria-label="Network" className="contract-networks">
      {networks.map(n => <button type="button" key={n} aria-pressed={n === network}
        onClick={() => setNetwork(n)}>{n}</button>)}
    </div>
    <label className="contract-ticker">Expected ticker
      <select value={expected} onChange={e => setExpected(e.target.value)}>
        <option value="">Any ticker</option>
        {tickers.map(t => <option key={t}>{t}</option>)}
      </select>
    </label>
    <section role="status" aria-live="polite" data-state={result.state}>
      {!registry.length ? 'Directory unavailable. Try again when the markets load.' :
        result.state === 'empty' ? <div className="contract-counts">
          <span><strong>{tickers.length}</strong>Stocks and ETFs</span>
          <span><strong>{registry.length}</strong>Listings</span>
          <span><strong>{new Set(registry.map(r => r.network)).size}</strong>Networks</span>
        </div> : <>
          <div className="contract-signal">
            {result.state === 'match' ? <CircleCheck size={19} aria-hidden="true"/> : <AlertTriangle size={18} aria-hidden="true"/>}
            <strong>{result.state === 'match' ? 'Address matches the directory' :
              result.state === 'mismatch' ? 'Ticker mismatch. Expected ' + expected + ', found ' + result.entry.ticker + '.' :
              result.state === 'network' ? 'Network mismatch. Listed on ' + result.alternatives.join(' and ') + '.' :
              messages[result.state]}</strong>
          </div>
          {entry && <div className="contract-match">
            <AssetLogo ticker={entry.ticker}/>
            <div><strong>{entry.symbol}</strong><span>{security?.name} · {network}</span></div>
            <div><IssuerLogo issuer={entry.issuer}/>{entry.issuer}</div>
          </div>}
          {entry?.conversion === false && <p>Share conversion unverified.</p>}
        </>}
    </section>
    <small>A directory match can’t guarantee safety or liquidity.</small>
  </div>;
}

export function ContractCheck({ assets, search }: { assets: Asset[]; search: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const initial = /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(search.trim()) ? search.trim() : '';
  return <>
    <button ref={trigger} type="button" className="check-stock" aria-label="Check token address"
      title="Check token address" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <ScanSearch size={18} aria-hidden="true"/><span>Check token</span>
    </button>
    <Dialog open={open} onOpenChange={setOpen} returnFocus={trigger} title="Check token address"
      description="Check a stock token or ETF on this device.">
      {open && <ContractLookup assets={assets} initial={initial}/>}
    </Dialog>
  </>;
}
