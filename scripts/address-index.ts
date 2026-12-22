// Offline inventory. Use source literals for non-exported constants rather than maintaining duplicate address lists.
import { readFileSync, writeFileSync } from 'node:fs';
import { getAddress } from 'viem';
import pkg from '../package.json';
import ts from '../tsconfig.json';
import { ADDR, RHC_CHAIN_ID, ZERO_ADDRESS } from '../src/config/constants';
import { getRegistry } from '../src/config/registry';
import { ETH_USD_FEED } from '../src/marks/chainlink';
import { listings } from '../src/markets/compare';
import { extraAssets } from '../src/markets/model';
import pins from '../src/markets/pins.json';

const local = (file: string) => new URL('../' + file, import.meta.url);
const registry = getRegistry();
if (registry.chainId !== RHC_CHAIN_ID) throw Error('Unexpected registry chain');
const release = 'v' + pkg.version;
const docker = readFileSync(local('Dockerfile'), 'utf8');
const compare = readFileSync(local('src/markets/compare.ts'), 'utf8');
const canonical = readFileSync(local('src/chain/canonical.ts'), 'utf8');
function capture(source: string, pattern: RegExp) {
  const value = pattern.exec(source)?.[1];
  if (!value) throw Error('Missing source entry for ' + pattern);
  return value;
}
const networks = {
  rhc: ['Robinhood Chain ' + RHC_CHAIN_ID, 'https://robin.etherscan.io/address/'],
  eth: ['Ethereum 1', 'https://etherscan.io/address/'],
  base: ['Base 8453', 'https://basescan.org/address/'],
  bnb: ['BNB Smart Chain 56', 'https://bscscan.com/address/'],
  sol: ['Solana mainnet', 'https://explorer.solana.com/address/'],
} as const;
type Network = keyof typeof networks;
const link = (network: Network, value: string) => {
  const address = network === 'sol' ? value : getAddress(value);
  if (network === 'sol' && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) throw Error('Invalid Solana address');
  return '[`' + address + '`](' + networks[network][1] + address + ')';
};
const rhc = (address: string) => link('rhc', address);
const lines: string[] = [];
function table(title: string, columns: string[]) {
  lines.push('', '## ' + title, '', '| ' + columns.join(' | ') + ' |', '|' + ' --- |'.repeat(columns.length));
}
function row(...fields: (string | number)[]) {
  lines.push('| ' + fields.join(' | ') + ' |');
}
const roles: Record<keyof typeof ADDR, [Network, string]> = {
  universalRouter: ['rhc', 'Uniswap Universal Router 2.1.2 · swap execution'],
  permit2: ['rhc', 'Uniswap Permit2 · token permissions'],
  v4PoolManager: ['rhc', 'Uniswap v4 PoolManager · shared pools'],
  v4Quoter: ['rhc', 'Uniswap v4 Quoter · swap estimates'],
  v4StateView: ['rhc', 'Uniswap v4 StateView · pool state'],
  v3Factory: ['rhc', 'Uniswap v3 Factory · pool lookup'],
  v3QuoterV2: ['rhc', 'Uniswap v3 QuoterV2 · swap estimates'],
  usdg: ['rhc', 'USDG · payment token'],
  ondoStablePairHook: ['rhc', 'Ondo StablePair hook · issuer conversion'],
  ondoSharesOracleEth: ['eth', 'Ondo share oracle · cross-check'],
  ondoSharesOracleBsc: ['bnb', 'Ondo share oracle · primary'],
};
lines.push('# Integration addresses', '',
  '[Comparison release ' + release + '](https://github.com/kerbwire/kerb/releases/tag/' + release + ') · [Access and control](CONTROLS.md) · [Source verification results](evidence/README.md). Listing an address here does not verify its code or current administrator.',
  '', 'Every on-chain entry below belongs to an external integration. This source declares no Kerb-owned smart contracts. Kerb operates off-chain software. Only Robinhood Chain has a wallet execution path. KyberSwap comparisons use Ethereum, BNB Smart Chain and Base. Jupiter comparisons use Solana. BNB also supplies oracle data.',
  '', 'The user signs wallet actions. Operators control routing and pauses. Fee recipients collect fees and receipt signers attest to records. Their deployment-specific public addresses are reported by `GET /v1/config` when configured. Check them independently. See [authorities](../SECURITY.md#kerb-authorities).',
  '', '## Build and scope', '',
  '- [Image](../Dockerfile) uses Bun ' + capture(docker, /oven\/bun:([\d.]+)/) + ', Node ' + capture(docker, /node:([\d.]+)/) + ' and pnpm ' + capture(docker, /pnpm@([\d.]+)/) + '. Use frozen lockfiles and set `KERB_COMMIT` to the full source revision.',
  '- [TypeScript](../tsconfig.json) ' + pkg.devDependencies.typescript + ' · ' + ts.compilerOptions.target + ' · ' + ts.compilerOptions.module + ' · strict · no emit. No Kerb Solidity compiler or optimizer settings apply.',
  '- Comparison profile uses `DATA_ONLY=true` and `ROUTING_ENABLED=false`. [Registry](../src/config/registry.rhc.json) block ' + registry.block + ' · ' + registry.generatedAt + '. Runtime coverage can be narrower.',
  '- Regenerate with `bun --no-env-file scripts/address-index.ts`. Append `--check` for an offline comparison. Live chain checks are separate. See [audit guide](AUDIT.md).');
