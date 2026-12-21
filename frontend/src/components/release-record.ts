import { createKerbClient } from '../../../src/client';

export const mirror = 'https://github.com/kerbwire/kerb-audit';
const site = 'https://kerbfi.com';
const digestPattern = /^[0-9a-f]{64}$/;
const limit = 8_000_000;
export const maxRecordBytes = 32_768;

export class ReleaseError extends Error {}

async function sha(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function input(message: string) { return new ReleaseError(message); }

function normalizeOrigin(origin: string) {
  return origin === 'https://www.kerbfi.com' ? site : origin;
}

/** The local record is never uploaded. Only the running site supplies URLs to fetch. */
export async function compareRelease(
  contents: string,
  signal: AbortSignal,
  read = fetch,
  origin = typeof window !== 'undefined' ? window.location.origin : site,
) {
  const invalid = 'Choose the original kerb-release.json file from the GitHub release.';
  if (contents.length > maxRecordBytes) throw input(invalid);
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(contents); } catch { throw input(invalid); }
  if (!raw || typeof raw !== 'object' || raw.site !== site || raw.profile !== 'comparison-only' ||
      raw.chainId !== 4663 || typeof raw.version !== 'string' || !/^v\d+\.\d+\.\d+$/.test(raw.version) ||
      typeof raw.commit !== 'string' || !/^[0-9a-f]{40}$/.test(raw.commit) ||
      typeof raw.serverSha256 !== 'string' || !digestPattern.test(raw.serverSha256) ||
      typeof raw.imageDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(raw.imageDigest) ||
      typeof raw.builtAt !== 'string' || !Number.isFinite(Date.parse(raw.builtAt)) ||
      !raw.browserSha256 || typeof raw.browserSha256 !== 'object' ||
      Array.isArray(raw.browserSha256)) throw input(invalid);
  const expected = raw.browserSha256 as Record<string, unknown>;
  const entries = Object.entries(expected);
  if (!Object.hasOwn(expected, '/')) throw input(invalid);
  if (entries.length > 21 || entries.some(([path, value]) =>
    (path !== '/' && !/^\/assets\/[A-Za-z0-9_-]+\.(?:js|css)$/.test(path)) ||
    typeof value !== 'string' || !digestPattern.test(value))) throw input(invalid);
  if (normalizeOrigin(origin) !== raw.site) {
    throw input(`Open this verification check on ${site} to compare against the published release record.`);
  }

  const local = Object.assign((resource: RequestInfo | URL, options?: RequestInit) =>
    read(resource, { ...options, method: 'GET', cache: 'no-store', redirect: 'error',
      credentials: 'omit', referrerPolicy: 'no-referrer', signal }), { preconnect: read.preconnect });
  const client = createKerbClient('', local);
  const [health, config] = await Promise.all([client.health(), client.config()]);
  if (health.commit !== raw.commit || health.version !== raw.version) {
    throw input('The release and the running version differ. Check the latest release and try again.');
  }
  if (!health.ok || health.mode !== 'data' || config.mode !== 'data' || config.routingEnabled ||
      config.testerMode || config.fee.recipient !== null || config.fee.bps !== 0 ||
      config.receiptSigner !== null || health.receiptSigner !== null ||
      health.chainId !== raw.chainId || config.chainId !== raw.chainId) {
    throw input('The service did not confirm the expected view-only settings.');
  }
  if (!health.staticSha256 || !health.staticFileCount || health.staticSha256 !== raw.staticSha256 ||
      health.staticFileCount !== raw.staticFileCount || health.serverSha256 !== raw.serverSha256 ||
      health.builtAt !== raw.builtAt || health.imageDigest !== raw.imageDigest) {
    throw input('The server build or reported image differs from the release record.');
  }
  async function checkFile(path: string) {
    const response = await local(path);
    if (!response.ok || Number(response.headers.get('content-length')) > limit) throw input('A browser file is unavailable.');
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > limit || await sha(bytes) !== expected[path]) {
      throw input('A served browser file differs from the release record. Refresh before comparing again.');
    }
    return bytes;
  }
  const html = new TextDecoder().decode(await checkFile('/'));
  const paths = new Set(Array.from(html.matchAll(/(?:src|href)="(\/assets\/[A-Za-z0-9_-]+\.(?:js|css))"/g), match => match[1]));
  if (!['.js','.css'].every(ext => [...paths].some(path => path.endsWith(ext))) ||
      paths.size + 1 !== entries.length || [...paths].some(path => !Object.hasOwn(expected, path))) {
    throw input('The release file list does not match the site.');
  }
  await Promise.all([...paths].map(checkFile));
  const last = await client.health();
  if (JSON.stringify(last) !== JSON.stringify(health)) throw input('The service changed while checking. Try again.');
  return { version: health.version, commit: health.commit, files: entries.length, total: health.staticFileCount };
}
