import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { connect, migrate, setDbForTests } from '../src/db/db';
import { createApp } from '../src/api/app';
import { createMcpApp } from '../src/mcp/server';
import { buildCommit } from '../src/api/release-commit';
import { setEnvForTests, effectiveFeeBps, loadEnv } from '../src/config/env';

const app = createApp();
const req = (path: string, init: RequestInit = {}, country = 'DE') =>
  app.request(path, { ...init, headers: { 'content-type': 'application/json', 'cf-ipcountry': country, ...(init.headers ?? {}) } });
const catalog = z.object({ tickers: z.array(z.object({ ticker: z.string(), listings: z.array(z.object({ issuer: z.string() })) })) });

beforeAll(async () => {
  const d = await connect('memory');
  await migrate(d);
  setDbForTests(d);
  setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
});
afterAll(() => setEnvForTests({ DATA_ONLY: 'false', ROUTING_ENABLED: 'true' }));

describe('data-only mode', () => {
  test('trading endpoints do not exist', async () => {
    for (const [path, method] of [['/v1/build', 'POST'], ['/v1/build/b_1/refresh', 'POST'], ['/v1/build/b_1/finalize', 'POST'], ['/v1/build/b_1/submission', 'POST'], ['/v1/attestation/typed-data', 'POST']] as const) {
      const r = await req(path, { method, body: method === 'POST' ? '{}' : undefined });
      expect(r.status).toBe(404);
      expect((await r.json()).error.code).toBe('DATA_ONLY');
    }
  });

  test('unknown historical builds return not found, not a trading-mode refusal', async () => {
    const r = await req('/v1/build/b_1');
    expect(r.status).toBe(404);
    expect((await r.json()).error.code).toBe('BUILD_NOT_FOUND');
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

  test('catalog honors the deployment ticker allowlist without inventing missing assets', async () => {
    setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false', ENABLED_TICKERS: ' tsla,UNKNOWN ' });
    try {
      const response = await req('/v1/assets');
      expect(response.status).toBe(200);
      const { tickers } = catalog.parse(await response.json());
      expect(tickers.map((t) => t.ticker)).toEqual(['TSLA']);
      expect(tickers[0].listings.map((l) => l.issuer)).toEqual(['robinhood', 'ondo']);
    } finally {
      setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
    }
  });

  test('catalog filters the enabled registry and rejects invalid filter input', async () => {
    const defaults = loadEnv({ DATA_ONLY: 'true' }).ENABLED_TICKERS;
    setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false', ENABLED_TICKERS: defaults });
    try {
      const assets = async (query: string) => {
        const response = await req(`/v1/assets${query}`);
        expect(response.status).toBe(200);
        return catalog.parse(await response.json()).tickers;
      };
      const all = await assets('');
      expect(all).toHaveLength(15);
      expect(all.flatMap((t) => t.listings)).toHaveLength(26);
      expect((await assets('?class=etf')).map((t) => t.ticker)).toEqual(['SPY', 'QQQ']);
      expect(await assets('?class=stock&chain=rhc&routeMode=dex_route&tier=T1')).toHaveLength(13);
      for (const query of ['?class=gold', '?class=credit', '?chain=solana', '?routeMode=data_only', '?tier=T3', '?class=etf&chain=base']) {
        expect(await assets(query)).toEqual([]);
      }
      expect(await assets('?chain=')).toEqual(all);
      for (const query of ['?chain=moon', '?class=stocks', '?routeMode=executable', '?tier=T4', '?chain=&chain=solana', '?other=value']) {
        const response = await req(`/v1/assets${query}`);
        expect(response.status).toBe(400);
        expect((await response.json()).error.code).toBe('BAD_REQUEST');
      }
    } finally {
      setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
    }
  });

  test('sanctioned regions are refused on every endpoint, data included', async () => {
    for (const c of ['IR', 'KP', 'RU', 'CU', 'SY']) {
      const r = await req('/v1/assets', {}, c);
      expect(r.status).toBe(451);
    }
  });

  test('data mode needs no fee wallet or KMS in production, and cannot be combined with routing', () => {
    const base = { NODE_ENV: 'production', DATABASE_URL: 'postgres://localhost/kerb_test', EDGE_ORIGIN_TOKEN: 'e'.repeat(32), DATA_ONLY: 'true', TRUST_GEO_HEADER: 'true', ADMIN_TOKEN: 'x'.repeat(24), RHC_RPC_URL: 'https://example-rpc.invalid' };
    expect(() => loadEnv(base)).not.toThrow();
    expect(() => loadEnv({ ...base, EDGE_ORIGIN_TOKEN: '' })).toThrow(/EDGE_ORIGIN_TOKEN/);
    expect(() => loadEnv({ ...base, EDGE_ORIGIN_TOKEN: 'not header safe '.repeat(3) })).toThrow();
    expect(() => loadEnv({ ...base, DATABASE_URL: 'memory' })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ ...base, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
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

  test('production origin authentication covers API, admin, SPA and standalone MCP', async () => {
    const token = 'e'.repeat(32);
    setEnvForTests({ NODE_ENV: 'production', DATABASE_URL: 'postgres://localhost/kerb_test', EDGE_ORIGIN_TOKEN: token, DATA_ONLY: 'true', ROUTING_ENABLED: 'false', TRUST_GEO_HEADER: 'true', ADMIN_TOKEN: 'x'.repeat(24), RHC_RPC_URL: 'https://paid.example.invalid/private' });
    try {
      const isolated = createApp();
      const health = await isolated.request('/v1/health');
      expect(health.status).toBe(200);
      expect(health.headers.get('cache-control')).toBe('no-store');
      expect((await isolated.request('/v1/health', { headers: { 'cf-ipcountry': 'IR' } })).status).toBe(200);
      expect(await health.json()).toMatchObject({ commit: buildCommit, mode: 'data', receiptSigner: null });
      for (const path of ['/v1/config', '/admin/legal-gate', '/mcp', '/']) {
        const denied = await isolated.request(path);
        expect(denied.status).toBe(401);
        if (path !== '/') expect(denied.headers.get('cache-control')).toBe('no-store');
        expect((await isolated.request(path, { headers: { 'x-kerb-origin-token': 'wrong' } })).status).toBe(401);
      }
      const headers = { 'x-kerb-origin-token': token, 'cf-ipcountry': 'DE' };
      const config = await isolated.request('/v1/config', { headers });
      expect(config.status).toBe(200);
      expect(config.headers.get('cache-control')).toBe('no-store');
      expect((await config.json()).rpcUrl).toBe('https://rpc.mainnet.chain.robinhood.com');
      expect((await isolated.request('/v1/assets', { headers })).status).toBe(200);
      expect((await isolated.request('/mcp', { headers })).status).toBe(405);
      const admin = await isolated.request('/admin/legal-gate', { headers: { ...headers, authorization: `Bearer ${'x'.repeat(24)}` } });
      expect(admin.status).toBe(200);
      expect(admin.headers.get('cache-control')).toBe('no-store');
      const mcp = createMcpApp();
      expect((await mcp.request('/')).status).toBe(401);
      expect((await mcp.request('/', { headers })).status).toBe(405);
    } finally {
      setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
    }
  });
});
