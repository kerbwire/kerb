import { isIP } from 'node:net';
import { knownRegion, SANCTIONED } from '../eligibility/rules';

const reads = /^\/v1\/(?:health|config|assets|quote|markets|board|eligibility|corporate-actions|depth\/[\w.-]+|history\/[\w.-]+(?:\/stats)?|tickers\/[\w.-]+\/passports|passports\/[\w.:%-]+)$/;
const site = /^\/(?:|docs|terms|privacy|dashboard(?:\/(?:compare|receipts|watchlist))?|(?:assets|media|logos|fonts)\/[\w.\/-]+)$/;
type Origin = (request: Request) => Response | Promise<Response>;

function deny(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status, headers: { 'cache-control': 'no-store' } });
}

/** Railway data service only. The origin runs in process without a separate listening port. */
export function informationEdge(origin: Origin, secret: string, locate: (ip: string) => string | undefined) {
  return async (request: Request) => {
    const { pathname } = new URL(request.url);
    const mcp = pathname === '/mcp' || pathname === '/mcp/';
    const api = reads.test(pathname);
    if (!(mcp ? request.method === 'POST' : (api || site.test(pathname)) && ['GET', 'HEAD'].includes(request.method))) {
      return deny(404, 'NOT_FOUND', 'Unknown public endpoint.');
    }
    const headers = new Headers();
    for (const name of ['accept', 'content-type', 'range', 'if-none-match', 'if-modified-since', 'mcp-protocol-version']) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    if ((api || mcp) && pathname !== '/v1/health') {
      // Railway terminates public traffic and sets X-Real-IP. No browser-supplied country is accepted.
      const ip = request.headers.get('x-real-ip')?.trim() || '';
      const country = isIP(ip) ? locate(ip) : undefined;
      if (!knownRegion(country)) return deny(503, 'LOCATION_UNKNOWN', 'Market data requires a recognized region.');
      if ((SANCTIONED as readonly string[]).includes(country)) return deny(451, 'REGION_BLOCKED', 'Market data unavailable in this region.');
      headers.set('cf-ipcountry', country);
      headers.set('cf-connecting-ip', ip);
    }
    headers.set('x-kerb-origin-token', secret);
    const response = await origin(new Request(request, { headers }));
    if (!api && !mcp && response.headers.get('content-type')?.includes('text/html')) response.headers.set('cache-control','no-cache');
    return response;
  };
}
