import { readFileSync } from 'node:fs';

function readBuildCommit(): string | null {
  try {
    const commit = readFileSync(new URL('../../.release-commit', import.meta.url), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(commit)) return commit;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; // Source checkouts have no image stamp.
  }
  throw new Error('Invalid image release stamp');
}

export const buildCommit = readBuildCommit();
