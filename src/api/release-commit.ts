import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pkg from '../../package.json';

function stamp(name: string, format: RegExp): string | null {
  try {
    const value = readFileSync(new URL('../../' + name, import.meta.url), 'utf8').trim();
    if (format.test(value)) return value;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  throw new Error('Invalid image release stamp');
}

function pathsUnder(root: string, directory: string): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(join(root, directory), { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) throw new Error('Unexpected release file type');
    const name = join(entry.parentPath, entry.name).slice(root.length + 1);
    if (/\r|\n/.test(name)) throw new Error('Invalid release path');
    paths.push(name);
  }
  return paths;
}

function manifestOf(root: string, files: string[]): string {
  const manifest = createHash('sha256');
  for (const name of files.sort()) {
    const sum = createHash('sha256').update(readFileSync(join(root, name))).digest('hex');
    manifest.update(sum + '  ' + name + '\n');
  }
  return manifest.digest('hex');
}

/** Hash only shipped source and dependency inputs, never runtime secrets or customer data. */
export function serverManifest(root: string): string {
  const files = ['bun.lock', 'bunfig.toml', 'package.json', 'tsconfig.json'];
  for (const directory of ['src', 'scripts', 'migrations']) files.push(...pathsUnder(root, directory));
  return manifestOf(root, files);
}

/** Computed once at startup. The public endpoint reports only a count and a digest. */
export function staticManifest(dist: string) {
  const files = pathsUnder(dist, '.');
  if (!files.includes('index.html')) throw new Error('Missing application entry point');
  return { staticFileCount: files.length, staticSha256: manifestOf(dist, files) };
}

// The host supplies the OCI digest after building. Ignore an old binding on any subsequent build.
export function boundDigest(commit: string | null, built: string | null, binding?: string) {
  if (!commit || !built || !binding) return null;
  const prefix = commit + '@' + built + '@';
  if (!binding.startsWith(prefix)) return null;
  const digest = binding.slice(prefix.length);
  return /^sha256:[0-9a-f]{64}$/.test(digest) && digest.length === 71 ? digest : null;
}

export const buildCommit = stamp('.release-commit', /^[0-9a-f]{40}$/);
const builtAt = stamp('.release-built-at', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
const root = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
const dist = join(root, 'frontend', 'dist');
export const buildEvidence = {
  version: buildCommit ? 'v' + pkg.version : null,
  ...(buildCommit && existsSync(dist) ? staticManifest(dist) : { staticFileCount: null, staticSha256: null }),
  builtAt,
  imageDigest: boundDigest(buildCommit, builtAt, process.env.KERB_IMAGE_BINDING),
  serverSha256: buildCommit ? serverManifest(root) : null,
};
