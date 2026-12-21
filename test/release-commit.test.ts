import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { boundDigest, serverManifest, staticManifest } from '../src/api/release-commit';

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

test('the browser manifest covers each asset, including media and deferred modules, by path and content', () => {
  const dist = mkdtempSync(join(tmpdir(), 'kerb-assets-'));
  try {
    for (const dir of ['assets','media']) mkdirSync(join(dist, dir));
    expect(() => staticManifest(dist)).toThrow(/entry point/);
    const files = ['assets/deferred.js', 'index.html', 'media/movie.mp4'];
    for (const file of files) writeFileSync(join(dist,file), 'sample');
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    const expected = sha(files.map(f => sha('sample') + '  ' + f + '\n').join(''));
    expect(staticManifest(dist)).toEqual({ staticFileCount: 3, staticSha256: expected });
    writeFileSync(join(dist,'media/movie.mp4'), 'changed');
    expect(staticManifest(dist).staticSha256).not.toBe(expected);
    writeFileSync(join(dist,'media/movie.mp4'), 'sample');
    writeFileSync(join(dist,'assets/extra.js'), 'sample');
    expect(staticManifest(dist).staticFileCount).toBe(4);
    expect(staticManifest(dist).staticSha256).not.toBe(expected);
  } finally { rmSync(dist, { recursive: true, force: true }); }
});
