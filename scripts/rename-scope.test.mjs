// scripts/rename-scope.mjs: what each rule rewrites, what it leaves, that a second pass changes
// nothing, and what the final checks refuse. (This file holds the old scope on purpose: it is in
// scripts/scope-history.txt.)
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { compareVersions, historyOf, kindOf, leftoverLines, lockProblems, NEW_VERSION, renameManifest, renameText, SCOPED, satisfies, scan, versionProblems } from './rename-scope.mjs';

const HERE = resolve(import.meta.dirname);
const rename = (text, path = 'docs/x.md') => renameText(path, text).text;
/** Text rules, then the parsed-manifest step: what the script does to a package.json. */
const manifestAfter = (path, text) => renameManifest(path, renameText(path, text).text);

test('the scope is renamed in every spelling', () => {
  const cases = [
    ["import { View } from '@luxel/ui';", "import { View } from '@luxel-framework/ui';"],
    ['"@luxel/protocol": "file:../protocol"', '"@luxel-framework/protocol": "file:../protocol"'],
    ['npm run bundle -w @luxel/runtime', 'npm run bundle -w @luxel-framework/runtime'],
    ['const P = /^@luxel\\/ui(\\/jsx-runtime)?$/;', 'const P = /^@luxel-framework\\/ui(\\/jsx-runtime)?$/;'],
    ["join(dir, 'node_modules', '@luxel', 'gateway')", "join(dir, 'node_modules', '@luxel-framework', 'gateway')"],
    ['the npm organization @luxel, each package', 'the npm organization @luxel-framework, each package'],
    ['published as `@luxel/*` and', 'published as `@luxel-framework/*` and'],
    ['[`@luxel/${pkg}`, `$@luxel/${pkg}`]', '[`@luxel-framework/${pkg}`, `$@luxel-framework/${pkg}`]'],
    ['"purl": "pkg:npm/%40luxel/check@1.0.0"', '"purl": "pkg:npm/%40luxel-framework/check@1.0.0"'],
    ['node_modules/@luxel/gateway/dist/src/cli.js', 'node_modules/@luxel-framework/gateway/dist/src/cli.js'],
  ];
  for (const [from, to] of cases) {
    assert.equal(rename(from), to);
    assert.equal(rename(to), to, `a second pass changes nothing: ${to}`);
    assert.deepEqual(leftoverLines(to), []);
    assert.deepEqual(leftoverLines(from), [1], `the scan sees: ${from}`);
  }
});

test('an escaped spelling of the old scope is reported, not rewritten', () => {
  for (const text of ["import('\\x40luxel/ui')", "import('\\u0040luxel/ui')", "import('\\u{40}luxel/ui')", "import('\\u{0040}luxel/ui')", 'npmjs.com/package/%40LUXEL%2Fui']) {
    assert.deepEqual(leftoverLines(text), [1], text);
  }
  assert.equal(rename("import('\\x40luxel/ui')"), "import('\\x40luxel/ui')");
  assert.deepEqual(leftoverLines("import('\\x40luxel-framework/ui'); '\\u0040luxel-examples/app-template'"), []);
});

test('tarball names follow the scope and the version, whatever version they name', () => {
  const cases = [
    ['npm install .packs/luxel-postgres-0.1.0.tgz pg', 'npm install .packs/luxel-framework-postgres-0.1.0-beta.2.tgz pg'],
    ['"file:../packs/luxel-ui-0.1.0-beta.1.tgz"', '"file:../packs/luxel-framework-ui-0.1.0-beta.2.tgz"'],
    ['packs/luxel-ui-0.1.0-beta.0.tgz and packs/luxel-cli-2.3.4-rc.1.x.tgz', 'packs/luxel-framework-ui-0.1.0-beta.2.tgz and packs/luxel-framework-cli-0.1.0-beta.2.tgz'],
    ['packs/luxel-framework-ui-0.1.0.tgz', 'packs/luxel-framework-ui-0.1.0-beta.2.tgz'],
    ['.packs/luxel-*.tgz and .packs/create-luxel-0.1.0.tgz', '.packs/luxel-framework-*.tgz and .packs/create-luxel-0.1.0-beta.2.tgz'],
    ['npm publish "packs/luxel-${pkg}-${version}.tgz"', 'npm publish "packs/luxel-framework-${pkg}-${version}.tgz"'],
    ['npm publish "packs/luxel-runtime-${version}.tgz" packs/luxel-ui-<v>.tgz', 'npm publish "packs/luxel-framework-runtime-${version}.tgz" packs/luxel-framework-ui-<v>.tgz'],
    ['npm publish "packs/create-luxel-${version}.tgz"', 'npm publish "packs/create-luxel-${version}.tgz"'],
  ];
  for (const [from, to] of cases) {
    assert.equal(rename(from), to);
    assert.equal(rename(to), to);
    assert.deepEqual(leftoverLines(to), [], to);
  }
  // The scan refuses a tarball of one of the nine packages under the old scope, at any version.
  for (const left of ['file:../packs/luxel-ui-0.1.0-beta.1.tgz', 'packs/luxel-gateway-9.9.9.tgz', 'packs/luxel-runtime-${version}.tgz', 'luxel-check-latest.tgz']) {
    assert.deepEqual(leftoverLines(left), [1], left);
  }
  for (const fine of ['dist/luxel-core.3973d6ba74c7.js', 'luxel-server-only: no', 'create-luxel-0.1.0-beta.1.tgz', 'my-luxel-ui-1.0.0.tgz', 'luxel-uikit-1.0.0.tgz']) {
    assert.deepEqual(leftoverLines(fine), [], fine);
  }
});

