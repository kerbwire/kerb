import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { customerOrigin } from '../src/api/customer-origin';
import { createApp } from '../src/api/app';
import { setEnvForTests } from '../src/config/env';
import { createKerbClient } from '../src/client';

const trade = 'https://trade.kerbfi.com';
const origins = ['https://kerbfi.com', 'https://www.kerbfi.com'];
const uuid = '01234567-0123-4567-8123-0123456789ab';
const build = '/v1/build/b_' + uuid;
const reads = ['/v1/config', '/v1/assets', '/v1/eligibility', '/v1/eligibility?wallet=0x' + '2'.repeat(40),
  '/v1/quote?ticker=TSLA&amount=1&side=buy&slippageBps=50', build, '/v1/receipts/rc_' + uuid];
const writes = ['/v1/attestation/typed-data', '/v1/build', build + '/refresh', build + '/finalize', build + '/submission'];
const enabled = { CUSTOMER_ORIGIN_ENABLED: true, DATA_ONLY: false, TESTER_MODE: false };
const cors = 'access-control-allow-origin';
const preflight = (method = 'POST', origin = origins[0]) => ({
  origin, 'access-control-request-method': method, ...(method === 'POST' ? { 'access-control-request-headers': 'content-type' } : {}),
});
const json = { origin: origins[0], 'content-type': 'application/json' };

// Hono only. No server sockets, provider calls, production configuration or transaction processing.
function fixture(profile: ReturnType<Parameters<typeof customerOrigin>[0]> = enabled) {
  const app = new Hono();
  const visits: string[] = [];
  app.use('/v1/*', async (c, next) => {
    if (c.req.header('x-kerb-origin-token') !== 'fixture') return c.json({ error: 'origin' }, 401);
    if (c.req.header('cf-ipcountry') === 'IR') return c.json({ error: 'region' }, 451);
    await next();
  });
  app.use('/v1/*', customerOrigin(() => profile));
  app.onError((_error, c) => c.json({ error: 'refused' }, 409));
  app.all('*', async c => {
    visits.push(c.req.method + ' ' + c.req.path);
    if (c.req.header('x-case') === 'refusal') throw new Error('fixture');
    if (c.req.header('x-case') === 'redirect') return c.redirect('https://example.invalid');
    if (c.req.header('x-case') === 'cookie') c.header('set-cookie', 'example=fixture');
    if (c.req.header('x-case') === 'html') return c.html('<p>fixture</p>');
    c.header('Vary', 'Accept-Encoding');
    return c.json({ body: c.req.method === 'POST' ? await c.req.text() : '' });
  });
  const send = (path: string, method: string, headers: Record<string, string>, target = trade) =>
    app.fetch(new Request(target + path, {
      method, headers: { 'x-kerb-origin-token': 'fixture', 'cf-ipcountry': 'DE', ...headers },
      body: method === 'POST' ? '{"fixture":true}' : undefined,
    }));
  return { send, visits };
}

function denied(response: Response) {
  expect(response.status).toBe(403);
  expect([...response.headers.keys()].filter(k => k.startsWith('access-control-'))).toEqual([]);
}
function allowed(response: Response, origin: string, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get(cors)).toBe(origin);
  expect(response.headers.get('vary')).toContain('Origin');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.has('access-control-allow-credentials')).toBeFalse();
  expect(response.headers.has('access-control-expose-headers')).toBeFalse();
}

test('only the two customer origins can read scoped JSON results and errors', async () => {
  const { send } = fixture();
  for (const origin of origins) for (const path of reads) {
    const response = await send(path, 'GET', { origin });
    allowed(response, origin, 200);
    expect(response.headers.get('vary')).toContain('Accept-Encoding');
    expect(response.headers.has('access-control-allow-headers')).toBeFalse();
    const options = await send(path, 'OPTIONS', preflight('GET', origin));
    allowed(options, origin, 204);
    expect(options.headers.get('access-control-allow-methods')).toBe('GET');
    expect(options.headers.has('access-control-allow-headers')).toBeFalse();
  }
  const response = await send('/v1/build', 'POST', { ...json, 'x-case': 'refusal' });
  allowed(response, origins[0], 409);
  expect(await response.json()).toEqual({ error: 'refused' });
});

test('preflight ends before any handler or body reader, JSON remains intact for the real POST', async () => {
  const { send, visits } = fixture();
  for (const origin of origins) for (const path of writes) {
    const before = visits.length;
    const response = await send(path, 'OPTIONS', { ...preflight('POST', origin), 'access-control-request-headers': 'Content-Type' });
    allowed(response, origin, 204);
    expect(response.headers.get('vary')).toContain('Access-Control-Request-Headers');
    expect(response.headers.get('vary')).toContain('Access-Control-Request-Method');
    expect(response.headers.get('access-control-allow-methods')).toBe('POST');
    expect(response.headers.get('access-control-allow-headers')).toBe('Content-Type');
    expect(visits.length).toBe(before);
    const actual = await send(path, 'POST', { ...json, origin });
    allowed(actual, origin, 200);
    expect(await actual.json()).toEqual({ body: '{"fixture":true}' });
    expect(visits.length).toBe(before + 1);
  }
});

