import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { compareRelease, maxRecordBytes, ReleaseError } from '../src/components/release-record';

const stamp = '2026-12-21T00:00:00Z';
function fixture() {
  const files: Record<string, string> = {
    '/': '<link rel="stylesheet" href="/assets/style-side.css"><script src="/assets/app-123.js"></script>',
    '/assets/app-123.js': '/* example */', '/assets/style-side.css': 'html { color: black }',
  };
  const health = {
    version: 'v0.2.0', commit: 'a'.repeat(40), imageDigest: 'sha256:' + 'b'.repeat(64),
    serverSha256: 'c'.repeat(64), staticSha256: 'd'.repeat(64), staticFileCount: 19, builtAt: stamp,
    mode: 'data', chainId: 4663, registryGeneratedAt: stamp, ok: true, receiptSigner: null,
  };
  const address = '0x' + '1'.repeat(40);
  const config = {
    mode: 'data', chainId: 4663, chainName: 'Robinhood Chain', rpcUrl: 'https://example.invalid',
    paymentToken: { symbol: 'USDG', address, decimals: 6 }, permit2: address, router: address,
    fee: { bps: 0, recipient: null, token: 'USDG' }, routingEnabled: false, maxTradeUsd: 5000,
    defaultSlippageBps: 50, quoteTtlMs: 30000, rulesVersion: '1', testerMode: false, receiptSigner: null,
  };
  const browserSha256 = Object.fromEntries(Object.entries(files).map(([path, data]) =>
    [path, createHash('sha256').update(data).digest('hex')]));
  const record = { ...health, profile: 'comparison-only', site: 'https://kerbfi.com', browserSha256 };
  const calls: string[] = [];
  const read = Object.assign(async (resource: string, init: RequestInit) => {
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    calls.push(resource);
    if (resource === '/v1/health') return Response.json(health);
    if (resource === '/v1/config') return Response.json(config);
    if (!Object.hasOwn(files, resource)) throw Error('Unexpected network request');
    return new Response(files[resource]);
  }, { preconnect: fetch.preconnect }) as typeof fetch;
  const run = (contents = JSON.stringify(record), origin?: string) => compareRelease(contents, new AbortController().signal, read, origin);
  return { record, config, health, calls, files, run };
}

test('verify a local release record by reading only this origin, with no upload', async () => {
  const x = fixture();
  expect(await x.run()).toEqual({ version: 'v0.2.0', commit: x.health.commit, files: 3, total: 19 });
  expect(x.calls.sort()).toEqual(['/', '/assets/app-123.js', '/assets/style-side.css', '/v1/config', '/v1/health', '/v1/health']);
});

test('accept canonical and www origins and reject spoofed origins before fetching', async () => {
  for (const origin of ['https://kerbfi.com', 'https://www.kerbfi.com']) {
    const x = fixture();
    expect(await x.run(undefined, origin)).toEqual({ version: 'v0.2.0', commit: x.health.commit, files: 3, total: 19 });
  }
  const spoofed = fixture();
  await expect(spoofed.run(undefined, 'https://evil.example')).rejects.toThrow(ReleaseError);
  await expect(spoofed.run(undefined, 'https://evil.example')).rejects.toThrow('https://kerbfi.com');
  expect(spoofed.calls).toEqual([]);
});

test('malformed, oversized and foreign records cannot supply request targets', async () => {
  const x = fixture();
  for (const contents of ['{', 'a'.repeat(maxRecordBytes + 1), JSON.stringify({ ...x.record, site:'https://example.invalid' })]) {
    await expect(x.run(contents)).rejects.toThrow('Choose the original');
  }
  x.record.browserSha256['//example.invalid/file.js'] = '0'.repeat(64);
  await expect(x.run()).rejects.toThrow('Choose the original');
  expect(x.calls).toEqual([]);
});

test('refuse changed code, wrong profiles, fees, stale versions and partial asset lists', async () => {
  for (const mutate of [
    (x: ReturnType<typeof fixture>) => { x.health.staticSha256 = '1'.repeat(64); },
    (x: ReturnType<typeof fixture>) => { x.health.mode = 'trade'; },
    (x: ReturnType<typeof fixture>) => { x.config.routingEnabled = true; },
    (x: ReturnType<typeof fixture>) => { x.config.fee.bps = 1; },
    (x: ReturnType<typeof fixture>) => { x.health.version = 'v0.3.0'; },
    (x: ReturnType<typeof fixture>) => { x.files['/assets/app-123.js'] = 'changed'; },
    (x: ReturnType<typeof fixture>) => { delete x.record.browserSha256['/assets/style-side.css']; },
    (x: ReturnType<typeof fixture>) => { x.record.browserSha256['/assets/rogue.js'] = '0'.repeat(64); },
  ]) {
    const x = fixture();
    mutate(x);
    await expect(x.run()).rejects.toThrow();
    expect(x.calls).not.toContain('/assets/rogue.js');
  }
});
