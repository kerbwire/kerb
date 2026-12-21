import { randomUUID } from 'node:crypto';
import { db, type Queryable } from './db';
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
export async function saveBuild(b: BuildRecord, expected?: BuildRecord) {
  const rows = await (await db()).query(
    `INSERT INTO builds (id, quote_id, wallet, status, payload_hash, body, expires_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
     ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, payload_hash = EXCLUDED.payload_hash, body = EXCLUDED.body, expires_at = EXCLUDED.expires_at
     WHERE builds.status <> 'submitted' AND ($8::jsonb IS NULL OR builds.body = $8::jsonb) RETURNING id`,
    [b.buildId, b.quoteId, b.user.toLowerCase(), b.status, b.payloadHash, j(b), b.expiresAt, expected ? j(expected) : null],
  ).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505'
      && (('constraint' in error && error.constraint === 'builds_payload_hash_key')
        || ('constraint_name' in error && error.constraint_name === 'builds_payload_hash_key'))) {
      throw new Error('payload already assigned to another build', { cause: error });
    }
    throw error;
  });
  if (!rows.length) {
    const current = await getBuild(b.buildId);
    throw new Error(current?.status === 'submitted' ? 'submitted build is immutable' : 'build changed');
  }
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
    'INSERT INTO attestations (hash, wallet, country, nonce, expires_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
    [a.hash, a.wallet.toLowerCase(), a.country, a.nonce, a.expiresAt],
  );
}

