import { randomUUID } from 'node:crypto';
import { db } from './db';
import type { Quote } from '../quote/engine';
import type { BuildRecord } from '../build/builder';

const big = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
const j = (v: unknown) => JSON.stringify(v, big);

// ---- quotes
export async function saveQuote(q: Quote, geoCountry: string | null) {
  await (await db()).query(
    'INSERT INTO quotes (id, ticker, side, body, geo_country, expires_at) VALUES ($1,$2,$3,$4::jsonb,$5,$6)',
    [q.quoteId, q.ticker, q.side, j(q), geoCountry, q.expiresAt],
  );
}
export async function getQuoteById(id: string): Promise<Quote | null> {
  const r = await (await db()).query<{ body: Quote }>('SELECT body FROM quotes WHERE id = $1', [id]);
  return r[0]?.body ?? null;
}

// ---- builds
export async function saveBuild(b: BuildRecord) {
  await (await db()).query(
    `INSERT INTO builds (id, quote_id, wallet, status, payload_hash, body, expires_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
     ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, payload_hash = EXCLUDED.payload_hash, body = EXCLUDED.body, expires_at = EXCLUDED.expires_at`,
    [b.buildId, b.quoteId, b.user.toLowerCase(), b.status, b.payloadHash, j(b), b.expiresAt],
  );
}
export async function getBuild(id: string): Promise<BuildRecord | null> {
  const r = await (await db()).query<{ body: any }>('SELECT body FROM builds WHERE id = $1', [id]);
  if (!r[0]) return null;
  const b = r[0].body;
  if (b.permit) b.permit = { ...b.permit, details: { ...b.permit.details, amount: BigInt(b.permit.details.amount) }, sigDeadline: BigInt(b.permit.sigDeadline) };
  return b as BuildRecord;
}

// ---- attestations
export async function recordAttestation(a: { hash: string; wallet: string; country: string; nonce: string; expiresAt: string }) {
  await (await db()).query(
    'INSERT INTO attestations (hash, wallet, country, nonce, expires_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (hash) DO NOTHING',
    [a.hash, a.wallet.toLowerCase(), a.country, a.nonce, a.expiresAt],
  );
}

// ---- submissions
export interface SubmissionRow {
  id: string; build_id: string; tx_hash: string; status: string; detail: string | null; block_number: string | null;
  reconciliation: any; attempts: number; created_at: string; updated_at: string; tx_nonce: string | null; wallet: string | null;
}
export async function createSubmission(buildId: string, txHash: string): Promise<SubmissionRow> {
  const id = `s_${randomUUID()}`;
  const rows = await (await db()).query<SubmissionRow>(
    `INSERT INTO submissions (id, build_id, tx_hash, status) VALUES ($1,$2,$3,'pending')
     ON CONFLICT (tx_hash) DO UPDATE SET updated_at = now() RETURNING *`,
    [id, buildId, txHash.toLowerCase()],
  );
  return rows[0];
}
export async function submissionsForBuild(buildId: string): Promise<SubmissionRow[]> {
  return (await db()).query<SubmissionRow>('SELECT * FROM submissions WHERE build_id = $1 ORDER BY created_at', [buildId]);
}
export async function getSubmission(id: string): Promise<SubmissionRow | null> {
  return (await (await db()).query<SubmissionRow>('SELECT * FROM submissions WHERE id = $1', [id]))[0] ?? null;
}
export async function duePendingSubmissions(limit = 25): Promise<SubmissionRow[]> {
  return (await db()).query<SubmissionRow>(
    `SELECT * FROM submissions WHERE status = 'pending' AND next_check_at <= now() ORDER BY next_check_at LIMIT $1`, [limit]);
}
export async function updateSubmission(id: string, patch: { status?: string; detail?: string | null; block_number?: bigint | null; reconciliation?: unknown; delayMs?: number; txNonce?: number; wallet?: string }) {
  await (await db()).query(
    `UPDATE submissions SET
       status = COALESCE($2, status), detail = COALESCE($3, detail), block_number = COALESCE($4, block_number),
       reconciliation = COALESCE($5::jsonb, reconciliation), attempts = attempts + 1,
       next_check_at = now() + ($6 || ' milliseconds')::interval, updated_at = now(),
       tx_nonce = COALESCE($7, tx_nonce), wallet = COALESCE($8, wallet)
     WHERE id = $1`,
    [id, patch.status ?? null, patch.detail ?? null, patch.block_number?.toString() ?? null,
      patch.reconciliation === undefined ? null : j(patch.reconciliation), String(patch.delayMs ?? 4000),
      patch.txNonce ?? null, patch.wallet ?? null],
  );
}

// ---- receipts
export async function saveReceipt(r: { id: string; buildId: string; txHash: string; body: unknown; bodyHash: string; signer: string; signature: string }) {
  await (await db()).query(
    `INSERT INTO receipts (id, build_id, tx_hash, body, body_hash, signer, signature) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)
     ON CONFLICT (build_id) DO NOTHING`,
    [r.id, r.buildId, r.txHash, j(r.body), r.bodyHash, r.signer, r.signature],
  );
}
export async function getReceipt(id: string) {
  return (await (await db()).query('SELECT * FROM receipts WHERE id = $1 OR build_id = $1', [id]))[0] ?? null;
}

// ---- settings / legal gate / audit
export async function getSetting<T>(key: string): Promise<T | null> {
  return ((await (await db()).query<{ value: T }>('SELECT value FROM settings WHERE key = $1', [key]))[0]?.value) ?? null;
}
export async function setSetting(key: string, value: unknown) {
  await (await db()).query(
    `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, j(value)],
  );
}
export interface LegalGateRow { id: string; scope: string; allowed_regions: string[]; opinion_hash: string; signed_by: string; created_at: string; revoked_at: string | null }
export async function activeLegalGates(): Promise<LegalGateRow[]> {
  return (await db()).query<LegalGateRow>(`SELECT * FROM legal_gate WHERE revoked_at IS NULL AND scope = 'routing:global'`);
}
export async function addLegalGate(g: { allowedRegions: string[]; opinionHash: string; signedBy: string }) {
  const id = `lg_${randomUUID()}`;
  await (await db()).query(
    `INSERT INTO legal_gate (id, scope, allowed_regions, opinion_hash, signed_by) VALUES ($1,'routing:global',$2,$3,$4)`,
    [id, g.allowedRegions, g.opinionHash, g.signedBy],
  );
  return id;
}
export async function revokeLegalGate(id: string) {
  await (await db()).query('UPDATE legal_gate SET revoked_at = now() WHERE id = $1', [id]);
}
export async function audit(actor: string, action: string, detail?: unknown) {
  await (await db()).query('INSERT INTO audit_log (actor, action, detail) VALUES ($1,$2,$3::jsonb)', [actor, action, j(detail ?? null)]);
}
