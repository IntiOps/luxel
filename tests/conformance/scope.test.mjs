// The packages are published under one npm scope (owner decision 9, 2026-12-03). The scope they had
// before may appear only in the historical files of scripts/scope-history.txt; this fails on any
// other tracked text that holds it, in any spelling scripts/rename-scope.mjs knows, and when a
// manifest or a lockfile holds another version of the packages than the one being released.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { leftoverLines, NEW_SCOPE, OLD_SCOPE, SCOPED, scan, versionProblems } from '../../scripts/rename-scope.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const manifest = (dir) => JSON.parse(readFileSync(join(ROOT, 'packages', dir, 'package.json'), 'utf8'));

test('the old npm scope appears only in the historical files', () => {
  assert.deepEqual(scan(ROOT), []);
});

test('the check sees the old scope when it is there, and not the names that only look like it', () => {
  assert.deepEqual(leftoverLines(`import '${OLD_SCOPE}/ui';`), [1]);
  assert.deepEqual(leftoverLines(`join('node_modules', '${OLD_SCOPE}', 'ui')`), [1]);
  assert.deepEqual(leftoverLines(`first line\npkg:npm/${OLD_SCOPE.replace('@', '%40')}/ui`), [2]);
  assert.deepEqual(leftoverLines(`import('${OLD_SCOPE.replace('@', '\\x40')}/ui')`), [1]);
  assert.deepEqual(leftoverLines(`file:../packs/${OLD_SCOPE.slice(1)}-ui-0.1.0-beta.1.tgz`), [1]);
  assert.deepEqual(leftoverLines(`import '${NEW_SCOPE}/ui'; import '${OLD_SCOPE}-examples/app-template'; // create-luxel, /_luxel/event`), []);
});

test('the ten packages, every dependency on them in a tracked manifest and both lockfiles are at one version', () => {
  assert.deepEqual(versionProblems(ROOT), []);
});

test('the nine scoped packages are named under the scope, and the ten packages have one version', () => {
  for (const dir of SCOPED) assert.equal(manifest(dir).name, `${NEW_SCOPE}/${dir}`);
  assert.equal(manifest('create-luxel').name, 'create-luxel');
  const versions = new Set([...SCOPED, 'create-luxel'].map((dir) => manifest(dir).version));
  assert.equal(versions.size, 1, [...versions].join(', '));
  for (const dir of SCOPED) {
    for (const dep of Object.keys(manifest(dir).dependencies ?? {})) {
      if (dep.includes('luxel')) assert.ok(dep.startsWith(`${NEW_SCOPE}/`), `${dir} depends on ${dep}`);
    }
  }
});
