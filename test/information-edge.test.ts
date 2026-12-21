import { expect, test } from 'bun:test';
import { informationEdge } from '../src/api/information-edge';

const edge = informationEdge(req => Response.json({
  country: req.headers.get('cf-ipcountry'), auth: req.headers.has('authorization'),
  body: req.method === 'POST', authenticated: req.headers.get('x-kerb-origin-token') === 'temporary',
}), 'temporary', ip => ip === '192.0.2.1' ? 'DE' : ip === '192.0.2.2' ? 'CU' : undefined);
function read(path: string, ip = '192.0.2.1', method = 'GET') {
  return edge(new Request('https://example.org' + path, { method, headers: { 'x-real-ip': ip, 'cf-ipcountry': 'FR', authorization:'dummy' }}));
}
test('information service uses local country lookup, authenticates in process and discards unrelated headers', async () => {
  expect(await (await read('/v1/config')).json()).toEqual({country:'DE',authenticated:true,auth:false,body:false});
  for (const path of ['/', '/dashboard/compare?ticker=AAPL','/media/hero-v2.mp4','/fonts/funnel-display.woff2','/assets/main.js','/docs','/privacy','/terms','/v1/health']) {
    expect((await read(path, '')).status).toBe(200);
  }
});
test('information service only exposes market reads and read-only MCP discovery and calls', async () => {
  for (const path of ['/v1/board','/v1/history/AAPL/stats','/v1/tickers/AAPL/passports','/v1/markets','/mcp']) {
    const method = path === '/mcp' ? 'POST' : 'GET';
    expect((await read(path, '192.0.2.1', method)).status).toBe(200);
    expect((await read(path, '192.0.2.2', method)).status).toBe(451);
    expect((await read(path, '', method)).status).toBe(503);
  }
  for (const path of ['/admin','/v1/build','/v1/build/sample','/v1/receipts/sample','/v1/attestation/typed-data']) {
    for (const method of ['GET','POST']) expect((await read(path, '192.0.2.1',method)).status).toBe(404);
  }
});