test('a manifest of the ten packages gets the version as data, in any layout', () => {
  const pretty = '{\n  "name": "@luxel/runtime",\n  "version": "0.1.0",\n  "dependencies": {\n    "@luxel/protocol": "file:../protocol",\n    "x": "0.1.0"\n  }\n}\n';
  const done = manifestAfter('packages/runtime/package.json', pretty);
  assert.equal(done.text, '{\n  "name": "@luxel-framework/runtime",\n  "version": "0.1.0-beta.2",\n  "dependencies": {\n    "@luxel-framework/protocol": "file:../protocol",\n    "x": "0.1.0"\n  }\n}\n');
  assert.equal(done.how, 'serialized');
  assert.equal(manifestAfter('packages/runtime/package.json', done.text).text, done.text, 'a second pass changes nothing');
  // One line, tabs, no final newline, another version: none of them is a text pattern's business.
  assert.equal(manifestAfter('packages/ui/package.json', '{"name":"@luxel/ui","version":"0.1.0"}').text, '{"name":"@luxel-framework/ui","version":"0.1.0-beta.2"}');
  assert.equal(manifestAfter('packages/ui/package.json', '{\n\t"name": "@luxel/ui",\n\t"version": "0.0.9"\n}').text, '{\n\t"name": "@luxel-framework/ui",\n\t"version": "0.1.0-beta.2"\n}');
  assert.equal(manifestAfter('packages/create-luxel/package.json', '{\n  "name": "create-luxel",\n  "version": "0.1.0"\n}\n').text, '{\n  "name": "create-luxel",\n  "version": "0.1.0-beta.2"\n}\n');
  // A layout JSON.stringify does not write (an inline array): the value is replaced where it is.
  const inline = '{\n  "name": "@luxel/cli",\n  "version": "0.1.0",\n  "files": ["dist", "README.md"],\n  "config": { "version": "0.1.0" }\n}\n';
  const edited = manifestAfter('packages/cli/package.json', inline);
  assert.equal(edited.how, 'reformatted', 'two "version": "0.1.0" in the file: replacing in place would also change the nested one, so the file is rewritten');
  assert.deepEqual(JSON.parse(edited.text), { name: '@luxel-framework/cli', version: '0.1.0-beta.2', files: ['dist', 'README.md'], config: { version: '0.1.0' } });
  const inline2 = '{\n  "name": "@luxel/cli",\n  "version": "0.1.0",\n  "files": ["dist", "README.md"]\n}\n';
  const edited2 = manifestAfter('packages/cli/package.json', inline2);
  assert.equal(edited2.how, 'edited');
  assert.equal(edited2.text, '{\n  "name": "@luxel-framework/cli",\n  "version": "0.1.0-beta.2",\n  "files": ["dist", "README.md"]\n}\n');
  // Another manifest's version is its own: the template app, an example, the root.
  for (const path of ['packages/create-luxel/template/package.json', 'examples/03-luxel/package.json', 'package.json']) {
    assert.equal(manifestAfter(path, '{\n  "name": "luxel-app",\n  "version": "0.1.0"\n}\n').text, '{\n  "name": "luxel-app",\n  "version": "0.1.0"\n}\n');
  }
});

test('a dependency on one of the ten packages is set as data: the operator stays, the template pins', () => {
  const app = (deps) => `${JSON.stringify({ name: 'app', version: '0.1.0', dependencies: deps }, null, 2)}\n`;
  const after = (path, deps) => JSON.parse(manifestAfter(path, app(deps)).text).dependencies;
  assert.deepEqual(
    after('examples/x/package.json', { '@luxel/ui': '0.1.0', '@luxel/cli': '=0.1.0', '@luxel/server': '^0.1.0', '@luxel/check': '~0.1.0', '@luxel/gateway': '>=0.1.0', '@luxel/runtime': '^0.1.0-beta.0', 'create-luxel': '0.0.9', other: '0.1.0', '@luxel-examples/app-template': '*' }),
    { '@luxel-framework/ui': '0.1.0-beta.2', '@luxel-framework/cli': '=0.1.0-beta.2', '@luxel-framework/server': '^0.1.0-beta.2', '@luxel-framework/check': '~0.1.0-beta.2', '@luxel-framework/gateway': '>=0.1.0-beta.2', '@luxel-framework/runtime': '^0.1.0-beta.2', 'create-luxel': '0.1.0-beta.2', other: '0.1.0', '@luxel-examples/app-template': '*' },
  );
  // Local specs stay; one that names a tarball follows the tarball's name.
  assert.deepEqual(after('examples/x/package.json', { '@luxel/ui': 'file:../../packages/ui', '@luxel/cli': 'workspace:^', '@luxel/server': 'file:../packs/luxel-server-0.1.0.tgz' }), {
    '@luxel-framework/ui': 'file:../../packages/ui',
    '@luxel-framework/cli': 'workspace:^',
    '@luxel-framework/server': 'file:../packs/luxel-framework-server-0.1.0-beta.2.tgz',
  });
  // The template's entries are exact versions (owner decision 13), whatever operator they had.
  assert.deepEqual(after('packages/create-luxel/template/package.json', { '@luxel/ui': '^0.1.0', '@luxel/cli': '~0.1.0-beta.1' }), { '@luxel-framework/ui': '0.1.0-beta.2', '@luxel-framework/cli': '0.1.0-beta.2' });
  // peerDependencies, devDependencies, optionalDependencies and a plain version in overrides too.
  const all = JSON.parse(manifestAfter('x/package.json', JSON.stringify({ peerDependencies: { '@luxel/ui': '^0.1.0' }, devDependencies: { '@luxel/cli': '0.1.0' }, optionalDependencies: { '@luxel/postgres': '0.1.0' }, overrides: { '@luxel/ui': '0.1.0', '@luxel/cli': '$@luxel/cli' } })).text);
  assert.deepEqual(all, { peerDependencies: { '@luxel-framework/ui': '^0.1.0-beta.2' }, devDependencies: { '@luxel-framework/cli': '0.1.0-beta.2' }, optionalDependencies: { '@luxel-framework/postgres': '0.1.0-beta.2' }, overrides: { '@luxel-framework/ui': '0.1.0-beta.2', '@luxel-framework/cli': '$@luxel-framework/cli' } });
  // A form of range the script does not know is left as it is (the final check refuses it).
  assert.deepEqual(after('examples/x/package.json', { '@luxel/ui': '0.1.x', '@luxel/cli': '>=0.1.0 <0.2.0', '@luxel/server': 'latest' }), { '@luxel-framework/ui': '0.1.x', '@luxel-framework/cli': '>=0.1.0 <0.2.0', '@luxel-framework/server': 'latest' });
});

test('versions written in text next to a package name, and the two constants', () => {
  const cases = [
    ["{ '@luxel/gateway': '0.1.0', 'fake-dep': '1.0.0' }", "{ '@luxel-framework/gateway': '0.1.0-beta.2', 'fake-dep': '1.0.0' }"],
    ["{ '@luxel/gateway': '=0.1.0', '@luxel/ui': '>=0.1.0' }", "{ '@luxel-framework/gateway': '=0.1.0-beta.2', '@luxel-framework/ui': '>=0.1.0-beta.2' }"],
    ['npm view @luxel/runtime@0.1.0 dist.attestations', 'npm view @luxel-framework/runtime@0.1.0-beta.2 dist.attestations'],
    ['npm deprecate @luxel/<pkg>@0.1.0 "<reason>" and release 0.1.1', 'npm deprecate @luxel-framework/<pkg>@0.1.0-beta.2 "<reason>" and release 0.1.1'],
    ['describes `@luxel/compiler` 0.1.0 and VSA 0.9', 'describes `@luxel-framework/compiler` 0.1.0-beta.2 and VSA 0.9'],
    ['npm install create-luxel@^0.1.0', 'npm install create-luxel@^0.1.0-beta.2'],
  ];
  for (const [from, to] of cases) {
    assert.equal(rename(from, 'docs/x.md'), to);
    assert.equal(rename(to, 'docs/x.md'), to);
  }
  assert.equal(rename("export const COMPILER_VERSION = '0.1.0';", 'packages/compiler/src/build.ts'), "export const COMPILER_VERSION = '0.1.0-beta.2';");
  assert.equal(rename("export const COMPILER_VERSION = '0.1.0';", 'packages/other/src/build.ts'), "export const COMPILER_VERSION = '0.1.0';");
  // The changelog's versions are the release texts': only the scope changes there.
  assert.equal(rename('`@luxel/ui` 0.1.0', 'CHANGELOG.md'), '`@luxel-framework/ui` 0.1.0');
});