// ---- submissions
export interface SubmissionRow {
  id: string; build_id: string; tx_hash: string; status: string; detail: string | null; block_number: string | null;
  reconciliation: any; attempts: number; next_check_at?: string; created_at: string; updated_at: string; tx_nonce: string | null; wallet: string | null; settlement_evidence: string | null;
}
async function checkSubmissionCapacity(tx: Queryable, buildId: string, wallet: string) {
  const [counts] = await tx.query<{ build_count: number; wallet_count: number; global_count: number }>(
    `SELECT count(*) FILTER (WHERE s.build_id = $1)::int AS build_count,
            count(*) FILTER (WHERE lower(b.wallet) = lower($2))::int AS wallet_count,
            count(*)::int AS global_count
     FROM submissions s JOIN builds b ON b.id = s.build_id
     WHERE s.status = 'pending' AND (s.tx_nonce IS NULL OR s.wallet IS NULL)
       AND (s.created_at > now() - interval '24 hours'
         OR s.detail = 'explicit original hash recheck requested; settlement unverified')`,
    [buildId, wallet],
  );
  if (counts.build_count >= 4 || counts.wallet_count >= 16 || counts.global_count >= 256) throw new Error('submission capacity');
}
async function checkObservedSubmissionCapacity(tx: Queryable, buildId: string, wallet: string) {
  const [counts] = await tx.query<{ build_count: number; wallet_count: number; global_count: number }>(
    `SELECT count(*) FILTER (WHERE s.build_id = $1)::int AS build_count,
            count(*) FILTER (WHERE lower(b.wallet) = lower($2))::int AS wallet_count,
            count(*)::int AS global_count
     FROM submissions s JOIN builds b ON b.id = s.build_id
     WHERE s.status = 'pending' AND s.tx_nonce IS NOT NULL AND s.wallet IS NOT NULL
       AND s.next_check_at < '9999-01-01 00:00:00+00'::timestamptz
       AND (s.created_at > now() - interval '24 hours'
         OR s.detail = 'explicit original hash recheck requested; settlement unverified')`,
    [buildId, wallet],
  );
  if (counts.build_count >= 16 || counts.wallet_count >= 64 || counts.global_count >= 512) throw new Error('submission capacity');
}
export async function createSubmission(buildId: string, txHash: string, expectedPayloadHash?: string, detail?: string, observed?: { nonce: number; wallet: string }): Promise<SubmissionRow> {
  const id = `s_${randomUUID()}`;
  return (await db()).transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(1262838338, 1398096450)');
    const builds = await tx.query<{ wallet: string }>(
      `SELECT wallet FROM builds WHERE id = $1 AND ($2::text IS NULL OR payload_hash = $2) FOR UPDATE`,
      [buildId, expectedPayloadHash ?? null],
    );
    if (!builds.length) throw new Error('submission conflict');
    const existing = await tx.query<SubmissionRow>('SELECT * FROM submissions WHERE tx_hash = $1', [txHash.toLowerCase()]);
    if (existing.length) {
      if (existing[0].build_id !== buildId) throw new Error('submission conflict');
      if (observed && existing[0].status === 'pending' && (existing[0].tx_nonce === null || !existing[0].wallet)) {
        await checkObservedSubmissionCapacity(tx, buildId, builds[0].wallet);
        const [verified] = await tx.query<SubmissionRow>(
          `UPDATE submissions SET tx_nonce = $2, wallet = $3, detail = $4, next_check_at = now(),
             updated_at = now(), attempts = attempts + 1 WHERE id = $1 RETURNING *`,
          [existing[0].id, observed.nonce, observed.wallet, detail ?? null],
        );
        return verified;
      }
      return existing[0];
    }
    if ((await tx.query(`SELECT 1 FROM submissions WHERE build_id = $1 AND status IN ('confirmed', 'reverted')`, [buildId])).length) throw new Error('submission conflict');
    if (observed) await checkObservedSubmissionCapacity(tx, buildId, builds[0].wallet);
    else await checkSubmissionCapacity(tx, buildId, builds[0].wallet);
    const rows = await tx.query<SubmissionRow>(
      `INSERT INTO submissions (id, build_id, tx_hash, status, detail, tx_nonce, wallet)
       SELECT $1, $2, $3, 'pending', $4, $5, $6
       WHERE NOT EXISTS (SELECT 1 FROM submissions WHERE build_id = $2 AND status IN ('confirmed', 'reverted'))
       ON CONFLICT (tx_hash) DO NOTHING
       RETURNING *`,
      [id, buildId, txHash.toLowerCase(), detail ?? null, observed?.nonce ?? null, observed?.wallet ?? null],
    );
    if (!rows.length) throw new Error('submission conflict');
    await tx.query(`UPDATE builds SET status = 'submitted', body = jsonb_set(body, '{status}', '"submitted"'::jsonb) WHERE id = $1`, [buildId]);
    return rows[0];
  });
}
export async function submissionsForBuild(buildId: string): Promise<SubmissionRow[]> {
  return (await db()).query<SubmissionRow>('SELECT s.*, s.block_number::text AS block_number FROM submissions s WHERE s.build_id = $1 ORDER BY s.created_at', [buildId]);
}
export async function getSubmission(id: string): Promise<SubmissionRow | null> {
  return (await (await db()).query<SubmissionRow>('SELECT s.*, s.block_number::text AS block_number FROM submissions s WHERE s.id = $1', [id]))[0] ?? null;
}
export async function recheckSubmission(id: string): Promise<SubmissionRow | null> {
  return (await db()).transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(1262838338, 1398096450)');
    const eligible = await tx.query<{ build_id: string; wallet: string; observed: boolean }>(
      `SELECT s.build_id, b.wallet, (s.tx_nonce IS NOT NULL AND s.wallet IS NOT NULL) AS observed
       FROM submissions s JOIN builds b ON b.id = s.build_id
       WHERE s.id = $1 AND s.status = 'pending'
         AND s.created_at <= now() - interval '24 hours'
         AND s.detail IS DISTINCT FROM 'explicit original hash recheck requested; settlement unverified'
         AND s.updated_at <= now() - interval '1 minute'
         AND ((s.tx_nonce IS NULL OR s.wallet IS NULL) OR s.next_check_at >= '9999-01-01 00:00:00+00'::timestamptz)
       FOR UPDATE OF b`, [id]);
    if (!eligible.length) return null;
    if (eligible[0].observed) await checkObservedSubmissionCapacity(tx, eligible[0].build_id, eligible[0].wallet);
    else await checkSubmissionCapacity(tx, eligible[0].build_id, eligible[0].wallet);
    const rows = await tx.query<SubmissionRow>(
      `UPDATE submissions SET detail = 'explicit original hash recheck requested; settlement unverified',
         next_check_at = now(), updated_at = now(), attempts = attempts + 1
       WHERE id = $1 AND status = 'pending'
         AND created_at <= now() - interval '24 hours'
         AND detail IS DISTINCT FROM 'explicit original hash recheck requested; settlement unverified'
         AND updated_at <= now() - interval '1 minute'
         AND ((tx_nonce IS NULL OR wallet IS NULL) OR next_check_at >= '9999-01-01 00:00:00+00'::timestamptz) RETURNING *`, [id]);
    return rows[0] ?? null;
  });
}
export async function claimSubmissionLookup(id: string): Promise<boolean> {
  const rows = await (await db()).query(
    `UPDATE submissions SET detail = 'automatic tracking paused; report the original hash for a recheck; settlement unknown',
       next_check_at = '9999-12-31 00:00:00+00'::timestamptz, updated_at = now(), attempts = attempts + 1
     WHERE id = $1 AND status = 'pending' AND (tx_nonce IS NULL OR wallet IS NULL)
       AND created_at <= now() - interval '24 hours'
       AND detail IS DISTINCT FROM 'explicit original hash recheck requested; settlement unverified'
       AND updated_at <= now() - interval '1 minute' RETURNING id`, [id],
  );
  return rows.length > 0;
}
export async function claimSubmissionRecheck(id: string, attempts: number): Promise<boolean> {
  const rows = await (await db()).query(
    `UPDATE submissions SET detail = 'automatic tracking paused; report the original hash for a recheck; settlement unknown',
       next_check_at = '9999-12-31 00:00:00+00'::timestamptz, updated_at = now(), attempts = attempts + 1
     WHERE id = $1 AND status = 'pending' AND attempts = $2
       AND detail = 'explicit original hash recheck requested; settlement unverified' RETURNING id`,
    [id, attempts],
  );
  return rows.length > 0;
}
const trackable = `(s.status = 'pending' OR (s.status IN ('confirmed', 'reverted') AND NOT EXISTS
  (SELECT 1 FROM receipts r WHERE r.build_id = s.build_id)))`;

