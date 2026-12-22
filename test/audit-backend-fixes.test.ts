import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import {
  encodeAbiParameters,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
} from 'viem';
import { connect, db, migrate, setDbForTests, type Db } from '../src/db/db';
import { getSubmission, recordAttestation, saveBuild, updateSubmission } from '../src/db/repo';
import { rhcClient, setRhcClientForTests } from '../src/chain/clients';
import { createApp } from '../src/api/app';
import { informationEdge } from '../src/api/information-edge';
import { createMcpApp, resetMcpRateLimitForTests } from '../src/mcp/server';
import { normalizeClientIp, trustedClientIp } from '../src/eligibility/gate';
import { compareMarkets, resetMarketsCacheForTests } from '../src/markets/compare';
import { processPending, reportSubmission } from '../src/tracker/tracker';
import { payloadHash } from '../src/build/encode';
import { RHC_CHAIN_ID } from '../src/config/constants';
import { setEnvForTests } from '../src/config/env';
import type { BuildRecord } from '../src/build/builder';

const TEST_USER = '0x1000000000000000000000000000000000000099' as Address;
const TEST_ROUTER = '0x2000000000000000000000000000000000000099' as Address;
const ADMIN_TOKEN = 'test-admin-token-0123456789abcdef';
const EDGE_TOKEN = 'f'.repeat(32);

