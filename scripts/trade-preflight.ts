// Offline by default. Report setting names only, never values or provider error bodies.
import { loadEnv } from '../src/config/env';
import { RHC_CHAIN_ID } from '../src/config/constants';
import { getRegistry } from '../src/config/registry';
import type { Eligibility } from '../src/client';
import { RULES_VERSION, excludedForBuild, knownRegion } from '../src/eligibility/rules';

type Settings = Record<string, string | undefined>;
const chains = { RHC_RPC_URL: RHC_CHAIN_ID, BSC_RPC_URL: 56, ETH_RPC_URL: 1 };

const networks: Record<string,string> = { RHC_RPC_URL: 'robinhood', BSC_RPC_URL: 'bsc', ETH_RPC_URL: 'ethereum' };

export function endpoint(value: string | undefined, key: string) {
  if (!value) return false;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash || u.port || !networks[key]) return false;
    if (u.hostname === 'lb.drpc.live') {
      const [, network, credential, ...extra] = u.pathname.split('/');
      return network === networks[key] && !extra.length && !u.search && /^[a-zA-Z0-9_.-]{16,200}$/.test(credential ?? '');
    }
    return u.hostname === 'lb.drpc.org' && u.pathname === '/ogrpc' &&
      u.searchParams.getAll('network').length === 1 && u.searchParams.get('network') === networks[key] &&
      u.searchParams.getAll('dkey').length === 1 && !!u.searchParams.get('dkey');
  } catch { return false; }
}

export function tradeSettings(s: Settings): string[] {
  const issues: string[] = [];
  for (const [key, value] of Object.entries({
    NODE_ENV: 'production', DATA_ONLY: 'false', TESTER_MODE: 'false',
    ROUTING_ENABLED: 'false', TRUST_GEO_HEADER: 'true',
  })) if (s[key] !== value) issues.push(key + ' must be ' + value);
  const signerKeys = s.RECEIPT_SIGNER === 'circle'
    ? ['CIRCLE_RECEIPT_ADDRESS', 'CIRCLE_RECEIPT_WALLET_ID', 'CIRCLE_RECEIPT_API_KEY', 'CIRCLE_RECEIPT_ENTITY_SECRET']
    : s.RECEIPT_SIGNER === 'worker'
      ? ['WORKER_RECEIPT_AUTH', 'WORKER_RECEIPT_ORIGIN', 'WORKER_RECEIPT_ADDRESS']
      : ['RECEIPT_KMS_KEY_ID', 'AWS_REGION'];
  if (!['kms', 'circle', 'worker'].includes(s.RECEIPT_SIGNER ?? '')) issues.push('Choose a remote RECEIPT_SIGNER');
  for (const key of ['DATABASE_URL', 'ADMIN_TOKEN', 'EDGE_ORIGIN_TOKEN', 'KERB_FEE_BPS', ...signerKeys]) {
    if (!s[key]?.trim()) issues.push('Missing ' + key);
  }
  if (s.TESTER_WALLETS || s.RECEIPT_SIGNER_PRIVATE_KEY) issues.push('Remove tester wallets and local signing keys');
  if (s.ADMIN_TOKEN && s.ADMIN_TOKEN === s.EDGE_ORIGIN_TOKEN) issues.push('Separate edge and admin tokens');
  if (s.SINGLE_PROCESS_TRACKING === 'true' && s.RUN_WORKER === 'false') issues.push('Single-process tracking needs the API worker');
  if (!Number(s.KERB_FEE_BPS) && s.KERB_FEE_RECIPIENT) issues.push('Remove KERB_FEE_RECIPIENT for zero fees');
  for (const key of Object.keys(chains)) if (!endpoint(s[key], key)) issues.push('Set a dedicated dRPC endpoint for ' + key);
  if (s.DATABASE_URL) {
    try {
      const u = new URL(s.DATABASE_URL);
      if (u.hostname.endsWith('.neon.tech') && (u.searchParams.getAll('sslmode').length !== 1 ||
          u.searchParams.get('sslmode') !== 'verify-full' || u.searchParams.has('ssl'))) {
        issues.push('Use sslmode=verify-full with Neon');
      }
    } catch { issues.push('Invalid DATABASE_URL'); }
  }
  try {
    const parsed = loadEnv(s);
    const tickers = parsed.ENABLED_TICKERS.split(',').map(t => t.trim().toUpperCase());
    const registry = getRegistry();
    if (registry.chainId !== RHC_CHAIN_ID || tickers.some(t => !registry.tickers.some(row => row.ticker === t))) {
      issues.push('Check chain and ENABLED_TICKERS against the registry');
    }
  } catch { issues.push('Production settings do not pass startup validation'); }
  return issues;
}

export function matchesTradeState(locked: boolean, enabled: boolean, e: Eligibility) {
  if (e.testerMode || e.rulesVersion !== RULES_VERSION || !e.regionKnown || !knownRegion(e.country)) return false;
  if (locked) return !enabled && !e.routingEnabled && !e.canTrade;
  return enabled && e.routingEnabled && !e.paused && !e.regionExcluded && !excludedForBuild().has(e.country) &&
    e.legalSignOffCoversRegion && e.canTrade;
}

// One public chain ID per provider. No credentials in the output, retries, wallet or transaction methods.
export async function checkNetworks(s: Settings, request: typeof fetch = fetch) {
  const issues: string[] = [];
  for (const [key, id] of Object.entries(chains)) {
    const url = s[key];
    if (!url || !endpoint(url, key)) { issues.push('Invalid ' + key); continue; }
    try {
      const res = await request(url, {
        method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
        signal: AbortSignal.timeout(6_000),
      });
      if (!res.ok) throw new Error();
      const data = await res.json() as { id?: number; result?: string; error?: unknown };
      if (data.id !== 1 || data.error || data.result?.toLowerCase() !== '0x' + id.toString(16)) throw new Error();
    } catch { issues.push('Cannot confirm network for ' + key); }
  }
  return issues;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const problems = tradeSettings(process.env);
  if (args.length === 1 && args[0] === '--rpc') problems.push(...await checkNetworks(process.env));
  else if (args.length) problems.push('Usage: trade-preflight.ts [--rpc]');
  if (problems.length) {
    for (const issue of problems) console.error('BLOCKED ' + issue);
    process.exitCode = 1;
  } else console.log('PASS locked trading settings' + (args.length ? ' and network IDs' : ' (offline)') + '. Signer, database, registry, eligibility and settlement still require separate checks.');
}
