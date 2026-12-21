import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

/** Hash only shipped source and dependency inputs, never runtime secrets or customer data. */
export function serverManifest(root: string): string {
  const files = ['bun.lock', 'bunfig.toml', 'package.json', 'tsconfig.json'];
  for (const dir of ['src', 'scripts', 'migrations']) {
    for (const entry of readdirSync(join(root, dir), { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      if (!entry.isFile()) throw new Error('Unexpected release file type');
      const relative = join(entry.parentPath, entry.name).slice(root.length + 1);
      files.push(relative);
    }
  }
  const manifest = createHash('sha256');
  for (const name of files.sort()) {
    const sum = createHash('sha256').update(readFileSync(join(root, name))).digest('hex');
    manifest.update(sum + '  ' + name + '\n');
  }
  return manifest.digest('hex');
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
export const buildEvidence = {
  builtAt,
  imageDigest: boundDigest(buildCommit, builtAt, process.env.KERB_IMAGE_BINDING),
  serverSha256: buildCommit ? serverManifest(fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '')) : null,
};
