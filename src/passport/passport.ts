/**
 * Token passport: a one-screen fact sheet per issuer token, so a user (or an AI agent) knows what they would hold.
 * Contents are either sourced static facts (./issuers) or read live; nothing is inferred or invented.
 * Every live read fails soft: the field becomes null (or `{ unavailable }`) and a line is added to `warnings`.
 */
import { encodeAbiParameters, formatUnits, getAddress, keccak256, parseAbi, type Address, type Hex } from 'viem';
import { rhcClient } from '../chain/clients';
import { ondoGmTokenAbi } from '../chain/abis';
import { V4_DYNAMIC_FEE_FLAG } from '../config/constants';
import {
  findListing, getTicker, listingId as toListingId,
  type IssuerId, type Listing, type OndoListing, type RobinhoodListing, type TickerEntry, type V4PoolKey,
} from '../config/registry';
import { ISSUER_EXCLUDED, RULES_VERSION } from '../eligibility/rules';
import { readConversion } from '../issuers/conversions';
import { readFeed, type FeedReading } from '../marks/chainlink';
import { getAsset, tradableNow } from '../marks/robinhood';
import { enumerateRoutes, type Hop } from '../venues/routes';
import { getIssuerProfile, type IssuerProfile } from './issuers';

export type PassportErrorCode = 'UNKNOWN_LISTING' | 'UNKNOWN_TICKER';

export class PassportError extends Error {
  constructor(public code: PassportErrorCode, message: string) {
    super(message);
    this.name = 'PassportError';
  }
}

export interface LinkedAddress { address: Address; explorer: string }

export interface TotalSupply { raw: string; tokens: string }

export type PassportConversion =
  | {
    sharesPerToken: string;
    source: string;
    readAt: string;
    pending: { next: string; effectiveAt: string } | null;
    paused: boolean;
    normalizationVersion: string;
  }
  | { unavailable: string };

export interface RobinhoodControls {
  issuer: 'robinhood';
  totalSupply: TotalSupply | null;
  /** From Robinhood's token API (/rhj/assets). Null when the API could not be read or does not list the token. */
  issuerStatus: string | null;
  /** Per-session trading capabilities as published by Robinhood, e.g. { REGULAR: { fractional, whole } }. */
  tradingCapabilities: Record<string, { fractional: string; whole: string }> | null;
  tradableNow: boolean | null;
  chainlink: {
    feed: LinkedAddress;
    basis: 'per_token';
    schedule: 'us_equities_24/5';
    latest: FeedReading | null;
  };
}

export interface OndoControls {
  issuer: 'ondo';
  totalSupply: TotalSupply | null;
  /** Live `compliance()` of the token. */
  compliance: LinkedAddress | null;
  /** Live `tokenPauseManager()` of the token. */
  tokenPauseManager: LinkedAddress | null;
  /** The `paused` flag returned with sValue by Ondo's SyntheticSharesOracle. Null when the conversion read failed. */
  sValuePaused: boolean | null;
}

export interface PassportPool {
  venue: 'uniswap-v3' | 'uniswap-v4';
  /** v3 pool address. */
  address?: Address;
  /** v4 pool id. */
  id?: Hex;
  hooks?: Address;
  /** Pool fee in hundredths of a basis point; null for a dynamic-fee pool (fee set by its hook). */
  feePips: number | null;
  fee: string;
}

export interface PassportRoute {
  label: string;
  side: 'buy';
  pools: PassportPool[];
  /** Pool fees along the route, e.g. "0.30% + dynamic". Excludes Kerb's fee and gas. */
  fee: string;
}

export interface Passport {
  listingId: string;
  ticker: string;
  underlying: { name: string; isin: string };
  listing: {
    issuer: IssuerId;
    symbol: string;
    address: Address;
    decimals: number;
    conversion: Listing['conversion'];
    verified: boolean;
    explorer: string;
  };
  issuer: IssuerProfile;
  conversion: PassportConversion;
  controls: RobinhoodControls | OndoControls;
  restrictedRegions: { countries: string[]; rulesVersion: string };
  routes: PassportRoute[];
  warnings: string[];
  asOf: string;
}

