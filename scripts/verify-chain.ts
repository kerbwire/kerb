/**
 * Stage 1: verify the chain, contracts, listings, conversion reads and candidate pools against live mainnet,
 * then write src/config/registry.rhc.json. Nothing is routable unless it appears in that file.
 *
 *   bun scripts/verify-chain.ts            # verify and rewrite the registry
 *   bun scripts/verify-chain.ts --check    # verify only; exit 1 if the committed registry is stale or wrong
 *   bun scripts/verify-chain.ts --output /tmp/registry.json # write a candidate outside the repository
 *
 * Seed addresses below came from discovery on 4 Nov 2026 (docs/STAGE1_FINDINGS.md). Every one is re-read here.
 */
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { encodeAbiParameters, getAddress, keccak256, parseAbi, parseUnits, formatUnits, type Address, type Hex, type PublicClient } from 'viem';
import { assertRobinhoodCanonical } from '../src/chain/canonical';
import { rhcClient, ethClient, bscClient } from '../src/chain/clients';
import { ADDR, RHC_CHAIN_ID, V4_DYNAMIC_FEE_FLAG, ZERO_ADDRESS } from '../src/config/constants';
import { erc20Abi, rhStockTokenAbi, ondoSharesOracleAbi, ondoGmTokenAbi, chainlinkAbi, v3FactoryAbi, v3QuoterV2Abi, v4QuoterAbi } from '../src/chain/abis';
import type { Registry, TickerEntry, PoolRef, V4PoolKey, Listing } from '../src/config/registry';

const CHECK_ONLY = process.argv.includes('--check');
const outputIndex = process.argv.indexOf('--output');
if (outputIndex !== -1 && (!process.argv[outputIndex + 1] || process.argv[outputIndex + 1].startsWith('--') || CHECK_ONLY)) {
  throw new Error('--output requires a path and cannot be combined with --check');
}
const OUT = outputIndex === -1 ? fileURLToPath(new URL('../src/config/registry.rhc.json', import.meta.url)) : process.argv[outputIndex + 1]!;