test('what is not the scope or the package version stays as it is', () => {
  const kept = [
    'npm create luxel@latest my-app',
    'create-luxel my-app --packages <dir>',
    'POST /_luxel/event',
    'dist/luxel-core.3973d6ba74c7.js and dist/luxel-*.js',
    "import '@luxel-examples/app-template/styles.css';",
    'luxel@intiops.dev signs the tag; luxel-authors@users.noreply.github.com is the author',
    "export const PROTOCOL_VERSION = '0.9.0';",
    '"manifestVersion": "0.1.0",',
    "assert.ok(protocolCompatible('0.1.0', '0.1.7'));",
    '## [0.1.0] - 2026-12-01',
    'git tag -s v0.1.0 -m "Luxel 0.1.0"',
    'start: "luxel-host luxel.config.json", data-luxel-zone, .luxel/build.json',
    '@luxel-framework/ui@0.1.0-beta.1 and @luxel-framework/ui@0.1.0-beta.2 and @luxel-framework/ui@0.1.01',
  ];
  for (const text of kept) {
    assert.equal(rename(text), text);
    assert.deepEqual(leftoverLines(text), []);
  }
});

test('a kept literal stays as it is, and the rest of the file is renamed', () => {
  const keep = ['formerly `@luxel/ui`'];
  const text = 'Install `@luxel/ui` (formerly `@luxel/ui`).\n';
  const done = renameText('README.md', text, keep);
  assert.equal(done.text, 'Install `@luxel-framework/ui` (formerly `@luxel/ui`).\n');
  assert.deepEqual(done.counts, { scope: 1 });
  assert.equal(renameText('README.md', done.text, keep).text, done.text);
  assert.deepEqual(leftoverLines(done.text, keep), []);
  assert.deepEqual(leftoverLines(done.text), [1]);
});

test('semver precedence and the ranges the version check knows', () => {
  assert.ok(compareVersions('0.1.0-beta.1', '0.1.0') < 0);
  assert.ok(compareVersions('0.1.0-beta.10', '0.1.0-beta.2') > 0);
  assert.ok(compareVersions('0.1.0-beta.9007199254740993', '0.1.0-beta.9007199254740992') > 0);
  assert.equal(compareVersions('0.1.0-beta.1', '0.1.0-beta.1'), 0);
  assert.equal(compareVersions('0.1', '0.1.0'), null);
  const yes = ['0.1.0-beta.2', '=0.1.0-beta.2', '^0.1.0-beta.2', '~0.1.0-beta.2', '>=0.1.0-beta.2', '^0.1.0-beta.0', '>=0.1.0-alpha'];
  const no = ['0.1.0', '^0.1.0', '~0.1.0', '>=0.1.0', '^0.1.0-beta.3', '^0.0.9', '>=0.0.9', '~0.0.9-beta.1', '^1.0.0-beta.1'];
  for (const range of yes) assert.equal(satisfies(NEW_VERSION, range), true, range);
  for (const range of no) assert.equal(satisfies(NEW_VERSION, range), false, range);
  for (const range of ['*', '', '0.1.x', '>=0.1.0 <0.2.0', '^0.1.0 || ^0.2.0', 'latest', 'beta', 'github:IntiOps/luxel', '<0.2.0', '>0.0.1']) assert.equal(satisfies(NEW_VERSION, range), null, range);
  assert.equal(satisfies('1.4.0', '^1.2.3'), true);
  assert.equal(satisfies('2.0.0', '^1.2.3'), false);
  assert.equal(satisfies('0.2.1', '^0.2.0'), true);
  assert.equal(satisfies('0.3.0', '^0.2.0'), false);
  assert.equal(satisfies('1.2.9', '~1.2.3'), true);
  assert.equal(satisfies('1.3.0', '~1.2.3'), false);
});

/** A small repository shaped like this one, renamed: the ten packages, an app, the list. */
function tree(t) {
  // The real path of the temporary directory: where it is itself a link (macOS: /var -> /private/var), the copy of
  // the script started from the linked path does not see itself as the entry point and exits 0 having done nothing.
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'rename-scope-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  const write = (path, content) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
  };
  git('init', '-q');
  write('scripts/scope-history.txt', '# history\ndocs/sprints/**\nscripts/**\n');
  for (const file of ['rename-scope.mjs', 'rename-to-luxel.mjs']) cpSync(join(HERE, file), join(dir, 'scripts', file));
  for (const name of SCOPED) write(`packages/${name}/package.json`, { name: `@luxel-framework/${name}`, version: NEW_VERSION, ...(name === 'runtime' ? { dependencies: { '@luxel-framework/protocol': 'file:../protocol' } } : {}) });
  write('packages/create-luxel/package.json', { name: 'create-luxel', version: NEW_VERSION });
  write('packages/create-luxel/template/package.json', { name: 'luxel-app', version: '0.1.0', dependencies: {} });
  write('app/package.json', { name: 'app', version: '1.0.0', dependencies: { '@luxel-framework/ui': '^0.1.0-beta.1', 'create-luxel': NEW_VERSION } });
  write('docs/sprints/report.md', 'measured with `@luxel/runtime` 0.1.0, from packs/luxel-runtime-0.1.0.tgz\n');
  write('docs/guide.md', 'install `@luxel-framework/ui`\n');
  const track = () => git('add', '-A');
  track();
  const run = (...args) => spawnSync(process.execPath, [join(dir, 'scripts', 'rename-scope.mjs'), ...args], { encoding: 'utf8' });
  return { dir, write, track, run, git };
}

