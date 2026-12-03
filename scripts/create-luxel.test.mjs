// create-luxel --packages <dir>: the tarballs are found by the names `npm pack` gives them, whatever
// the version is (a release or a prerelease such as 1.2.3-beta.1), and a missing one is refused.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '..');
const BIN = join(ROOT, 'packages', 'create-luxel', 'bin.mjs');
const DIRS = ['check', 'cli', 'compiler', 'gateway', 'protocol', 'runtime', 'server', 'ui'];
const nameOf = (dir) => JSON.parse(readFileSync(join(ROOT, 'packages', dir, 'package.json'), 'utf8')).name;
// What `npm pack` names the tarball of a scoped package: the scope without "@", a dash, the name.
const tarball = (dir, version) => `${nameOf(dir).replace('@', '').replace('/', '-')}-${version}.tgz`;

function create(version, { without, also = [] } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'create-luxel-test-'));
  const packs = join(work, 'packs');
  mkdirSync(packs);
  for (const dir of DIRS) if (dir !== without) for (const v of [version, ...also]) writeFileSync(join(packs, tarball(dir, v)), '');
  const run = spawnSync(process.execPath, [BIN, join(work, 'app'), '--packages', packs], { encoding: 'utf8', env: { ...process.env, LUXEL_PACKAGES: '' } });
  let manifest = null;
  if (run.status === 0) manifest = JSON.parse(readFileSync(join(work, 'app', 'package.json'), 'utf8'));
  rmSync(work, { recursive: true, force: true });
  return { run, manifest, packs };
}

for (const version of ['1.2.3', '1.2.3-beta.1']) {
  test(`create-luxel finds the tarballs of version ${version}`, () => {
    const { run, manifest, packs } = create(version);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(Object.keys(manifest.dependencies).sort(), DIRS.map(nameOf).sort());
    for (const dir of DIRS) {
      assert.equal(manifest.dependencies[nameOf(dir)], `file:${join(packs, tarball(dir, version))}`);
      assert.equal(manifest.overrides[nameOf(dir)], `$${nameOf(dir)}`);
    }
  });
}

test('create-luxel refuses a directory where one tarball is missing, and names the package', () => {
  const { run } = create('1.2.3-beta.1', { without: 'gateway' });
  assert.equal(run.status, 1);
  assert.ok(run.stderr.includes(`no tarball for ${nameOf('gateway')} in`), run.stderr);
});

test('with several versions of a package in the directory, create-luxel takes the highest by semver precedence', () => {
  // By name order 1.2.3-beta.10 sorts before 1.2.3-beta.2, and 1.10.0 before 1.9.0: precedence is not name order.
  const cases = [
    ['1.2.3', ['1.2.3-beta.1', '1.2.3-rc.1', '1.2.2']],
    ['1.2.3-beta.10', ['1.2.3-beta.2', '1.2.3-alpha', '1.2.3-beta']],
    ['1.10.0', ['1.9.0', '1.10.0-rc.1']],
    // Two numeric identifiers that are one value as a JavaScript number (2^53 and 2^53 + 1).
    // (the later identifier would decide, wrongly, if the two numbers compared equal).
    ['1.2.3-beta.9007199254740993.a', ['1.2.3-beta.9007199254740992.b', '1.2.3-beta.1']],
    ['9007199254740993.0.0-a', ['9007199254740992.0.0-b']],
  ];
  for (const [highest, also] of cases) {
    const { run, manifest, packs } = create(highest, { also });
    assert.equal(run.status, 0, run.stderr);
    for (const dir of DIRS) assert.equal(manifest.dependencies[nameOf(dir)], `file:${join(packs, tarball(dir, highest))}`, `${highest} among ${also.join(', ')}`);
  }
});

test('a file that is not a tarball of that package and version is not taken', () => {
  // Not a version at all, and versions that strict semver refuses (a leading zero in a numeric part).
  for (const bad of ['1.2', '1.2.3.4', '1.2.3-', '1.2.3-beta..1', 'x1.2.3', '01.2.4', '1.02.4', '1.2.3-beta.01', '1.2.3-01']) {
    const { run } = create(bad);
    assert.equal(run.status, 1, bad);
    assert.ok(run.stderr.includes(`ignored ${tarball(DIRS[0], bad)}`) && run.stderr.includes('not a tarball name with a valid version'), `${bad}: ${run.stderr}`);
  }
  // Next to a valid one, the invalid name is ignored (and named), not chosen: by name order it would come last.
  const { run, manifest, packs } = create('1.2.3', { also: ['1.2.3-beta.01', '9.09.9'] });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /ignored .*-9\.09\.9\.tgz/);
  for (const dir of DIRS) assert.equal(manifest.dependencies[nameOf(dir)], `file:${join(packs, tarball(dir, '1.2.3'))}`);
  // Valid identifiers that only look odd: a zero, letters after digits, a hyphen.
  for (const fine of ['1.2.3-0', '1.2.3-0a.x-1', '0.0.0']) assert.equal(create(fine).run.status, 0, fine);
});

test('without --packages, create-luxel pins every framework package to exactly its own version', () => {
  const work = mkdtempSync(join(tmpdir(), 'create-luxel-test-'));
  try {
    const run = spawnSync(process.execPath, [BIN, join(work, 'app')], { encoding: 'utf8', env: { ...process.env, LUXEL_PACKAGES: '' } });
    assert.equal(run.status, 0, run.stderr);
    const version = JSON.parse(readFileSync(join(ROOT, 'packages', 'create-luxel', 'package.json'), 'utf8')).version;
    const manifest = JSON.parse(readFileSync(join(work, 'app', 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys(manifest.dependencies).sort(), DIRS.map(nameOf).sort());
    // No range operator: `^1.2.3-beta.1` would also accept 1.2.3-beta.2.
    for (const dir of DIRS) assert.equal(manifest.dependencies[nameOf(dir)], version);
    for (const dir of DIRS) assert.equal(version, JSON.parse(readFileSync(join(ROOT, 'packages', dir, 'package.json'), 'utf8')).version, `${dir} has create-luxel's version`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