/** Ondo addresses match Ondo's official GM token list (docs.ondo.finance/addresses -> token CSV). */
const SEED: Record<string, { chainlink: Address; ondoRhc?: Address; ondoEth?: Address; ondoBsc?: Address }> = {
  AAPL: { chainlink: '0x6B22A786bAa607d76728168703a39Ea9C99f2cD0', ondoRhc: '0x9Bf86418CaF2b7a939603d6c24219a77Bf7F9b33', ondoEth: '0x14c3abF95Cb9C93a8b82C1CdCB76D72Cb87b2d4c', ondoBsc: '0x390a684ef9cade28a7ad0dfa61ab1eb3842618c4' },
  NVDA: { chainlink: '0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15', ondoRhc: '0xf1b95AE4E7700b962714702EA53784Dc8492a856', ondoEth: '0x2D1F7226Bd1F780AF6B9A49DCC0aE00E8Df4bDEE', ondoBsc: '0xa9ee28c80f960b889dfbd1902055218cba016f75' },
  TSLA: { chainlink: '0x4A1166a659A55625345e9515b32adECea5547C38', ondoRhc: '0xB197F36C25BA9b66960688882A4dC595C6b04309', ondoEth: '0xf6b1117ec07684D3958caD8BEb1b302bfD21103f', ondoBsc: '0x2494b603319d4d9f9715c9f4496d9e0364b59d93' },
  SPY: { chainlink: '0x319724394D3A0e3669269846abE664Cd621f9f6A', ondoRhc: '0x533C5571ae586985E1FDDFAa24304284d970C62a', ondoEth: '0xFeDC5f4a6c38211c1338aa411018DFAf26612c08', ondoBsc: '0x6a708ead771238919d85930b5a0f10454e1c331a' },
  QQQ: { chainlink: '0x80901d846d5D7B030F26B480776EE3b29374C2ae', ondoRhc: '0x300fe8a40701ce81460503fb886f9ed81a3b5e14', ondoEth: '0x0e397938C1Aa0680954093495B70A9F5e2249aBa', ondoBsc: '0x0cde6936d305d5b34667fc46425e852efd73559a' },
  META: { chainlink: '0x7C38C00C30BEe9378381E7B6135d7283356D71b1', ondoRhc: '0x7b5026cfcb4de0cf3d9a39fe2a541514b71437a2', ondoEth: '0x59644165402b611b350645555B50Afb581C71EB2', ondoBsc: '0xd7df5863a3e742f0c767768cdfcb63f09e0422f6' },
  GOOGL: { chainlink: '0xF6f373a037c30F0e5010d854385cA89185AE638b', ondoRhc: '0xe10cc5f0cd0c90322ebeb33e7757b2c9090146dc', ondoEth: '0xbA47214eDd2bb43099611b208f75E4b42FDcfEDc', ondoBsc: '0x091fc7778e6932d4009b087b191d1ee3bac5729a' },
  MSTR: { chainlink: '0x396118bdFB181e6240E74D243F266B061c0edc3D', ondoRhc: '0x09dedc334fc47ab543e5d70c7fd9d2b1aea175bd', ondoEth: '0xCabD955322dfbf94C084929ac5E9Eca3fEB5556F', ondoBsc: '0x7313ea16493b2f55054df0131a3a14b043ec8992' },
  CRCL: { chainlink: '0x6652eDf64bA3731C4F2D3ce821A0Fb1f1f6b482a', ondoRhc: '0x369c4748e98c153e9b7adebc3e71e9e2a5f60dc0', ondoEth: '0x3632DEa96A953C11dac2f00b4A05a32CD1063fAE', ondoBsc: '0x992879cd8ce0c312d98648875b5a8d6d042cbf34' },
  SPCX: { chainlink: '0xB265810950ba6c5C0Ff821c9963014a56fD8Bffb', ondoRhc: '0x9b8294f24453379aa87c807ab82bf1d5722153fc', ondoEth: '0xc9eef266834730340A55B6CC24621B31BAF55581', ondoBsc: '0xd0a58BC9D88D3FF48C0294Cb7e45937d0E41A928' },
  GME: { chainlink: '0x27C71df6A64fB476468EdF256CF72c038baB5B67', ondoRhc: '0xb094d0d3221d7f7a9f14b0f78c34cd38d7acf6f2', ondoEth: '0x71d24Baeb0A033ec5F90FF65C4210545AF378D97', ondoBsc: '0xdabb9aff4cf02f26d2014e4ca9f94ac6fe6572a3' },
  // Robinhood-only for now (no Ondo StablePair on Robinhood Chain as of 4 Nov 2026)
  AMZN: { chainlink: '0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C' },
  MSFT: { chainlink: '0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E' },
  COIN: { chainlink: '0xA3a468A452940B7D6b69991207B508c609a98Ef2' },
  PLTR: { chainlink: '0x820ABedFF239034956B7A9d2F0a331f9F075eB4c' },
};

/** Hookless fee tiers we consider. Anything above 1% is never a sensible stock route. */
const V4_TIERS = [ [100, 1], [500, 10], [3000, 60], [10000, 200] ] as const;
const V3_FEES = [100, 500, 3000, 10000] as const;
const PROBE_USD = '100';

export async function finalizeRegistry(registry: Registry, failures: readonly string[], checkOnly: boolean, output: string): Promise<boolean> {
  if (failures.length) return false;
  if (!checkOnly) await Bun.write(output, JSON.stringify(registry, null, 2) + '\n');
  return true;
}

export async function verifyOndoConversion(
  readPrimary: () => Promise<readonly [bigint, boolean]>,
  readRatio: () => Promise<bigint>,
  ui: bigint,
  decimals: number,
): Promise<{ s: bigint; dev: number }> {
  const [s, paused] = await readPrimary();
  if (s <= 0n || paused || ui <= 0n) throw new Error('primary conversion unavailable');
  const got = Number(formatUnits(await readRatio(), decimals)) * 10;
  const expected = Number(formatUnits(ui, 18)) / Number(formatUnits(s, 18));
  const dev = (got / expected - 1) * 1e4;
  if (!Number.isFinite(dev) || Math.abs(dev) > 150) throw new Error('StablePair ratio unavailable or outside tolerance');
  return { s, dev: Math.round(dev) };
}

export function isSanePoolPrice(execPx: number, tokenAsk: number): boolean {
  return Number.isFinite(execPx) && execPx > 0 && Number.isFinite(tokenAsk) && tokenAsk > 0
    && execPx >= tokenAsk * 0.97 && execPx <= tokenAsk * 1.03;
}

