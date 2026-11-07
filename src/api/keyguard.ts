/**
 * Key-material firewall. No Kerb endpoint accepts a private key, seed or mnemonic. Request bodies that contain
 * something shaped like one are refused before any handler or logger sees them.
 *  - 32-byte hex (0x + 64 hex) is how private keys look; it is also how hashes look, so it is only refused in
 *    fields whose name suggests a key, or when it is not an allowed hash field.
 *  - 12/15/18/21/24 lowercase-word strings are refused as possible mnemonics.
 */
import { BuildError } from '../build/builder';

const KEYISH_FIELD = /(priv|secret|seed|mnemonic|phrase|key)/i;
const ALLOWED_HASH_FIELDS = new Set(['txHash', 'bodyHash', 'payloadHash', 'opinionHash', 'hash', 'quoteId', 'routeId', 'buildId']);
const HEX32 = /^(0x)?[0-9a-fA-F]{64}$/;
const MNEMONIC = /^([a-z]{3,8}\s+){11,23}[a-z]{3,8}$/;

export function rejectKeyMaterial(rawBody: string) {
  if (!rawBody) return;
  let parsed: unknown;
  try { parsed = JSON.parse(rawBody); } catch { return; }
  walk(parsed, '');
}

function walk(v: unknown, field: string) {
  if (typeof v === 'string') {
    const s = v.trim();
    if (MNEMONIC.test(s.toLowerCase()) && s.split(/\s+/).length % 3 === 0) refuse();
    if (HEX32.test(s) && (KEYISH_FIELD.test(field) || !ALLOWED_HASH_FIELDS.has(field))) refuse();
    return;
  }
  if (Array.isArray(v)) { v.forEach((x) => walk(x, field)); return; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
    if (KEYISH_FIELD.test(k) && k !== 'opinionHash') refuse();
    walk(x, k);
  }
}

function refuse(): never {
  throw new BuildError('KEY_MATERIAL_REJECTED', 'Kerb never accepts private keys or seed phrases. Nothing was stored.', 400);
}
