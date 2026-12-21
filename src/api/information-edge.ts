import { isIP } from 'node:net';
import { originAuthenticated } from '../eligibility/gate';

const reads = /^\/v1\/(?:health|config|assets|reference-catalog|quote|markets|board|eligibility|corporate-actions|depth\/[\w.-]+|history\/[\w.-]+(?:\/stats)?|tickers\/[\w.-]+\/passports|passports\/[\w.:%-]+)$/;
const site = /^\/(?:|docs|terms|privacy|dashboard(?:\/(?:compare|receipts|watchlist))?|(?:assets|media|logos|fonts)\/[\w./-]+)$/;
type Origin = (request: Request) => Response | Promise<Response>;

function deny(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status, headers: { 'cache-control': 'no-store' } });
}

/** Railway data service only. The origin runs in process without a separate listening port. */
export function informationEdge(origin: Origin, secret: string, behindProxy: boolean) {
  return async (request: Request) => {
    const { pathname } = new URL(request.url);
    const mcp = pathname === '/mcp' || pathname === '/mcp/';
    const api = reads.test(pathname);
    if (!(mcp ? request.method === 'POST' : (api || site.test(pathname)) && ['GET', 'HEAD'].includes(request.method))) {
      return deny(404, 'NOT_FOUND', 'Unknown public endpoint.');
    }
    const health = pathname === '/v1/health';
    if (behindProxy && !health && !originAuthenticated(request.headers)) {
      return deny(401, 'UNAUTHORIZED', 'Origin authentication required.');
    }
    const headers = new Headers();
    for (const name of ['accept', 'content-type', 'range', 'if-none-match', 'if-modified-since', 'mcp-protocol-version']) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    // Cloudflare owns country policy. Only authenticated proxy requests may supply location.
    if (!health && (api || mcp)) {
      const ip = request.headers.get(behindProxy ? 'cf-connecting-ip' : 'x-real-ip')?.trim() || '';
      if (isIP(ip)) headers.set('cf-connecting-ip', ip);
      const country = behindProxy && request.headers.get('cf-ipcountry');
      if (country) headers.set('cf-ipcountry', country);
    }
    headers.set('x-kerb-origin-token', secret);
    const response = await origin(new Request(request, { headers }));
    if (!api && !mcp && response.headers.get('content-type')?.includes('text/html')) response.headers.set('cache-control','no-cache');
    return response;
  };
}
