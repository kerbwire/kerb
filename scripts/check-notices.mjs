/** Offline cross-check against the two lockfiles. No registry or live service access. */
import { readFileSync, lstatSync } from 'node:fs';
import { strict as assert } from 'node:assert';
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const inventory = name => JSON.parse(read('frontend/licenses/' + name + '-LICENSES.json'));
const web = inventory('PACKAGE');
const shared = inventory('SHARED');
const browserLock = Bun.YAML.parse(read('frontend/pnpm-lock.yaml'));
const serverLock = Bun.JSONC.parse(read('bun.lock'));
const id = item => item.package + '@' + item.version;
assert.deepEqual(web.map(id).sort(), Object.keys(browserLock.packages).sort(), 'Frontend license inventory is out of date');
const sharedNames = ['decimal.js', 'zod'];
assert.deepEqual(shared.map(v => v.package).sort(), sharedNames);
for (const name of sharedNames) {
  assert.equal(id(shared.find(row => row.package === name)), serverLock.packages[name][0]);
}
for (const row of [...web,...shared]) {
  const { license, notices } = row;
  assert.equal(typeof license, 'string', id(row));
  assert.ok(license.trim() && Array.isArray(notices), id(row));
  if (!notices.length) {
    assert.ok(['dlv@1.1.3', 'react-remove-scroll-bar@2.3.8'].includes(id(row)), 'Check upstream notices for ' + id(row));
    continue;
  }
  if (row.noticeSource) {
    assert.ok(/^@(esbuild|rollup)\//.test(row.package), id(row));
    const source = web.find(candidate => id(candidate) === row.noticeSource);
    assert.ok(source && source.version === row.version && source.license === license);
    assert.deepEqual(notices, source.notices);
  }
  for (const path of notices) {
    assert.match(path, /^licenses\/packages\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
    assert.ok(!path.split('/').includes('..') && lstatSync(new URL('frontend/' + path,root)).isFile(),path);
    assert.ok(read('frontend/' + path).trim(), path);
  }
}
console.log('Confirmed ' + web.length + ' browser lock entries and ' + shared.length + ' shared package records.');