export async function duePendingSubmissions(limit = 25): Promise<SubmissionRow[]> {
  return (await db()).query<SubmissionRow>(
    `SELECT s.*, s.block_number::text AS block_number FROM submissions s WHERE s.next_check_at <= now()
     AND ${trackable} ORDER BY s.next_check_at LIMIT $1`, [limit]);
}

// Use the database clock. A future retry, including a missing receipt, must survive restarts.
export async function nextSubmissionDelayMs(): Promise<number> {
  const [row] = await (await db()).query<{ delay: number }>(
    `SELECT greatest(0, least(900000, ceil(extract(epoch FROM (s.next_check_at - now())) * 1000)))::int AS delay
     FROM submissions s WHERE ${trackable} ORDER BY s.next_check_at LIMIT 1`);
  return row?.delay ?? 900_000;
}
export async function updateSubmission(id: string, patch: { status?: string; detail?: string | null; block_number?: bigint | null; reconciliation?: unknown; delayMs?: number; txNonce?: number; wallet?: string; expectedAttempts?: number; settlementEvidence?: string; pause?: boolean }): Promise<boolean> {
  const database = await db();
  const update = async (tx: Queryable) => {
    const rows = await tx.query(
      `UPDATE submissions SET
         status = COALESCE($2, status),
         detail = CASE WHEN COALESCE($2, status) = 'pending' AND ($11::boolean OR ((COALESCE($7, tx_nonce) IS NULL OR COALESCE($8, wallet) IS NULL)
           AND created_at <= now() - interval '24 hours'))
           THEN 'automatic tracking paused; report the original hash for a recheck; settlement unknown'
           ELSE COALESCE($3, detail) END,
         block_number = COALESCE($4, block_number), reconciliation = COALESCE($5::jsonb, reconciliation),
         attempts = CASE WHEN $10::text IS NOT NULL AND status = $2 AND settlement_evidence = $10 THEN attempts ELSE attempts + 1 END,
         next_check_at = CASE WHEN COALESCE($2, status) = 'pending' AND ($11::boolean OR ((COALESCE($7, tx_nonce) IS NULL OR COALESCE($8, wallet) IS NULL)
           AND created_at <= now() - interval '24 hours')) THEN '9999-12-31 00:00:00+00'::timestamptz
           ELSE now() + ($6 || ' milliseconds')::interval END, updated_at = now(),
         tx_nonce = COALESCE($7, tx_nonce), wallet = COALESCE($8, wallet),
         settlement_evidence = CASE WHEN COALESCE($2, status) IN ('confirmed', 'reverted') THEN COALESCE($10, settlement_evidence) ELSE NULL END
       WHERE id = $1 AND ($9::int IS NULL OR attempts = $9)
       AND ($2::text IS NULL OR $2::text NOT IN ('confirmed', 'reverted') OR NOT EXISTS
         (SELECT 1 FROM submissions other WHERE other.build_id = submissions.build_id AND other.id <> submissions.id AND other.status IN ('confirmed', 'reverted')))
       AND NOT (submissions.status IN ('confirmed', 'reverted') AND EXISTS
         (SELECT 1 FROM receipts r WHERE r.build_id = submissions.build_id))
       RETURNING id`,
      [id, patch.status ?? null, patch.detail ?? null, patch.block_number?.toString() ?? null,
        patch.reconciliation === undefined ? null : j(patch.reconciliation), String(patch.delayMs ?? 4000),
        patch.txNonce ?? null, patch.wallet ?? null, patch.expectedAttempts ?? null, patch.settlementEvidence ?? null,
        patch.pause ?? false],
    );
    return rows.length > 0;
  };
  return database.transaction(async (tx) => {
    await tx.query('SELECT b.id FROM builds b JOIN submissions s ON s.build_id = b.id WHERE s.id = $1 FOR UPDATE OF b', [id]);
    return update(tx);
  });
}

