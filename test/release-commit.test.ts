import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { boundDigest, serverManifest } from '../src/api/release-commit';

test('only the same build and revision can claim a host-supplied image digest', () => {
  const commit = 'a'.repeat(40), built = '2026-12-21T03:00:00Z';
  const digest = 'sha256:' + 'f'.repeat(64);
  const binding = [commit, built, digest].join('@');
  expect(boundDigest(commit, built, binding)).toBe(digest);
  expect(boundDigest('b'.repeat(40), built, binding)).toBeNull();
  expect(boundDigest(commit, '2026-12-21T03:00:01Z', binding)).toBeNull();
  expect(boundDigest(null, built, binding)).toBeNull();
  expect(boundDigest(commit, null, binding)).toBeNull();
  expect(boundDigest(commit, built, binding + 'extra')).toBeNull();
  expect(boundDigest(commit, built, binding.slice(0, -1))).toBeNull();
});

test('the server manifest is sorted, covers nested source, and excludes local configuration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kerb-manifest-'));
  try {
    for (const sub of ['src/api','scripts','migrations']) mkdirSync(join(dir, sub), { recursive: true });
    const files = ['bun.lock','bunfig.toml','migrations/001.sql','package.json','scripts/check.ts','src/api/a.ts','tsconfig.json'];
    for (const file of files) writeFileSync(join(dir, file), 'example');
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    const hash = sha(files.map(f => sha('example') + '  ' + f + '\n').join(''));
    expect(serverManifest(dir)).toBe(hash);
    writeFileSync(join(dir, '.env'), 'LOCAL_ONLY=true');
    expect(serverManifest(dir)).toBe(hash);
    writeFileSync(join(dir, 'src/api/a.ts'), 'change');
    expect(serverManifest(dir)).not.toBe(hash);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
