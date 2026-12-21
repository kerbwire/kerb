import { expect, spyOn, test } from 'bun:test';
import { getAddress, type PublicClient } from 'viem';
import { bscClient, ethClient, rhcClient, setRhcClientForTests } from '../src/chain/clients';
import { ADDR } from '../src/config/constants';
import { getTicker, type OndoListing, type RobinhoodListing } from '../src/config/registry';
import { readConversion } from '../src/issuers/conversions';
import { ethUsd, ETH_USD_FEED, readFeed, readTokenMark } from '../src/marks/chainlink';

const ticker = getTicker('TSLA')!;
const ondo = ticker.listings.find((listing) => listing.issuer === 'ondo') as OndoListing;
const robinhood = ticker.listings.find((listing) => listing.issuer === 'robinhood') as RobinhoodListing;
const disposable = getAddress('0x000000000000000000000000000000000000f001');

test('Ondo conversion compares the correct oracles and preserves the primary result when Ethereum is unavailable', async () => {
  const listing = { ...ondo, address: disposable, verified: true, ondoOracleAsset: getAddress('0x000000000000000000000000000000000000f002') };
  type OracleRead = { address: string; functionName: string; args: readonly unknown[] };
  type OracleClient = { readContract: (args: OracleRead) => Promise<readonly [bigint, boolean]> };
  const bsc = bscClient() as unknown as OracleClient;
  const eth = ethClient() as unknown as OracleClient;
  let primaryPaused = true, secondaryPaused = false;
  let ethereum: bigint | null = 1_250_000_000_000_000_000n;
  const bscRead = spyOn(bsc, 'readContract').mockImplementation(async ({ address, functionName, args }) => {
    expect(address).toBe(ADDR.ondoSharesOracleBsc);
    expect(functionName).toBe('getSValue');
    expect(args).toEqual([listing.ondoOracleAssetBsc]);
    return [1_250_000_000_000_000_000n, primaryPaused];
  });
  const ethRead = spyOn(eth, 'readContract').mockImplementation(async ({ address, functionName, args }) => {
    expect(address).toBe(ADDR.ondoSharesOracleEth);
    expect(functionName).toBe('getSValue');
    expect(args).toEqual([listing.ondoOracleAsset]);
    if (ethereum === null) throw new Error('provider unavailable');
    return [ethereum, secondaryPaused];
  });
  try {
    const matched = await readConversion(listing, true);
    expect(matched.sharesPerToken.toString()).toBe('1.25');
    expect(matched.paused).toBe(true);
    expect(matched.pending).toBeNull();
    expect(matched.source).toBe('bsc:SyntheticSharesOracle.getSValue() (matches Ethereum)');
    expect(ethRead.mock.calls[0][0]).toMatchObject({
      address: ADDR.ondoSharesOracleEth, functionName: 'getSValue', args: [listing.ondoOracleAsset],
    });

    primaryPaused = false;
    secondaryPaused = true;
    expect((await readConversion(listing, true)).paused).toBe(true);
    secondaryPaused = false;
    expect((await readConversion(listing, true)).paused).toBe(false);

    ethereum = 1_260_000_000_000_000_000n;
    await expect(readConversion(listing, true)).rejects.toMatchObject({ code: 'SVALUE_SOURCES_DISAGREE' });
    ethereum = null;
    const unavailable = await readConversion(listing, true);
    expect(unavailable.sharesPerToken.toString()).toBe('1.25');
    expect(unavailable.source).toBe('bsc:SyntheticSharesOracle.getSValue()');
    const calls = ethRead.mock.calls.length;
    expect((await readConversion({ ...listing, ondoOracleAsset: null }, true)).source).toBe('bsc:SyntheticSharesOracle.getSValue()');
    expect(ethRead.mock.calls.length).toBe(calls);
    await expect(readConversion({ ...listing, verified: false }, true)).rejects.toMatchObject({ code: 'NORMALIZATION_UNVERIFIED' });
  } finally {
    bscRead.mockRestore();
    ethRead.mockRestore();
  }
});

