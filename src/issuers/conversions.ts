/**
 * Live shares-per-token reads per issuer, plus token controls. Read on every quote (cached a few seconds),
 * never assumed. Any failure makes the listing non-executable for that quote.
 */
import { type Address } from 'viem';
import { rhcClient, ethClient, bscClient } from '../chain/clients';
import { rhStockTokenAbi, ondoSharesOracleAbi } from '../chain/abis';
import { ADDR } from '../config/constants';
import type { Listing } from '../config/registry';
import { Decimal, sharesPerTokenFromWad, type SharesPerToken, NormalizationError } from '../normalize/units';
import { env } from '../config/env';
import { indicativeBsc, indicativeEth } from './indicative';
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

export async function readConversion(l: Listing, fresh = false): Promise<ConversionState> {
  if (l.conversion === 'ondo_svalue' && !fresh && env().DATA_ONLY) {
    if (!l.verified) throw new NormalizationError('NORMALIZATION_UNVERIFIED', 'Unverified conversion');
    const [primary, secondary] = await Promise.all([
      indicativeBsc(l.ondoOracleAssetBsc),
      l.ondoOracleAsset ? indicativeEth(l.ondoOracleAsset) : null,
    ]);
    const [s, paused] = primary.value;
    if (secondary && secondary.value[0] !== s) throw new NormalizationError('SVALUE_SOURCES_DISAGREE', 'Conversion sources disagree');
    return {
      sharesPerToken: sharesPerTokenFromWad(s), pending: null, paused: paused || !!secondary?.value[1],
      source: 'bsc:SyntheticSharesOracle.getSValue()' + (secondary ? ' (matches Ethereum)' : ''),
      readAt: primary.readAt, normalizationVersion: NORMALIZATION_VERSION,
    };
  }
  const hit = cache.get(l.address);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = l.conversion === 'erc8056_ui_multiplier' ? await readRobinhood(l.address, fresh) : await readOndo(l);
  cache.set(l.address, { at: Date.now(), value });
  return value;
}

async function readRobinhood(token: Address, fresh: boolean): Promise<ConversionState> {
  const c = rhcClient();
  const [ui, next, eff, paused] = await Promise.all([
    c.readContract({ address: token, abi: rhStockTokenAbi, functionName: 'uiMultiplier' }),
    c.readContract({ address: token, abi: rhStockTokenAbi, functionName: 'newUIMultiplier' }),
    c.readContract({ address: token, abi: rhStockTokenAbi, functionName: 'effectiveAt' }),
    c.readContract({ address: token, abi: rhStockTokenAbi, functionName: 'paused' }),
  ]);
  const pending = next > 0n && next !== ui
    ? { next: sharesPerTokenFromWad(next).toString(), effectiveAt: eff > 0n ? new Date(Number(eff) * 1000).toISOString() : 'unknown' }
    : null;
  // Robinhood's API is a second source; a disagreement means one read is wrong, so refuse.
  const api = fresh ? await getAsset(token, true) : await getAsset(token).catch(() => null);
  if (fresh && !api) throw new NormalizationError('ISSUER_ASSET_UNAVAILABLE', 'issuer API did not return the route token');
  const m = sharesPerTokenFromWad(ui);
  if (api) {
    let current: Decimal;
    try { current = new Decimal(api.currentMultiplier); }
    catch { throw new NormalizationError('CURRENT_MULTIPLIER_INVALID', 'issuer current multiplier is invalid'); }
    if (!current.isFinite() || current.lte(0)) throw new NormalizationError('CURRENT_MULTIPLIER_INVALID', 'issuer current multiplier is invalid');
    if (current.div(m).minus(1).abs().gt('0.000001')) {
      throw new NormalizationError('MULTIPLIER_SOURCES_DISAGREE', `on-chain ${m} vs API ${api.currentMultiplier}`);
    }
  }
  let apiPending: ConversionState['pending'] = null;
  if (api?.pendingMultiplier != null && api.pendingMultiplier !== '') {
    let value: Decimal;
    try {
      if (typeof api.pendingMultiplier !== 'string') throw new Error('invalid type');
      value = new Decimal(api.pendingMultiplier);
    } catch {
      throw new NormalizationError('PENDING_MULTIPLIER_INVALID', 'issuer pending multiplier is invalid');
    }
    if (!value.isFinite() || value.lte(0)) throw new NormalizationError('PENDING_MULTIPLIER_INVALID', 'issuer pending multiplier is invalid');
    if (!value.eq(m)) apiPending = { next: value.toString(), effectiveAt: 'unknown' };
  }
  return {
    sharesPerToken: m,
    pending: pending ?? apiPending,
    paused: Boolean(paused) || (api ? api.status !== 'ASSET_STATUS_ACTIVE' : false),
    source: 'rhc:uiMultiplier()',
    readAt: new Date().toISOString(),
    normalizationVersion: NORMALIZATION_VERSION,
  };
}

async function readOndo(l: { ondoOracleAssetBsc: Address; ondoOracleAsset: Address | null; verified: boolean }): Promise<ConversionState> {
  if (!l.verified) throw new NormalizationError('NORMALIZATION_UNVERIFIED', 'Ondo shares-per-token not readable for this asset');
  const [s, bscPaused] = await bscClient().readContract({
    address: ADDR.ondoSharesOracleBsc, abi: ondoSharesOracleAbi, functionName: 'getSValue', args: [l.ondoOracleAssetBsc],
  });
  let paused = Boolean(bscPaused);
  // Cross-check against Ondo's Ethereum oracle where it carries the asset. A disagreement means one read is wrong.
  let source = 'bsc:SyntheticSharesOracle.getSValue()';
  let secondaryPaused = false;
  if (l.ondoOracleAsset) {
    const eth = await ethClient().readContract({
      address: ADDR.ondoSharesOracleEth, abi: ondoSharesOracleAbi, functionName: 'getSValue', args: [l.ondoOracleAsset],
    }).catch(() => null);
    if (eth) {
      if (eth[0] !== s) throw new NormalizationError('SVALUE_SOURCES_DISAGREE', `BNB ${s} vs Ethereum ${eth[0]}`);
      secondaryPaused = Boolean(eth[1]);
      source += ' (matches Ethereum)';
    }
  }
  return {
    sharesPerToken: sharesPerTokenFromWad(s),
    pending: null,
    paused: paused || secondaryPaused,
    source,
    readAt: new Date().toISOString(),
    normalizationVersion: NORMALIZATION_VERSION,
  };
}
