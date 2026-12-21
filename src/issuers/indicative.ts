import { HttpRequestError, RpcRequestError, TimeoutError, type Address } from 'viem';
import { comparisonOracleClient } from '../chain/clients';
import { ondoSharesOracleAbi } from '../chain/abis';
import { ADDR } from '../config/constants';
import { enabledTickers } from '../config/registry';
import pins from '../markets/pins.json';

// Share a single read per network across the information board. Execution always uses fresh direct calls.
type Value = readonly [bigint, boolean];
type Network = 'bsc' | 'ethereum';
const MAX_AGE = 25_000;

export function retryDelay(value: string | null | undefined, now: number, fallback = 60_000) {
  const input = value?.trim() || '';
  const parsed = /^\d+$/.test(input) ? Number(input) * 1000 : Date.parse(input) - now;
  return Number.isSafeInteger(parsed) && parsed > 0 && Number.isSafeInteger(now + parsed)
    ? parsed : fallback;
}

// Viem nests the transport error under the failed contract call. Never log
// error messages, raw responses or URLs, which may contain provider keys.
export function publicReadFailure(error: unknown, now: number) {
  for (let i = 0; i < 10 && error instanceof Error; i++, error = error.cause) {
    if (error instanceof TimeoutError) return { reason: 'timeout', delay: 0 };
    if (error instanceof HttpRequestError || error instanceof RpcRequestError) {
      const limited = error.status === 429 ||
        (error instanceof RpcRequestError && [429, -32005, -32007].includes(error.code));
      const delay = retryDelay(error.headers?.get('retry-after'), now, limited || error.status === 503 ? 60_000 : 0);
      const reason = limited ? 'rate-limited' : error.status ? 'http-' + error.status :
        error instanceof RpcRequestError ? 'rpc' : 'network';
      return { reason, delay };
    }
  }
  return { reason: 'contract', delay: 0 };
}

export function shareReads(load: (backoff: (ms: number) => void) => Promise<Map<string, Value>>, now = Date.now) {
  let retryAt = 0;
  const backoff = (ms: number) => { retryAt = Math.max(retryAt, now() + ms); };
  let snapshot: { at: number; pending: Promise<Map<string, Value>> } | undefined;
  return async (asset: Address) => {
    if (!snapshot || now() - snapshot.at >= MAX_AGE) {
      if (now() < retryAt) throw new Error('Conversion unavailable');
      snapshot = { at: now(), pending: load(backoff) };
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

export function comparisonReader(network: Network, now = Date.now) {
  const address = network === 'bsc' ? ADDR.ondoSharesOracleBsc : ADDR.ondoSharesOracleEth;
  return shareReads(async backoff => {
    const assets = catalog(network);
    const contracts = assets.map(asset => ({
      address, abi: ondoSharesOracleAbi, functionName: 'getSValue', args: [asset],
    } as const));
    const responses = await comparisonOracleClient(network).multicall({ contracts, allowFailure: true });
    const values = new Map<string, Value>();
    const reasons = new Set<string>();
    responses.forEach((response, i) => {
      if (response.status === 'success') values.set(assets[i].toLowerCase(), response.result);
      else {
        const { reason, delay } = publicReadFailure(response.error, now());
        if (delay) backoff(delay);
        reasons.add(reason);
      }
    });
    // One failed eth_call can appear as failures on every asset in the network.
    if (reasons.size) console.warn('[ondo] comparison read failed', network, [...reasons].join(','), assets.length - values.size, 'of', assets.length);
    return values;
  }, now);
}

export const indicativeBsc = comparisonReader('bsc');
export const indicativeEth = comparisonReader('ethereum');
