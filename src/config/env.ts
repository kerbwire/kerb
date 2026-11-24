import { z } from 'zod';
import { getAddress, isAddress, type Address, type Hex } from 'viem';
import { parseTesterWallets } from '../eligibility/testers';

const addr = z.string().refine(isAddress, 'must be an EVM address').transform((a) => getAddress(a) as Address);
const bool = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(8787),
  DATABASE_URL: z.string().default('postgres://localhost:5432/kerb'),

  /** Robinhood Chain RPC. The public endpoint is rate-limited and not for production (Robinhood docs). */
  RHC_RPC_URL: z.string().url().default('https://rpc.mainnet.chain.robinhood.com'),
  /** Ethereum RPC, only used to cross-check Ondo's shares-per-token oracle. */
  ETH_RPC_URL: z.string().url().default('https://ethereum-rpc.publicnode.com'),
  /** BNB Chain RPC, used to read Ondo's shares-per-token oracle (the primary source). */
  BSC_RPC_URL: z.string().url().default('https://bsc-rpc.publicnode.com'),

  /** Kerb fee, basis points. Disclosed in every quote. 0 disables fee commands entirely. */
  KERB_FEE_BPS: z.coerce.number().int().min(0).max(100).default(10),
  /** Receive-only fee wallet (brand multisig). Required when KERB_FEE_BPS > 0. */
  KERB_FEE_RECIPIENT: addr.optional(),

  /** Receipt signing key. Dev: a hex private key in env. Prod: set RECEIPT_SIGNER=kms and the AWS KMS key id. */
  RECEIPT_SIGNER: z.enum(['env', 'kms']).default('env'),
  RECEIPT_SIGNER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
  RECEIPT_KMS_KEY_ID: z.string().optional(),
  AWS_REGION: z.string().optional(),

  /**
   * Data-only product: comparison, board and data endpoints only. Every trading endpoint is removed (404) and the
   * UI shows no trade actions. No fee wallet or receipt key is needed. Launch mode until trading is legally cleared.
   */
  DATA_ONLY: bool,
  /** Master routing switch. Builds are refused unless true AND an unrevoked legal_gate row covers the caller's region. */
  ROUTING_ENABLED: bool,
  /** Header carrying the caller's ISO country code, set by the edge (Cloudflare: cf-ipcountry). */
  GEO_HEADER: z.string().default('cf-ipcountry'),
  /** Only trust GEO_HEADER when the request came through the edge. In dev, a missing header is treated as unknown. */
  TRUST_GEO_HEADER: bool,
  /**
   * Closed trading test on a separate deployment. Only wallets listed in TESTER_WALLETS can trade, using the
   * region the operator registered for each. Allows an env receipt key in production (testers only).
   */
  TESTER_MODE: bool,
  /** "0xaddr:CC,0xaddr:CC". Empty means nobody can trade yet. */
  TESTER_WALLETS: z.string().optional(),
  /** Bearer token for /admin endpoints (pause, legal gate). */
  ADMIN_TOKEN: z.string().min(24).optional(),
  /** Shared secret set only by the trusted edge on requests to the origin. */
  EDGE_ORIGIN_TOKEN: z.string().min(32).max(256).regex(/^[A-Za-z0-9_-]+$/).optional(),

  /** Comma-separated ticker allowlist for this deployment. */
  ENABLED_TICKERS: z.string().default('AAPL,NVDA,TSLA,SPY,QQQ,META,GOOGL,MSTR,CRCL,SPCX,GME,AMZN,MSFT,COIN,PLTR'),
  /** Max notional per trade in USD while in the bounded MVP. */
  MAX_TRADE_USD: z.coerce.number().default(5000),
  /** Default slippage tolerance (bps) applied to minimum received. */
  DEFAULT_SLIPPAGE_BPS: z.coerce.number().int().min(1).max(500).default(50),
  /** Refuse routes whose execution price deviates more than this from the reference price. */
  POOL_SANITY_BPS: z.coerce.number().int().default(300),
  /** Refuse routes with more than this simulated price impact. */
  MAX_IMPACT_BPS: z.coerce.number().int().default(100),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;
