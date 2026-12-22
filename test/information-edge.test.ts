import { expect, test } from 'bun:test';
import { informationEdge } from '../src/api/information-edge';

const edge = informationEdge(req => Response.json({
  country: req.headers.get('cf-ipcountry'), auth: req.headers.has('authorization'),
  body: req.method === 'POST', authenticated: req.headers.get('x-kerb-origin-token') === 'temporary',
}), 'temporary', false);
function read(path: string, ip = '192.0.2.1', method = 'GET') {
  return edge(new Request('https://example.org' + path, { method, headers: { 'x-real-ip': ip, 'cf-ipcountry': 'FR', authorization:'dummy' }}));
}
test('information service ignores untrusted country headers, authenticates in process and discards unrelated headers', async () => {
  expect(await (await read('/v1/config')).json()).toEqual({country:null,authenticated:true,auth:false,body:false});
  for (const path of ['/', '/dashboard/compare?ticker=AAPL','/dashboard/baskets','/dashboard/after-hours','/agents','/media/hero-v2.mp4','/fonts/funnel-display.woff2','/assets/main.js','/docs','/privacy','/terms','/v1/health']) {
    expect((await read(path, '')).status).toBe(200);
  }
});
test('information service only exposes market reads and read-only MCP discovery and calls', async () => {
  for (const path of ['/v1/board','/v1/history/AAPL/stats','/v1/tickers/AAPL/passports','/v1/markets','/v1/reference-catalog','/mcp']) {
    const method = path === '/mcp' ? 'POST' : 'GET';
    expect((await read(path, '192.0.2.1', method)).status).toBe(200);
    expect((await read(path, '', method)).status).toBe(200);
  }
  for (const path of ['/admin','/v1/build','/v1/build/sample','/v1/receipts/sample','/v1/attestation/typed-data']) {
    for (const method of ['GET','POST']) expect((await read(path, '192.0.2.1',method)).status).toBe(404);
  }
});

import { setEnvForTests } from '../src/config/env';

test('configured proxy controls origin access and supplies the location to existing policy', async () => {
  const token = 't'.repeat(32);
  setEnvForTests({ EDGE_ORIGIN_TOKEN: token });
  try {
    const relay = informationEdge(req => new Response(req.headers.get('cf-ipcountry')), token, true);
    const url = 'https://example.org/v1/assets';
    expect((await relay(new Request(url))).status).toBe(401);
    expect((await relay(new Request('https://example.org/v1/health'))).status).toBe(200);
    const request = new Request(url, { headers: { 'x-kerb-origin-token':token, 'cf-ipcountry':'DE' } });
    expect(await (await relay(request)).text()).toBe('DE');
  } finally {
    setEnvForTests({});
  }
});

test('the public edge serves only the declared tab, touch, preview and crawl files with read methods', async () => {
  for (const path of ['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png', '/og-image.png', '/robots.txt', '/sitemap.xml']) {
    for (const method of ['GET', 'HEAD']) expect((await read(path, '', method)).status).toBe(200);
    expect((await read(path, '', 'POST')).status).toBe(404);
  }
  for (const path of ['/faviconXsvg', '/favicon.svg.map', '/apple-touch-icon.png/extra', '/og-image.png/extra', '/robots.txt.bak', '/other.ico']) {
    expect((await read(path, '')).status).toBe(404);
  }
});
