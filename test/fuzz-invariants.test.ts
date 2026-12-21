import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Address, Hash, Hex } from 'viem';
import { RHC_CHAIN_ID } from '../src/config/constants';
import { payloadHash } from '../src/build/encode';
import type { BuildRecord } from '../src/build/builder';
import { connect, db, migrate, setDbForTests, type Db } from '../src/db/db';
import {
  activeLegalGates,
  addLegalGate,
  createSubmission,
  duePendingSubmissions,
  getBuild,
  getReceipt,
  getSetting,
  getSubmission,
  revokeLegalGate,
  saveBuild,
  saveReceipt,
  setSetting,
  submissionsForBuild,
  updateSubmission,
} from '../src/db/repo';
import {
  Decimal,
  NormalizationError,
  applySlippage,
  feeOf,
  fromTokenAmount,
  perShareToPerToken,
  perTokenToPerShare,
  premiumBps,
  pricePerShare,
  raw,
  sharesPerToken,
  sharesPerTokenFromWad,
  sharesToRaw,
  toShares,
  toTokenAmount,
  type Shares,
} from '../src/normalize/units';

/** Fast deterministic PRNG (Mulberry32) with optional FUZZ_SEED override for reproducibility. */
function makeRng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)]!;
  const bigintRange = (maxInclusive: bigint): bigint => {
    if (maxInclusive <= 0n) return 0n;
    const hi = BigInt(Math.floor(next() * 0x1_0000_0000));
    const lo = BigInt(Math.floor(next() * 0x1_0000_0000));
    const extra = BigInt(Math.floor(next() * 0x1_0000_0000));
    const combined = (hi << 64n) | (lo << 32n) | extra;
    return combined % (maxInclusive + 1n);
  };
  return { next, int, pick, bigintRange };
}

const FUZZ_SEED = Number.parseInt(process.env.FUZZ_SEED ?? '20261221', 10) || 20261221;
const FUZZ_SCALE = Math.max(1, Math.min(50, Number.parseInt(process.env.FUZZ_SCALE ?? '1', 10) || 1));
const DECIMALS = [6, 8, 18] as const;