describe('audit backend hardening fixes (F-03, F-04, F-05, F-06, F-09, F-10, I-02)', () => {
  let store: Db;
  let previousDb: Db;
  let previousClient: PublicClient;
  let serial = 0;

  let txMode: 'visible' | 'missing' = 'visible';
  let receiptMissing = true;
  let walletNonce = 5;
  const txInputs = new Map<Hash, Hex>();
  const txNonces = new Map<Hash, number>();

  const fakeClient = {
    async getTransaction({ hash }: { hash: Hash }) {
      if (txMode === 'missing') throw new TransactionNotFoundError({ hash });
      return {
        hash,
        chainId: RHC_CHAIN_ID,
        from: TEST_USER,
        to: TEST_ROUTER,
        value: 0n,
        input: txInputs.get(hash) ?? '0x',
        nonce: txNonces.get(hash) ?? 5,
      };
    },
    async getTransactionReceipt({ hash }: { hash: Hash }) {
      if (receiptMissing) throw new TransactionReceiptNotFoundError({ hash });
      return {
        status: 'success' as const,
        blockNumber: 100n,
        blockHash: `0x${'aa'.repeat(32)}` as Hash,
        gasUsed: 10n,
        effectiveGasPrice: 2n,
        transactionHash: hash,
        logs: [],
      };
    },
    async getBlock() { return { hash: `0x${'aa'.repeat(32)}` as Hash }; },
    async getBlockNumber() { return 105n; },
    async getTransactionCount() { return walletNonce; },
  };

  beforeAll(async () => {
    previousDb = await db();
    previousClient = rhcClient();
    store = await connect('memory');
    await migrate(store);
    setDbForTests(store);
    setRhcClientForTests(fakeClient as unknown as PublicClient);
  });

  beforeEach(() => {
    setEnvForTests({});
    resetMcpRateLimitForTests();
    resetMarketsCacheForTests();
    txMode = 'visible';
    receiptMissing = true;
    walletNonce = 5;
  });

  afterAll(async () => {
    setEnvForTests({});
    resetMcpRateLimitForTests();
    resetMarketsCacheForTests();
    setRhcClientForTests(previousClient);
    setDbForTests(previousDb);
    await store.close();
  });

  async function makeBuild(opts: { expiresAtMs?: number; wallet?: Address } = {}) {
    const id = String(++serial);
    const wallet = opts.wallet ?? TEST_USER;
    const quoteId = `q_audit_${id}`;
    const buildId = `b_audit_${id}`;
    const hash = `0x${(0x900000 + serial).toString(16).padStart(64, '0')}` as Hash;
    const data = `0x${(0xaa0000 + serial).toString(16).padStart(8, '0')}` as Hex;
    txInputs.set(hash, data);
    await store.query(
      `INSERT INTO quotes (id, ticker, side, body, expires_at) VALUES ($1, 'TSLA', 'buy', $2::jsonb, now() + interval '1 hour')`,
      [quoteId, JSON.stringify({ routes: [] })],
    );
    const expiresAt = new Date(opts.expiresAtMs ?? (Date.now() + 3600_000)).toISOString();
    const b: BuildRecord = {
      buildId,
      quoteId,
      routeId: 'r_1',
      user: wallet,
      side: 'buy',
      listingId: 'unknown',
      routeKey: 'route',
      tokenIn: wallet,
      tokenOut: TEST_ROUTER,
      totalIn: '100',
      swapIn: '100',
      minOut: '0',
      feeBps: 0,
      feeRaw: '0',
      feeRecipient: null,
      permit: null,
      status: 'ready',
      tx: { to: TEST_ROUTER, data, value: '0', gas: null },
      payloadHash: payloadHash({ chainId: RHC_CHAIN_ID, from: wallet, to: TEST_ROUTER, value: 0n, data }),
      createdAt: new Date().toISOString(),
      expiresAt,
      eligibilitySnapshot: 'snapshot',
      normalizationVersion: '1',
    };
    await saveBuild(b);
    return { b, hash, data };
  }

  // ---- F-03: zombie polling backoff, >24h pause / dropped, and observed submission caps
  describe('F-03: tracker zombie backoff, drop/pause, and observed pending caps', () => {
    test('missing observed pending tx uses exponential backoff 5s..300s', async () => {
      await store.query(`UPDATE submissions SET next_check_at = now() + interval '1 day'`);
      const { b, hash } = await makeBuild();
      txMode = 'visible';
      txNonces.set(hash, 5);
      walletNonce = 5;
      const sub = await reportSubmission(b.buildId, hash);
      expect(sub.tx_nonce).not.toBeNull();

      txMode = 'missing';
      const expectedDelays = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000];
      for (const expectedMs of expectedDelays) {
        await store.query(`UPDATE submissions SET next_check_at = now() - interval '1 second' WHERE id = $1`, [sub.id]);
        const before = Date.now();
        await processPending();
        const after = Date.now();
        const [row] = await store.query<{ status: string; next_check_at: string; attempts: number }>(
          `SELECT status, next_check_at, attempts FROM submissions WHERE id = $1`,
          [sub.id],
        );
        expect(row.status).toBe('pending');
        const scheduledMs = new Date(row.next_check_at).getTime();
        expect(scheduledMs).toBeGreaterThanOrEqual(before + expectedMs - 1_500);
        expect(scheduledMs).toBeLessThanOrEqual(after + expectedMs + 2_500);
      }
    });

    test('observed pending tx transitions to dropped when nonce advances after build expiry + 15m', async () => {
      await store.query(`UPDATE submissions SET next_check_at = now() + interval '1 day'`);
      const { b, hash } = await makeBuild({ expiresAtMs: Date.now() - 20 * 60_000 });
      txMode = 'visible';
      txNonces.set(hash, 4);
      const sub = await reportSubmission(b.buildId, hash);

      txMode = 'missing';
      walletNonce = 5;
      await store.query(`UPDATE submissions SET next_check_at = now() - interval '1 second' WHERE id = $1`, [sub.id]);
      await processPending();

      const updated = await getSubmission(sub.id);
      expect(updated?.status).toBe('dropped');
      expect(updated?.detail).toContain('dropped');
      expect(await processPending()).toBe(0);
    });

    test('observed pending tx older than 24h pauses automatic tracking instead of zombie polling', async () => {
      await store.query(`UPDATE submissions SET next_check_at = now() + interval '1 day'`);
      const { b, hash } = await makeBuild({ expiresAtMs: Date.now() + 3600_000 });
      txMode = 'visible';
      txNonces.set(hash, 5);
      const sub = await reportSubmission(b.buildId, hash);

      txMode = 'missing';
      walletNonce = 5;
      await store.query(
        `UPDATE submissions SET created_at = now() - interval '25 hours', next_check_at = now() - interval '1 second' WHERE id = $1`,
        [sub.id],
      );
      await processPending();

      const [paused] = await store.query<{ status: string; detail: string; next_check_at: string }>(
        `SELECT status, detail, next_check_at FROM submissions WHERE id = $1`,
        [sub.id],
      );
      expect(paused.status).toBe('pending');
      expect(paused.detail).toContain('automatic tracking paused');
      expect(new Date(paused.next_check_at).getUTCFullYear()).toBe(9999);
      expect(await processPending()).toBe(0);

      // Still recoverable via explicit recheck after cooldown when tx becomes mined.
      await store.query(`UPDATE submissions SET updated_at = now() - interval '2 minutes' WHERE id = $1`, [sub.id]);
      txMode = 'visible';
      receiptMissing = false;
      const rechecked = await reportSubmission(b.buildId, hash);
      expect(rechecked.detail).toContain('recheck requested');
      await processPending();
      expect((await getSubmission(sub.id))?.status).toBe('confirmed');
    });

    test('caps active observed pending submissions per build (16) and per wallet (64)', async () => {
      await store.query(`DELETE FROM submissions`);
      const { b, data } = await makeBuild();
      txMode = 'visible';
      for (let i = 0; i < 16; i++) {
        const h = `0x${(0xaa00000 + serial * 100 + i).toString(16).padStart(64, '0')}` as Hash;
        txInputs.set(h, data);
        txNonces.set(h, i);
        const sub = await reportSubmission(b.buildId, h);
        expect(sub.tx_nonce).not.toBeNull();
      }
      const seventeenth = `0x${(0xaa00000 + serial * 100 + 16).toString(16).padStart(64, '0')}` as Hash;
      txInputs.set(seventeenth, data);
      await expect(reportSubmission(b.buildId, seventeenth)).rejects.toMatchObject({
        code: 'SUBMISSION_CAPACITY',
        status: 429,
      });

      // Fill remaining 48 across 3 more builds for the same wallet (total 64).
      for (let bIdx = 0; bIdx < 3; bIdx++) {
        const next = await makeBuild();
        for (let i = 0; i < 16; i++) {
          const h = `0x${(0xbb00000 + bIdx * 100 + i).toString(16).padStart(64, '0')}` as Hash;
          txInputs.set(h, next.data);
          txNonces.set(h, i);
          await reportSubmission(next.b.buildId, h);
        }
      }
      const fifth = await makeBuild();
      await expect(reportSubmission(fifth.b.buildId, fifth.hash)).rejects.toMatchObject({
        code: 'SUBMISSION_CAPACITY',
        status: 429,
      });

      // Pausing one row frees capacity for a new observed submission.
      const [firstSub] = await store.query<{ id: string }>(`SELECT id FROM submissions LIMIT 1`);
      await updateSubmission(firstSub.id, { pause: true });
      const recovered = await reportSubmission(fifth.b.buildId, fifth.hash);
      expect(recovered.tx_nonce).not.toBeNull();
      await store.query(`DELETE FROM submissions`);
    });
  });

  // ---- F-04: IPv6 /64 normalization, LRU rate-limit eviction, post-body tradingInFlight
  describe('F-04: IPv6 /64 normalization, LRU eviction, and post-body trading concurrency', () => {
    test('normalizes IPv6 addresses to /64 prefix while preserving IPv4 and IPv4-mapped IPv6', () => {
      expect(normalizeClientIp('192.0.2.1')).toBe('192.0.2.1');
      expect(normalizeClientIp('2001:db8::1')).toBe('2001:db8:0:0::/64');
      expect(normalizeClientIp('2001:0DB8:0000:0000:ffff:1234:5678:9abc')).toBe('2001:db8:0:0::/64');
      expect(normalizeClientIp('2001:db8:abcd:0012::1')).toBe('2001:db8:abcd:12::/64');
      expect(normalizeClientIp('2001:db8:abcd:12:9999::2')).toBe('2001:db8:abcd:12::/64');
      expect(normalizeClientIp('::1')).toBe('0:0:0:0::/64');
      expect(normalizeClientIp('::')).toBe('0:0:0:0::/64');
      expect(normalizeClientIp('::ffff:192.0.2.1')).toBe('192.0.2.1');
      expect(normalizeClientIp('::ffff:192.0.2.2')).toBe('192.0.2.2');
      expect(normalizeClientIp('not-an-ip')).toBeNull();

      setEnvForTests({ EDGE_ORIGIN_TOKEN: EDGE_TOKEN });
      try {
        const h1 = new Headers({ 'x-kerb-origin-token': EDGE_TOKEN, 'cf-connecting-ip': '2001:db8:1:2::1' });
        const h2 = new Headers({ 'x-kerb-origin-token': EDGE_TOKEN, 'cf-connecting-ip': '2001:db8:1:2:dead:beef::9' });
        expect(trustedClientIp(h1)).toBe('2001:db8:1:2::/64');
        expect(trustedClientIp(h2)).toBe('2001:db8:1:2::/64');
      } finally {
        setEnvForTests({});
      }
    });

    test('API rate limiter evicts LRU bucket at 4096 capacity instead of blocking honest new IPs', async () => {
      const app = createApp();
      setEnvForTests({ EDGE_ORIGIN_TOKEN: EDGE_TOKEN, ROUTING_ENABLED: 'true' });
      const now = Date.now();
      const clock = spyOn(Date, 'now').mockReturnValue(now);
      const sendSub = (ip: string) =>
        app.request('/v1/build/missing/submission', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-kerb-origin-token': EDGE_TOKEN,
            'cf-connecting-ip': ip,
            'cf-ipcountry': 'DE',
          },
          body: JSON.stringify({ txHash: 'bad' }),
        });
      try {
        // Fill 4096 distinct /64 buckets (each returns 400 BAD_REQUEST, not 429).
        for (let i = 0; i < 4096; i++) {
          const ip = `2001:db8:${(i >> 8).toString(16)}:${(i & 0xff).toString(16)}::1`;
          expect((await sendSub(ip)).status).toBe(400);
        }
        // Exhaust bucket #0 across varying host IDs in the same /64 (already spent 1 -> 29 more -> 30 total).
        for (let k = 0; k < 29; k++) {
          expect((await sendSub(`2001:db8:0:0::${(k + 2).toString(16)}`)).status).toBe(400);
        }
        expect((await sendSub('2001:db8:0:0::999')).status).toBe(429);

        // Fresh honest IP is admitted via LRU eviction (not globally locked out with 429).
        expect((await sendSub('203.0.113.42')).status).toBe(400);
        // Active depleted bucket #0 was refreshed to MRU, so it stays rate-limited.
        expect((await sendSub('2001:db8:0:0::1')).status).toBe(429);
      } finally {
        clock.mockRestore();
        setEnvForTests({});
      }
    });

    test('slow streaming POST bodies do not tie up tradingInFlight concurrency slots', async () => {
      const app = createApp();
      const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
      const started: Promise<void>[] = [];
      const slowRequests = Array.from({ length: 8 }, () => {
        let ready!: () => void;
        started.push(new Promise<void>((resolve) => { ready = resolve; }));
        const body = new ReadableStream<Uint8Array>({
          start(controller) { controllers.push(controller); },
          pull() { ready(); },
        }, { highWaterMark: 0 });
        return app.request('/v1/build', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-ipcountry': 'DE' },
          body,
          duplex: 'half',
        } as RequestInit);
      });
      try {
        await Promise.all(started);
        // A 9th complete request must NOT receive 429; it reaches validation (400).
        const res = await app.request('/v1/build', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-ipcountry': 'DE' },
          body: '{}',
        });
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('BAD_REQUEST');
      } finally {
        const emptyJson = new TextEncoder().encode('{}');
        for (const c of controllers) {
          c.enqueue(emptyJson);
          c.close();
        }
        await Promise.all(slowRequests);
      }
    });
  });

  // ---- F-05: MCP POST rate-limit on all methods, Content-Type 415, batch > 5 -> 400, Origin 403
  describe('F-05: MCP hardening', () => {
    const mcp = createMcpApp();
    const baseHeaders = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'cf-ipcountry': 'DE',
      'mcp-protocol-version': '2025-06-18',
    };

    test('rate-limits initialize, tools/list, and unknown methods on POST /mcp', async () => {
      const now = Date.now();
      const clock = spyOn(Date, 'now').mockReturnValue(now);
      try {
        for (let i = 0; i < 20; i++) {
          const r = await mcp.request('/', {
            method: 'POST',
            headers: baseHeaders,
            body: JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/list', params: {} }),
          });
          expect(r.status).toBe(200);
        }
        for (let i = 0; i < 20; i++) {
          const r = await mcp.request('/', {
            method: 'POST',
            headers: baseHeaders,
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 100 + i,
              method: 'initialize',
              params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
            }),
          });
          expect(r.status).toBe(200);
        }
        for (let i = 0; i < 20; i++) {
          const r = await mcp.request('/', {
            method: 'POST',
            headers: baseHeaders,
            body: JSON.stringify({ jsonrpc: '2.0', id: 200 + i, method: 'nonexistent/method', params: {} }),
          });
          expect(r.status).not.toBe(429);
        }
        const limited = await mcp.request('/', {
          method: 'POST',
          headers: baseHeaders,
          body: JSON.stringify({ jsonrpc: '2.0', id: 999, method: 'tools/list', params: {} }),
        });
        expect(limited.status).toBe(429);
      } finally {
        clock.mockRestore();
      }
    });

    test('requires application/json Content-Type (415) before reading body and caps batch size at 5 (400)', async () => {
      let bodyRead = false;
      const unreadStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            bodyRead = true;
            controller.enqueue(new TextEncoder().encode('{invalid'));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const wrongType = await mcp.request('/', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', accept: 'application/json', 'cf-ipcountry': 'DE' },
        body: unreadStream,
        duplex: 'half',
      } as RequestInit);
      expect(wrongType.status).toBe(415);
      expect(bodyRead).toBe(false);

      const oversizedWrongType = await mcp.request('/', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', accept: 'application/json', 'cf-ipcountry': 'DE' },
        body: 'x'.repeat(70 * 1024),
      });
      expect(oversizedWrongType.status).toBe(415);

      const missingType = await mcp.request('/', {
        method: 'POST',
        headers: { accept: 'application/json', 'cf-ipcountry': 'DE' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(missingType.status).toBe(415);

      const charsetOk = await mcp.request('/', {
        method: 'POST',
        headers: { ...baseHeaders, 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
      expect(charsetOk.status).toBe(200);

      const batch6 = Array.from({ length: 6 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'tools/list', params: {} }));
      const rejectedBatch = await mcp.request('/', {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify(batch6),
      });
      expect(rejectedBatch.status).toBe(400);

      const batch5 = Array.from({ length: 5 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'tools/list', params: {} }));
      const acceptedBatch = await mcp.request('/', {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify(batch5),
      });
      expect(acceptedBatch.status).toBe(200);
    });

    test('validates Origin header to block cross-origin browser / DNS-rebinding requests (403)', async () => {
      const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

      const crossOrigin = await mcp.request('https://api.example.org/', {
        method: 'POST',
        headers: { ...baseHeaders, host: 'api.example.org', origin: 'https://evil.example' },
        body: payload,
      });
      expect(crossOrigin.status).toBe(403);

      const nullOrigin = await mcp.request('https://api.example.org/', {
        method: 'POST',
        headers: { ...baseHeaders, host: 'api.example.org', origin: 'null' },
        body: payload,
      });
      expect(nullOrigin.status).toBe(403);

      const badScheme = await mcp.request('https://api.example.org/', {
        method: 'POST',
        headers: { ...baseHeaders, host: 'api.example.org', origin: 'file://api.example.org' },
        body: payload,
      });
      expect(badScheme.status).toBe(403);

      const sameOrigin = await mcp.request('https://api.example.org/', {
        method: 'POST',
        headers: { ...baseHeaders, host: 'api.example.org', origin: 'https://API.EXAMPLE.ORG' },
        body: payload,
      });
      expect(sameOrigin.status).toBe(200);

      const noOrigin = await mcp.request('https://api.example.org/', {
        method: 'POST',
        headers: { ...baseHeaders, host: 'api.example.org' },
        body: payload,
      });
      expect(noOrigin.status).toBe(200);
    });
  });

  // ---- F-06: compareMarkets canonical amount coalescing + 5s LRU cache
  describe('F-06: compareMarkets canonical amount coalescing and 5s TTL cache', () => {
    test('coalesces equivalent dust-formatted amounts in-flight and serves 5s TTL cache', async () => {
      const originalFetch = globalThis.fetch;
      const kyberCalls: string[] = [];
      const oncePerNetwork = ['/base/api/v1/routes', '/ethereum/api/v1/routes'];
      const gate = Promise.withResolvers<void>();
      let firstKyberSeen!: () => void;
      const kyberEntered = new Promise<void>((resolve) => { firstKyberSeen = resolve; });

      const encodedSymbol = encodeAbiParameters([{ type: 'string' }], ['syrupUSDC']);
      const encodedDecimals = encodeAbiParameters([{ type: 'uint8' }], [6]);

      globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes('kyberswap.com')) {
            kyberCalls.push(new URL(url).pathname);
            if (kyberCalls.length === 1) {
              firstKyberSeen();
              await gate.promise;
            }
            const parsed = new URL(url);
            return Response.json({
              code: 0,
              data: {
                routeSummary: {
                  tokenIn: parsed.searchParams.get('tokenIn'),
                  tokenOut: parsed.searchParams.get('tokenOut'),
                  amountIn: parsed.searchParams.get('amountIn'),
                  amountOut: '995000',
                  gasUsd: '0.15',
                  route: [[{}]],
                },
              },
            });
          }
          // Ethereum JSON-RPC eth_call mock for symbol() and decimals()
          const rawBody = typeof init?.body === 'string' ? init.body : '';
          const rpcReq = JSON.parse(rawBody);
          const handleOne = (item: { id: number; params?: [{ data?: string }] }) => {
            const data = item.params?.[0]?.data ?? '';
            const result = data.startsWith('0x95d89b41') ? encodedSymbol : encodedDecimals;
            return { jsonrpc: '2.0', id: item.id, result };
          };
          const reply = Array.isArray(rpcReq) ? rpcReq.map(handleOne) : handleOne(rpcReq);
          return Response.json(reply);
        },
        { preconnect: originalFetch.preconnect },
      ) as typeof fetch;

      const baseNow = Date.now();
      const clock = spyOn(Date, 'now').mockReturnValue(baseNow);
      try {
        // 35 concurrent calls (> 32 capacity cap) with equivalent decimal spellings of 1 (all <= 32 chars).
        const variants: string[] = [];
        for (let lead = 0; lead < 5; lead++) {
          for (let trail = 0; trail <= 6; trail++) {
            const prefix = '0'.repeat(lead);
            variants.push(trail === 0 ? `${prefix}1` : `${prefix}1.${'0'.repeat(trail)}`);
          }
        }
        expect(variants).toHaveLength(35);
        const inFlight = variants.map((amount) => compareMarkets({ ticker: 'syrupUSDC', side: 'buy', amount }));
        await kyberEntered;
        gate.resolve();
        const results = await Promise.all(inFlight);
        expect([...kyberCalls].sort()).toEqual(oncePerNetwork);
        expect(results[0]?.offers.map(o => [o.network, o.result?.output])).toEqual([
          ['Ethereum', '0.995'], ['Base', '0.995'],
        ]);
        expect(results[1]?.amount).toBe('1.0');

        // Within 5s TTL, another equivalent variant hits cache with 0 upstream calls.
        clock.mockReturnValue(baseNow + 4_999);
        const cached = await compareMarkets({ ticker: 'syrupUSDC', side: 'buy', amount: '001.0000' });
        expect([...kyberCalls].sort()).toEqual(oncePerNetwork);
        expect(cached?.amount).toBe('001.0000');
        expect(cached?.offers.map(o => o.result?.output)).toEqual(['0.995', '0.995']);

        // After the TTL expires, refresh once on each network.
        clock.mockReturnValue(baseNow + 5_001);
        const refreshed = await compareMarkets({ ticker: 'syrupUSDC', side: 'buy', amount: '1.00' });
        expect([...kyberCalls].sort()).toEqual([...oncePerNetwork, ...oncePerNetwork].sort());
        expect(refreshed?.offers.map(o => o.result?.output)).toEqual(['0.995', '0.995']);
      } finally {
        gate.resolve();
        clock.mockRestore();
        globalThis.fetch = originalFetch;
      }
    });
  });

  // ---- F-09: HTTP security headers + informationEdge IP sanitization
  describe('F-09: HTTP security headers and informationEdge IP extraction', () => {
    test('sets strict security headers on API, error, production HSTS, and CSP on HTML/non-API routes', async () => {
      const app = createApp();
      const health = await app.request('/v1/health');
      expect(health.status).toBe(200);
      expect(health.headers.get('x-content-type-options')).toBe('nosniff');
      expect(health.headers.get('x-frame-options')).toBe('DENY');
      expect(health.headers.get('referrer-policy')).toBe('no-referrer');
      expect(health.headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=()');
      expect(health.headers.get('strict-transport-security')).toBeNull();
      expect(health.headers.get('content-security-policy')).toBeNull();

      // Error responses also include security headers.
      const notFound = await app.request('/v1/no-such-route', { headers: { 'cf-ipcountry': 'DE' } });
      expect(notFound.status).toBe(404);
      expect(notFound.headers.get('x-content-type-options')).toBe('nosniff');
      expect(notFound.headers.get('x-frame-options')).toBe('DENY');

      // Non-API route includes strict CSP.
      const nonApi = await app.request('/docs');
      expect(nonApi.headers.get('x-content-type-options')).toBe('nosniff');
      expect(nonApi.headers.get('x-frame-options')).toBe('DENY');
      const csp = nonApi.headers.get('content-security-policy') ?? '';
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");

      // Production adds HSTS.
      setEnvForTests({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://localhost/kerb_test',
        EDGE_ORIGIN_TOKEN: EDGE_TOKEN,
        DATA_ONLY: 'true',
        ROUTING_ENABLED: 'false',
        TRUST_GEO_HEADER: 'true',
        ADMIN_TOKEN,
        RHC_RPC_URL: 'https://rpc.example.invalid',
      });
      try {
        const prodHealth = await app.request('/v1/health');
        expect(prodHealth.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
        const unauth = await app.request('/v1/assets');
        expect(unauth.status).toBe(401);
        expect(unauth.headers.get('x-content-type-options')).toBe('nosniff');
        expect(unauth.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
      } finally {
        setEnvForTests({});
      }
    });

    test('informationEdge extracts rightmost valid x-forwarded-for IP when behindProxy=false and rejects ambiguous multi-value x-real-ip', async () => {
      const edge = informationEdge(
        (req) =>
          Response.json({
            ip: req.headers.get('cf-connecting-ip'),
            country: req.headers.get('cf-ipcountry'),
            origin: req.headers.get('origin'),
          }),
        'secret',
        false,
      );

      // Prefers last valid IP in x-forwarded-for over spoofed earlier entries and spoofed x-real-ip.
      const xffRes = await edge(
        new Request('https://example.org/v1/assets', {
          headers: {
            'x-forwarded-for': '10.0.0.1, 198.51.100.77, not-an-ip',
            'x-real-ip': '203.0.113.9',
            'cf-ipcountry': 'DE',
          },
        }),
      );
      expect(await xffRes.json()).toEqual({ ip: '198.51.100.77', country: null, origin: null });

      // Multi-value x-real-ip without x-forwarded-for is ignored (not blindly trusted).
      const multiReal = await edge(
        new Request('https://example.org/v1/assets', {
          headers: {
            'x-real-ip': '198.51.100.1, 203.0.113.9',
            'cf-ipcountry': 'DE',
          },
        }),
      );
      expect(await multiReal.json()).toEqual({ ip: null, country: null, origin: null });

      // Single valid x-real-ip fallback still works when x-forwarded-for is absent.
      const singleReal = await edge(
        new Request('https://example.org/v1/assets', {
          headers: { 'x-real-ip': '192.0.2.55', 'cf-ipcountry': 'DE' },
        }),
      );
      expect(await singleReal.json()).toEqual({ ip: '192.0.2.55', country: null, origin: null });

      // Forwards Origin on /mcp so cross-origin checks remain effective behind the edge.
      const mcpOrigin = await edge(
        new Request('https://example.org/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
          body: '{}',
        }),
      );
      expect(await mcpOrigin.json()).toEqual({ ip: null, country: null, origin: 'https://evil.example' });
    });
  });

  // ---- F-10: Admin auth SHA-256 timing-safe, strict Bearer prefix, 20/min per-IP rate limit
  describe('F-10: admin authentication hardening and rate limiting', () => {
    test('rejects bare tokens without Bearer prefix and enforces 20/min per-IP rate limit', async () => {
      const app = createApp();
      setEnvForTests({ EDGE_ORIGIN_TOKEN: EDGE_TOKEN, ADMIN_TOKEN });
      const now = Date.now();
      const clock = spyOn(Date, 'now').mockReturnValue(now);
      const callAdmin = (auth: string | undefined, ip = '198.51.100.10') =>
        app.request('/admin/legal-gate', {
          headers: {
            'x-kerb-origin-token': EDGE_TOKEN,
            'cf-connecting-ip': ip,
            ...(auth !== undefined ? { authorization: auth } : {}),
          },
        });
      try {
        // Bare token without "Bearer " prefix must be rejected.
        expect((await callAdmin(ADMIN_TOKEN)).status).toBe(401);
        expect((await callAdmin(`bearer ${ADMIN_TOKEN}`)).status).toBe(401);
        expect((await callAdmin(`Basic ${ADMIN_TOKEN}`)).status).toBe(401);
        expect((await callAdmin('Bearer ')).status).toBe(401);
        expect((await callAdmin('Bearer short')).status).toBe(401);
        expect((await callAdmin(`Bearer ${'0'.repeat(ADMIN_TOKEN.length)}`)).status).toBe(401);

        // Exact Bearer token succeeds.
        expect((await callAdmin(`Bearer ${ADMIN_TOKEN}`)).status).toBe(200);

        // We already sent 7 requests from 198.51.100.10; 13 more hit the 20/min cap.
        for (let i = 0; i < 13; i++) {
          expect((await callAdmin(`Bearer ${ADMIN_TOKEN}`)).status).toBe(200);
        }
        const limited = await callAdmin(`Bearer ${ADMIN_TOKEN}`);
        expect(limited.status).toBe(429);
        expect(limited.headers.get('retry-after')).toBe('3');
        expect((await limited.json()).error.code).toBe('RATE_LIMITED');

        // A distinct IP is not affected by the first IP's rate limit.
        expect((await callAdmin(`Bearer ${ADMIN_TOKEN}`, '198.51.100.11')).status).toBe(200);
      } finally {
        clock.mockRestore();
        setEnvForTests({});
      }
    });
  });

  // ---- I-02: recordAttestation ON CONFLICT DO NOTHING for (wallet, nonce) collisions
  describe('I-02: recordAttestation ignores (wallet, nonce) collisions', () => {
    test('non-deterministic re-sign with same (wallet, nonce) and different hash does not throw', async () => {
      const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
      await recordAttestation({
        hash: `0x${'11'.repeat(32)}`,
        wallet: TEST_USER,
        country: 'DE',
        nonce: 'erc1271-nonce-1',
        expiresAt,
      });
      await expect(
        recordAttestation({
          hash: `0x${'22'.repeat(32)}`,
          wallet: TEST_USER.toUpperCase(),
          country: 'DE',
          nonce: 'erc1271-nonce-1',
          expiresAt,
        }),
      ).resolves.toBeUndefined();

      const rows = await store.query<{ hash: string }>(
        `SELECT hash FROM attestations WHERE wallet = $1 AND nonce = $2`,
        [TEST_USER.toLowerCase(), 'erc1271-nonce-1'],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].hash).toBe(`0x${'11'.repeat(32)}`);
    });
  });

  // ---- Reproducible live trade stats endpoint
  describe('GET /v1/stats reproducible trade metrics', () => {
    test('returns zeroed counters in data-only mode and aggregates settled receipts in trade mode', async () => {
      await store.query('DELETE FROM receipts');
      const app = createApp();
      setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false', EDGE_ORIGIN_TOKEN: EDGE_TOKEN });
      try {
        const dataRes = await app.fetch(new Request('http://localhost/v1/stats', { headers: { 'x-kerb-origin-token': EDGE_TOKEN } }));
        expect(dataRes.status).toBe(200);
        const dataBody = await dataRes.json();
        expect(dataBody.mode).toBe('data');
        expect(dataBody.settledTrades).toBe(0);
        expect(dataBody.distinctWallets).toBe(0);
        expect(dataBody.volumeUsdg).toBe('0');
        expect(dataBody.recentTxHashes).toEqual([]);
      } finally {
        setEnvForTests({});
      }

      const exp = new Date(Date.now() + 60_000).toISOString();
      const wallet2 = '0x000000000000000000000000000000000000bEEF';
      await store.query(`INSERT INTO quotes (id, ticker, side, body, expires_at) VALUES ('q_st1','AAPL','buy','{}'::jsonb,$1)`, [exp]);
      await store.query(`INSERT INTO builds (id, quote_id, wallet, status, payload_hash, body, expires_at) VALUES ('b_st1','q_st1',$1,'submitted','0x01','{}'::jsonb,$2),('b_st2','q_st1',$3,'submitted','0x02','{}'::jsonb,$2),('b_st3','q_st1',$1,'submitted','0x03','{}'::jsonb,$2)`, [TEST_USER, exp, wallet2]);
      await store.query(
        `INSERT INTO receipts (id, build_id, tx_hash, body, body_hash, signer, signature) VALUES
         ('rc_st1','b_st1',$1,$2::jsonb,'0x1','0x2','0x3'),
         ('rc_st2','b_st2',$3,$4::jsonb,'0x1','0x2','0x3'),
         ('rc_st3','b_st3',$5,$6::jsonb,'0x1','0x2','0x3')`,
        [
          `0x${'a1'.repeat(32)}`, JSON.stringify({ status: 'settled', wallet: TEST_USER, usdg: '100.500000', blockNumber: '143455900' }),
          `0x${'b2'.repeat(32)}`, JSON.stringify({ status: 'settled', wallet: wallet2, usdg: '250.250000', blockNumber: '143455960' }),
          `0x${'c3'.repeat(32)}`, JSON.stringify({ status: 'reverted', wallet: TEST_USER, usdg: '999.000000', blockNumber: '143455970' }),
        ],
      );

      setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true', EDGE_ORIGIN_TOKEN: EDGE_TOKEN });
      try {
        const res = await app.fetch(new Request('http://localhost/v1/stats', { headers: { 'x-kerb-origin-token': EDGE_TOKEN } }));
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.mode).toBe('trade');
        expect(body.chainId).toBe(4663);
        expect(body.settledTrades).toBe(2);
        expect(body.distinctWallets).toBe(2);
        expect(Number(body.volumeUsdg)).toBeCloseTo(350.75, 6);
        expect(body.firstBlock).toBe('143455900');
        expect(body.latestBlock).toBe('143455960');
        expect(body.recentTxHashes).toHaveLength(2);
        expect(body.recentTxHashes).toContain(`0x${'a1'.repeat(32)}`);
        expect(body.recentTxHashes).toContain(`0x${'b2'.repeat(32)}`);
        expect(body.recentReceipts).toEqual(expect.arrayContaining([
          { id: 'rc_st1', txHash: `0x${'a1'.repeat(32)}` },
          { id: 'rc_st2', txHash: `0x${'b2'.repeat(32)}` },
        ]));

        // I-03: /v1/receipts/:id resolves by receipt id, build id, AND case-insensitive tx_hash.
        const byTx = await app.fetch(new Request(`http://localhost/v1/receipts/0x${'A1'.repeat(32)}`, { headers: { 'x-kerb-origin-token': EDGE_TOKEN } }));
        expect(byTx.status).toBe(200);
        expect((await byTx.json()).id).toBe('rc_st1');
      } finally {
        setEnvForTests({});
      }
    });
  });

  // ---- N-01: monitorAuthorized constant-time SHA-256 + per-IP throttling on monitor probes
  describe('N-01: monitor authorization constant-time hashing and pre-auth throttling', () => {
    test('throttles unauthenticated probes on /v1/tickers/TSLA/reference and auth probes on /v1/health without impeding unauthenticated liveness', async () => {
      const app = createApp();
      const monToken = 'm'.repeat(64);
      setEnvForTests({
        DATA_ONLY: 'false',
        TESTER_MODE: 'false',
        SINGLE_PROCESS_TRACKING: 'true',
        RUN_WORKER: 'true',
        RUN_RECORDER: 'false',
        EDGE_ORIGIN_TOKEN: EDGE_TOKEN,
        KERB_MONITOR_ACTIVITY_TOKEN: monToken,
      });
      const now = Date.now();
      const clock = spyOn(Date, 'now').mockReturnValue(now);
      try {
        const probeIp = '198.51.100.77';
        // 30 wrong-token attempts on /v1/tickers/TSLA/reference return 404, 31st is throttled (429).
        for (let i = 0; i < 30; i++) {
          const r = await app.request('/v1/tickers/TSLA/reference', {
            headers: {
              'x-kerb-origin-token': EDGE_TOKEN,
              'cf-connecting-ip': probeIp,
              authorization: i % 2 === 0 ? 'Bearer short' : `Bearer ${'x'.repeat(64)}`,
            },
          });
          expect(r.status).toBe(404);
        }
        const refLimited = await app.request('/v1/tickers/TSLA/reference', {
          headers: {
            'x-kerb-origin-token': EDGE_TOKEN,
            'cf-connecting-ip': probeIp,
            authorization: `Bearer ${monToken}`,
          },
        });
        expect(refLimited.status).toBe(429);

        // Authenticated /v1/health probes return monitor hint up to 30/min, then suppress monitor hint while keeping /v1/health 200 OK.
        const healthIp = '198.51.100.88';
        const nonce = '11111111-1111-4111-8111-111111111111';
        for (let i = 0; i < 30; i++) {
          const r = await app.request('/v1/health', {
            headers: {
              'x-kerb-origin-token': EDGE_TOKEN,
              'cf-connecting-ip': healthIp,
              authorization: `Bearer ${monToken}`,
              'x-kerb-probe': nonce,
            },
          });
          expect(r.status).toBe(200);
          expect((await r.json()).monitor?.nonce).toBe(nonce);
        }
        const suppressed = await app.request('/v1/health', {
          headers: {
            'x-kerb-origin-token': EDGE_TOKEN,
            'cf-connecting-ip': healthIp,
            authorization: `Bearer ${monToken}`,
            'x-kerb-probe': nonce,
          },
        });
        expect(suppressed.status).toBe(200);
        expect((await suppressed.json()).monitor).toBeUndefined();

        // Unauthenticated liveness checks on /v1/health are never rate-limited.
        for (let i = 0; i < 40; i++) {
          const live = await app.request('/v1/health', { headers: { 'cf-connecting-ip': healthIp } });
          expect(live.status).toBe(200);
          expect((await live.json()).ok).toBe(true);
        }
      } finally {
        clock.mockRestore();
        setEnvForTests({});
      }
    });
  });

  describe('prestaged KERB_TOKEN_CA configuration', () => {
    test('omits tokenCa when unset and exposes checksummed EVM or Solana address on /v1/config when set', async () => {
      const app = createApp();
      setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false', EDGE_ORIGIN_TOKEN: EDGE_TOKEN });
      try {
        const emptyRes = await app.request('/v1/config', { headers: { 'x-kerb-origin-token': EDGE_TOKEN } });
        expect(emptyRes.status).toBe(200);
        expect((await emptyRes.json()).tokenCa).toBeUndefined();
      } finally {
        setEnvForTests({});
      }

      const sampleEvm = `0x${'1'.repeat(38)}ab`;
      setEnvForTests({
        DATA_ONLY: 'true',
        ROUTING_ENABLED: 'false',
        EDGE_ORIGIN_TOKEN: EDGE_TOKEN,
        KERB_TOKEN_CA: sampleEvm,
      });
      try {
        const evmRes = await app.request('/v1/config', { headers: { 'x-kerb-origin-token': EDGE_TOKEN } });
        expect(evmRes.status).toBe(200);
        expect((await evmRes.json()).tokenCa).toBe(`0x${'1'.repeat(38)}Ab`);
      } finally {
        setEnvForTests({});
      }

      const solMint = 'So11111111111111111111111111111111111111112';
      setEnvForTests({
        DATA_ONLY: 'true',
        ROUTING_ENABLED: 'false',
        EDGE_ORIGIN_TOKEN: EDGE_TOKEN,
        KERB_TOKEN_CA: solMint,
      });
      try {
        const solRes = await app.request('/v1/config', { headers: { 'x-kerb-origin-token': EDGE_TOKEN } });
        expect(solRes.status).toBe(200);
        expect((await solRes.json()).tokenCa).toBe(solMint);
      } finally {
        setEnvForTests({});
      }
    });
  });
});