test('a disabled flag, missing flag, data-only profile or tester mode prevents cross-origin dispatch', async () => {
  for (const profile of [{ DATA_ONLY: false, TESTER_MODE: false }, { ...enabled, CUSTOMER_ORIGIN_ENABLED: false },
    { ...enabled, DATA_ONLY: true }, { ...enabled, TESTER_MODE: true }]) {
    const { send, visits } = fixture(profile);
    denied(await send('/v1/assets', 'GET', { origin: origins[0] }));
    denied(await send('/v1/build', 'OPTIONS', preflight()));
    denied(await send('/v1/build', 'POST', json));
    expect(visits).toHaveLength(0);
  }
});

test('normal same-origin and nonbrowser traffic still reaches existing handlers without CORS', async () => {
  const { send } = fixture({ ...enabled, CUSTOMER_ORIGIN_ENABLED: false });
  for (const response of [await send('/v1/build', 'POST', { ...json, origin: trade }),
    await send('/v1/build', 'POST', { ...json, origin: trade, 'x-forwarded-proto': 'https' }, 'http://trade.kerbfi.com'),
    await send('/v1/health', 'GET', { authorization: 'Bearer fixture' }),
    await send('/v1/config', 'GET', {})]) {
    expect(response.status).toBe(200);
    expect(response.headers.has(cors)).toBeFalse();
  }
});

test('the upstream edge and country rules refuse even valid preflights before CORS', async () => {
  const { send, visits } = fixture();
  for (const method of ['OPTIONS', 'POST']) {
    const headers = method === 'OPTIONS' ? preflight() : json;
    const noEdge = await send('/v1/build', method, { ...headers, 'x-kerb-origin-token': '' });
    const restricted = await send('/v1/build', method, { ...headers, 'cf-ipcountry': 'IR' });
    expect([noEdge.status, restricted.status]).toEqual([401, 451]);
    expect(noEdge.headers.has(cors) || restricted.headers.has(cors)).toBeFalse();
  }
  expect(visits).toHaveLength(0);
});

test('no arbitrary source, destination, alternate port or plaintext transport', async () => {
  const { send, visits } = fixture();
  const misleadingHost = new URL('https://example.invalid');
  misleadingHost.username = 'kerbfi.com';
  for (const origin of ['', 'null', '*', 'http://kerbfi.com', 'https://kerbfi.com:8443', 'https://kerbfi.com/',
    'https://kerbfi.com.example.invalid', 'https://other.kerbfi.com', misleadingHost.href.slice(0, -1), origins.join(', ')]) {
    denied(await send('/v1/config', 'GET', { origin }));
    denied(await send('/v1/build', 'OPTIONS', preflight('POST', origin)));
  }
  for (const target of ['https://other.kerbfi.com', 'https://example.invalid', trade + ':8443', 'http://trade.kerbfi.com']) {
    denied(await send('/v1/build', 'POST', json, target));
  }
  denied(await send('/v1/config', 'GET', { origin: origins[0], host: 'example.invalid' }));
  expect(visits).toHaveLength(0);
  allowed(await send('/v1/config', 'GET', { origin: origins[0], 'x-forwarded-proto': 'https' },
    'http://trade.kerbfi.com'), origins[0], 200);
});

test('no cross-origin access to other methods, private operations, board, reference or noncanonical paths', async () => {
  const { send, visits } = fixture();
  for (const path of ['/v1/stats', '/v1/health', '/v1/tickers/TSLA/reference', '/v1/tickers/TSLA/passports', '/v1/reference-catalog',
    '/v1/markets', '/v1/board', '/v1/history/TSLA', '/v1/depth/TSLA', '/v1/corporate-actions', '/v1/build/b_unknown',
    '/v1/build/', build + '/submit', build + '/finalize/', '/v1/receipts/b_' + uuid, '/v1/%63onfig', '/v1/config?url=other',
    '/v1/quote?ticker=AAPL&ticker=TSLA', '/v1/eligibility?wallet=x&url=other']) {
    denied(await send(path, 'GET', { origin: origins[0] }));
    denied(await send(path, 'OPTIONS', preflight()));
  }
  for (const method of ['HEAD', 'DELETE', 'PATCH', 'POST']) denied(await send('/v1/config', method, json));
  denied(await send('/v1/build', 'GET', { origin: origins[0] }));
  denied(await send('/v1/build', 'OPTIONS', preflight('GET')));
  denied(await send('/v1/build', 'OPTIONS', {}));
  expect(visits).toHaveLength(0);
  for (const path of ['/admin/legal-gate', '/mcp', '/dashboard']) {
    expect((await send(path, 'OPTIONS', preflight())).headers.has(cors)).toBeFalse();
  }
});