test('the scan reports the old scope left in a tracked file, and not in a historical or untracked one', (t) => {
  const { dir, write, track } = tree(t);
  assert.deepEqual(scan(dir), []);
  write('untracked.md', '@luxel/ui\n');
  write('docs/guide.md', 'line one\ninstall `@luxel/ui`\nand `@luxel-framework/ui`\nfrom packs/luxel-ui-0.1.0-beta.1.tgz\n');
  track();
  // (untracked.md was added by `git add -A`: remove it from the index to keep it untracked)
  execFileSync('git', ['rm', '-q', '--cached', 'untracked.md'], { cwd: dir });
  assert.deepEqual(scan(dir), ['docs/guide.md:2', 'docs/guide.md:4']);
  writeFileSync(join(dir, 'docs', 'guide.md'), rename(readFileSync(join(dir, 'docs', 'guide.md'), 'utf8')));
  assert.deepEqual(scan(dir), []);
});

test('the version check: the ten manifests, every dependency on them, forms it does not know', (t) => {
  const { dir, write, run } = tree(t);
  assert.deepEqual(versionProblems(dir, { locks: false }), []);
  assert.equal(run('--check', '--no-lock').status, 0);
  write('packages/ui/package.json', { name: '@luxel-framework/ui', version: '0.1.0' });
  write('app/package.json', { name: 'app', dependencies: { '@luxel-framework/ui': '^0.1.0', '@luxel-framework/cli': '0.1.x', '@luxel-framework/server': 'file:../packs/luxel-framework-server-0.1.0.tgz', '@luxel-framework/check': 'file:../packages/check' }, peerDependencies: { 'create-luxel': '>=0.2.0' } });
  write('packages/create-luxel/template/package.json', { name: 'luxel-app', dependencies: { '@luxel-framework/ui': '^0.1.0-beta.1' } });
  const found = versionProblems(dir, { locks: false });
  assert.equal(found.length, 6, found.join('\n'));
  assert.match(found[0], /^packages\/ui\/package\.json: the version is 0\.1\.0, not 0\.1\.0-beta\.2$/);
  assert.ok(found.some((f) => /app\/package\.json: dependencies\["@luxel-framework\/ui"\] = "\^0\.1\.0" is not satisfied by/.test(f)));
  assert.ok(found.some((f) => /dependencies\["@luxel-framework\/cli"\] = "0\.1\.x" is a form of range this script does not know/.test(f)));
  assert.ok(found.some((f) => /dependencies\["@luxel-framework\/server"\] = .* names a tarball that is not of/.test(f)));
  assert.ok(found.some((f) => /peerDependencies\["create-luxel"\] = ">=0\.2\.0" is not satisfied by/.test(f)));
  assert.ok(found.some((f) => /template\/package\.json: dependencies\["@luxel-framework\/ui"\] = "\^0\.1\.0-beta\.1" must be exactly/.test(f)));
  const check = run('--check', '--no-lock');
  assert.equal(check.status, 1);
  assert.match(check.stderr, /6 place\(s\) are not at 0\.1\.0-beta\.2/);
  // The script itself repairs what it knows how to write, and still fails on the form it does not know.
  const apply = run('--no-lock');
  assert.equal(apply.status, 1);
  assert.deepEqual(versionProblems(dir, { locks: false }).map((f) => f.replace(/ = .*/, '')), ['app/package.json: dependencies["@luxel-framework/cli"]']);
  assert.equal(JSON.parse(readFileSync(join(dir, 'packages/create-luxel/template/package.json'), 'utf8')).dependencies['@luxel-framework/ui'], NEW_VERSION);
  assert.equal(JSON.parse(readFileSync(join(dir, 'app/package.json'), 'utf8')).peerDependencies['create-luxel'], '>=0.1.0-beta.2');
});

test('a lockfile must record the manifests as they are: names, versions and specs, the root entry too', (t) => {
  const { dir, write, track } = tree(t);
  write('package.json', { name: 'root', workspaces: ['packages/*'], devDependencies: { typescript: '^7.0.2' } });
  const lock = (change = () => {}) => {
    const packages = { '': { name: 'root', workspaces: ['packages/*'], devDependencies: { typescript: '^7.0.2' } }, 'node_modules/typescript': { version: '7.0.2' } };
    for (const name of SCOPED) {
      packages[`node_modules/@luxel-framework/${name}`] = { resolved: `packages/${name}`, link: true };
      packages[`packages/${name}`] = { name: `@luxel-framework/${name}`, version: NEW_VERSION, ...(name === 'runtime' ? { dependencies: { '@luxel-framework/protocol': 'file:../protocol' } } : {}) };
    }
    packages['node_modules/create-luxel'] = { resolved: 'packages/create-luxel', link: true };
    packages['packages/create-luxel'] = { version: NEW_VERSION };
    const out = change(packages) ?? packages;
    write('package-lock.json', { name: 'root', lockfileVersion: 3, packages: out });
    track();
    return lockProblems(dir, '.').join('\n');
  };
  assert.equal(lock(), '');
  assert.match(lock((p) => {
      p['packages/ui'].version = '0.1.0';
    }), /"packages\/ui" has version 0\.1\.0, its manifest 0\.1\.0-beta\.2/);
  assert.match(lock((p) => {
      p['packages/ui'].name = '@luxel/ui';
    }), /"packages\/ui" is named @luxel\/ui/);
  // The same dependency name with another spec: comparing names alone would accept it.
  assert.match(lock((p) => {
      p['packages/runtime'].dependencies = { '@luxel-framework/protocol': '0.1.0' };
    }), /"packages\/runtime" records other dependencies than its manifest/);
  assert.match(lock((p) => {
      p[''].devDependencies = { typescript: '^6.0.0' };
    }), /"" records other devDependencies than its manifest/);
  // A workspace package without a record, and without its node_modules record.
  assert.match(lock((p) => {
      delete p['packages/create-luxel'];
    }), /the workspace package packages\/create-luxel has no record/);
  assert.match(lock((p) => {
      delete p['node_modules/create-luxel'];
    }), /create-luxel is a dependency in this tree and the lockfile has no node_modules record for it/);
  assert.match(lock((p) => {
      delete p['node_modules/@luxel-framework/protocol'];
    }), /@luxel-framework\/protocol is a dependency in this tree and the lockfile has no node_modules record/);
  // No records at all: nothing to compare is not "nothing wrong".
  for (const empty of [{}, null, [], 'x', { 'node_modules/typescript': { version: '7.0.2' } }]) {
    write('package-lock.json', { name: 'root', lockfileVersion: 3, packages: empty });
    assert.match(lockProblems(dir, '.').join('\n'), /package-lock\.json has no package records/, JSON.stringify(empty));
  }
  write('package-lock.json', '{ not json');
  assert.deepEqual(lockProblems(dir, '.'), ['package-lock.json is not valid JSON']);
  // A copy of one of the ten below node_modules at another version, a link that leads nowhere.
  assert.match(lock((p) => {
      p['node_modules/@luxel-framework/ui'] = { version: '0.1.0', resolved: 'https://registry.npmjs.org/x.tgz' };
    }), /"node_modules\/@luxel-framework\/ui" \(@luxel-framework\/ui\) is at 0\.1\.0, not 0\.1\.0-beta\.2/);
  assert.match(lock((p) => {
      p['node_modules/app/node_modules/@luxel-framework/ui'] = { version: '0.1.0' };
    }), /"node_modules\/app\/node_modules\/@luxel-framework\/ui" \(@luxel-framework\/ui\) is at 0\.1\.0/);
  assert.match(lock((p) => {
      p['node_modules/alias'] = { name: 'create-luxel', version: '0.0.9' };
    }), /"node_modules\/alias" \(create-luxel\) is at 0\.0\.9/);
  assert.match(lock((p) => {
      p['node_modules/@luxel-framework/ui'] = { resolved: 'packages/gone', link: true };
    }), /is a link to "packages\/gone", which the lockfile does not record/);
  assert.equal(lock((p) => {
      p['node_modules/@luxel-framework/ui'] = { version: NEW_VERSION };
    }), '', 'a copy at the target version is fine');
});