export function registryDifferences(committed: Registry, live: Registry): string[] {
  const failures: string[] = [];
  if (committed.chainId !== live.chainId) failures.push('registry chainId changed');
  if (!committed.tickers.length) failures.push('registry has no tickers');
  if (committed.tickers.length !== live.tickers.length) failures.push('registry ticker count changed');
  if (new Set(committed.tickers.map((t) => t.ticker)).size !== committed.tickers.length) failures.push('registry has duplicate tickers');
  for (const t of committed.tickers) {
    const current = live.tickers.find((x) => x.ticker === t.ticker);
    if (!current) { failures.push(`${t.ticker} no longer verifies`); continue; }
    if (t.name !== current.name || t.isin !== current.isin) failures.push(`${t.ticker} metadata changed`);
    if (t.listings.length !== current.listings.length) failures.push(`${t.ticker} listings changed`);
    if (new Set(t.listings.map((l) => l.issuer)).size !== t.listings.length) failures.push(`${t.ticker} has duplicate issuers`);
    if (!t.usdgPools.length) failures.push(`${t.ticker} has no configured USDG pool`);
    for (const listing of t.listings) {
      const found = current.listings.find((x) => x.issuer === listing.issuer);
      if (!found) { failures.push(`${t.ticker}/${listing.issuer} no longer verifies`); continue; }
      const { verified: wasVerified, ...recorded } = listing;
      const { verified: isVerified, ...observed } = found;
      if (!isDeepStrictEqual(recorded, observed)) failures.push(`${t.ticker}/${listing.issuer} listing changed`);
      if (wasVerified && !isVerified) failures.push(`${t.ticker}/${listing.issuer} conversion no longer verifies`);
    }
    for (const pool of t.usdgPools) {
      if (!current.usdgPools.some((p) => isDeepStrictEqual(pool, p))) failures.push(`${t.ticker} pool no longer verifies`);
    }
  }
  return failures;
}

export function v4PoolId(k: V4PoolKey): Hex {
  return keccak256(encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }],
    [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks],
  ));
}
const sortKey = (a: Address, b: Address, fee: number, ts: number, hooks: Address): V4PoolKey => {
  const [c0, c1] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
  return { currency0: getAddress(c0), currency1: getAddress(c1), fee, tickSpacing: ts, hooks: getAddress(hooks) };
};
const stateViewAbi = parseAbi([
  'function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)',
  'function getLiquidity(bytes32 poolId) view returns (uint128)',
]);

// Registry checks only. The order builder always does its own fresh direct reads.
export async function oracleSnapshot(client: PublicClient, oracle: Address, assets: Address[]) {
  const contracts = assets.map(asset => ({
    address: oracle, abi: ondoSharesOracleAbi, functionName: 'getSValue', args: [asset],
  } as const));
  const results = await client.multicall({ contracts, allowFailure: true });
  if (results.length !== assets.length) throw new Error('Incomplete oracle batch');
  const values = new Map<Address, readonly [bigint, boolean]>();
  results.forEach((response, index) => {
    if (response.status === 'success') values.set(getAddress(assets[index]), response.result);
  });
  if (!values.size) throw new Error('Oracle snapshot unavailable');
  return (asset: Address) => {
    const result = values.get(getAddress(asset));
    if (!result) throw new Error('No verified oracle result');
    return result;
  };
}