test('reject credentials, private headers, non-JSON body types and unexpected preflight permissions', async () => {
  const { send, visits } = fixture();
  for (const name of ['authorization', 'cookie', 'proxy-authorization', 'x-kerb-probe', 'access-control-request-private-network']) {
    denied(await send('/v1/build', 'POST', { ...json, [name]: 'fixture' }));
    denied(await send('/v1/build', 'OPTIONS', { ...preflight(), [name]: 'fixture' }));
  }
  for (const header of ['*', 'x-kerb-origin-token', 'authorization', 'content-type, authorization', 'content-type, x-kerb-probe']) {
    denied(await send('/v1/build', 'OPTIONS', { ...preflight(), 'access-control-request-headers': header }));
  }
  for (const type of ['', 'text/plain', 'application/x-www-form-urlencoded', 'application/json, text/plain']) {
    denied(await send('/v1/build', 'POST', { ...json, 'content-type': type }));
  }
  expect(visits).toHaveLength(0);
});

test('redirects, HTML pages and responses setting cookies are never shared', async () => {
  const { send } = fixture();
  for (const kind of ['redirect', 'html', 'cookie']) {
    const response = await send('/v1/config', 'GET', { origin: origins[0], 'x-case': kind });
    expect(response.headers.has(cors)).toBeFalse();
  }
});

test('the actual Kerb client can receive a controlled refusal throughout the trade lifecycle', async () => {
  const app = new Hono();
  app.use('/v1/*', customerOrigin(() => enabled));
  app.all('*', c => c.json({ error: { code: 'FIXTURE', message: 'Offline only' } }, 409));
  const offline = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    request.headers.set('origin', origins[0]);
    if (request.method === 'POST') {
      const options = await app.fetch(new Request(request.url, { method: 'OPTIONS', headers: preflight() }));
      allowed(options, origins[0], 204);
    }
    const result = await app.fetch(request);
    allowed(result, origins[0], 409);
    return result;
  };
  const client = createKerbClient(trade, Object.assign(offline, { preconnect() { throw new Error('Offline only'); } }));
  const id = 'b_' + uuid;
  const wallet = '0x' + '2'.repeat(40);
  for (const operation of [
    () => client.config(), () => client.assets(), () => client.eligibility(), () => client.eligibility(wallet),
    () => client.quote({ ticker: 'TSLA', amount: '1', side: 'buy', slippageBps: 50 }),
    () => client.attestation(wallet), () => client.build({ quoteId: 'fixture', routeId: 'fixture', wallet, attestation: null }),
    () => client.refresh(id, null), () => client.finalize(id, null, null), () => client.report(id, '0x00'),
    () => client.buildStatus(id), () => client.receipt('rc_' + uuid),
  ]) {
    await expect(operation()).rejects.toMatchObject({ code: 'FIXTURE', status: 409 });
  }
});

test('the integrated REST app enforces trusted origin, geography and declaration checks in that order', async () => {
  const token = 'fixture'.repeat(6);
  setEnvForTests({ CUSTOMER_ORIGIN_ENABLED: 'true', EDGE_ORIGIN_TOKEN: token, TRUST_GEO_HEADER: 'true' });
  try {
    const app = createApp();
    const url = trade + '/v1/attestation/typed-data';
    const options = (country: string, edge: string) => app.fetch(new Request(url, {
      method: 'OPTIONS', headers: { ...preflight(), 'cf-ipcountry': country, 'x-kerb-origin-token': edge },
    }));
    for (const [response, expected] of [[await options('DE', ''), 401], [await options('IR', token), 451]] as const) {
      expect(response.status).toBe(expected);
      expect(response.headers.has(cors)).toBeFalse();
    }
    allowed(await options('DE', token), origins[0], 204);
    for (const country of ['US', 'CA', 'XX']) {
      const result = await app.fetch(new Request(url, {
        method: 'POST', headers: { ...json, 'cf-ipcountry': country, 'x-kerb-origin-token': token },
        body: JSON.stringify({ wallet: '0x' + '2'.repeat(40) }),
      }));
      allowed(result, origins[0], 403);
      expect(await result.json()).toMatchObject({ error: {
        code: country === 'XX' ? 'ELIGIBILITY_GEO_UNKNOWN' : 'ELIGIBILITY_GEO_EXCLUDED',
      }});
    }
  } finally { setEnvForTests({}); }
});