test('a second lockfile (a workspace beside the packages) is held to the same check, and the script fails on it', (t) => {
  const { dir, write, track, run } = tree(t);
  write('package.json', { name: 'root', workspaces: ['packages/*'] });
  const rootPackages = { '': { name: 'root', workspaces: ['packages/*'] } };
  for (const name of [...SCOPED, 'create-luxel']) {
    const full = name === 'create-luxel' ? name : `@luxel-framework/${name}`;
    rootPackages[`node_modules/${full}`] = { resolved: `packages/${name}`, link: true };
    rootPackages[`packages/${name}`] = { name: full, version: NEW_VERSION, ...(name === 'runtime' ? { dependencies: { '@luxel-framework/protocol': 'file:../protocol' } } : {}) };
  }
  write('package-lock.json', { lockfileVersion: 3, packages: rootPackages });
  write('examples/package.json', { name: 'lab', workspaces: ['one'] });
  write('examples/one/package.json', { name: 'one', version: '1.0.0', dependencies: { '@luxel-framework/ui': 'file:../../packages/ui' } });
  const good = {
    '': { name: 'lab', workspaces: ['one'] },
    one: { name: 'one', version: '1.0.0', dependencies: { '@luxel-framework/ui': 'file:../../packages/ui' } },
    'node_modules/one': { resolved: 'one', link: true },
    '../packages/ui': { name: '@luxel-framework/ui', version: NEW_VERSION },
    'node_modules/@luxel-framework/ui': { resolved: '../packages/ui', link: true },
  };
  const lab = (packages) => {
    write('examples/package-lock.json', { lockfileVersion: 3, packages });
    track();
    return lockProblems(dir, 'examples').join('\n');
  };
  assert.equal(lab(good), '');
  assert.equal(run('--check').status, 0);
  assert.match(lab({}), /examples\/package-lock\.json has no package records/);
  const empty = run('--check');
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /examples\/package-lock\.json has no package records/);
  assert.match(lab({ ...good, '../packages/ui': { name: '@luxel-framework/ui', version: '0.1.0' } }), /"\.\.\/packages\/ui" has version 0\.1\.0, its manifest 0\.1\.0-beta\.2/);
  assert.match(lab({ ...good, 'node_modules/@luxel-framework/ui': { version: '0.1.0' } }), /"node_modules\/@luxel-framework\/ui" \(@luxel-framework\/ui\) is at 0\.1\.0/);
  const { 'node_modules/@luxel-framework/ui': _gone, ...without } = good;
  assert.match(lab(without), /@luxel-framework\/ui is a dependency in this tree and the lockfile has no node_modules record for it/);
  const { one: _one, ...noMember } = good;
  assert.match(lab(noMember), /the workspace package examples\/one has no record/);
});

test('overrides are walked at any depth: values on the ten are set and checked, `name@range` keys checked', (t) => {
  const nested = { name: 'app', overrides: { 'some-parent': { '@luxel/ui': '0.1.0', deeper: { '@luxel/cli@^0.1.0': { '.': '^0.1.0', other: '0.1.0' } } }, '@luxel/server': { '.': '0.1.0', '@luxel/protocol': '$@luxel/protocol' }, 'create-luxel': '~0.1.0', left: '0.1.0' } };
  const done = JSON.parse(manifestAfter('app/package.json', `${JSON.stringify(nested, null, 2)}\n`).text);
  assert.deepEqual(done.overrides, {
    'some-parent': { '@luxel-framework/ui': NEW_VERSION, deeper: { '@luxel-framework/cli@^0.1.0': { '.': `^${NEW_VERSION}`, other: '0.1.0' } } },
    '@luxel-framework/server': { '.': NEW_VERSION, '@luxel-framework/protocol': '$@luxel-framework/protocol' },
    'create-luxel': `~${NEW_VERSION}`,
    left: '0.1.0',
  });
  const { dir, write, track } = tree(t);
  write('app/package.json', { name: 'app', overrides: { 'some-parent': { '@luxel-framework/ui': '0.1.0', deeper: { '@luxel-framework/cli@^0.1.0': { '.': NEW_VERSION }, '@luxel-framework/check@>=0.1.0-beta.1': { '.': 'latest' } } } } });
  track();
  const found = versionProblems(dir, { locks: false });
  assert.equal(found.length, 3, found.join('\n'));
  assert.ok(found.some((f) => /overrides\["some-parent"\]\["@luxel-framework\/ui"\] = "0\.1\.0" is not satisfied by/.test(f)), found.join('\n'));
  assert.ok(found.some((f) => /the key overrides\["some-parent"\]\["deeper"\]\["@luxel-framework\/cli@\^0\.1\.0"\] selects versions that 0\.1\.0-beta\.2 is not one of/.test(f)), found.join('\n'));
  assert.ok(found.some((f) => /\["@luxel-framework\/check@>=0\.1\.0-beta\.1"\]\["\."\] = "latest" is a form of range this script does not know/.test(f)), found.join('\n'));
});

