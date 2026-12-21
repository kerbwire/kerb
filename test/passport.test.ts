/**
 * Token passport tests. Offline: conversions, the Robinhood API, Chainlink and the RHC client are stubbed with
 * mock.module before the passport module is imported. mock.module is process-wide and mock.restore() does not undo
 * it in this bun version, so every stub delegates to the real implementation once this file finishes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { getAddress, type Address } from 'viem';
import { getTicker, listingId, type OndoListing, type RobinhoodListing } from '../src/config/registry';
import { ISSUER_EXCLUDED, RULES_VERSION } from '../src/eligibility/rules';
import { NormalizationError, sharesPerToken } from '../src/normalize/units';

let active = true;

const realConversions = await import('../src/issuers/conversions');
const realRobinhood = await import('../src/marks/robinhood');
const realChainlink = await import('../src/marks/chainlink');
const realClients = await import('../src/chain/clients');
const realReadConversion = realConversions.readConversion;
const realGetAsset = realRobinhood.getAsset;
const realReadFeed = realChainlink.readFeed;
const realRhcClient = realClients.rhcClient;

const COMPLIANCE = getAddress('0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327');
const PAUSE_MANAGER = getAddress('0x00000000000000000000000000000000000000aa');

// Per-test knobs.
let conversionImpl: (l: any) => Promise<any>;
let failTotalSupply = false;
let feedUpdatedAt = 0n;

const okConversion = (l: any) => Promise.resolve({
  sharesPerToken: sharesPerToken(l.issuer === 'ondo' ? '1.0123' : '1'),
  pending: null,
  paused: false,
  source: l.issuer === 'ondo' ? 'bsc:SyntheticSharesOracle.getSValue()' : 'rhc:uiMultiplier()',
  readAt: '2026-11-04T12:00:00.000Z',
  normalizationVersion: 'kerb-norm-1',
});

const fakeClient = {
  readContract: async ({ functionName }: { functionName: string }) => {
    if (functionName === 'latestRoundData') return [1n, 25050000000n, feedUpdatedAt, feedUpdatedAt, 1n] as const;
    if (functionName === 'decimals') return 8;
    if (functionName === 'totalSupply') {
      if (failTotalSupply) throw new Error('rpc timeout');
      return 1234n * 10n ** 18n;
    }
    if (functionName === 'compliance') return COMPLIANCE;
    if (functionName === 'tokenPauseManager') return PAUSE_MANAGER;
    throw new Error(`unexpected read ${functionName}`);
  },
};

mock.module('../src/issuers/conversions', () => ({
  ...realConversions,
  readConversion: (...args: Parameters<typeof realReadConversion>) => (active ? conversionImpl(args[0]) : realReadConversion(...args)),
}));
mock.module('../src/marks/robinhood', () => ({
  ...realRobinhood,
  getAsset: (...args: Parameters<typeof realGetAsset>) => (active
    ? Promise.resolve({
      tokenSymbol: 'TSLA', tokenName: 'Tesla', isin: 'US88160R1014', status: 'ASSET_STATUS_ACTIVE',
      currentMultiplier: '1', pendingMultiplier: '', tokenDecimals: 18,
      tradingCapabilities: {
        REGULAR: { fractional: 'TRADING_STATUS_TRADABLE', whole: 'TRADING_STATUS_TRADABLE' },
        OVERNIGHT: { fractional: 'TRADING_STATUS_UNTRADABLE', whole: 'TRADING_STATUS_UNTRADABLE' },
      },
      deployments: [{ contractAddress: args[0], chainId: 4663 }],
    })
    : realGetAsset(...args)),
}));
mock.module('../src/marks/chainlink', () => ({
  ...realChainlink,
  readFeed: (feed: Address) => (active
    ? Promise.resolve({ feed, price: '250.5', updatedAt: '2026-11-04T11:59:00.000Z', staleSeconds: 60 })
    : realReadFeed(feed)),
}));
mock.module('../src/chain/clients', () => ({
  ...realClients,
  rhcClient: () => (active ? (fakeClient as any) : realRhcClient()),
}));

const { getPassport, getTickerPassports, clearPassportCache, PassportError } = await import('../src/passport/passport');
const { ISSUER_PROFILES } = await import('../src/passport/issuers');

const tsla = getTicker('TSLA')!;
const rh = tsla.listings.find((l) => l.issuer === 'robinhood') as RobinhoodListing;
const ondo = tsla.listings.find((l) => l.issuer === 'ondo') as OndoListing;

beforeAll(() => { active = true; });
beforeEach(() => {
  clearPassportCache();
  conversionImpl = okConversion;
  failTotalSupply = false;
});
afterAll(() => { active = false; });

describe('token passport', () => {
  test('Chainlink readings reject missing and future update timestamps', async () => {
    feedUpdatedAt = BigInt(Math.floor(Date.now() / 1000) - 60);
    expect((await realReadFeed(rh.chainlinkFeed))?.price).toBe('250.5');
    feedUpdatedAt = 0n;
    expect(await realReadFeed(rh.chainlinkFeed)).toBeNull();
    feedUpdatedAt = BigInt(Math.floor(Date.now() / 1000) + 60);
    expect(await realReadFeed(rh.chainlinkFeed)).toBeNull();
  });

  test('Robinhood passport', async () => {
    const p = await getPassport(listingId(rh));
    expect(p.ticker).toBe('TSLA');
    expect(p.underlying).toEqual({ name: tsla.name, isin: tsla.isin });
    expect(p.listing).toMatchObject({ issuer: 'robinhood', symbol: rh.symbol, address: getAddress(rh.address), decimals: 18 });
    expect(p.listing.explorer).toBe(`https://robin.etherscan.io/token/${getAddress(rh.address)}`);
    expect(p.issuer.name).toBe('Robinhood Stock Tokens');
    expect(p.issuer.rightsNote).toBe("A token is not a share. Holders have the rights described in the issuer's terms, which differ between issuers.");
    expect(p.conversion).toMatchObject({ sharesPerToken: '1', source: 'rhc:uiMultiplier()', pending: null });

    if (p.controls.issuer !== 'robinhood') throw new Error('expected robinhood controls');
    expect(p.controls.totalSupply).toEqual({ raw: (1234n * 10n ** 18n).toString(), tokens: '1234' });
    expect(p.controls.issuerStatus).toBe('ASSET_STATUS_ACTIVE');
    expect(p.controls.tradingCapabilities?.REGULAR.fractional).toBe('TRADING_STATUS_TRADABLE');
    expect(p.controls.tradableNow).toBe(true);
    expect(p.controls.chainlink.feed.address).toBe(getAddress(rh.chainlinkFeed));
    expect(p.controls.chainlink.latest?.price).toBe('250.5');

    expect(p.routes.length).toBe(tsla.usdgPools.length);
    for (const r of p.routes) {
      expect(r.side).toBe('buy');
      expect(r.pools.length).toBe(1);
      const pool = r.pools[0];
      expect(pool.address ?? pool.id).toBeTruthy();
      expect(pool.fee).toMatch(/^\d+\.\d{2}%$/);
    }
    expect(p.warnings).toEqual([]);
    expect(Date.parse(p.asOf)).not.toBeNaN();
  });

  test('Ondo passport', async () => {
    const p = await getPassport(listingId(ondo));
    expect(p.listing).toMatchObject({ issuer: 'ondo', symbol: ondo.symbol, conversion: 'ondo_svalue' });
    expect(p.issuer.name).toBe('Ondo Global Markets');
    expect(p.issuer.tokenModel.source).toBe('https://docs.ondo.finance/ondo-stocks/token-and-quote-pricing.md');
    expect(p.conversion).toMatchObject({ sharesPerToken: '1.0123', paused: false });

    if (p.controls.issuer !== 'ondo') throw new Error('expected ondo controls');
    expect(p.controls.totalSupply?.tokens).toBe('1234');
    expect(p.controls.compliance?.address).toBe(COMPLIANCE);
    expect(p.controls.tokenPauseManager?.address).toBe(PAUSE_MANAGER);
    expect(p.controls.tokenPauseManager?.explorer).toBe(`https://robin.etherscan.io/address/${PAUSE_MANAGER}`);
    expect(p.controls.sValuePaused).toBe(false);

    expect(p.routes.length).toBeGreaterThan(0);
    for (const r of p.routes) {
      expect(r.label).toContain('Ondo StablePair');
      const last = r.pools[r.pools.length - 1];
      expect(last.id).toBe(ondo.stablePair.id);
      expect(last.fee).toBe('dynamic');
      expect(last.feePips).toBeNull();
      expect(r.fee).toEndWith('+ dynamic');
    }
    expect(p.warnings).toEqual([]);
  });

  test('ticker passports cover every listing, case-insensitive ids are accepted', async () => {
    const ps = await getTickerPassports('tsla');
    expect(ps.map((p) => p.listing.issuer).sort()).toEqual(['ondo', 'robinhood']);
    const lower = await getPassport(listingId(rh).toLowerCase());
    expect(lower.listingId).toBe(listingId(rh));
  });

  test('unknown listing or ticker -> PassportError', async () => {
    const unknown = getPassport('rhc:0x0000000000000000000000000000000000000001');
    await expect(unknown).rejects.toBeInstanceOf(PassportError);
    await expect(getPassport('rhc:0x0000000000000000000000000000000000000001')).rejects.toMatchObject({ code: 'UNKNOWN_LISTING' });
    await expect(getPassport('not-an-id')).rejects.toMatchObject({ code: 'UNKNOWN_LISTING' });
    await expect(getTickerPassports('ZZZZ')).rejects.toMatchObject({ code: 'UNKNOWN_TICKER' });
  });

  test('failing live reads fail soft with warnings', async () => {
    conversionImpl = () => Promise.reject(new NormalizationError('MULTIPLIER_SOURCES_DISAGREE', 'on-chain 1 vs API 2'));
    failTotalSupply = true;
    const p = await getPassport(listingId(ondo));
    expect(p.conversion).toEqual({ unavailable: 'shares-per-token could not be verified; try again later' });
    if (p.controls.issuer !== 'ondo') throw new Error('expected ondo controls');
    expect(p.controls.sValuePaused).toBeNull();
    expect(p.controls.totalSupply).toBeNull();
    expect(p.controls.compliance?.address).toBe(COMPLIANCE);
    expect(p.warnings).toContain('conversion: shares-per-token could not be verified; try again later');
    expect(p.warnings).toContain('totalSupply: unavailable; try again later');
  });

  test('passports are cached for 60 s', async () => {
    const a = await getPassport(listingId(rh));
    conversionImpl = () => Promise.reject(new Error('should not be read again'));
    const b = await getPassport(listingId(rh));
    expect(b).toBe(a);
  });

  test('restricted regions match the region rules', async () => {
    for (const l of [rh, ondo]) {
      const p = await getPassport(listingId(l));
      expect(p.restrictedRegions.countries).toEqual([...ISSUER_EXCLUDED[l.issuer]]);
      expect(p.restrictedRegions.rulesVersion).toBe(RULES_VERSION);
      expect(p.issuer.restrictedRegions.countries).toBe(ISSUER_EXCLUDED[l.issuer]);
    }
  });

  test('every recorded source is an https URL', () => {
    for (const prof of Object.values(ISSUER_PROFILES)) {
      for (const f of [prof.tokenModel, ...prof.facts]) if (f.source !== null) expect(f.source).toMatch(/^https:\/\//);
      for (const d of prof.docs) expect(d.url).toMatch(/^https:\/\//);
    }
  });
});
