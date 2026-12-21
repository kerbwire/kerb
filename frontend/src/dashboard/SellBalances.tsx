import { useEffect, useRef, useState } from 'react';
import { encodeFunctionData, getAddress } from 'viem';
import { erc20Abi } from '../../../src/chain/abis';
import type { ApiConfig, Asset, BoardListing, KerbClient, PassportsResponse, Quote } from '../../../src/client';
import { Button } from '../components/ui/button';
import { decimal } from '../live';
import { ensureSession, type WalletSession } from '../wallet';
import { compactDecimal, issuerName } from './presentation';
import { availableSellShares, quoteSellMax } from './sellSizing';

type Listing = Asset['listings'][number];
type Balance = { listing: Listing; raw: bigint | null };
type MaxQuote = { amount: string; limited: boolean; quote: Quote };

async function readBalance(wallet: WalletSession, listing: Listing) {
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [getAddress(wallet.address)] });
  const value = await wallet.provider.request({ method: 'eth_call', params: [{ to: listing.address, data }, 'latest'] });
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error('Wallet balance unavailable. Try again.');
  return BigInt(value);
}

async function checkedBalance(wallet: WalletSession, listing: Listing, config: ApiConfig) {
  try {
    await ensureSession(wallet, config);
    return await readBalance(wallet, listing);
  } catch {
    throw new Error('Unable to check this balance. Reconnect your wallet and try again.');
  }
}

export function SellBalances({ asset, wallet, config, passports, prices, referencePrice, refresh, quote, onMax }: {
  asset: Asset; wallet: WalletSession | null; config: ApiConfig; passports: PassportsResponse | null;
  prices: BoardListing[] | undefined; referencePrice: string | null; refresh: number; quote: KerbClient['quote'];
  onMax: (listingId: string, result: MaxQuote) => void;
}) {
  const [state, setState] = useState<{ wallet: WalletSession; refresh: number; retry: number; balances: Balance[] } | null>(null);
  const [retry, setRetry] = useState(0);
  const [working, setWorking] = useState(''), [message, setMessage] = useState('');
  const operation = useRef<AbortController | null>(null);
  const balances = state && state.wallet === wallet && state.refresh === refresh && state.retry === retry ? state.balances : null;

  useEffect(() => {
    setMessage('');
    setWorking('');
    if (!wallet) return;
    let active = true;
    void Promise.all(asset.listings.map(async listing => ({ listing, raw: await readBalance(wallet, listing).catch(() => null) })))
      .then(async values => {
        await ensureSession(wallet, config);
        if (active) setState({ wallet, refresh, retry, balances: values });
      }).catch(() => {
        if (active) setState({ wallet, refresh, retry, balances: asset.listings.map(listing => ({ listing, raw: null })) });
      });
    return () => { active = false; operation.current?.abort(); operation.current = null };
  }, [asset, wallet, config, refresh, retry]);

  const max = async (listing: Listing, factor: string) => {
    if (!wallet || operation.current) return;
    const abort = new AbortController();
    operation.current = abort;
    setWorking(listing.listingId);
    setMessage('Checking the largest sell amount…');
    try {
      const balanceRaw = await checkedBalance(wallet, listing, config);
      const shares = availableSellShares(balanceRaw, listing.decimals, factor);
      const result = await quoteSellMax({
        ticker: asset.ticker, listingId: listing.listingId, balanceRaw, shares, capUsd: config.maxTradeUsd,
        pricePerShare: prices?.find(value => value.listingId === listing.listingId)?.sellPerShare ?? referencePrice,
        quote, signal: abort.signal,
      });
      await ensureSession(wallet, config).catch(() => { throw new Error('Your wallet changed. Reconnect and try again.') });
      if (!abort.signal.aborted) {
        setState(current => current?.wallet === wallet ? { ...current, balances: current.balances.map(value => value.listing === listing ? { listing, raw: balanceRaw } : value) } : current);
        onMax(listing.listingId, result);
        setMessage('');
      }
    } catch (error) {
      if (!abort.signal.aborted) setMessage(error instanceof Error ? error.message : 'Unable to set Max. Try again.');
    } finally {
      if (operation.current === abort) { operation.current = null; setWorking('') }
    }
  };

  if (!wallet) return <p className="amount-hint">Connect your wallet to see what you can sell.</p>;
  return <div className="sell-balances">
    {balances ? balances.map(({ listing, raw }) => {
      const conversion = passports?.passports.find(value => value.listingId === listing.listingId)?.conversion;
      const factor = conversion && !('unavailable' in conversion) && !conversion.paused ? conversion.sharesPerToken : null;
      const shares = raw === 0n ? '0' : raw !== null && factor ? availableSellShares(raw, listing.decimals, factor) : null;
      const shown = shares === null ? null : compactDecimal(decimal(shares));
      const display = shown === null ? (raw === null ? 'Balance unavailable' : 'Share equivalent unavailable') : `Available: ${shown === '≈0' ? '<0.000001' : shown} ${shown === '1' ? 'share' : 'shares'}`;
      return <div className="sell-balance" key={listing.listingId}>
        <div><strong>{listing.symbol} · {issuerName(listing.issuer)}</strong><small title={shares === null ? undefined : `${decimal(shares)} underlying shares`}>{display}</small></div>
        <Button type="button" variant="outline" size="sm" aria-label={`Max ${listing.symbol} · ${issuerName(listing.issuer)}`}
          disabled={!factor || shares === null || shares === '0' || !!working} onClick={() => factor && void max(listing, factor)}>Max</Button>
      </div>;
    }) : <p className="amount-hint" role="status">Checking wallet balances…</p>}
    {balances?.some(value => value.raw === null) && <Button type="button" variant="ghost" size="sm" disabled={!!working} onClick={() => setRetry(value => value + 1)}>Refresh balances</Button>}
    <p className="amount-hint" role="status">{message}</p>
  </div>;
}