test('a symbolic link is never followed: what it points to is neither read nor written', (t) => {
  const { dir, track, run } = tree(t);
  const outside = mkdtempSync(join(tmpdir(), 'rename-scope-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'notes.md'), 'import `@luxel/ui`\n');
  mkdirSync(join(outside, 'linked'));
  writeFileSync(join(outside, 'linked', 'inner.md'), 'import `@luxel/ui`\n');
  symlinkSync(join(outside, 'notes.md'), join(dir, 'docs', 'link.md'));
  track();
  assert.equal(kindOf(dir, 'docs/link.md'), 'symlink');
  assert.equal(kindOf(dir, 'docs/guide.md'), 'file');
  const done = run('--no-lock');
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /1 symbolic link\(s\) not followed: docs\/link\.md/);
  assert.equal(readFileSync(join(outside, 'notes.md'), 'utf8'), 'import `@luxel/ui`\n', 'the file outside the checkout is untouched');
  // A tracked file reached through a directory that is a link: its real location is another one.
  execFileSync('git', ['add', '-A'], { cwd: dir });
  mkdirSync(join(dir, 'vendor'));
  writeFileSync(join(dir, 'vendor', 'inner.md'), 'import `@luxel/ui`\n');
  execFileSync('git', ['add', 'vendor/inner.md'], { cwd: dir });
  rmSync(join(dir, 'vendor'), { recursive: true });
  symlinkSync(join(outside, 'linked'), join(dir, 'vendor'));
  assert.equal(kindOf(dir, 'vendor/inner.md'), 'outside');
  const refused = run('--no-lock');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /1 tracked path\(s\) are reached through a link[^\n]*\n {2}vendor\/inner\.md/);
  assert.equal(readFileSync(join(outside, 'linked', 'inner.md'), 'utf8'), 'import `@luxel/ui`\n', 'not written through the linked directory');
});

test('a lockfile or a manifest that is a symbolic link is a finding: its target is not read', (t) => {
  const { dir, track, run, write } = tree(t);
  const outside = mkdtempSync(join(tmpdir(), 'rename-scope-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  // A lockfile elsewhere that would pass, and a manifest elsewhere that would pass.
  writeFileSync(join(outside, 'lock.json'), JSON.stringify({ packages: { '': { name: 'root' } } }));
  writeFileSync(join(outside, 'ui.json'), JSON.stringify({ name: '@luxel-framework/ui', version: NEW_VERSION }));
  write('package.json', { name: 'root' });
  symlinkSync(join(outside, 'lock.json'), join(dir, 'package-lock.json'));
  track();
  assert.deepEqual(lockProblems(dir, '.'), ['package-lock.json is a symbolic link: it is not read']);
  rmSync(join(dir, 'packages', 'ui', 'package.json'));
  symlinkSync(join(outside, 'ui.json'), join(dir, 'packages', 'ui', 'package.json'));
  track();
  const found = versionProblems(dir, { locks: true });
  assert.ok(found.includes('packages/ui/package.json is a symbolic link: it is not read'), found.join('\n'));
  assert.ok(found.includes('package-lock.json is a symbolic link: it is not read'), found.join('\n'));
  const check = run('--check');
  assert.equal(check.status, 1);
  assert.match(check.stderr, /packages\/ui\/package\.json is a symbolic link: it is not read/);
  // The list of historical files itself is read only as a regular file.
  rmSync(join(dir, 'scripts', 'scope-history.txt'));
  symlinkSync(join(outside, 'lock.json'), join(dir, 'scripts', 'scope-history.txt'));
  const refused = run('--check');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /scope-history\.txt is not a regular file of this repository/);
});

// The suffix keeps these manifests out of the host repository's version check.
function releaseTree(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(HERE, 'fixtures/version-check'), dir, { recursive: true });
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.fixture')) continue;
    renameSync(join(entry.parentPath, entry.name), join(entry.parentPath, entry.name.slice(0, -'.fixture'.length)));
  }
  execFileSync('git', ['init', '-q'], { cwd: dir });
  mkdirSync(join(dir, 'scripts'));
  writeFileSync(join(dir, 'scripts/scope-history.txt'), '# history\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  return dir;
}

test('the version check accepts a release from the manifests and both lockfiles', (t) => {
  assert.deepEqual(versionProblems(releaseTree(t)), []);
});

test('the version check rejects a package that disagrees with the release', (t) => {
  const dir = releaseTree(t);
  writeFileSync(join(dir, 'packages/ui/package.json'), JSON.stringify({ name: '@luxel-framework/ui', version: NEW_VERSION }));
  assert.ok(versionProblems(dir).includes(`packages/ui/package.json: the version is ${NEW_VERSION}, not 9.9.9-test.1`));
});

