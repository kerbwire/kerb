import { matchesTradeState } from './trade-preflight';
import { AssertionError, ok as check } from 'node:assert/strict';
import { getAddress, isAddress } from 'viem';
import { ApiError, createKerbClient, type AssetListing } from '../src/client';
import { ADDR, RHC_CHAIN_ID, USDG_DECIMALS, ZERO_ADDRESS } from '../src/config/constants';
import { getRegistry, listingId } from '../src/config/registry';

const [url, commit, country, profile = 'data', signer, fee = '0', recipient, extra] = process.argv.slice(2);
const feeBps = Number(fee);
const data = profile === 'data';
const tester = profile === 'closed-test';
const locked = profile === 'trade-locked';
let step = 'Arguments';
try {
  check(url && commit && /^[0-9a-f]{40}$/.test(commit) && country && (tester ? country === '-' : /^[A-Z]{2}$/.test(country)),
    'Usage: verify-release.ts ORIGIN COMMIT COUNTRY [data|closed-test|trade-locked|trade [SIGNER [FEE_BPS [FEE_RECIPIENT]]]] (use - for closed-test country)');
  check(data || tester || locked || profile === 'trade', 'Unknown release profile');
  check(!extra && (data ? !signer : signer && isAddress(signer) && signer.toLowerCase() !== ZERO_ADDRESS),
    'Set the independently known receipt signer for trade profiles only');
  check(/^(?:0|[1-9]\d?|100)$/.test(fee) && (!feeBps || locked || profile === 'trade') &&
    (feeBps === 0 ? !recipient : recipient && isAddress(recipient) && recipient.toLowerCase() !== ZERO_ADDRESS),
    'Fee must match the approved profile: 0 or, for trade, 1–100 bps with a recipient');
  const origin = new URL(url);
  check(!origin.username && !origin.password && origin.pathname === '/' && !origin.search && !origin.hash && (
    origin.protocol === 'https:' || (origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))
  ), 'Use an HTTPS origin, or HTTP only on loopback');
  const boundedFetch = Object.assign((...args: Parameters<typeof fetch>) => fetch(args[0], {
    ...args[1], redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
  }), { preconnect: fetch.preconnect });
  const client = createKerbClient(origin.origin, boundedFetch);
  const registry = getRegistry();
  const mode = data ? 'data' : 'trade';

  step = '/v1/health';
  const health = await client.health();
  check(health.ok && health.chainId === RHC_CHAIN_ID && health.mode === mode, 'Health chain or profile mismatch');
  check(health.commit === commit, 'Image commit is missing or does not match the expected release');
  check(health.registryGeneratedAt === registry.generatedAt, 'Registry snapshot does not match this checkout');

  step = '/v1/config';
  const config = await client.config();
  check(config.chainId === RHC_CHAIN_ID && config.mode === mode && config.testerMode === tester, 'Config chain or profile mismatch');
  check(getAddress(config.router) === ADDR.universalRouter && getAddress(config.permit2) === ADDR.permit2 &&
    getAddress(config.paymentToken.address) === ADDR.usdg && config.paymentToken.symbol === 'USDG' && config.paymentToken.decimals === USDG_DECIMALS,
  'Router, Permit2 or USDG configuration mismatch');
  check(config.receiptSigner?.toLowerCase() === signer?.toLowerCase(), 'Receipt signer mismatch');
  check(config.fee.bps === feeBps && config.fee.token === 'USDG' && config.fee.recipient?.toLowerCase() === recipient?.toLowerCase(), 'Fee configuration mismatch');

  step = '/v1/eligibility';
  const eligibility = await client.eligibility();
  if (locked || profile === 'trade') {
    check(matchesTradeState(locked, config.routingEnabled, eligibility), 'Trading profile, region approval or routing state mismatch');
  } else {
    check(eligibility.routingEnabled === !data && config.routingEnabled === (!data && !eligibility.paused), 'Routing status does not match the profile');
  }
  check(eligibility.testerMode === tester, 'Eligibility tester mode mismatch');
  if (tester) check(!eligibility.canTrade && !eligibility.testerApproved, 'Anonymous requests must not pass the tester gate');
  else check(eligibility.country === country && eligibility.regionKnown, 'Trusted edge country does not match the expected country');
  if (data) check(!eligibility.canTrade, 'Data-only must not allow trading');

  step = '/v1/assets';
  const { tickers } = await client.assets();
  check(tickers.length === registry.tickers.length, 'Ticker coverage mismatch');
  const assets = new Map(tickers.map((asset) => [asset.ticker, asset]));
  for (const expected of registry.tickers) {
    const asset = assets.get(expected.ticker);
    check(asset && asset.isin === expected.isin && asset.listings.length === expected.listings.length, `Catalog mismatch for ${expected.ticker}`);
    for (const listing of expected.listings) {
      const current: AssetListing | undefined = asset.listings.find((item) => item.listingId === listingId(listing));
      check(current && current.issuer === listing.issuer && getAddress(current.address) === getAddress(listing.address) &&
        current.decimals === listing.decimals && current.conversion === listing.conversion && current.verified === listing.verified,
      `Listing mismatch for ${expected.ticker}/${listing.issuer}`);
    }
  }
  step = '/v1/history/TSLA';
  check((await client.history('TSLA')).ticker === 'TSLA', 'Cannot read premium history');
  console.log(`Verified ${commit} · ${profile} · chain ${RHC_CHAIN_ID} · ${tickers.length} tickers, ${tickers.reduce((n, t) => n + t.listings.length, 0)} listings`);
} catch (err) {
  console.error(`${step}: ${err instanceof AssertionError ? err.message : err instanceof ApiError ? `unexpected API response (HTTP ${err.status})` : 'verification failed'}`);
  process.exitCode = 1;
}
