/**
 * The execution gate. A build is allowed only when ALL of these hold:
 *   1. ROUTING_ENABLED=true (deploy-time switch)
 *   2. execution is not paused (runtime kill switch, /admin/pause)
 *   3. an unrevoked legal_gate row covers the caller's country (written legal sign-off on file)
 *   4. the edge reports a known country that is not excluded for any issuer the route touches
 *   5. a valid wallet-signed declaration for this wallet, whose country matches the edge country
 * Quotes (read-only comparison) stay available so the product can be evaluated before sign-off; whether quotes
 * must also be geo-gated is a question for counsel (QUOTE_GEO_GATE).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { keccak256, toHex, type Address, type Hex } from 'viem';
import { env } from '../config/env';
import { activeLegalGates, getSetting, recordAttestation } from '../db/repo';
import { excludedForBuild, normalizeCountry, RULES_VERSION, knownRegion } from './rules';
import { verifyAttestation, AttestationError, type AttestationMessage } from './attestation';
import { receiptSigner } from '../receipts/signer';
import { resolveCountry, TesterError } from './testers';

export class GateError extends Error {
  constructor(public code: string, message: string, public status = 403) { super(message); }
}

export interface GateInput {
  country: string | null;
  wallet: Address;
  attestation?: { message: AttestationMessage; signature: Hex } | null;
}

export interface GateResult { allowed: true; snapshot: Hex; country: string; attestationHash: Hex }

export async function isPaused(): Promise<boolean> {
  return (await getSetting<{ paused: boolean }>('execution'))?.paused === true;
}

export async function configuredReceiptSigner(checkAvailability = false): Promise<Address> {
  try {
    const signer = receiptSigner();
    if (checkAvailability) await signer.ensureAvailable?.();
    return await signer.address();
  } catch {
    throw new GateError('RECEIPT_SIGNER_UNAVAILABLE', 'Receipt signing is unavailable; trading cannot proceed.', 503);
  }
}

export function originAuthenticated(h: Headers): boolean {
  const token = env().EDGE_ORIGIN_TOKEN;
  if (!token) return true;
  const got = h.get('x-kerb-origin-token') ?? '';
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(got), digest(token));
}

export function normalizeClientIp(raw: string): string | null {
  const ip = raw.trim();
  const kind = isIP(ip);
  if (kind === 4) return ip;
  if (kind !== 6) return null;
  let addr = ip.toLowerCase();
  if (addr.includes('.')) {
    const lastColon = addr.lastIndexOf(':');
    const v4 = addr.slice(lastColon + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const hextets = [...left, ...Array<string>(missing).fill('0'), ...right].map((h) => parseInt(h, 16));
  if (hextets.length !== 8 || hextets.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  if (hextets[0] === 0 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0xffff) {
    return `${hextets[6] >> 8}.${hextets[6] & 0xff}.${hextets[7] >> 8}.${hextets[7] & 0xff}`;
  }
  return `${hextets.slice(0, 4).map((n) => n.toString(16)).join(':')}::/64`;
}

export function trustedClientIp(h: Headers): string {
  if (!env().EDGE_ORIGIN_TOKEN || !originAuthenticated(h)) return 'local';
  const ip = h.get('cf-connecting-ip') ?? '';
  return normalizeClientIp(ip) ?? 'local';
}

export function countryFromHeaders(h: Headers): string | null {
  const e = env();
  if (!e.TRUST_GEO_HEADER || !originAuthenticated(h)) return null;
  if (e.NODE_ENV !== 'test' && !e.EDGE_ORIGIN_TOKEN) return null;
  const raw = h.get(e.GEO_HEADER);
  if (!raw) return null;
  const code = normalizeCountry(raw);
  return knownRegion(code) ? code : null;
}

export async function checkExecutionGate(input: GateInput): Promise<GateResult> {
  const e = env();
  if (e.DATA_ONLY || !e.ROUTING_ENABLED) throw new GateError('ROUTING_DISABLED', 'Trading is not enabled yet. Comparison is available; execution opens after legal sign-off.');
  if (await isPaused()) throw new GateError('EXECUTION_PAUSED', 'Execution is paused by the operator. Try again later.', 503);

  let resolved: string | null;
  try { resolved = resolveCountry(input.country, input.wallet); }
  catch (err) { if (err instanceof TesterError) throw new GateError(err.code, err.message, err.status); throw err; }
  const country = normalizeCountry(resolved);
  if (!e.TRUST_GEO_HEADER && e.NODE_ENV === 'production') throw new GateError('GEO_UNTRUSTED', 'geo header not trusted');
  if (!country || !knownRegion(country)) throw new GateError('ELIGIBILITY_GEO_UNKNOWN', 'Your region could not be determined, so trading is not available.');
  if (excludedForBuild().has(country)) throw new GateError('ELIGIBILITY_GEO_EXCLUDED', 'This product is not offered in your region.');

  const gates = await activeLegalGates();
  if (!gates.some((g) => g.allowed_regions.map((r) => r.toUpperCase()).includes(country))) {
    throw new GateError('ROUTING_DISABLED', 'Trading is not enabled for your region.');
  }

  if (!input.attestation) throw new GateError('ATTESTATION_REQUIRED', 'Sign the region declaration in your wallet first.', 401);
  const msg = input.attestation.message;
  if (normalizeCountry(msg.country) !== country) throw new GateError('ELIGIBILITY_GEO_EXCLUDED', 'Your declared region does not match your network location.');
  let hash: Hex;
  try {
    ({ hash } = await verifyAttestation(msg, input.attestation.signature, input.wallet));
  } catch (err) {
    if (err instanceof AttestationError) throw new GateError(err.code, err.message, 401);
    throw err;
  }
  await configuredReceiptSigner(true);
  await recordAttestation({ hash, wallet: input.wallet, country, nonce: msg.nonce, expiresAt: new Date(Number(msg.expiresAt) * 1000).toISOString() });

  const snapshot = keccak256(toHex(JSON.stringify({ RULES_VERSION, country, attestation: hash, gates: gates.map((g) => g.id).sort() })));
  return { allowed: true, snapshot, country, attestationHash: hash };
}