const EXPLORER = 'https://robin.etherscan.io';
const tokenExplorer = (a: Address) => `${EXPLORER}/token/${a}`;
const linked = (a: Address): LinkedAddress => ({ address: getAddress(a), explorer: `${EXPLORER}/address/${getAddress(a)}` });

const totalSupplyAbi = parseAbi(['function totalSupply() view returns (uint256)']);

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; value: Passport }>();

export function clearPassportCache() {
  cache.clear();
}

export async function getPassport(id: string): Promise<Passport> {
  const key = canonicalListingId(id);
  const found = key ? findListing(key) : undefined;
  if (!key || !found) throw new PassportError('UNKNOWN_LISTING', `No enabled listing with id ${id}`);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = await buildPassport(found.ticker, found.listing);
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function getTickerPassports(ticker: string): Promise<Passport[]> {
  const t = getTicker(ticker);
  if (!t) throw new PassportError('UNKNOWN_TICKER', `Ticker ${ticker} is not enabled`);
  return Promise.all(t.listings.map((l) => getPassport(toListingId(l))));
}

/** Accepts `rhc:<address>` in any letter case. */
function canonicalListingId(id: string): string | null {
  const m = /^rhc:(0x[0-9a-fA-F]{40})$/.exec(id.trim());
  return m ? `rhc:${getAddress(m[1].toLowerCase())}` : null;
}

async function buildPassport(t: TickerEntry, l: Listing): Promise<Passport> {
  const warnings: string[] = [];
  const [conversion, controls] = await Promise.all([
    conversionView(l, warnings),
    l.issuer === 'robinhood' ? robinhoodControls(l, warnings) : ondoControls(l, warnings),
  ]);
  if (controls.issuer === 'ondo') controls.sValuePaused = 'unavailable' in conversion ? null : conversion.paused;

  let routes: PassportRoute[] = [];
  try {
    routes = enumerateRoutes(t, l, 'buy').map((p) => routeView(p.label, p.hops, t, l));
  } catch (e) {
    warnings.push(`routes: ${errMsg(e)}`);
  }

  return {
    listingId: toListingId(l),
    ticker: t.ticker,
    underlying: { name: t.name, isin: t.isin },
    listing: {
      issuer: l.issuer,
      symbol: l.symbol,
      address: getAddress(l.address),
      decimals: l.decimals,
      conversion: l.conversion,
      verified: l.verified,
      explorer: tokenExplorer(getAddress(l.address)),
    },
    issuer: getIssuerProfile(l.issuer),
    conversion,
    controls,
    restrictedRegions: { countries: [...ISSUER_EXCLUDED[l.issuer]], rulesVersion: RULES_VERSION },
    routes,
    warnings,
    asOf: new Date().toISOString(),
  };
}

async function conversionView(l: Listing, warnings: string[]): Promise<PassportConversion> {
  try {
    const c = await readConversion(l);
    return {
      sharesPerToken: c.sharesPerToken.toString(),
      source: c.source,
      readAt: c.readAt,
      pending: c.pending,
      paused: c.paused,
      normalizationVersion: c.normalizationVersion,
    };
  } catch (e) {
    const reason = errMsg(e);
    warnings.push(`conversion: ${reason}`);
    return { unavailable: reason };
  }
}

async function readTotalSupply(l: Listing, warnings: string[]): Promise<TotalSupply | null> {
  try {
    const raw = await rhcClient().readContract({ address: l.address, abi: totalSupplyAbi, functionName: 'totalSupply' });
    return { raw: raw.toString(), tokens: formatUnits(raw, l.decimals) };
  } catch (e) {
    warnings.push(`totalSupply: ${errMsg(e)}`);
    return null;
  }
}

async function robinhoodControls(l: RobinhoodListing, warnings: string[]): Promise<RobinhoodControls> {
  const [totalSupply, asset, latest] = await Promise.all([
    readTotalSupply(l, warnings),
    getAsset(l.address).catch((e) => {
      warnings.push(`robinhood api: ${errMsg(e)}`);
      return null;
    }),
    readFeed(l.chainlinkFeed).catch(() => null),
  ]);
  if (asset === undefined) warnings.push("robinhood api: the token is not listed in Robinhood's asset list");
  if (latest === null) warnings.push(`chainlink: no reading from feed ${l.chainlinkFeed}`);
  return {
    issuer: 'robinhood',
    totalSupply,
    issuerStatus: asset?.status ?? null,
    tradingCapabilities: asset?.tradingCapabilities ?? null,
    tradableNow: asset ? tradableNow(asset) : null,
    chainlink: { feed: linked(l.chainlinkFeed), basis: 'per_token', schedule: 'us_equities_24/5', latest },
  };
}

async function ondoControls(l: OndoListing, warnings: string[]): Promise<OndoControls> {
  const readAddr = async (fn: 'compliance' | 'tokenPauseManager'): Promise<LinkedAddress | null> => {
    try {
      return linked(await rhcClient().readContract({ address: l.address, abi: ondoGmTokenAbi, functionName: fn }));
    } catch (e) {
      warnings.push(`${fn}: ${errMsg(e)}`);
      return null;
    }
  };
  const [totalSupply, compliance, tokenPauseManager] = await Promise.all([
    readTotalSupply(l, warnings), readAddr('compliance'), readAddr('tokenPauseManager'),
  ]);
  if (compliance && l.compliance && compliance.address !== getAddress(l.compliance)) {
    warnings.push(`compliance: live ${compliance.address} differs from the verified registry (${getAddress(l.compliance)})`);
  }
  return { issuer: 'ondo', totalSupply, compliance, tokenPauseManager, sValuePaused: null };
}

const pct = (fee: number) => `${(fee / 10_000).toFixed(2)}%`;

function routeView(label: string, hops: Hop[], t: TickerEntry, l: Listing): PassportRoute {
  const pools = hops.map((h): PassportPool => {
    if (h.kind === 'v3') return { venue: 'uniswap-v3', address: getAddress(h.pool), feePips: h.fee, fee: pct(h.fee) };
    const dynamic = (h.key.fee & V4_DYNAMIC_FEE_FLAG) !== 0;
    return {
      venue: 'uniswap-v4',
      id: v4PoolId(h.key, t, l),
      hooks: getAddress(h.key.hooks),
      feePips: dynamic ? null : h.key.fee,
      fee: dynamic ? 'dynamic' : pct(h.key.fee),
    };
  });
  return { label, side: 'buy', pools, fee: pools.map((p) => p.fee).join(' + ') };
}

const sameKey = (a: V4PoolKey, b: V4PoolKey) =>
  a.currency0.toLowerCase() === b.currency0.toLowerCase() && a.currency1.toLowerCase() === b.currency1.toLowerCase()
  && a.fee === b.fee && a.tickSpacing === b.tickSpacing && a.hooks.toLowerCase() === b.hooks.toLowerCase();

/** The registry's verified id for this key; computed (keccak256 of the ABI-encoded PoolKey) only if absent. */
function v4PoolId(key: V4PoolKey, t: TickerEntry, l: Listing): Hex {
  for (const p of t.usdgPools) if (p.venue === 'uniswap-v4' && sameKey(p.key, key)) return p.id;
  if (l.issuer === 'ondo' && sameKey(l.stablePair.key, key)) return l.stablePair.id;
  return keccak256(encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }],
    [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
  ));
}

function errMsg(e: unknown): string {
  if (e && typeof e === 'object') {
    const code = (e as { code?: unknown }).code;
    const msg = (e as { shortMessage?: unknown; message?: unknown }).shortMessage ?? (e as { message?: unknown }).message;
    if (typeof code === 'string' && typeof msg === 'string' && !msg.includes(code)) return `${code}: ${msg}`;
    if (typeof msg === 'string') return msg;
  }
  return String(e);
}