test('the version check rejects a resolved lockfile entry from another release', (t) => {
  const dir = releaseTree(t);
  const path = join(dir, 'examples/package-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  lock.packages['node_modules/@luxel-framework/ui'].version = NEW_VERSION;
  writeFileSync(path, JSON.stringify(lock));
  assert.deepEqual(versionProblems(dir), [
    `examples/package-lock.json: "node_modules/@luxel-framework/ui" (@luxel-framework/ui) is at ${NEW_VERSION}, not 9.9.9-test.1`,
  ]);
});

test('the version check rejects a dependency pinned to another release', (t) => {
  const dir = releaseTree(t);
  const path = 'packages/create-luxel/template/package.json';
  const manifest = JSON.parse(readFileSync(join(dir, path), 'utf8'));
  manifest.dependencies['@luxel-framework/ui'] = NEW_VERSION;
  writeFileSync(join(dir, path), JSON.stringify(manifest));
  assert.deepEqual(versionProblems(dir), [
    `${path}: dependencies["@luxel-framework/ui"] = "${NEW_VERSION}" must be exactly 9.9.9-test.1`,
  ]);
});

test('the version check rejects a release whose reference manifest is missing or unreadable (review A2)', (t) => {
  const missing = releaseTree(t);
  execFileSync('git', ['rm', '-q', '-f', 'packages/runtime/package.json'], { cwd: missing });
  const found = versionProblems(missing);
  assert.equal(found.length, 1, found.join('\n'));
  assert.match(found[0], /^packages\/runtime\/package\.json /);
  const malformed = releaseTree(t);
  writeFileSync(join(malformed, 'packages/runtime/package.json'), '{ "name": "@luxel-framework/runtime", ');
  const bad = versionProblems(malformed);
  assert.equal(bad.length, 1, bad.join('\n'));
  assert.match(bad[0], /^packages\/runtime\/package\.json /);
  const invalid = releaseTree(t);
  writeFileSync(join(invalid, 'packages/runtime/package.json'), JSON.stringify({ name: '@luxel-framework/runtime', version: 'latest' }));
  assert.deepEqual(versionProblems(invalid), ['packages/runtime/package.json: the release version "latest" is invalid']);
  // Leading zeroes and forms the release workflow does not accept are refused too, even when the whole tree agrees (review A2c).
  for (const bad of ['09.9.9-test.1', '9.09.9', '9.9.09', '9.9.9-test.01', '9.9.9-rc', '9.9.9+build.1', '9.9']) {
    const tree = releaseTree(t);
    writeFileSync(join(tree, 'packages/runtime/package.json'), JSON.stringify({ name: '@luxel-framework/runtime', version: bad }));
    assert.deepEqual(versionProblems(tree), [`packages/runtime/package.json: the release version ${JSON.stringify(bad)} is invalid`], bad);
  }
});

test('the version check rejects a release whose lockfile is missing (review A2)', (t) => {
  for (const lock of ['package-lock.json', 'examples/package-lock.json']) {
    const dir = releaseTree(t);
    execFileSync('git', ['rm', '-q', '-f', lock], { cwd: dir });
    assert.deepEqual(versionProblems(dir).filter((f) => f.startsWith(`${lock}:`)), [
      `${lock}: missing (both workspaces' lockfiles are required)`,
    ]);
  }
  // A workspace removed whole (its manifest and its lockfile) does not drop out of the check (review A2b).
  const whole = releaseTree(t);
  execFileSync('git', ['rm', '-q', '-f', 'examples/package.json', 'examples/package-lock.json'], { cwd: whole });
  assert.ok(versionProblems(whole).includes(`examples/package-lock.json: missing (both workspaces' lockfiles are required)`));
  // The control: with both lockfiles, the same tree has no problem.
  assert.deepEqual(versionProblems(releaseTree(t)), []);
});

test('a migration of the repository leaves the version check fixture as it is (review A2d)', () => {
  const ROOT_DIR = join(HERE, '..');
  const history = historyOf(ROOT_DIR);
  for (const entry of readdirSync(join(HERE, 'fixtures/version-check'), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = relative(ROOT_DIR, join(entry.parentPath, entry.name)).split(sep).join('/');
    assert.ok(history.isWhole(path), `${path} is rewritten by the migration`);
  }
});

test('the version check rejects a lockfile link of one of the ten that leads to another package (review A2e)', (t) => {
  const dir = releaseTree(t);
  const path = join(dir, 'examples/package-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  lock.packages['node_modules/@luxel-framework/ui'] = { link: true, resolved: '' };
  writeFileSync(path, JSON.stringify(lock));
  assert.ok(
    versionProblems(dir).some((f) => f.startsWith('examples/package-lock.json: "node_modules/@luxel-framework/ui" (@luxel-framework/ui) is a link to ""')),
    versionProblems(dir).join('\n'),
  );
});

test('the version check rejects two lockfile links of the ten swapped through their recorded names (review A2f)', (t) => {
  const dir = releaseTree(t);
  const path = join(dir, 'package-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  lock.packages['node_modules/@luxel-framework/ui'] = { name: '@luxel-framework/runtime', link: true, resolved: 'packages/runtime' };
  lock.packages['node_modules/@luxel-framework/runtime'] = { name: '@luxel-framework/ui', link: true, resolved: 'packages/ui' };
  writeFileSync(path, JSON.stringify(lock));
  const found = versionProblems(dir);
  assert.ok(found.includes('package-lock.json: "node_modules/@luxel-framework/ui" is installed as @luxel-framework/ui and records the name @luxel-framework/runtime'), found.join('\n'));
  assert.ok(found.includes('package-lock.json: "node_modules/@luxel-framework/runtime" is installed as @luxel-framework/runtime and records the name @luxel-framework/ui'), found.join('\n'));
});

test('the version check rejects a direct dependency on one of the ten recorded only below another package (review A2g)', (t) => {
  const dir = releaseTree(t);
  const path = join(dir, 'examples/package-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  lock.packages['node_modules/unrelated/node_modules/@luxel-framework/ui'] = lock.packages['node_modules/@luxel-framework/ui'];
  delete lock.packages['node_modules/@luxel-framework/ui'];
  writeFileSync(path, JSON.stringify(lock));
  assert.ok(
    versionProblems(dir).includes('examples/package-lock.json: @luxel-framework/ui is a dependency in this tree and the lockfile has no node_modules record for it'),
    versionProblems(dir).join('\n'),
  );
});

test('a lockfile key that is an inherited property name is not a record (review A2h)', (t) => {
  const dir = releaseTree(t);
  mkdirSync(join(dir, 'examples/constructor'));
  writeFileSync(join(dir, 'examples/constructor/package.json'), JSON.stringify({ name: '@luxel-framework/ui', version: '1.0.0' }));
  execFileSync('git', ['add', 'examples/constructor/package.json'], { cwd: dir });
  const path = join(dir, 'examples/package-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  lock.packages['node_modules/@luxel-framework/ui'] = { link: true, resolved: 'constructor' };
  writeFileSync(path, JSON.stringify(lock));
  assert.ok(
    versionProblems(dir).includes('examples/package-lock.json: "node_modules/@luxel-framework/ui" (@luxel-framework/ui) is a link to "constructor", which the lockfile does not record'),
    versionProblems(dir).join('\n'),
  );
});

test('a lockfile link of one of the ten to a same-name package at another version is a finding (review A2i)', (t) => {
  const dir = releaseTree(t);
  mkdirSync(join(dir, 'examples/local-ui'));
  writeFileSync(join(dir, 'examples/local-ui/package.json'), JSON.stringify({ name: '@luxel-framework/ui', version: '1.0.0' }));
  execFileSync('git', ['add', 'examples/local-ui/package.json'], { cwd: dir });
  const path = join(dir, 'examples/package-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  lock.packages['local-ui'] = { name: '@luxel-framework/ui', version: '9.9.9-test.1' };
  lock.packages['node_modules/@luxel-framework/ui'] = { link: true, resolved: 'local-ui' };
  writeFileSync(path, JSON.stringify(lock));
  const found = versionProblems(dir);
  assert.ok(found.includes('examples/package-lock.json: "local-ui" has version 9.9.9-test.1, its manifest 1.0.0'), found.join('\n'));
  // The record agreeing with the manifest at 1.0.0 is caught as one of the ten at another version.
  lock.packages['local-ui'].version = '1.0.0';
  writeFileSync(path, JSON.stringify(lock));
  assert.ok(versionProblems(dir).includes('examples/package-lock.json: "local-ui" (@luxel-framework/ui) is at 1.0.0, not 9.9.9-test.1'), versionProblems(dir).join('\n'));
});

test('a lockfile copy of one of the ten resolved from a tarball of another release is a finding (review A2j)', (t) => {
  const dir = releaseTree(t);
  const path = join(dir, 'examples/package-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  const key = Object.keys(lock.packages).find((k) => k.endsWith('node_modules/@luxel-framework/cli'));
  // The controls: resolved from the release's own tarball (packed, or the registry's), no finding.
  for (const resolved of ['file:../packs/luxel-framework-cli-9.9.9-test.1.tgz', 'file:luxel-framework-cli-9.9.9-test.1.tgz', 'https://registry.npmjs.org/@luxel-framework/cli/-/cli-9.9.9-test.1.tgz']) {
    lock.packages[key].resolved = resolved;
    writeFileSync(path, JSON.stringify(lock));
    assert.deepEqual(versionProblems(dir), [], resolved);
  }
  for (const resolved of ['file:../packs/luxel-framework-cli-1.0.0.tgz', 'https://registry.example/luxel-framework-cli-1.0.0.tgz?download=1', 'https://registry.example/luxel-framework-cli-1.0.0.tgz#9.9.9-test.1.tgz?', 'git+https://example/cli.git', 'file:../packages/cli', 'https://x/luxel-framework-cli-1.0.0.tgz#-9.9.9-test.1.tgz', 'file:../packs/luxel-framework-ui-9.9.9-test.1.tgz', 'https://registry.example/@luxel-framework/cli/-/old-cli-9.9.9-test.1.tgz', 'https://registry.example/@luxel-framework/cli/-/cli-1.0.0:cli-9.9.9-test.1.tgz', 'file:old:luxel-framework-cli-9.9.9-test.1.tgz']) {
    lock.packages[key].resolved = resolved;
    writeFileSync(path, JSON.stringify(lock));
    assert.deepEqual(versionProblems(dir), [
      `examples/package-lock.json: "${key}" (@luxel-framework/cli) is resolved from ${JSON.stringify(resolved)}, not a tarball of 9.9.9-test.1`,
    ], resolved);
  }
});

test('a local tarball dependency on one of the ten must name that package\'s own tarball at the release (review A2m)', (t) => {
  const dir = releaseTree(t);
  const path = 'packages/create-luxel/template/package.json';
  const manifest = JSON.parse(readFileSync(join(dir, path), 'utf8'));
  // The control: the package's own tarball at the release.
  manifest.dependencies['@luxel-framework/ui'] = 'file:./luxel-framework-ui-9.9.9-test.1.tgz';
  writeFileSync(join(dir, path), JSON.stringify(manifest));
  assert.deepEqual(versionProblems(dir), []);
  for (const spec of ['file:./ui-1.0.0:luxel-framework-ui-9.9.9-test.1.tgz', 'file:./luxel-framework-cli-9.9.9-test.1.tgz', 'file:./luxel-framework-ui-1.0.0.tgz', 'file:./luxel-framework-ui-1.0.0.TGZ', 'file:./luxel-framework-ui-1.0.0.tar.gz', 'file:./luxel-framework-ui-1.0.0.tar', 'file:./luxel-framework-ui-9.9.9-test.1.TGZ']) {
    manifest.dependencies['@luxel-framework/ui'] = spec;
    writeFileSync(join(dir, path), JSON.stringify(manifest));
    const found = versionProblems(dir);
    assert.ok(found.includes(`${path}: dependencies["@luxel-framework/ui"] = ${JSON.stringify(spec)} names a tarball that is not of 9.9.9-test.1 under @luxel-framework`), `${spec}\n${found.join('\n')}`);
  }
});

test('a local directory dependency on one of the ten must be that package\'s own directory (review A2o)', (t) => {
  const dir = releaseTree(t);
  const path = 'packages/create-luxel/template/package.json';
  mkdirSync(join(dir, 'packages/create-luxel/template/old-ui'));
  writeFileSync(join(dir, 'packages/create-luxel/template/old-ui/package.json'), JSON.stringify({ name: '@luxel-framework/ui', version: '1.0.0' }));
  execFileSync('git', ['add', 'packages/create-luxel/template/old-ui/package.json'], { cwd: dir });
  const manifest = JSON.parse(readFileSync(join(dir, path), 'utf8'));
  // The control: the package's own directory, written relative to the manifest.
  manifest.dependencies['@luxel-framework/ui'] = 'file:../../ui';
  writeFileSync(join(dir, path), JSON.stringify(manifest));
  assert.deepEqual(versionProblems(dir), []);
  for (const spec of ['file:./old-ui', 'link:./old-ui', 'file:../../runtime', 'file:/packages/ui', 'file://packages/ui', 'file:~/packages/ui', 'file:C:/packages/ui', 'file:..\\..\\ui', 'file:']) {
    manifest.dependencies['@luxel-framework/ui'] = spec;
    writeFileSync(join(dir, path), JSON.stringify(manifest));
    assert.ok(versionProblems(dir).includes(`${path}: dependencies["@luxel-framework/ui"] = ${JSON.stringify(spec)} is a local directory that is not packages/ui`), `${spec}\n${versionProblems(dir).join('\n')}`);
  }
});

test('a lockfile record key or link target outside the repository is a finding (review A2q)', (t) => {
  for (const target of ['/packages/ui', '../../elsewhere/ui', '~/ui', 'C:/ui', 'packages\\ui']) {
    const dir = releaseTree(t);
    const path = join(dir, 'package-lock.json');
    const lock = JSON.parse(readFileSync(path, 'utf8'));
    lock.packages[target] = { ...lock.packages['packages/ui'] };
    lock.packages['node_modules/@luxel-framework/ui'] = { link: true, resolved: target };
    writeFileSync(path, JSON.stringify(lock));
    const found = versionProblems(dir);
    assert.ok(found.includes(`package-lock.json: "${target}" is not a path inside the repository`), `${target}\n${found.join('\n')}`);
    assert.ok(found.includes(`package-lock.json: "node_modules/@luxel-framework/ui" (@luxel-framework/ui) is a link to ${JSON.stringify(target)}, which is not a path inside the repository`), `${target}\n${found.join('\n')}`);
  }
});

test('an npm alias of one of the ten in a manifest is held to the release version (review A2q)', (t) => {
  const dir = releaseTree(t);
  const path = 'packages/create-luxel/template/package.json';
  const manifest = JSON.parse(readFileSync(join(dir, path), 'utf8'));
  // The control: an alias at exactly the release.
  manifest.dependencies['ui-compat'] = 'npm:@luxel-framework/ui@9.9.9-test.1';
  writeFileSync(join(dir, path), JSON.stringify(manifest));
  assert.deepEqual(versionProblems(dir), []);
  for (const [spec, reason] of [
    ['npm:@luxel-framework/ui@1.0.0', 'must be exactly 9.9.9-test.1'],
    ['npm:@luxel-framework/ui', 'names no version'],
    ['npm:create-luxel@^1.0.0', 'must be exactly 9.9.9-test.1'],
  ]) {
    manifest.dependencies['ui-compat'] = spec;
    writeFileSync(join(dir, path), JSON.stringify(manifest));
    const name = spec.slice(4).replace(/@[^@]*$/, '').replace(/^npm:/, '') || spec;
    const found = versionProblems(dir);
    assert.ok(found.some((f) => f.startsWith(`${path}: dependencies["ui-compat"] = ${JSON.stringify(spec)} (an alias of `) && f.endsWith(reason)), `${spec} ${name}\n${found.join('\n')}`);
  }
});
