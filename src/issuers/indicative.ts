import type { Address, PublicClient } from 'viem';
import { bscClient, ethClient } from '../chain/clients';
import { ondoSharesOracleAbi } from '../chain/abis';
import { ADDR } from '../config/constants';
import { enabledTickers } from '../config/registry';
import pins from '../markets/pins.json';

// Share a single read per network across the information board. Execution always uses fresh direct calls.
type Value = readonly [bigint, boolean];
type Network = 'bsc' | 'ethereum';
const MAX_AGE = 25_000;

async function read(client: PublicClient, address: Address, assets: Address[]) {
  const contracts = assets.map(asset => ({
    address, abi: ondoSharesOracleAbi, functionName: 'getSValue', args: [asset],
  } as const));
  const responses = await client.multicall({ contracts, allowFailure: true });
  const values = new Map<string, Value>();
  responses.forEach((response, i) => {
    if (response.status === 'success') values.set(assets[i].toLowerCase(), response.result);
  });
  return values;
}

export function shareReads(load: () => Promise<Map<string, Value>>, now = Date.now) {
  let snapshot: { at: number; pending: Promise<Map<string, Value>> } | undefined;
  return async (asset: Address) => {
    if (!snapshot || now() - snapshot.at >= MAX_AGE) {
      snapshot = { at: now(), pending: load() };
    }
    const current = snapshot;
    const value = (await current.pending).get(asset.toLowerCase());
    if (!value || value[0] <= 0n || now() - current.at >= MAX_AGE) throw new Error('Conversion unavailable');
    return { value, readAt: new Date(current.at).toISOString() };
  };
}

function catalog(network: Network) {
  const assets = new Set<Address>();
  for (const t of enabledTickers()) {
    for (const l of t.listings) {
      if (l.issuer !== 'ondo' || !l.verified) continue;
      const asset = network === 'bsc' ? l.ondoOracleAssetBsc : l.ondoOracleAsset;
      if (asset) assets.add(asset.toLowerCase() as Address);
    }
    const pin = (pins as Record<string, { isin: string; bsc?: string }>)[t.ticker];
    if (network === 'bsc' && pin?.isin === t.isin && pin.bsc) assets.add(pin.bsc.toLowerCase() as Address);
  }
  return [...assets];
}

export const indicativeBsc = shareReads(() => read(bscClient(), ADDR.ondoSharesOracleBsc, catalog('bsc')));
export const indicativeEth = shareReads(() => read(ethClient(), ADDR.ondoSharesOracleEth, catalog('ethereum')));
