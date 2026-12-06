// Offline release checks. After `npx tsc -b`, run:
// node --test --test-isolation=none docs/release/release-metadata.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { COMPILER_VERSION } from '../../packages/compiler/dist/src/index.js';

const root = resolve(import.meta.dirname, '../..');
const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const packages = readdirSync(join(root, 'packages')).map((dir) => `packages/${dir}`);
const manifests = new Map(packages.map((path) => [path, readJson(`${path}/package.json`)]));
const version = manifests.get('packages/create-luxel').version;

test('published packages, the compiler and the workspace lock entries agree on the release', () => {
  const lock = readJson('package-lock.json');
  assert.equal(COMPILER_VERSION, version);
  for (const [path, manifest] of manifests) {
    assert.equal(manifest.version, version, manifest.name);
    assert.equal(lock.packages[path].version, version, path);
    assert.deepEqual(lock.packages[path].dependencies, manifest.dependencies, path);
  }
});

test('the checked-in SBOM is reproducible and includes every published workspace', (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, '.sbom-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const generated = join(dir, 'sbom.cdx.json');
  execFileSync(process.execPath, ['scripts/sbom.mjs', '--out', generated], { cwd: root, stdio: 'inherit' });
  assert.equal(readFileSync(generated, 'utf8'), readFileSync(join(root, 'docs/security/sbom.cdx.json'), 'utf8'));

  const sbom = readJson('docs/security/sbom.cdx.json');
  assert.equal(sbom.metadata.component.version, version);
  for (const [path, { name }] of manifests) {
    const component = sbom.components.find((entry) =>
      entry.properties?.some((property) => property.name === 'luxel:workspace' && property.value === path),
    );
    assert.equal(component?.name, name, path);
    assert.equal(component.version, version, path);
    assert.equal(component.purl, `pkg:npm/${name.replace('@', '%40')}@${version}`, path);
  }
});

test('create-luxel pins generated framework dependencies to the release', (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, '.scaffold-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, 'app');
  execFileSync(process.execPath, ['packages/create-luxel/bin.mjs', app], {
    cwd: root,
    env: { ...process.env, LUXEL_PACKAGES: '' },
    stdio: 'inherit',
  });
  const { dependencies, overrides } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  assert.ok(Object.keys(dependencies).length > 0);
  for (const [name, pin] of Object.entries(dependencies)) {
    assert.equal(pin, version, name);
    assert.equal(overrides[name], `$${name}`, name);
  }
});

test('guide files pass the secret-exposure pattern', () => {
  const guide = join(root, 'docs/guide');
  const pattern = /\b(?:password|passwd|secret|api[_-]?key)\s*[=:]\s*["']?[^\s"'<>]{6,}/i;
  for (const file of readdirSync(guide, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const text = readFileSync(join(file.parentPath, file.name), 'utf8');
    assert.doesNotMatch(text, pattern, file.name);
  }
});
