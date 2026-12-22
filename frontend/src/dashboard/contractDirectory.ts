import { getAddress, isAddress } from 'viem';
import type { Asset } from '../../../src/client';
import pins from '../../../src/markets/pins.json';
import { issuerName } from './presentation';

export const networks = ['Robinhood Chain', 'Ethereum', 'Solana', 'BNB Chain'] as const;
export type Network = typeof networks[number];
type Entry = { network: Network; issuer: string; ticker: string; symbol: string; address: string; conversion: boolean | null };

export function stockContracts(assets: Asset[]): Entry[] {
  const rows: Entry[] = [];
  for (const asset of assets) {
    if (!asset.listings.length) continue;
    const { ticker, isin } = asset;
    for (const l of asset.listings) {
      rows.push({ network: 'Robinhood Chain', address: getAddress(l.address), symbol: l.symbol,
        issuer: issuerName(l.issuer), ticker, conversion: l.verified });
    }
    if (!Object.hasOwn(pins, ticker)) continue;
    const pin = pins[ticker as keyof typeof pins];
    if (pin.isin !== isin) continue;
    rows.push({ network: 'Solana', address: pin.mint, symbol: ticker + 'x', issuer: 'xStocks', ticker, conversion: null });
    for (const network of ['BNB Chain', 'Ethereum'] as const)
      rows.push({ network, address: getAddress(pin.xstockEvm), symbol: ticker + 'x', issuer: 'xStocks', ticker, conversion: null });
    if ('ondoMint' in pin) rows.push({ network: 'Solana', address: pin.ondoMint,
      symbol: ticker + 'on', issuer: 'Ondo GM', ticker, conversion: null });
    if ('ethereum' in pin) rows.push({ network: 'Ethereum', address: getAddress(pin.ethereum),
      symbol: ticker + 'on', issuer: 'Ondo GM', ticker, conversion: null });
    if ('bsc' in pin) rows.push({ network: 'BNB Chain', address: getAddress(pin.bsc),
      symbol: ticker + 'on', issuer: 'Ondo GM', ticker, conversion: null });
  }
  return rows;
}

function validMint(value: string) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  if (value.length < 32 || value.length > 44) return false;
  let bytes = 0n;
  for (const c of value) {
    const digit = alphabet.indexOf(c);
    if (digit < 0) return false;
    bytes = bytes * 58n + BigInt(digit);
  }
  const leading = value.match(/^1*/)?.[0].length ?? 0;
  return leading + (bytes === 0n ? 0 : Math.ceil(bytes.toString(2).length / 8)) === 32;
}

export function checkContract(entries: Entry[], network: Network, input: string, expected: string) {
  const value = input.trim();
  if (!value) return { state: 'empty' } as const;
  const mint = validMint(value);
  const evm = /^0x[0-9a-fA-F]{40}$/.test(value);
  if (!mint && !evm) return { state: 'invalid' } as const;
  if (evm && !/^0x[A-F0-9]{40}$/.test(value) && !isAddress(value, { strict: true }))
    return { state: 'checksum' } as const;
  const address = evm ? getAddress(value) : value;
  const all = entries.filter(e => e.address === address);
  const onChain = all.filter(e => e.network === network);
  if (!onChain.length) {
    if (all.length) return { state: 'network', alternatives: [...new Set(all.map(e => e.network))] } as const;
    if ((network === 'Solana') !== mint) return { state: 'format' } as const;
    return { state: 'unknown' } as const;
  }
  if (onChain.length !== 1) return { state: 'ambiguous' } as const;
  const entry = onChain[0];
  if (expected && expected !== entry.ticker) return { state: 'mismatch', entry } as const;
  return { state: 'match', entry } as const;
}