export function env(): Env {
  if (!cached) cached = loadEnv(process.env);
  return cached;
}

export function loadEnv(source: Record<string, string | undefined>): Env {
  // Treat blank lines in .env (KEY=) as unset.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = schema.parse(cleaned);
  if (parsed.DATA_ONLY && parsed.ROUTING_ENABLED) throw new Error('DATA_ONLY and ROUTING_ENABLED cannot both be true');
  if (!parsed.DATA_ONLY && parsed.KERB_FEE_BPS > 0 && !parsed.KERB_FEE_RECIPIENT) {
    throw new Error('KERB_FEE_RECIPIENT is required when KERB_FEE_BPS > 0');
  }
  if (parsed.TESTER_MODE && parsed.DATA_ONLY) throw new Error('TESTER_MODE needs trading on (DATA_ONLY=false)');
  parseTesterWallets(parsed.TESTER_WALLETS); // throws on a malformed or excluded entry
  if (parsed.NODE_ENV === 'production') {
    let databaseUrl: URL;
    try { databaseUrl = new URL(source.DATABASE_URL ?? ''); } catch { throw new Error('DATABASE_URL must be an explicit PostgreSQL URL in production'); }
    if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol) || !databaseUrl.hostname || databaseUrl.pathname === '' || databaseUrl.pathname === '/') {
      throw new Error('DATABASE_URL must be an explicit PostgreSQL URL in production');
    }
    if (!parsed.DATA_ONLY && !parsed.TESTER_MODE && parsed.RECEIPT_SIGNER === 'env') throw new Error('Use RECEIPT_SIGNER=kms in production');
    if (!parsed.DATA_ONLY && parsed.RECEIPT_SIGNER === 'kms' && (!parsed.RECEIPT_KMS_KEY_ID || !parsed.AWS_REGION)) {
      throw new Error('RECEIPT_KMS_KEY_ID and AWS_REGION are required for KMS receipt signing');
    }
    if (!parsed.DATA_ONLY && parsed.RECEIPT_SIGNER === 'env' && !parsed.RECEIPT_SIGNER_PRIVATE_KEY) {
      throw new Error('RECEIPT_SIGNER_PRIVATE_KEY is required for env receipt signing');
    }
    if (!parsed.EDGE_ORIGIN_TOKEN) throw new Error('EDGE_ORIGIN_TOKEN is required in production');
    if (!parsed.TRUST_GEO_HEADER) throw new Error('TRUST_GEO_HEADER must be true in production (deploy behind the edge)');
    if (!parsed.ADMIN_TOKEN) throw new Error('ADMIN_TOKEN is required in production');
    if (parsed.KERB_FEE_RECIPIENT && /^0x0{40}$/i.test(parsed.KERB_FEE_RECIPIENT)) throw new Error('KERB_FEE_RECIPIENT is the zero address');
    if (parsed.RHC_RPC_URL.includes('rpc.mainnet.chain.robinhood.com')) console.warn('[env] using the public Robinhood Chain RPC in production; Robinhood says it is not for production use');
  }
  return parsed;
}

/** Fee applied to quotes: zero in data-only mode, where nothing is traded through Kerb. */
export function effectiveFeeBps(): number {
  const e = env();
  return e.DATA_ONLY ? 0 : e.KERB_FEE_BPS;
}

/** For tests. The first call sets the base; later calls layer overrides on that base (never on the dev .env). */
let testBase: Record<string, string | undefined> | null = null;
export function setEnvForTests(overrides: Record<string, string | undefined>) {
  if (!testBase) testBase = { NODE_ENV: 'test', ...overrides };
  cached = loadEnv({ ...testBase, ...overrides });
}

export type { Hex };