test('Robinhood conversion refuses disagreement and requires the issuer on fresh reads', async () => {
  const previousClient = rhcClient();
  const previousFetch = globalThis.fetch;
  const listing = { ...robinhood, address: getAddress('0x000000000000000000000000000000000000f003') };
  const clock = spyOn(Date, 'now').mockReturnValue(1_600_000_000_000);
  let multiplier = '1.1';
  let available = true;
  const fake = {
    async readContract({ functionName }: { functionName: string }) {
      if (functionName === 'uiMultiplier') return 1_000_000_000_000_000_000n;
      if (functionName === 'newUIMultiplier' || functionName === 'effectiveAt') return 0n;
      if (functionName === 'paused') return false;
      throw new Error(`unexpected read ${functionName}`);
    },
  };
  setRhcClientForTests(fake as unknown as PublicClient);
  globalThis.fetch = Object.assign(async () => Response.json({ assets: available ? [{
    currentMultiplier: multiplier, pendingMultiplier: '', status: 'ASSET_STATUS_ACTIVE',
    deployments: [{ contractAddress: listing.address, chainId: 4663 }],
  }] : [] }), { preconnect: previousFetch.preconnect });
  try {
    await expect(readConversion(listing, true)).rejects.toMatchObject({ code: 'MULTIPLIER_SOURCES_DISAGREE' });
    multiplier = '1';
    const result = await readConversion(listing, true);
    expect(result.sharesPerToken.toString()).toBe('1');
    expect(result.source).toBe('rhc:uiMultiplier()');
    expect(result.paused).toBe(false);
    available = false;
    await expect(readConversion(listing, true)).rejects.toMatchObject({ code: 'ISSUER_ASSET_UNAVAILABLE' });
  } finally {
    globalThis.fetch = previousFetch;
    setRhcClientForTests(previousClient);
    clock.mockRestore();
  }
});

test('Chainlink retains off-hours token marks but expires stale ETH gas prices', async () => {
  const previousClient = rhcClient();
  const base = 1_600_000_000_000;
  let now = Date.now() + 120_000;
  let updatedAt = Math.floor(base / 1000) - 25 * 3600;
  let answer = 234_567_890n;
  let fail = false;
  let firstRead = true;
  const clock = spyOn(Date, 'now').mockImplementation(() => now);
  const fake = {
    async readContract({ address, functionName }: { address: string; functionName: string }) {
      if (firstRead) { now = base; firstRead = false; }
      if (fail) throw new Error('provider unavailable');
      if (functionName === 'decimals') return 6;
      if (functionName === 'latestRoundData') return [1n, answer, 0n, BigInt(updatedAt), 1n];
      throw new Error(`unexpected read ${address} ${functionName}`);
    },
  };
  setRhcClientForTests(fake as unknown as PublicClient);
  try {
    expect(await ethUsd()).toBe(234.56789);
    now = base + 59_000;
    answer = 300_000_000n;
    expect(await ethUsd()).toBe(234.56789);
    now = base + 60_000;
    updatedAt = Math.floor(now / 1000) - 26 * 3600;
    expect(await ethUsd()).toBeNull();
    const mark = await readTokenMark(robinhood.chainlinkFeed);
    expect(mark?.source).toBe('chainlink_rhc');
    expect(mark?.basis).toBe('per_token');
    expect(mark?.schedule).toBe('us_equities_24/5');
    expect(mark?.price.toString()).toBe('300');
    expect(mark?.staleSeconds).toBe(26 * 3600);
    expect(mark?.updatedAt).toBe(new Date(updatedAt * 1000).toISOString());
    fail = true;
    expect(await readFeed(ETH_USD_FEED)).toBeNull();
    expect(await readTokenMark(robinhood.chainlinkFeed)).toBeNull();
  } finally {
    setRhcClientForTests(previousClient);
    clock.mockRestore();
  }
});

test('Gas marks isolate provider failures and reject cached prices after a clock rollback or feed expiry', async () => {
  const previous = rhcClient();
  const base = 1_720_000_000_000;
  let now = base;
  const clock = spyOn(Date, 'now').mockImplementation(() => now);
  let reads = 0;
  const client = (price: bigint) => ({
    async readContract({ functionName }: { functionName: string }) {
      if (functionName === 'decimals') return 6;
      reads++;
      if (price === 0n) throw new Error('unavailable');
      return [1n, price, 0n, BigInt(base / 1000 - 26 * 3600 + 5), 1n];
    },
  }) as unknown as PublicClient;
  try {
    setRhcClientForTests(client(0n));
    expect(await ethUsd()).toBeNull();
    setRhcClientForTests(client(300_000_000n));
    expect(await ethUsd()).toBe(300);
    now -= 1_000;
    expect(await ethUsd()).toBe(300);
    expect(reads).toBe(3);
    now = base + 5_000;
    expect(await ethUsd()).toBeNull();
    expect(reads).toBe(4);
    setRhcClientForTests(client(750_000_000n));
    now = base;
    expect(await Promise.all(Array.from({ length: 12 }, () => ethUsd()))).toEqual(Array(12).fill(750));
    expect(reads).toBe(5);
  } finally {
    setRhcClientForTests(previous);
    clock.mockRestore();
  }
});
