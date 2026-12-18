/**
 * Tester mode: a closed trading test on a separate, unadvertised deployment.
 *
 * Only wallets the operator lists in TESTER_WALLETS ("0xaddr:CC,0xaddr:CC") can build trades. Each wallet's
 * region is registered by the operator, who knows the tester. In production the edge must also report that region.
 * The registered region still goes through every other check (exclusions, legal gate row, signed declaration).
 */
import { getAddress, isAddress, type Address } from 'viem';
import { env } from '../config/env';
import { excludedForBuild, normalizeCountry, UNKNOWN_COUNTRIES } from './rules';

export class TesterError extends Error {
  constructor(public code: string, message: string, public status = 403) { super(message); }
}

export function parseTesterWallets(raw: string | undefined): Map<Address, string> {
  const out = new Map<Address, string>();
  for (const part of (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [a, c] = part.split(':').map((s) => s.trim());
    if (!a || !isAddress(a)) throw new Error('TESTER_WALLETS: expected address:COUNTRY');
    const cc = normalizeCountry(c);
    if (!/^[A-Z]{2}$/.test(cc) || UNKNOWN_COUNTRIES.has(cc)) throw new Error('TESTER_WALLETS: expected a known 2-letter country code');
    if (excludedForBuild().has(cc)) throw new Error('TESTER_WALLETS: excluded region');
    out.set(getAddress(a), cc);
  }
  return out;
}

export const testerMode = () => env().TESTER_MODE;
export const testerWallets = () => parseTesterWallets(env().TESTER_WALLETS);

/**
 * Edge deployments use the network region. A private operator can register one local region for
 * their wallets instead of maintaining the per-wallet list used in closed deployments.
 */
export function resolveCountry(headerCountry: string | null, wallet: Address | null): string | null {
  const local = env().LOCAL_OPERATOR_COUNTRY;
  if (local) {
    if (!wallet) return null;
    if (headerCountry !== null && normalizeCountry(headerCountry) !== local) {
      throw new TesterError('ELIGIBILITY_GEO_EXCLUDED', 'Your network location does not match the local trading region.');
    }
    return local;
  }
  if (!testerMode()) return headerCountry;
  if (!wallet) return null;
  const registered = testerWallets().get(getAddress(wallet));
  if (!registered) throw new TesterError('TESTER_ONLY', 'Connect an approved wallet to trade.');
  const edge = normalizeCountry(headerCountry);
  if (env().NODE_ENV === 'production' && (!/^[A-Z]{2}$/.test(edge) || UNKNOWN_COUNTRIES.has(edge))) return null;
  if (edge && !UNKNOWN_COUNTRIES.has(edge) && edge !== registered) {
    throw new TesterError('ELIGIBILITY_GEO_EXCLUDED', 'Your network location does not match the region registered for this wallet.');
  }
  return registered;
}