describe('math and accounting fuzz invariants', () => {
  test('5,000+ randomized iterations hold for fees, slippage, share conversion, and premium', () => {
    const rng = makeRng(FUZZ_SEED);
    const iterations = 5_500 * FUZZ_SCALE;
    const wadMin = 200_000_000_000_000_001n;
    const wadSpan = 4_999_999_999_999_999_999n - wadMin;

    for (let i = 0; i < iterations; i++) {
      const decimals = rng.pick(DECIMALS);
      const unitScale = 10n ** BigInt(decimals);
      const maxRaw = 5_000n * unitScale;

      // Bias some draws toward dust/boundary amounts and others across [0, $5,000].
      const amountMode = i % 5;
      let amount1: bigint;
      if (amountMode === 0) {
        amount1 = BigInt(rng.int(0, 25));
      } else if (amountMode === 1) {
        amount1 = BigInt(rng.int(9_990, 10_010));
      } else if (amountMode === 2) {
        amount1 = rng.bigintRange(unitScale);
      } else {
        amount1 = rng.bigintRange(maxRaw);
      }
      const delta = rng.bigintRange(maxRaw - amount1);
      const amount2 = amount1 + delta;

      const feeBps1 = rng.int(0, 100);
      const feeBps2 = rng.int(feeBps1, 100);
      const slippage1 = rng.int(1, 500);
      const slippage2 = rng.int(slippage1, 500);

      // 1. feeOf invariants: zero-bps identity, bounds, exact floor, monotonicity in amount and bps.
      expect(feeOf(amount1, 0)).toBe(0n);
      const f1 = feeOf(amount1, feeBps1);
      const f2 = feeOf(amount2, feeBps1);
      const fHigherBps = feeOf(amount1, feeBps2);

      expect(f1 >= 0n && f1 <= amount1).toBe(true);
      expect(f2 >= f1).toBe(true);
      expect(fHigherBps >= f1).toBe(true);
      expect(f1 * 10_000n <= amount1 * BigInt(feeBps1)).toBe(true);
      expect((f1 + 1n) * 10_000n > amount1 * BigInt(feeBps1)).toBe(true);

      // 2. applySlippage invariants: bounds, exact floor, monotonicity in amount & anti-monotonicity in bps.
      expect(applySlippage(amount1, 0)).toBe(amount1);
      const min1 = applySlippage(amount1, slippage1);
      const min2 = applySlippage(amount2, slippage1);
      const minWider = applySlippage(amount1, slippage2);

      expect(min1 >= 0n && min1 <= amount1).toBe(true);
      expect(min2 >= min1).toBe(true);
      expect(minWider <= min1).toBe(true);
      expect(min1 * 10_000n <= amount1 * BigInt(10_000 - slippage1)).toBe(true);
      expect((min1 + 1n) * 10_000n > amount1 * BigInt(10_000 - slippage1)).toBe(true);

      // Net after fee and slippage stays within [0, net <= amount1].
      const net = amount1 - f1;
      const netMin = applySlippage(net, slippage1);
      expect(netMin >= 0n && netMin <= net && net <= amount1).toBe(true);

      // 3. sharesToRaw / toShares round-trip never over-credits shares.
      const wad = i % 10 === 0
        ? (i % 20 === 0 ? wadMin : wadMin + wadSpan)
        : wadMin + rng.bigintRange(wadSpan);
      const m = sharesPerTokenFromWad(wad);

      // Construct randomized share counts from dust (1e-18) up to 5,000 shares.
      const shareStr = amountMode === 0
        ? `0.${'0'.repeat(rng.int(0, 17))}${rng.int(1, 999)}`
        : `${rng.int(0, 4999)}.${String(rng.int(0, 999_999_999)).padStart(9, '0')}`;
      const shares = new Decimal(shareStr) as Shares;
      const rawUnits = sharesToRaw(shares, decimals, m);
      expect(rawUnits >= 0n).toBe(true);

      const roundTripped = toShares(rawUnits, decimals, m);
      expect(roundTripped.lte(shares)).toBe(true);
      // One extra base unit must strictly exceed requested shares (or equal only if exact division lost <1e-45).
      const nextStepShares = toShares(raw(rawUnits + 1n), decimals, m);
      expect(nextStepShares.plus('1e-40').gt(shares)).toBe(true);

      // Token-amount round-trip preserves exact integer base units.
      expect(fromTokenAmount(toTokenAmount(raw(amount1), decimals), decimals)).toBe(raw(amount1));

      // Per-token <-> per-share price conversions agree without double-applying the multiplier.
      const pShare1 = pricePerShare(`${rng.int(0, 4999)}.${String(rng.int(1, 999_999)).padStart(6, '0')}`);
      const pShare2 = pricePerShare(pShare1.plus(`${rng.int(0, 500)}.${String(rng.int(0, 999_999)).padStart(6, '0')}`));
      const pToken1 = perShareToPerToken(pShare1, m);
      expect(perTokenToPerShare(pToken1, m).minus(pShare1).abs().lte(pShare1.mul('1e-35'))).toBe(true);

      // 4. premiumBps sign, finiteness, and monotonicity invariants.
      const ref = pShare1;
      const execHigher = pShare2;
      const premEq = premiumBps(ref, ref);
      expect(premEq).toBe(0);
      expect(premiumBps(ref, null)).toBeNull();
      expect(premiumBps(ref, pricePerShare(0))).toBeNull();

      const premUp = premiumBps(execHigher, ref);
      const premDown = premiumBps(ref, execHigher);
      expect(premUp !== null && Number.isFinite(premUp)).toBe(true);
      expect(premDown !== null && Number.isFinite(premDown)).toBe(true);
      expect(premUp!).toBeGreaterThanOrEqual(0);
      expect(premDown!).toBeLessThanOrEqual(0);
      if (execHigher.div(ref).minus(1).mul(10_000).gte('0.1')) {
        expect(premUp!).toBeGreaterThan(0);
      }
      if (ref.div(execHigher).minus(1).mul(10_000).lte('-0.1')) {
        expect(premDown!).toBeLessThan(0);
      }
    }
  });

  test('out-of-range multipliers, fee bps, and slippage bps are rejected across randomized invalid inputs', () => {
    const rng = makeRng(FUZZ_SEED ^ 0x9e3779b9);
    for (let i = 0; i < 200; i++) {
      const lowM = (rng.next() * 0.01).toFixed(8);
      const highM = (100 + rng.next() * 200).toFixed(8);
      expect(() => sharesPerToken(lowM)).toThrow(NormalizationError);
      expect(() => sharesPerToken(highM)).toThrow(NormalizationError);

      const negFee = -rng.int(1, 10_000);
      const overFee = rng.int(10_001, 50_000);
      expect(() => feeOf(1_000_000n, negFee)).toThrow(NormalizationError);
      expect(() => feeOf(1_000_000n, overFee)).toThrow(NormalizationError);
      expect(() => feeOf(1_000_000n, rng.int(0, 99) + 0.5)).toThrow(NormalizationError);

      const negSlip = -rng.int(1, 5_000);
      const overSlip = rng.int(10_000, 50_000);
      expect(() => applySlippage(1_000_000n, negSlip)).toThrow(NormalizationError);
      expect(() => applySlippage(1_000_000n, overSlip)).toThrow(NormalizationError);
    }
  });
});