// ---- receipts
export async function saveReceipt(r: { id: string; buildId: string; txHash: string; body: unknown; bodyHash: string; signer: string; signature: string; submissionId: string; attempts: number; status: string }) {
  await (await db()).transaction(async (tx) => {
    await tx.query('SELECT id FROM builds WHERE id = $1 FOR UPDATE', [r.buildId]);
    await tx.query(
      `INSERT INTO receipts (id, build_id, tx_hash, body, body_hash, signer, signature)
       SELECT $1,$2,$3,$4::jsonb,$5,$6,$7 FROM submissions
       WHERE id = $8 AND build_id = $2 AND attempts = $9 AND status = $10
       ON CONFLICT (build_id) DO NOTHING`,
      [r.id, r.buildId, r.txHash, j(r.body), r.bodyHash, r.signer, r.signature, r.submissionId, r.attempts, r.status],
    );
  });
}
export async function getReceipt(id: string) {
  return (await (await db()).query('SELECT * FROM receipts WHERE id = $1 OR build_id = $1 OR lower(tx_hash) = lower($1)', [id]))[0] ?? null;
}

export interface TradeStats {
  settledTrades: number;
  distinctWallets: number;
  volumeUsdg: string;
  firstBlock: string | null;
  latestBlock: string | null;
  latestReceiptAt: string | null;
  recentTxHashes: string[];
  recentReceipts: { id: string; txHash: string }[];
}

export async function getTradeStats(): Promise<TradeStats> {
  const database = await db();
  const [summary] = await database.query<{
    settled_trades: string;
    distinct_wallets: string;
    volume_usdg: string;
    first_block: string | null;
    latest_block: string | null;
    latest_receipt_at: string | null;
  }>(`SELECT
        count(*)::text AS settled_trades,
        count(DISTINCT lower(body->>'wallet'))::text AS distinct_wallets,
        COALESCE(sum(CASE WHEN (body->>'usdg') ~ '^[0-9]+(\\.[0-9]+)?$' THEN (body->>'usdg')::numeric ELSE 0 END), 0)::text AS volume_usdg,
        min(CASE WHEN (body->>'blockNumber') ~ '^[0-9]+$' THEN (body->>'blockNumber')::bigint END)::text AS first_block,
        max(CASE WHEN (body->>'blockNumber') ~ '^[0-9]+$' THEN (body->>'blockNumber')::bigint END)::text AS latest_block,
        max(created_at)::text AS latest_receipt_at
      FROM receipts
      WHERE body->>'status' IN ('settled', 'settled_with_discrepancy')`);
  const recent = await database.query<{ id: string; tx_hash: string }>(
    `SELECT id, tx_hash FROM receipts
     WHERE body->>'status' IN ('settled', 'settled_with_discrepancy')
     ORDER BY created_at DESC LIMIT 10`,
  );
  return {
    settledTrades: Number(summary?.settled_trades ?? 0),
    distinctWallets: Number(summary?.distinct_wallets ?? 0),
    volumeUsdg: summary?.volume_usdg ?? '0',
    firstBlock: summary?.first_block ?? null,
    latestBlock: summary?.latest_block ?? null,
    latestReceiptAt: summary?.latest_receipt_at ?? null,
    recentTxHashes: recent.map((r) => r.tx_hash),
    recentReceipts: recent.map((r) => ({ id: r.id, txHash: r.tx_hash })),
  };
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
    `WITH added AS (
       INSERT INTO legal_gate (id, scope, allowed_regions, opinion_hash, signed_by)
       VALUES ($1,'routing:global',$2,$3,$4) RETURNING id
     )
     INSERT INTO audit_log (actor, action, detail) SELECT 'admin', 'legal_gate_add', $5::jsonb FROM added`,
    [id, g.allowedRegions, g.opinionHash, g.signedBy, j({ id, ...g })],
  );
  return id;
}
export async function revokeLegalGate(id: string) {
  const rows = await (await db()).query(
    `WITH revoked AS (
       UPDATE legal_gate SET revoked_at = now()
       WHERE id = $1 AND scope = 'routing:global' AND revoked_at IS NULL RETURNING id
     )
     INSERT INTO audit_log (actor, action, detail) SELECT 'admin', 'legal_gate_revoke', $2::jsonb FROM revoked RETURNING id`,
    [id, j({ id })],
  );
  return rows.length === 1;
}
export async function audit(actor: string, action: string, detail?: unknown) {
  await (await db()).query('INSERT INTO audit_log (actor, action, detail) VALUES ($1,$2,$3::jsonb)', [actor, action, j(detail ?? null)]);
}