table('Live deployments', ['Service', 'Host / Role', 'Mode & Verification']);
row('Comparison & console', '[`https://kerbfi.com`](https://kerbfi.com) · [`https://www.kerbfi.com`](https://www.kerbfi.com)', '`mode=data`, `routingEnabled=false`, optional customer trading UI bridge (`CUSTOMER_ORIGIN_ENABLED`)');
row('Trading API & worker', '[`https://trade.kerbfi.com`](https://trade.kerbfi.com)', '`mode=trade`, `routingEnabled=true`, `fee.bps=0`, `rulesVersion=kerb-geo-2026-12-21`, Cloudflare WAF & edge origin auth');
row('Live receipt signer (unfunded EOA)', 'Cloudflare Worker (`RECEIPT_SIGNER=worker`)', rhc('0x037595694273771780a245b85E746738109735c2') + ' · verify independently against `GET https://trade.kerbfi.com/v1/config`');
table('External infrastructure', ['Network', 'Role', 'Explorer']);
function integration(network: Network, role: string, value: string) {
  row(networks[network][0], role, link(network, value));
}
for (const key of Object.keys(ADDR) as (keyof typeof ADDR)[]) {
  const [network, role] = roles[key];
  integration(network, role, ADDR[key]);
}
integration('rhc', 'Chainlink ETH/USD · gas pricing', ETH_USD_FEED);
integration('rhc', 'Robinhood token beacon pin', capture(canonical, /ROBINHOOD_BEACON\s*=\s*getAddress\(['"](0x\w+)/));
integration('rhc', 'Robinhood implementation pin', capture(canonical, /ROBINHOOD_IMPLEMENTATION\s*=\s*getAddress\(['"](0x\w+)/));
integration('eth', 'USDC · comparison currency', capture(compare, /Ethereum:\s*['"](0x\w+)/));
integration('bnb', 'Binance-Peg USDC · comparison currency', capture(compare, /'BNB Chain':\s*['"](0x\w+)/));
integration('base', 'USDC · comparison currency', capture(compare, /Base:\s*['"](0x\w+)/));
integration('sol', 'USDC · comparison currency', capture(compare, /Solana:\s*['"](\w+)/));
integration('sol', 'Token-2022 · mint program', capture(compare, /owner:\s*z\.literal\(['"](\w+)/));
for (const asset of extraAssets) {
  for (const listing of listings(asset.ticker)) integration(listing.network === 'Base' ? 'base' : 'eth', listing.symbol + ' · ' + listing.issuer, listing.address);
}

table('Robinhood Chain tokens', ['Issuer', 'Token', 'Address', 'Chainlink feed or Ondo compliance']);
for (const t of registry.tickers) {
  for (const l of t.listings) {
    const target = l.issuer === 'robinhood' ? l.chainlinkFeed : l.compliance;
    row(l.issuer === 'robinhood' ? 'Robinhood' : 'Ondo', l.symbol, rhc(l.address), target ? rhc(target) : '—');
  }
}

table('Robinhood Chain pools', ['Pair', 'Venue', 'Fee field', 'Tick spacing', 'Address or pool ID']);
for (const ticker of registry.tickers) {
  const pair = 'USDG / ' + ticker.ticker;
  for (const pool of ticker.usdgPools) {
    if (pool.venue === 'uniswap-v3') row(pair, 'v3', pool.fee, '—', rhc(pool.address));
    else row(pair, 'v4', pool.key.fee, pool.key.tickSpacing, '`' + pool.id + '`');
  }
  for (const listing of ticker.listings) {
    if (listing.issuer !== 'ondo') continue;
    const { id, key } = listing.stablePair;
    row(ticker.ticker + ' / ' + listing.symbol, 'v4 StablePair', key.fee, key.tickSpacing, '`' + id + '`');
  }
}
lines.push('', 'v4 pool IDs identify pools inside the ' + rhc(ADDR.v4PoolManager) + ' PoolManager. The raw fee field 8388608 indicates dynamic fees. The zero address denotes no hook. Router recipient placeholders are omitted.');

table('Ondo oracle inputs for Robinhood Chain listings', ['Token', 'BNB Smart Chain', 'Ethereum cross-check']);
for (const t of registry.tickers) {
  for (const l of t.listings) {
    if (l.issuer === 'ondo') row(l.symbol, link('bnb', l.ondoOracleAssetBsc), l.ondoOracleAsset ? link('eth', l.ondoOracleAsset) : '—');
  }
}
table('Comparison pins', ['Underlying', 'Solana xStocks', 'Ethereum xStocks', 'BNB xStocks', 'Solana Ondo', 'Ethereum Ondo', 'BNB Ondo and oracle input']);
for (const [ticker, pin] of Object.entries(pins)) {
  row(ticker, link('sol', pin.mint), link('eth', pin.xstockEvm), link('bnb', pin.xstockEvm),
    'ondoMint' in pin ? link('sol', pin.ondoMint) : '—', 'ethereum' in pin ? link('eth', pin.ethereum) : '—', 'bsc' in pin ? link('bnb', pin.bsc) : '—');
}
lines.push('', 'Sources include [protocol constants](../src/config/constants.ts), [proxy pins](../src/chain/canonical.ts), [gas feed](../src/marks/chainlink.ts), [market pins](../src/markets/pins.json) and [comparison assets](../src/markets/compare.ts). A dash means no entry is configured.', '');
const doc = lines.join('\n');
for (const source of [JSON.stringify(registry), JSON.stringify(pins), compare, canonical]) {
  for (const [address] of source.matchAll(/0x[\da-f]{40}\b/gi)) {
    if (address !== ZERO_ADDRESS && !doc.includes(getAddress(address))) throw Error('Unindexed address ' + address);
  }
}
const target = local('docs/DEPLOYMENTS.md');
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== doc) throw Error('Address index is stale. Regenerate docs/DEPLOYMENTS.md.');
  console.log('Address index matches the checked-in configuration.');
} else {
  writeFileSync(target, doc);
}