interface SequenceBuild {
  build: BuildRecord;
  submitted: boolean;
  settledSubId: string | null;
  settledTxHash: string | null;
  hasReceipt: boolean;
  submissions: Array<{
    id: string;
    txHash: Hash;
    observed: boolean;
    status: string;
    attempts: number;
  }>;
}

const WALLETS: readonly Address[] = [
  '0x1000000000000000000000000000000000000001',
  '0x1000000000000000000000000000000000000002',
  '0x1000000000000000000000000000000000000003',
];
const ROUTER: Address = '0x2000000000000000000000000000000000000002';
const SIGNER: Address = '0x3000000000000000000000000000000000000003';
const REGIONS = ['DE', 'FR', 'NL', 'IE', 'SG'] as const;

describe('stateful trading DB fuzz invariants (PGlite)', () => {
  let store: Db;
  let previousDb: Db;
  let globalSerial = 0;

  beforeAll(async () => {
    previousDb = await db();
    store = await connect('memory');
    await migrate(store);
    setDbForTests(store);
  });

  afterAll(async () => {
    setDbForTests(previousDb);
    await store.close();
  });

  function nextHex(bytes: number): Hex {
    const id = (++globalSerial).toString(16).padStart(bytes * 2, '0');
    return `0x${id}` as Hex;
  }

  async function createBuildFixture(
    rng: ReturnType<typeof makeRng>,
    overridePayloadHash?: Hex,
  ): Promise<BuildRecord> {
    const id = ++globalSerial;
    const quoteId = `q_fuzz_${id}`;
    const buildId = `b_fuzz_${id}`;
    const wallet = rng.pick(WALLETS);
    const data = nextHex(8);
    const computedHash = overridePayloadHash ?? payloadHash({
      chainId: RHC_CHAIN_ID,
      from: wallet,
      to: ROUTER,
      value: 0n,
      data,
    });

    await store.query(
      `INSERT INTO quotes (id, ticker, side, body, expires_at) VALUES ($1, 'AAPL', 'buy', $2::jsonb, now() + interval '1 hour')`,
      [quoteId, JSON.stringify({ quoteId, routes: [] })],
    );

    return {
      buildId,
      quoteId,
      routeId: `r_${id}`,
      user: wallet,
      side: rng.int(0, 1) === 0 ? 'buy' : 'sell',
      listingId: 'rhc:aapl',
      routeKey: 'buy|v3|aapl',
      tokenIn: wallet,
      tokenOut: ROUTER,
      totalIn: String(rng.int(100, 5_000_000)),
      swapIn: String(rng.int(100, 5_000_000)),
      minOut: String(rng.int(1, 5_000_000)),
      feeBps: rng.int(0, 50),
      feeRaw: String(rng.int(0, 5_000)),
      feeRecipient: null,
      permit: null,
      status: rng.pick(['awaiting_approval', 'awaiting_permit', 'ready'] as const),
      tx: { to: ROUTER, data, value: '0', gas: null },
      payloadHash: computedHash,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      eligibilitySnapshot: `snap_${id}`,
      normalizationVersion: '1',
    };
  }

  async function assertSequenceInvariants(
    seqIndex: number,
    builds: SequenceBuild[],
    expectedActiveGates: Set<string>,
    expectedPaused: boolean | null,
    expectedGateAdds: number,
    expectedGateRevokes: number,
  ) {
    // 1. At most 1 settled (confirmed/reverted) submission per build_id.
    const multiSettled = await store.query<{ build_id: string; c: number }>(
      `SELECT build_id, count(*)::int AS c
       FROM submissions
       WHERE status IN ('confirmed', 'reverted')
       GROUP BY build_id
       HAVING count(*) > 1`,
    );
    expect(multiSettled, `seq ${seqIndex}: multiple settled submissions`).toEqual([]);

    // 2. At most 1 receipt per build_id, and every receipt's tx_hash matches the settled submission.
    const multiReceipts = await store.query<{ build_id: string; c: number }>(
      `SELECT build_id, count(*)::int AS c
       FROM receipts
       GROUP BY build_id
       HAVING count(*) > 1`,
    );
    expect(multiReceipts, `seq ${seqIndex}: multiple receipts`).toEqual([]);

    const allReceipts = await store.query<{ id: string; build_id: string; tx_hash: string }>(
      `SELECT id, build_id, tx_hash FROM receipts`,
    );
    const receiptByBuild = new Map(allReceipts.map((r) => [r.build_id, r]));

    for (const r of allReceipts) {
      const subs = await submissionsForBuild(r.build_id);
      const settled = subs.filter((s) => s.status === 'confirmed' || s.status === 'reverted');
      expect(settled, `seq ${seqIndex}: receipt without single settled submission`).toHaveLength(1);
      expect(r.tx_hash.toLowerCase(), `seq ${seqIndex}: receipt tx_hash mismatch`).toBe(
        settled[0]!.tx_hash.toLowerCase(),
      );
    }

    // 3. Submitted builds remain immutable: saveBuild MUST reject updates and leave stored record untouched.
    for (const entry of builds) {
      const subs = await submissionsForBuild(entry.build.buildId);
      const current = await getBuild(entry.build.buildId);
      expect(current).not.toBeNull();
      if (subs.length > 0) {
        expect(entry.submitted).toBe(true);
        expect(current!.status).toBe('submitted');
        const tampered: BuildRecord = { ...current!, minOut: '999999999999', status: 'ready' };
        await expect(saveBuild(tampered)).rejects.toThrow('submitted build is immutable');
        const afterProbe = await getBuild(entry.build.buildId);
        expect(afterProbe).toEqual(current);
      }
    }

    // 4. duePendingSubmissions() never returns settled submissions for builds that already have a receipt,
    //    and once competing pending submissions are marked replaced, never returns receipted builds at all.
    await store.query(`UPDATE submissions SET next_check_at = now() - interval '1 second'`);
    const dueNow = await duePendingSubmissions(500);
    for (const s of dueNow) {
      if (s.status === 'confirmed' || s.status === 'reverted') {
        expect(
          receiptByBuild.has(s.build_id),
          `seq ${seqIndex}: duePendingSubmissions returned settled build with receipt`,
        ).toBe(false);
      }
    }
    // Reap any competing pending submissions on builds that already have a receipt (mirroring worker recovery),
    // then verify duePendingSubmissions() returns zero rows for any receipted build.
    for (const [buildId] of receiptByBuild) {
      const subs = await submissionsForBuild(buildId);
      for (const s of subs) {
        if (s.status === 'pending') {
          await updateSubmission(s.id, { status: 'replaced', detail: 'replaced by settled tx' });
        }
      }
    }
    await store.query(`UPDATE submissions SET next_check_at = now() - interval '1 second'`);
    const dueAfterReap = await duePendingSubmissions(500);
    for (const s of dueAfterReap) {
      expect(
        receiptByBuild.has(s.build_id),
        `seq ${seqIndex}: duePendingSubmissions returned receipted build ${s.build_id}`,
      ).toBe(false);
    }

    // 5. Execution setting and legal gate invariants.
    if (expectedPaused !== null) {
      const setting = await getSetting<{ paused: boolean }>('execution');
      expect(setting).toEqual({ paused: expectedPaused });
    }
    const gates = await activeLegalGates();
    expect(new Set(gates.map((g) => g.id))).toEqual(expectedActiveGates);

    const [auditCounts] = await store.query<{ adds: number; revokes: number }>(
      `SELECT
         count(*) FILTER (WHERE action = 'legal_gate_add')::int AS adds,
         count(*) FILTER (WHERE action = 'legal_gate_revoke')::int AS revokes
       FROM audit_log`,
    );
    expect(auditCounts!.adds).toBe(expectedGateAdds);
    expect(auditCounts!.revokes).toBe(expectedGateRevokes);
  }

  test('160 randomized multi-step DB sequences uphold build, submission, receipt, and gate invariants', async () => {
    const rng = makeRng(FUZZ_SEED ^ 0x517cc1b7);
    const sequences = 160;

    for (let seq = 0; seq < sequences; seq++) {
      await store.query(
        `TRUNCATE receipts, submissions, builds, quotes, legal_gate, settings, audit_log`,
      );

      const builds: SequenceBuild[] = [];
      const activeGates = new Set<string>();
      const allGateIds: string[] = [];
      let expectedPaused: boolean | null = null;
      let gateAdds = 0;
      let gateRevokes = 0;

      // Always seed at least one build at the start of every sequence.
      const initial = await createBuildFixture(rng);
      await saveBuild(initial);
      builds.push({
        build: initial,
        submitted: false,
        settledSubId: null,
        settledTxHash: null,
        hasReceipt: false,
        submissions: [],
      });

      const steps = rng.int(8, 14);
      for (let step = 0; step < steps; step++) {
        const action = rng.int(0, 7);

        if (action === 0) {
          // Create another build (occasionally reusing an existing payloadHash to test uniqueness rejection).
          if (builds.length < 3) {
            const reusePayload = rng.int(0, 4) === 0 && builds[0]!.build.payloadHash !== null;
            const candidate = await createBuildFixture(
              rng,
              reusePayload ? builds[0]!.build.payloadHash! : undefined,
            );
            if (reusePayload) {
              await expect(saveBuild(candidate)).rejects.toThrow('payload already assigned to another build');
            } else {
              await saveBuild(candidate);
              builds.push({
                build: candidate,
                submitted: false,
                settledSubId: null,
                settledTxHash: null,
                hasReceipt: false,
                submissions: [],
              });
            }
          }
        } else if (action === 1) {
          // Mutate an existing build via saveBuild (must fail once submitted; succeeds with matching expected otherwise).
          const target = rng.pick(builds);
          const updated: BuildRecord = {
            ...target.build,
            minOut: String(Number(target.build.minOut) + rng.int(1, 50)),
            status: 'ready',
          };
          if (target.submitted) {
            await expect(saveBuild(updated)).rejects.toThrow('submitted build is immutable');
          } else {
            const staleExpected = rng.int(0, 3) === 0;
            if (staleExpected) {
              const wrongExpected = { ...target.build, minOut: '0' };
              await expect(saveBuild(updated, wrongExpected)).rejects.toThrow('build changed');
            } else {
              await saveBuild(updated, target.build);
              target.build = updated;
            }
          }
        } else if (action === 2 || action === 3) {
          // Create submission: new hash, duplicate same-build hash, cross-build hash, or wrong payloadHash.
          const target = rng.pick(builds);
          const mode = rng.int(0, 4);

          if (mode === 0 && target.submissions.length > 0) {
            // Duplicate hash on same build (idempotent or upgrades unobserved pending row to observed).
            const existing = rng.pick(target.submissions);
            const observed = rng.int(0, 1) === 0
              ? { nonce: rng.int(0, 50), wallet: target.build.user }
              : undefined;
            const row = await createSubmission(
              target.build.buildId,
              existing.txHash,
              target.build.payloadHash ?? undefined,
              'duplicate report',
              observed,
            );
            expect(row.id).toBe(existing.id);
            existing.attempts = row.attempts;
            if (observed && existing.status === 'pending') existing.observed = true;
          } else if (mode === 1 && builds.length > 1) {
            // Reusing another build's txHash must fail with submission conflict.
            const other = builds.find((b) => b !== target && b.submissions.length > 0);
            if (other) {
              await expect(
                createSubmission(
                  target.build.buildId,
                  other.submissions[0]!.txHash,
                  target.build.payloadHash ?? undefined,
                ),
              ).rejects.toThrow('submission conflict');
            }
          } else if (mode === 2) {
            // Wrong expectedPayloadHash must fail with submission conflict.
            await expect(
              createSubmission(target.build.buildId, nextHex(32), nextHex(32)),
            ).rejects.toThrow('submission conflict');
          } else {
            // Brand new txHash (observed or unobserved).
            const txHash = nextHex(32) as Hash;
            const observed = rng.int(0, 1) === 0
              ? { nonce: rng.int(0, 50), wallet: target.build.user }
              : undefined;
            const unobsPending = target.submissions.filter((s) => s.status === 'pending' && !s.observed).length;

            if (target.settledSubId !== null) {
              await expect(
                createSubmission(
                  target.build.buildId,
                  txHash,
                  target.build.payloadHash ?? undefined,
                  'late competing hash',
                  observed,
                ),
              ).rejects.toThrow('submission conflict');
            } else if (!observed && unobsPending >= 4) {
              await expect(
                createSubmission(
                  target.build.buildId,
                  txHash,
                  target.build.payloadHash ?? undefined,
                  'over capacity',
                ),
              ).rejects.toThrow('submission capacity');
            } else {
              const row = await createSubmission(
                target.build.buildId,
                txHash,
                target.build.payloadHash ?? undefined,
                observed ? 'observed' : 'unobserved',
                observed,
              );
              target.submitted = true;
              target.build = { ...target.build, status: 'submitted' };
              target.submissions.push({
                id: row.id,
                txHash,
                observed: Boolean(observed),
                status: row.status,
                attempts: row.attempts,
              });
            }
          }
        } else if (action === 4) {
          // Update submission: settle (confirmed/reverted), reorg back to pending, or stale expectedAttempts.
          const withSubs = builds.filter((b) => b.submissions.length > 0);
          if (withSubs.length > 0) {
            const target = rng.pick(withSubs);
            const sub = rng.pick(target.submissions);
            const live = await getSubmission(sub.id);
            expect(live).not.toBeNull();
            const nextStatus = rng.pick(['confirmed', 'reverted', 'pending'] as const);
            const useStaleAttempts = rng.int(0, 4) === 0;
            const expectedAttempts = useStaleAttempts ? live!.attempts + 7 : live!.attempts;

            const updated = await updateSubmission(sub.id, {
              status: nextStatus,
              detail: `fuzz:${nextStatus}`,
              block_number: nextStatus === 'pending' ? null : BigInt(1000 + step),
              delayMs: 0,
              expectedAttempts,
              settlementEvidence: nextStatus === 'pending' ? undefined : `ev_${seq}_${step}`,
            });

            if (useStaleAttempts) {
              expect(updated).toBe(false);
            } else if (target.hasReceipt && (live!.status === 'confirmed' || live!.status === 'reverted')) {
              // Settled submission locked once receipt exists.
              expect(updated).toBe(false);
            } else if (
              (nextStatus === 'confirmed' || nextStatus === 'reverted')
              && target.settledSubId !== null
              && target.settledSubId !== sub.id
            ) {
              // Competing submission cannot settle a build that already has a settled submission.
              expect(updated).toBe(false);
            } else {
              expect(updated).toBe(true);
              const after = await getSubmission(sub.id);
              sub.status = after!.status;
              sub.attempts = after!.attempts;
              if (nextStatus === 'confirmed' || nextStatus === 'reverted') {
                target.settledSubId = sub.id;
                target.settledTxHash = sub.txHash;
              } else if (target.settledSubId === sub.id) {
                target.settledSubId = null;
                target.settledTxHash = null;
              }
            }
          }
        } else if (action === 5) {
          // Attempt saveReceipt (for settled or pending submission, matching or stale attempts).
          const withSubs = builds.filter((b) => b.submissions.length > 0);
          if (withSubs.length > 0) {
            const target = rng.pick(withSubs);
            const sub = rng.pick(target.submissions);
            const live = await getSubmission(sub.id);
            expect(live).not.toBeNull();
            const reqStatus = rng.pick(['confirmed', 'reverted'] as const);
            const staleAttempts = rng.int(0, 3) === 0;
            const attempts = staleAttempts ? live!.attempts + 9 : live!.attempts;

            await saveReceipt({
              id: `rc_fuzz_${++globalSerial}`,
              buildId: target.build.buildId,
              txHash: sub.txHash,
              body: { seq, step, status: reqStatus },
              bodyHash: nextHex(32),
              signer: SIGNER,
              signature: nextHex(65),
              submissionId: sub.id,
              attempts,
              status: reqStatus,
            });

            const stored = await getReceipt(target.build.buildId);
            if (!target.hasReceipt && !staleAttempts && live!.status === reqStatus) {
              expect(stored).not.toBeNull();
              expect(stored.tx_hash.toLowerCase()).toBe(sub.txHash.toLowerCase());
              target.hasReceipt = true;
            }
          }
        } else if (action === 6) {
          // Toggle operator execution pause setting.
          expectedPaused = rng.int(0, 1) === 0;
          await setSetting('execution', { paused: expectedPaused });
        } else {
          // Add or revoke a legal gate.
          if (allGateIds.length === 0 || rng.int(0, 1) === 0) {
            const regions = [rng.pick(REGIONS), rng.pick(REGIONS)];
            const id = await addLegalGate({
              allowedRegions: Array.from(new Set(regions)),
              opinionHash: 'a'.repeat(64),
              signedBy: 'counsel-of-record',
            });
            activeGates.add(id);
            allGateIds.push(id);
            gateAdds++;
          } else {
            const id = rng.pick(allGateIds);
            const revoked = await revokeLegalGate(id);
            if (activeGates.has(id)) {
              expect(revoked).toBe(true);
              activeGates.delete(id);
              gateRevokes++;
            } else {
              expect(revoked).toBe(false);
            }
          }
        }
      }

      await assertSequenceInvariants(seq, builds, activeGates, expectedPaused, gateAdds, gateRevokes);
    }
  });
});
