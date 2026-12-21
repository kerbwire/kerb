import type { MiddlewareHandler } from 'hono';

type Profile = { CUSTOMER_ORIGIN_ENABLED?: boolean; DATA_ONLY: boolean; TESTER_MODE: boolean };
const host = 'trade.kerbfi.com';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const record = new RegExp('^/v1/(?:build/b_|receipts/rc_)' + uuid + '$');
const update = new RegExp('^/v1/build/b_' + uuid + '/(?:refresh|finalize|submission)$');

function customerMethod(url: URL) {
  const path = url.pathname;
  if (path === '/v1/eligibility' || path === '/v1/quote') {
    const fields = new Set(path === '/v1/eligibility' ? ['wallet'] : ['ticker', 'amount', 'side', 'slippageBps']);
    for (const key of url.searchParams.keys()) if (!fields.delete(key)) return null;
    return 'GET';
  }
  if (url.search) return null;
  if (path === '/v1/config' || path === '/v1/assets' || record.test(path)) return 'GET';
  if (path === '/v1/attestation/typed-data' || path === '/v1/build' || update.test(path)) return 'POST';
  return null;
}

/**
 * Install on /v1/* after edge authentication and geographic restrictions, before body parsing.
 * This only permits the two customer websites to read responses from the existing trade handlers.
 * Neither a preflight nor an Origin header establishes eligibility or permission to trade.
 */
export function customerOrigin(profile: () => Profile): MiddlewareHandler {
  return async (c, next) => {
    const { headers, method } = c.req.raw;
    const origin = headers.get('origin');
    const preflight = method === 'OPTIONS';
    if (!preflight && origin === null) return next();

    const url = new URL(c.req.url);
    // The origin connection may terminate TLS at the trusted reverse proxy.
    const secure = url.protocol === 'https:' || (url.protocol === 'http:' && headers.get('x-forwarded-proto') === 'https');
    const target = secure && url.host === host && (!headers.has('host') || headers.get('host') === host);
    if (!preflight && (origin === url.origin || (target && origin === 'https://trade.kerbfi.com'))) return next();

    c.header('Cache-Control', 'no-store');
    c.header('Vary', preflight ? 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers' : 'Origin', { append: true });
    const deny = () => c.json({ error: { code: 'ORIGIN_DENIED', message: 'Cross-origin request unavailable.' } }, 403);
    if (!target || (origin !== 'https://kerbfi.com' && origin !== 'https://www.kerbfi.com')) return deny();
    const settings = profile();
    if (settings.CUSTOMER_ORIGIN_ENABLED !== true || settings.DATA_ONLY !== false || settings.TESTER_MODE !== false) return deny();
    const allowed = customerMethod(url);
    if (!allowed || url.pathname !== c.req.path ||
        ['authorization', 'proxy-authorization', 'cookie', 'x-kerb-probe', 'access-control-request-private-network']
          .some(name => headers.has(name))) return deny();

    const requestedMethod = headers.get('access-control-request-method');
    const requestedHeaders = headers.get('access-control-request-headers')?.toLowerCase();
    if (preflight) {
      if (requestedMethod !== allowed || c.req.raw.body !== null ||
          requestedHeaders !== (allowed === 'POST' ? 'content-type' : undefined)) return deny();
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Methods', allowed);
      if (allowed === 'POST') c.header('Access-Control-Allow-Headers', 'Content-Type');
      return c.body(null, 204);
    }
    if (method !== allowed || requestedMethod !== null || requestedHeaders !== undefined) return deny();
    if (allowed === 'POST' && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers.get('content-type') ?? '')) return deny();

    // Preserve application errors (including rate limits and wallet refusals) as ordinary JSON.
    await next();
    const response = c.res.headers;
    response.set('Cache-Control', 'no-store');
    if (!response.get('vary')?.split(',').some(k => k.trim().toLowerCase() === 'origin')) response.append('Vary', 'Origin');
    // Deleting during Headers iteration can skip the following key.
    const obsolete: string[] = [];
    response.forEach((_, key) => {
      if (key.startsWith('access-control-')) obsolete.push(key);
    });
    for (const key of obsolete) response.delete(key);
    if (!response.has('location') && !response.has('set-cookie') &&
        /^application\/json(?:;|$)/i.test(response.get('content-type') ?? '')) {
      response.set('Access-Control-Allow-Origin', origin);
    }
  };
}
