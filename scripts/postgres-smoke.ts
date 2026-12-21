import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { verifyMessage } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bodyHashOf } from '../src/receipts/signer';
import { randomBytes } from 'node:crypto';
import { connect, migrate, setDbForTests } from '../src/db/db';
import type { Db } from '../src/db/db';
import { claimSubmissionLookup, createSubmission, duePendingSubmissions, getBuild, getReceipt, getSubmission, recheckSubmission, saveBuild, saveQuote, saveReceipt, submissionsForBuild, updateSubmission } from '../src/db/repo';

const address = process.argv[2];
if (!address) throw new Error('Pass an explicit local PostgreSQL maintenance database URL');
const url = new URL(address);
if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.search || url.hash) {
  throw new Error('PostgreSQL URL must use a local TCP host and contain no query or fragment');
}
const name = `kerb_smoke_${randomBytes(16).toString('hex')}`;
const admin = await connect(address);
let created = false;
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function rejects(fn: () => Promise<unknown>, message: string) { await assert.rejects(fn, new RegExp(message)); checks++; }
try {
  await admin.query(`CREATE DATABASE "${name}"`);
  created = true;
  url.pathname = `/${name}`;
  const d = await connect(url.toString());
  let peer: Db | undefined;
  try {
    peer = await connect(url.toString());
    await Promise.all([migrate(d), migrate(peer)]);
    const names = (await d.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name')).map(r => r.name);
    check(names.includes('004_submission_evidence.sql') && names.includes('005_repair_double_encoded_json.sql'), 'evidence and repair migrations applied concurrently on a fresh database');
    await d.query(`DELETE FROM schema_migrations WHERE name = '004_submission_evidence.sql'`);
    await Promise.all([migrate(d), migrate(peer)]);
    assert.deepEqual((await d.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name')).map(r => r.name), names); checks++;
    check((await d.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'submissions' AND column_name = 'settlement_evidence'`)).length === 1, 'interrupted evidence migration repaired concurrently');
    await d.query(`ALTER TABLE submissions DROP COLUMN settlement_evidence`);
    await d.query(`DELETE FROM schema_migrations WHERE name = '004_submission_evidence.sql'`);
    await d.query(`ALTER TABLE schema_migrations ADD CONSTRAINT reject_evidence_marker CHECK (name <> '004_submission_evidence.sql')`);
    await rejects(() => migrate(d), 'reject_evidence_marker');
    check((await d.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'submissions' AND column_name = 'settlement_evidence'`)).length === 0, 'failed marker insert rolls back evidence column');
    check((await d.query(`SELECT 1 FROM schema_migrations WHERE name = '004_submission_evidence.sql'`)).length === 0, 'failed migration has no marker');
    await d.query(`ALTER TABLE schema_migrations DROP CONSTRAINT reject_evidence_marker`);
    await migrate(d);
    assert.deepEqual((await d.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name')).map(r => r.name), names); checks++;
    setDbForTests(d);
    await d.query(`INSERT INTO quotes (id,ticker,side,body,expires_at) VALUES ('old','TEST','buy',to_jsonb('{"quoteId":"old","routes":[1,2]}'::text),now()), ('bad','TEST','buy',to_jsonb('{broken'::text),now())`);
    await d.query(`DELETE FROM schema_migrations WHERE name = '005_repair_double_encoded_json.sql'`);
    await migrate(d);
    const repaired = await d.query<{ id: string; body: unknown }>(`SELECT id, body FROM quotes WHERE id IN ('old','bad') ORDER BY id`);
    assert.deepEqual(repaired[1].body, { quoteId: 'old', routes: [1, 2] }); checks++;
    check(repaired[0].body === '{broken', 'invalid JSON string preserved');
    const expiresAt = '2099-01-01T00:00:00.000Z';
    await saveQuote({ quoteId: 'q1', ticker: 'TEST', name: 'Test', side: 'buy', amount: '1', slippageBps: 50, createdAt: expiresAt, expiresAt, routes: [], refusals: [], reference: null, chainlink: [], disclosures: [] }, null);
    const initial: Parameters<typeof saveBuild>[0] = {
      buildId: 'b1', quoteId: 'q1', routeId: 'route', user: '0x1000000000000000000000000000000000000001',
      side: 'buy', listingId: 'listing', routeKey: 'route', tokenIn: '0x1000000000000000000000000000000000000001',
      tokenOut: '0x2000000000000000000000000000000000000002', totalIn: '100', swapIn: '100', minOut: '0',
      feeBps: 0, feeRaw: '0', feeRecipient: null, permit: null, status: 'ready', tx: null, payloadHash: '0x01',
      createdAt: expiresAt, expiresAt, eligibilitySnapshot: 'snapshot', normalizationVersion: '1',
    };
    await saveBuild(initial);
    const revision: Parameters<typeof saveBuild>[0] = { ...initial, payloadHash: '0x02' };
    await saveBuild(revision, initial);
    await rejects(() => saveBuild({ ...initial, payloadHash: '0x03' }, initial), 'build changed');
    check((await getBuild('b1'))?.payloadHash === '0x02', 'CAS winner and JSON round-trip');
    await rejects(() => createSubmission('b1', '0xwrong', '0x01'), 'submission conflict');
    check((await submissionsForBuild('b1')).length === 0 && (await getBuild('b1'))?.status === 'ready', 'failed submission has no side effects');
    const a = await createSubmission('b1', '0xAA', '0x02');
    const again = await createSubmission('b1', '0xAA', '0x02');
    check(a.id === again.id && again.tx_hash === '0xaa', 'idempotent normalized submission');
    await rejects(() => saveBuild(revision), 'submitted build is immutable');
    const b = await createSubmission('b1', '0xBB', '0x02');
    const block = 9007199254740993n;
    const results = await Promise.all([
      updateSubmission(a.id, { status: 'confirmed', expectedAttempts: 0, settlementEvidence: 'a', block_number: block, delayMs: 0 }),
      updateSubmission(b.id, { status: 'confirmed', expectedAttempts: 0, settlementEvidence: 'b', block_number: block, delayMs: 0 }),
    ]);
    check(results.filter(Boolean).length === 1, 'concurrent terminal update selects one winner');
    const rows = await submissionsForBuild('b1');
    check(rows.filter(r => r.status === 'confirmed').length === 1, 'only one terminal row');
    const winner = rows.find(r => r.status === 'confirmed')!;
    const loser = rows.find(r => r.id !== winner.id)!;
    check(winner.block_number === block.toString(), 'list block precision');
    check((await getSubmission(winner.id))?.block_number === block.toString(), 'lookup block precision');
    check((await duePendingSubmissions()).some(r => r.id === winner.id && r.block_number === block.toString()), 'terminal without receipt remains due');
    check(winner.settlement_evidence === (winner.id === a.id ? 'a' : 'b'), 'evidence persisted');
    check(await updateSubmission(winner.id, { status: 'confirmed', expectedAttempts: winner.attempts, settlementEvidence: winner.settlement_evidence! }), 'same evidence retry');
    check((await getSubmission(winner.id))?.attempts === winner.attempts, 'same evidence retry does not increase attempts');
    check(!(await updateSubmission(winner.id, { status: 'pending', expectedAttempts: 0 })), 'stale update rejected');
    const signer = privateKeyToAccount(generatePrivateKey());
    const body = { kind: 'kerb-local-restore-test', block, txHash: winner.tx_hash };
    const bodyHash = bodyHashOf(body);
    const signature = await signer.signMessage({ message: { raw: bodyHash } });
    const receipt = { id: 'r1', buildId: 'b1', txHash: winner.tx_hash, body, bodyHash, signer: signer.address, signature, submissionId: winner.id, attempts: winner.attempts, status: 'confirmed' };
    await saveReceipt({ ...receipt, attempts: 0 });
    check(await getReceipt('b1') === null, 'stale receipt rejected');
    await saveReceipt({ ...receipt, submissionId: loser.id });
    check(await getReceipt('b1') === null, 'wrong submission receipt rejected');
    await saveReceipt(receipt);
    const saved = await getReceipt('r1');
    check(saved?.tx_hash === winner.tx_hash && saved.body.block === block.toString(), 'receipt persisted with JSON bigint');
    await saveReceipt({ ...receipt, id: 'r2', bodyHash: 'other' });
    check((await getReceipt('b1'))?.id === 'r1', 'receipt duplicate immutable');
    check(!(await updateSubmission(winner.id, { status: 'pending', expectedAttempts: winner.attempts })), 'receipt locks terminal outcome');
    await rejects(() => createSubmission('b1', '0xCC', '0x02'), 'submission conflict');
    check(!(await duePendingSubmissions()).some(r => r.id === winner.id), 'receipted terminal not due');
    await d.query(`UPDATE submissions SET created_at = now() - interval '2 days' WHERE status = 'pending'`);
    await d.query(`INSERT INTO builds (id, quote_id, wallet, status, body, expires_at)
      SELECT 'quota_' || n, 'q1', 'wallet_' || n, 'submitted', '{}'::jsonb, now() + interval '1 hour'
      FROM generate_series(1, 255) n`);
    await d.query(`INSERT INTO submissions (id, build_id, tx_hash, status)
      SELECT 'quota_' || n, 'quota_' || n, 'hash_' || n, 'pending' FROM generate_series(1, 255) n`);
    const quotaPayloadA = '0x0a';
    const quotaPayloadB = '0x0b';
    await saveBuild({ ...initial, buildId: 'quota_a', payloadHash: quotaPayloadA });
    await saveBuild({ ...initial, buildId: 'quota_b', payloadHash: quotaPayloadB });
    let turn = 0;
    let queryTurn = 0;
    const alternating: Db = {
      query: <T = any>(text: string, params?: unknown[]) => (queryTurn++ % 2 ? peer! : d).query<T>(text, params),
      transaction: async (fn) => (turn++ % 2 ? peer! : d).transaction(fn),
      close: async () => { },
    };
    setDbForTests(alternating);
    try {
      const admission = await Promise.allSettled([
        createSubmission('quota_a', 'quota_hash_a', quotaPayloadA),
        createSubmission('quota_b', 'quota_hash_b', quotaPayloadB),
      ]);
      const admissionSummary = admission.map(r => r.status === 'fulfilled' ? `admitted ${r.value.build_id}` : `rejected ${String(r.reason)}`).join(', ');
      check(admission.filter(r => r.status === 'fulfilled').length === 1, `cross-connection global quota admits only one: ${admissionSummary}`);
      check(admission.filter(r => r.status === 'rejected' && r.reason.message === 'submission capacity').length === 1, `cross-connection global quota rejects overflow: ${admissionSummary}`);
      const winner = admission.find(r => r.status === 'fulfilled');
      assert.ok(winner?.status === 'fulfilled');
      const duplicates = await Promise.all([
        createSubmission(winner.value.build_id, winner.value.tx_hash),
        createSubmission(winner.value.build_id, winner.value.tx_hash),
      ]);
      check(duplicates.every(r => r.id === winner.value.id), 'same hash remains idempotent at global capacity');
      const verified = await createSubmission('quota_a', 'quota_verified', quotaPayloadA, 'verified', { nonce: 1, wallet: initial.user });
      check(verified.tx_nonce !== null, 'verified transaction bypasses global unknown quota');
      await d.query(`DELETE FROM submissions WHERE id = $1`, [winner.value.id]);
      const old = await createSubmission('quota_a', 'quota_old', quotaPayloadA);
      await d.query(`UPDATE submissions SET created_at = now() - interval '25 hours', updated_at = now() - interval '2 minutes',
        detail = 'automatic tracking paused; report the original hash for a recheck; settlement unknown' WHERE id = $1`, [old.id]);
      const recheckRace = await Promise.allSettled([
        recheckSubmission(old.id),
        createSubmission('quota_b', 'quota_fresh', quotaPayloadB),
      ]);
      const recheckSummary = recheckRace.map(r => r.status === 'fulfilled' ? `admitted ${r.value?.id}` : `rejected ${String(r.reason)}`).join(', ');
      check(recheckRace.filter(r => r.status === 'fulfilled' && r.value !== null).length === 1, `recheck and fresh report share the final slot: ${recheckSummary}`);
      check(recheckRace.filter(r => r.status === 'rejected' && r.reason.message === 'submission capacity').length === 1, `recheck race rejects overflow: ${recheckSummary}`);
      await d.query(`DELETE FROM submissions WHERE tx_hash = 'quota_fresh'`);
      const queued = await recheckSubmission(old.id) ?? await getSubmission(old.id);
      check(queued?.detail?.includes('recheck requested'), 'expired original is queued after a slot opens');
      check(await recheckSubmission(old.id) === null, 'duplicate queued recheck is idempotent');
      await rejects(() => createSubmission('quota_b', 'quota_fresh', quotaPayloadB), 'submission capacity');
      await d.query(`UPDATE submissions SET detail = 'automatic tracking paused; report the original hash for a recheck; settlement unknown',
        updated_at = now() - interval '2 minutes' WHERE id = $1`, [old.id]);
      await createSubmission('quota_b', 'quota_fresh', quotaPayloadB);
      await rejects(() => createSubmission('quota_a', 'quota_overflow', quotaPayloadA), 'submission capacity');
      const beforeClaim = await getSubmission(old.id);
      const claims = await Promise.all([claimSubmissionLookup(old.id), claimSubmissionLookup(old.id)]);
      check(claims.filter(Boolean).length === 1, 'cross-connection lookup cooldown admits one claim');
      check(!(await claimSubmissionLookup(old.id)), 'lookup claim cannot repeat within the cooldown');
      const afterClaim = await getSubmission(old.id);
      check(afterClaim?.status === 'pending' && afterClaim.tx_nonce === null && afterClaim.detail?.includes('automatic tracking paused'), 'lookup claim retains pending unknown without queueing');
      check(afterClaim?.attempts === beforeClaim!.attempts + 1, 'lookup claim increments revision once');
      check(!(await duePendingSubmissions(1000)).some(r => r.id === old.id), 'lookup claim leaves automatic polling paused');
      await rejects(() => createSubmission('quota_a', 'quota_overflow', quotaPayloadA), 'submission capacity');
    } finally {
      setDbForTests(d);
    }
    if (process.argv[3] === '--restore') {
      // Only the disposable fixture DB above is dumped. Keep the archive in memory.
      const target = name + '_restore';
      const local = {
        PATH: process.env.PATH,
        PGHOST: url.hostname.replace(/^\[|\]$/g, ''), PGPORT: url.port || '5432',
        PGUSER: decodeURIComponent(url.username) || process.env.PGUSER || process.env.USER,
        PGPASSWORD: decodeURIComponent(url.password) || process.env.PGPASSWORD,
      };
      const archive = execFileSync('pg_dump', ['-w', '-Fc', '-d', name], { env: local, maxBuffer: 16 * 1024 * 1024 });
      await admin.query(`CREATE DATABASE "${target}"`);
      try {
        execFileSync('pg_restore', ['-w', '--exit-on-error', '--no-owner', '--no-privileges', '-d', target], { env: local, input: archive });
        const restoredUrl = new URL(url);
        restoredUrl.pathname = '/' + target;
        const restored = await connect(restoredUrl.toString());
        try {
          const version = await restored.query('SELECT name FROM schema_migrations ORDER BY name');
          assert.deepEqual(version.map(row => row.name), names); checks++;
          const [copy] = await restored.query('SELECT * FROM receipts WHERE id = $1', [receipt.id]);
          check(copy?.signer === signer.address && copy.tx_hash === winner.tx_hash, 'restored receipt identity');
          check(bodyHashOf(copy.body) === bodyHash && copy.body_hash === bodyHash, 'restored receipt body');
          check(await verifyMessage({ address: signer.address, message: { raw: bodyHash }, signature: copy.signature }), 'restored receipt signature');
          const [settled] = await restored.query('SELECT status, settlement_evidence FROM submissions WHERE id = $1', [winner.id]);
          check(settled?.status === 'confirmed' && settled.settlement_evidence === winner.settlement_evidence, 'restored settlement');
          console.log('PASS local dump, restore and signed receipt verification');
        } finally { await restored.close(); }
      } finally { await admin.query(`DROP DATABASE "${target}"`); }
    }
    console.log(`PASS ${checks} assertions; migrations: ${names.join(', ')}`);
  } finally {
    await peer?.close();
    await d.close();
  }
} finally {
  try {
    if (created) await admin.query(`DROP DATABASE "${name}"`);
  } finally {
    await admin.close();
  }
}