async function main() {
  const rhc = rhcClient();
  const eth = ethClient();
  const bsc = bscClient();
  const committed: Registry = JSON.parse(await Bun.file(new URL('../src/config/registry.rhc.json', import.meta.url)).text());
  const fails: string[] = [];
  const fail = (m: string) => { fails.push(m); console.error('  ✗', m); };
  const ok = (m: string) => console.log('  ✓', m);
  console.log('Chain');
  const chainId = await rhc.getChainId();
  if (chainId !== RHC_CHAIN_ID) throw new Error(`chainId ${chainId} != ${RHC_CHAIN_ID}`);
  ok(`chainId ${chainId}`);
  if (await eth.getChainId() !== 1 || await bsc.getChainId() !== 56) throw new Error('incorrect oracle chain');
  for (const [name, a] of Object.entries(ADDR)) {
    if (name === 'ondoSharesOracleEth' || name === 'ondoSharesOracleBsc') continue;
    const code = await rhc.getCode({ address: a });
    if (code && code.length > 2) ok(`${name} has code`);
    else fail(`${name} ${a} has no code`);
  }
  const ethCode = await eth.getCode({ address: ADDR.ondoSharesOracleEth });
  if (ethCode && ethCode.length > 2) ok('ondo shares oracle (Ethereum) has code');
  else fail('ondo oracle missing on Ethereum');
  const bscCode = await bsc.getCode({ address: ADDR.ondoSharesOracleBsc });
  if (bscCode && bscCode.length > 2) ok('ondo shares oracle (BNB) has code');
  else fail('ondo oracle missing on BNB');
  const [usdgSym, usdgDec] = await Promise.all([
    rhc.readContract({ address: ADDR.usdg, abi: erc20Abi, functionName: 'symbol' }),
    rhc.readContract({ address: ADDR.usdg, abi: erc20Abi, functionName: 'decimals' }),
  ]);
  if (usdgSym === 'USDG' && usdgDec === 6) ok('USDG symbol/decimals');
  else fail(`USDG reads ${usdgSym}/${usdgDec}`);

  const rhAssets: any[] = (await (await fetch('https://api.robinhood.com/rhj/assets')).json()).assets;
  const tickers: TickerEntry[] = [];

  const seeds = Object.values(SEED).filter(seed => seed.ondoRhc && seed.ondoEth);
  const [primary, secondary] = await Promise.all([
    oracleSnapshot(bsc, ADDR.ondoSharesOracleBsc, seeds.flatMap(seed => seed.ondoBsc ? [seed.ondoBsc] : [])),
    oracleSnapshot(eth, ADDR.ondoSharesOracleEth, seeds.map(seed => seed.ondoEth!)),
  ]);
  ok('Grouped oracle reads returned data on both chains');

  for (const [ticker, seed] of Object.entries(SEED)) {
    console.log(`\n${ticker}`);
    const asset = rhAssets.find((a) => a.tokenSymbol === ticker);
    if (!asset) { fail(`${ticker} not in Robinhood /rhj/assets`); continue; }
    const dep = asset.deployments.find((d: any) => d.chainId === RHC_CHAIN_ID);
    const rhToken = getAddress(dep.contractAddress);
    const canonical = await assertRobinhoodCanonical(rhc, rhToken);
    ok(`RH token beacon ${canonical.beacon}, implementation ${canonical.implementation}`);

    // Robinhood listing
    const [sym, dec, ui] = await Promise.all([
      rhc.readContract({ address: rhToken, abi: erc20Abi, functionName: 'symbol' }),
      rhc.readContract({ address: rhToken, abi: erc20Abi, functionName: 'decimals' }),
      rhc.readContract({ address: rhToken, abi: rhStockTokenAbi, functionName: 'uiMultiplier' }).catch(() => null),
    ]);
    if (sym === ticker) ok(`RH token symbol ${sym} at ${rhToken}`);
    else fail(`RH token symbol ${sym} != ${ticker}`);
    if (dec === 18) ok('RH decimals 18');
    else fail(`RH decimals ${dec}`);
    if (ui === null) fail('uiMultiplier() unreadable');
    else {
      const onchain = formatUnits(ui, 18);
      const api = asset.currentMultiplier;
      if (Math.abs(Number(onchain) / Number(api) - 1) < 1e-9) ok(`uiMultiplier ${onchain} matches API`);
      else fail(`uiMultiplier ${onchain} vs API ${api}`);
    }
    const [desc, rd] = await Promise.all([
      rhc.readContract({ address: seed.chainlink, abi: chainlinkAbi, functionName: 'description' }),
      rhc.readContract({ address: seed.chainlink, abi: chainlinkAbi, functionName: 'latestRoundData' }),
    ]);
    if (desc.includes(ticker)) ok(`Chainlink feed "${desc}" ${formatUnits(rd[1], 8)}`);
    else fail(`Chainlink feed description ${desc}`);

    // Ondo listing (optional)
    let ondoListing: Listing | null = null;
    if (seed.ondoRhc && seed.ondoEth) {
      const ondoRhc = getAddress(seed.ondoRhc), ondoEth = getAddress(seed.ondoEth);
      const ondoSym = await rhc.readContract({ address: ondoRhc, abi: erc20Abi, functionName: 'symbol' });
      const ondoDec = await rhc.readContract({ address: ondoRhc, abi: erc20Abi, functionName: 'decimals' });
      const compliance = await rhc.readContract({ address: ondoRhc, abi: ondoGmTokenAbi, functionName: 'compliance' });
      if (ondoSym === `${ticker}on`) ok(`Ondo token ${ondoSym} at ${ondoRhc}`);
      else fail(`Ondo symbol ${ondoSym}`);
      const ondoBsc = seed.ondoBsc ? getAddress(seed.ondoBsc) : null;
      let sWad: bigint | null = null;
      let conversionVerified = false;
      let ethCarries = false;
      const spKey = sortKey(rhToken, ondoRhc, V4_DYNAMIC_FEE_FLAG, 1, ADDR.ondoStablePairHook);
      const spId = v4PoolId(spKey);
      const spLiq = await rhc.readContract({ address: ADDR.v4StateView, abi: stateViewAbi, functionName: 'getLiquidity', args: [spId] });
      if (ondoBsc && ui !== null && spLiq > 0n) {
        try {
          const result = await verifyOndoConversion(
            async () => primary(ondoBsc),
            async () => (await rhc.simulateContract({ address: ADDR.v4Quoter, abi: v4QuoterAbi, functionName: 'quoteExactInputSingle', args: [{ poolKey: spKey, zeroForOne: spKey.currency0 === rhToken, exactAmount: 10n ** 17n, hookData: '0x' }] })).result[0],
            ui, ondoDec,
          );
          sWad = result.s;
          conversionVerified = true;
          ok(`Ondo BNB sValue ${formatUnits(result.s, 18)}; StablePair ratio deviation ${result.dev} bps`);
        } catch { fail('Ondo primary conversion or StablePair ratio could not be verified'); }
      } else {
        fail('Ondo primary conversion or StablePair prerequisites missing');
      }
      try {
        const [s, paused] = secondary(ondoEth);
        ethCarries = true;
        if (paused) {
          conversionVerified = false;
          fail('Ethereum oracle reports a pause');
        } else if (sWad !== null && s !== sWad) {
          conversionVerified = false;
          fail('Ondo BNB and Ethereum sValues disagree');
        } else if (sWad !== null) ok('Ethereum oracle agrees');
      } catch {
        const previous = committed.tickers.find((t) => t.ticker === ticker)?.listings.find((l) => l.issuer === 'ondo');
        if (previous?.issuer === 'ondo' && previous.ondoOracleAsset) {
          conversionVerified = false;
          fail('Configured Ethereum oracle cross-check unavailable');
        }
      }
      ondoListing = {
        issuer: 'ondo', symbol: ondoSym, address: ondoRhc, decimals: ondoDec,
        conversion: 'ondo_svalue', ondoOracleAssetBsc: ondoBsc ?? ondoEth, ondoOracleAsset: ethCarries ? ondoEth : null,
        compliance: compliance ? getAddress(compliance) : null,
        stablePair: { key: spKey, id: spId }, verified: conversionVerified,
      };
    } else {
      console.log('  - no Ondo counterpart on Robinhood Chain');
    }

    // Reference price for sanity (Robinhood token ask)
    const px = (await (await fetch(`https://api.robinhood.com/rhj/prices/${ticker}`)).json()).quotes[0];
    const tokenAsk = Number(px.tokenAsk);
    if (!Number.isFinite(tokenAsk) || tokenAsk <= 0) { fail(`${ticker} reference price unavailable`); continue; }

    // USDG <-> RH token pools: hookless only
    const pools: PoolRef[] = [];
    for (const fee of V3_FEES) {
      const pool = await rhc.readContract({ address: ADDR.v3Factory, abi: v3FactoryAbi, functionName: 'getPool', args: [ADDR.usdg, rhToken, fee] });
      if (pool === ZERO_ADDRESS) continue;
      try {
        const { result } = await rhc.simulateContract({ address: ADDR.v3QuoterV2, abi: v3QuoterV2Abi, functionName: 'quoteExactInputSingle', args: [{ tokenIn: ADDR.usdg, tokenOut: rhToken, amountIn: parseUnits(PROBE_USD, 6), fee, sqrtPriceLimitX96: 0n }] });
        const execPx = Number(PROBE_USD) / Number(formatUnits(result[0], 18));
        const dev = Math.round((execPx / tokenAsk - 1) * 1e4);
        if (isSanePoolPrice(execPx, tokenAsk)) { pools.push({ venue: 'uniswap-v3', fee, address: getAddress(pool) }); ok(`v3 ${fee} ${pool} probe dev ${dev}bps`); }
        else console.log(`  - v3 ${fee} rejected: ${dev}bps from reference`);
      } catch {
        console.log(`  - v3 ${fee} quote reverted`);
        if (committed.tickers.find((t) => t.ticker === ticker)?.usdgPools.some((p) => p.venue === 'uniswap-v3' && p.fee === fee && p.address === getAddress(pool))) fail(`${ticker} configured v3 ${fee} quote unavailable`);
      }
    }
    for (const [fee, ts] of V4_TIERS) {
      const key = sortKey(ADDR.usdg, rhToken, fee, ts, ZERO_ADDRESS);
      const id = v4PoolId(key);
      const liq = await rhc.readContract({ address: ADDR.v4StateView, abi: stateViewAbi, functionName: 'getLiquidity', args: [id] });
      if (liq === 0n) continue;
      try {
        const { result } = await rhc.simulateContract({ address: ADDR.v4Quoter, abi: v4QuoterAbi, functionName: 'quoteExactInputSingle', args: [{ poolKey: key, zeroForOne: key.currency0 === ADDR.usdg, exactAmount: parseUnits(PROBE_USD, 6), hookData: '0x' }] });
        const execPx = Number(PROBE_USD) / Number(formatUnits(result[0], 18));
        const dev = Math.round((execPx / tokenAsk - 1) * 1e4);
        if (isSanePoolPrice(execPx, tokenAsk)) { pools.push({ venue: 'uniswap-v4', key, id }); ok(`v4 ${fee}/${ts} ${id.slice(0, 10)}… probe dev ${dev}bps`); }
        else console.log(`  - v4 ${fee}/${ts} rejected: ${dev}bps from reference`);
      } catch {
        console.log(`  - v4 ${fee}/${ts} quote reverted`);
        if (committed.tickers.find((t) => t.ticker === ticker)?.usdgPools.some((p) => p.venue === 'uniswap-v4' && p.id === id)) fail(`${ticker} configured v4 ${fee}/${ts} quote unavailable`);
      }
    }
    if (!pools.length) fail(`${ticker}: no sane USDG pool`);

    tickers.push({
      ticker,
      name: asset.tokenName.replace(/ • Robinhood Token$/, ''),
      isin: asset.isin,
      listings: [
        { issuer: 'robinhood', symbol: ticker, address: rhToken, decimals: 18, conversion: 'erc8056_ui_multiplier', chainlinkFeed: getAddress(seed.chainlink), verified: true },
        ...(ondoListing ? [ondoListing] : []),
      ],
      usdgPools: pools,
    });
  }

  const registry: Registry = {
    chainId: RHC_CHAIN_ID,
    generatedAt: new Date().toISOString(),
    block: (await rhc.getBlockNumber()).toString(),
    tickers,
  };

  if (CHECK_ONLY) {
    for (const difference of registryDifferences(committed, registry)) fail(difference);
  }
  if (!CHECK_ONLY) {
    for (const previous of committed.tickers) {
      const current = registry.tickers.find((t) => t.ticker === previous.ticker);
      for (const pool of previous.usdgPools) {
        if (!current?.usdgPools.some((p) => isDeepStrictEqual(p, pool))) {
          console.log(`  - removed ${previous.ticker} ${pool.venue} ${pool.venue === 'uniswap-v3' ? `${pool.fee} ${pool.address}` : `${pool.key.fee} ${pool.id}`}`);
        }
      }
    }
  }
  if (!await finalizeRegistry(registry, fails, CHECK_ONLY, OUT)) {
    console.error(`\n${fails.length} check(s) failed`);
    process.exitCode = 1;
    return;
  }
  if (!CHECK_ONLY) console.log(`\nWrote ${OUT}`);
  console.log('\nAll checks passed');
}

if (import.meta.main) {
  try { await main(); }
  catch {
    console.error('Chain verification could not complete; check RPC and source availability.');
    process.exitCode = 1;
  }
}
