import { isIP } from 'node:net';
import { originAuthenticated } from '../eligibility/gate';

const reads = /^\/v1\/(?:health|config|stats|assets|reference-catalog|quote|markets|board|eligibility|corporate-actions|marks\/[A-Za-z]+|depth\/[\w.-]+|history\/[\w.-]+(?:\/stats)?|tickers\/[\w.-]+\/passports|passports\/[\w.:%-]+)$/;
const site = /^\/(?:|docs|agents|terms|privacy|favicon\.(?:ico|svg)|apple-touch-icon\.png|og-image\.png|robots\.txt|sitemap\.xml|dashboard(?:\/(?:compare|receipts|watchlist|baskets|after-hours))?|(?:assets|media|logos|fonts)\/[\w./-]+)$/;
type Origin = (request: Request) => Response | Promise<Response>;

function deny(status: number, code: string, message: string) {
  return Response.json(
    { error: { code, message } },
    {
      status,
      headers: {
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'permissions-policy': 'camera=(), microphone=(), geolocation=()',
      },
    },
  );
}

function extractClientIp(headers: Headers, behindProxy: boolean): string {
  if (behindProxy) {
    const cf = headers.get('cf-connecting-ip')?.trim() ?? '';
    return isIP(cf) ? cf : '';
  }
  const xff = headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map((part) => part.trim()).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      if (isIP(parts[i])) return parts[i];
    }
  }
  const xReal = headers.get('x-real-ip');
  if (xReal && !xReal.includes(',')) {
    const candidate = xReal.trim();
    if (isIP(candidate)) return candidate;
  }
  return '';
}

/** Railway data service only. The origin runs in process without a separate listening port. */
export function informationEdge(origin: Origin, secret: string, behindProxy: boolean) {
  return async (request: Request) => {
    const url = new URL(request.url);
    const { pathname } = url;
    const ai = pathname === '/v1/ai' && !url.search;
    const mcp = pathname === '/mcp' || pathname === '/mcp/';
    const api = ai || reads.test(pathname);
    if (!(mcp || ai ? request.method === 'POST' : (api || site.test(pathname)) && ['GET', 'HEAD'].includes(request.method))) {
      return deny(404, 'NOT_FOUND', 'Unknown public endpoint.');
    }
    const health = pathname === '/v1/health';
    if (behindProxy && !health && !originAuthenticated(request.headers)) {
      return deny(401, 'UNAUTHORIZED', 'Origin authentication required.');
    }
    const headers = new Headers();
    const forward = mcp || ai
      ? ['accept', 'content-type', 'range', 'if-none-match', 'if-modified-since', 'mcp-protocol-version', 'origin']
      : ['accept', 'content-type', 'range', 'if-none-match', 'if-modified-since', 'mcp-protocol-version'];
    for (const name of forward) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    // Cloudflare owns country policy. Only authenticated proxy requests may supply location.
    if (!health && (api || mcp)) {
      const ip = extractClientIp(request.headers, behindProxy);
      if (ip) headers.set('cf-connecting-ip', ip);
      const country = behindProxy && request.headers.get('cf-ipcountry');
      if (country) headers.set('cf-ipcountry', country);
    }
    headers.set('x-kerb-origin-token', secret);
    // On direct Railway ingress, TLS ends before the comparison server. Only
    // restore HTTPS for our two sites. The app still checks the exact Origin.
    const httpsIngress = behindProxy || (request.headers.get('x-forwarded-proto') === 'https'
      && (!request.headers.has('host') || request.headers.get('host') === url.host));
    if (ai && httpsIngress && url.protocol === 'http:' && ['kerbfi.com', 'www.kerbfi.com'].includes(url.host)) {
      url.protocol = 'https:';
    }
    const response = await origin(ai ? new Request(url, {
      method: 'POST', headers, body: request.body, signal: request.signal,
    }) : new Request(request, { headers }));
    if (!api && !mcp && response.headers.get('content-type')?.includes('text/html')) response.headers.set('cache-control','no-cache');
    return response;
  };
}
