/**
 * Tester mode: a closed trading test on a separate, unadvertised deployment.
 *
 * Only wallets the operator lists in TESTER_WALLETS ("0xaddr:CC,0xaddr:CC") can build trades. Each wallet's
 * region is registered by the operator, who knows the tester. That registered region is the one the gate uses.
 * The edge header can't bypass it: if a header is present and names a different region, the request is refused.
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
    if (!a || !isAddress(a)) throw new Error(`TESTER_WALLETS: "${part}" is not address:COUNTRY`);
    const cc = normalizeCountry(c);
    if (!/^[A-Z]{2}$/.test(cc) || UNKNOWN_COUNTRIES.has(cc)) throw new Error(`TESTER_WALLETS: "${part}" needs a 2-letter country code`);
    if (excludedForBuild().has(cc)) throw new Error(`TESTER_WALLETS: ${cc} is an excluded region`);
    out.set(getAddress(a), cc);
  }
  return out;
}

export const testerMode = () => env().TESTER_MODE;
export const testerWallets = () => parseTesterWallets(env().TESTER_WALLETS);

/**
 * The region to use for eligibility. Outside tester mode this is the edge header. In tester mode it is the
 * operator-registered region of an approved wallet (and null with no wallet, so nothing is tradeable).
 */
export function resolveCountry(headerCountry: string | null, wallet: Address | null): string | null {
  if (!testerMode()) return headerCountry;
  if (!wallet) return null;
  const registered = testerWallets().get(getAddress(wallet));
  if (!registered) throw new TesterError('TESTER_ONLY', 'This is a closed test. Trading is open only to approved test wallets.');
  const edge = normalizeCountry(headerCountry);
  if (edge && !UNKNOWN_COUNTRIES.has(edge) && edge !== registered) {
    throw new TesterError('ELIGIBILITY_GEO_EXCLUDED', 'Your network location does not match the region registered for this test wallet.');
  }
  return registered;
}
