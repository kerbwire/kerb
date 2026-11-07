import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { connect, migrate, setDbForTests } from '../src/db/db';
import { createApp } from '../src/api/app';
import { setEnvForTests, effectiveFeeBps, loadEnv } from '../src/config/env';

const app = createApp();
const req = (path: string, init: RequestInit = {}, country = 'DE') =>
  app.request(path, { ...init, headers: { 'content-type': 'application/json', 'cf-ipcountry': country, ...(init.headers ?? {}) } });

beforeAll(async () => {
  const d = await connect('memory');
  await migrate(d);
  setDbForTests(d);
  setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
});
afterAll(() => setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' }));

describe('data-only mode', () => {
  test('trading endpoints do not exist', async () => {
    for (const [path, method] of [['/v1/build', 'POST'], ['/v1/build/b_1/finalize', 'POST'], ['/v1/build/b_1/submission', 'POST'], ['/v1/attestation/typed-data', 'POST'], ['/v1/build/b_1', 'GET']] as const) {
      const r = await req(path, { method, body: method === 'POST' ? '{}' : undefined });
      expect(r.status).toBe(404);
      expect((await r.json()).error.code).toBe('DATA_ONLY');
    }
  });

  test('config reports data mode, no fee and no fee wallet', async () => {
    const j = await (await req('/v1/config')).json();
    expect(j.mode).toBe('data');
    expect(j.fee.bps).toBe(0);
    expect(j.fee.recipient).toBeNull();
    expect(j.routingEnabled).toBe(false);
    expect(effectiveFeeBps()).toBe(0);
  });

  test('read endpoints still work', async () => {
    const j = await (await req('/v1/assets')).json();
    expect(j.tickers.map((t: any) => t.ticker)).toContain('TSLA');
  });

  test('sanctioned regions are refused on every endpoint, data included', async () => {
    for (const c of ['IR', 'KP', 'RU', 'CU', 'SY']) {
      const r = await req('/v1/assets', {}, c);
      expect(r.status).toBe(451);
    }
  });

  test('data mode needs no fee wallet or KMS in production, and cannot be combined with routing', () => {
    const base = { NODE_ENV: 'production', DATA_ONLY: 'true', TRUST_GEO_HEADER: 'true', ADMIN_TOKEN: 'x'.repeat(24), RHC_RPC_URL: 'https://example-rpc.invalid' };
    expect(() => loadEnv(base)).not.toThrow();
    expect(() => loadEnv({ ...base, ROUTING_ENABLED: 'true' })).toThrow(/cannot both/);
    expect(() => loadEnv({ ...base, DATA_ONLY: 'false' })).toThrow();
  });
});

describe('health in data-only mode', () => {
  test('health works without a receipt key', async () => {
    const r = await req('/v1/health');
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.ok).toBe(true);
    expect(j.mode).toBe('data');
  });
});
