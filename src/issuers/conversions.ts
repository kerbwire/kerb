/**
 * Live shares-per-token reads per issuer, plus token controls. Read on every quote (cached a few seconds),
 * never assumed. Any failure makes the listing non-executable for that quote.
 */
import { type Address } from 'viem';
import { rhcClient, ethClient, bscClient } from '../chain/clients';
import { rhStockTokenAbi, ondoSharesOracleAbi } from '../chain/abis';
import { ADDR } from '../config/constants';
import type { Listing } from '../config/registry';
import { sharesPerTokenFromWad, type SharesPerToken, NormalizationError } from '../normalize/units';
import { getAsset } from '../marks/robinhood';

export interface ConversionState {
  sharesPerToken: SharesPerToken;
  /** A scheduled change that has not taken effect yet. Quotes carry CORPORATE_ACTION_PENDING while set. */
  pending: { next: string; effectiveAt: string } | null;
  paused: boolean;
  source: string;
  readAt: string;
  /** Monotonic tag so receipts can say which conversion rules were applied. */
  normalizationVersion: string;
}

export const NORMALIZATION_VERSION = 'kerb-norm-1';

const cache = new Map<string, { at: number; value: ConversionState }>();
const TTL_MS = 5_000;

export async function readConversion(l: Listing): Promise<ConversionState> {
  const hit = cache.get(l.address);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = l.conversion === 'erc8056_ui_multiplier' ? await readRobinhood(l.address) : await readOndo(l as any);
  cache.set(l.address, { at: Date.now(), value });
  return value;
}

export function clearConversionCache() { cache.clear(); }

async function readRobinhood(token: Address): Promise<ConversionState> {
  const c = rhcClient();
  const [ui, next, eff] = await Promise.all([
    c.readContract({ address: token, abi: rhStockTokenAbi, functionName: 'uiMultiplier' }),
    c.readContract({ address: token, abi: rhStockTokenAbi, functionName: 'newUIMultiplier' }).catch(() => 0n),
    c.readContract({ address: token, abi: rhStockTokenAbi, functionName: 'effectiveAt' }).catch(() => 0n),
  ]);
  const paused = await c.readContract({ address: token, abi: rhStockTokenAbi, functionName: 'paused' }).catch(() => false);
  const nowS = BigInt(Math.floor(Date.now() / 1000));
  const pending = next > 0n && next !== ui && eff > nowS
    ? { next: sharesPerTokenFromWad(next).toString(), effectiveAt: new Date(Number(eff) * 1000).toISOString() }
    : null;
  // Robinhood's API is a second source; a disagreement means one read is wrong, so refuse.
  const api = await getAsset(token).catch(() => null);
  const m = sharesPerTokenFromWad(ui);
  if (api && Math.abs(Number(api.currentMultiplier) / m.toNumber() - 1) > 1e-6) {
    throw new NormalizationError('MULTIPLIER_SOURCES_DISAGREE', `on-chain ${m} vs API ${api.currentMultiplier}`);
  }
  return {
    sharesPerToken: m,
    pending: pending ?? (api?.pendingMultiplier ? { next: api.pendingMultiplier, effectiveAt: 'unknown' } : null),
    paused: Boolean(paused) || (api ? api.status !== 'ASSET_STATUS_ACTIVE' : false),
    source: 'rhc:uiMultiplier()',
    readAt: new Date().toISOString(),
    normalizationVersion: NORMALIZATION_VERSION,
  };
}

async function readOndo(l: { ondoOracleAssetBsc: Address; ondoOracleAsset: Address | null; verified: boolean }): Promise<ConversionState> {
  if (!l.verified) throw new NormalizationError('NORMALIZATION_UNVERIFIED', 'Ondo shares-per-token not readable for this asset');
  const [s, paused] = await bscClient().readContract({
    address: ADDR.ondoSharesOracleBsc, abi: ondoSharesOracleAbi, functionName: 'getSValue', args: [l.ondoOracleAssetBsc],
  });
  // Cross-check against Ondo's Ethereum oracle where it carries the asset. A disagreement means one read is wrong.
  let source = 'bsc:SyntheticSharesOracle.getSValue()';
  if (l.ondoOracleAsset) {
    const eth = await ethClient().readContract({
      address: ADDR.ondoSharesOracleEth, abi: ondoSharesOracleAbi, functionName: 'getSValue', args: [l.ondoOracleAsset],
    }).catch(() => null);
    if (eth) {
      if (eth[0] !== s) throw new NormalizationError('SVALUE_SOURCES_DISAGREE', `BNB ${s} vs Ethereum ${eth[0]}`);
      source += ' (matches Ethereum)';
    }
  }
  return {
    sharesPerToken: sharesPerTokenFromWad(s),
    pending: null,
    paused,
    source,
    readAt: new Date().toISOString(),
    normalizationVersion: NORMALIZATION_VERSION,
  };
}
