import assert from 'node:assert/strict';
import { appendFileSync, cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { before, after, test } from 'node:test';
import { CLASSIC, ROOT } from '../helpers/template-app.mjs';
import { CLI_PATH, HOST_PATH, SIGUSR1, command, installFixture, signFixture, success, viewEnv } from './provenance-fixture.mjs';

let root;
let tools;
let pristine;
let publicKey;
before(async () => {
  root = mkdtempSync(join(tmpdir(), 'luxel-tree-verify-'));
  tools = join(root, 'tools');
  pristine = join(root, 'pristine');
  cpSync(CLASSIC, pristine, { recursive: true });
  cpSync(join(ROOT, 'package-lock.json'), join(pristine, 'package-lock.json'));
  await installFixture(tools, ['cli', 'ui'].map((name) => `@luxel-framework/${name}`));
  cpSync(join(tools, 'node_modules'), join(pristine, 'node_modules'), { recursive: true });
  appendFileSync(join(pristine, 'server/bindings.mjs'), "\nconsole.log('tree test bindings ran');\n");
  success(command([join(tools, CLI_PATH), 'build'], pristine));
  publicKey = signFixture(tools, pristine);
});
after(() => { if (root) rmSync(root, { recursive: true, force: true }); });

const verify = (app, extra = {}) => command([join(tools, CLI_PATH), 'verify'], app, { LUXEL_PROVENANCE_KEYS: publicKey, ...extra });
function fixture(t) {
  const parent = mkdtempSync(join(root, 'case-'));
  const app = join(parent, 'app');
  cpSync(pristine, app, { recursive: true });
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  success(verify(app));
  return app;
}

test('A8: verify ignores host environment and permissions and never runs bindings', () => {
  const result = verify(pristine, { HOME: pristine, NODE_PATH: pristine, NODE_COMPILE_CACHE: join(root, 'cache'), LUXEL_ENV: 'production' });
  assert.match(success(result), /luxel verify: ok \(level strict\)/);
  assert.doesNotMatch(result.stdout, /tree test bindings ran/);
});

test('A10: verify reports strict and refuses a .git file even when the host level is off', (t) => {
  const app = fixture(t);
  const env = { LUXEL_PROVENANCE_LEVEL: 'off' };
  assert.match(success(verify(app, env)), /^luxel verify: ok \(level strict\) — build digest [0-9a-f]{64}$/m);
  writeFileSync(join(app, 'server/.git'), 'gitdir: ../metadata\n');
  const result = verify(app, env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /\.git entry refused: server\/\.git/);
});

test('A10: the bootstrap applies level and .git checks to --check', async (t) => {
  const app = fixture(t);
  const check = (env = {}) => command([...SIGUSR1, join(app, HOST_PATH), 'luxel.config.json', '--check'], app, { ...viewEnv, ...env });
  const off = { LUXEL_PROVENANCE_LEVEL: 'off' };
  const forcedOff = { ...off, LUXEL_PROVENANCE_FORCE_OFF: '1' };
  const refuses = (env, reason) => {
    const result = check(env);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, reason);
  };
  assert.match(success(check()), /^luxel-host: ok /m);
  await t.test('the check summary labels unset, explicit and forced levels', () => {
    for (const [env, label] of [[{}, 'strict'], [off, 'off'], [{ ...forcedOff, LUXEL_ENV: 'production' }, 'off (forced)']]) {
      assert.ok(success(check(env)).trimEnd().endsWith(`provenance: ${label}`));
    }
  });
  await t.test('off is refused under either production flag, and unknown values fail closed', () => {
    for (const env of [
      { ...off, NODE_ENV: 'production' },
      { ...off, LUXEL_ENV: 'production', LUXEL_PROVENANCE_KEYS: publicKey },
      { LUXEL_PROVENANCE_LEVEL: 'workspace' },
    ]) {
      refuses(env, /LUXEL-S065 \(provenance-start-environment\) reason=provenance-level;/);
    }
  });
  for (const [name, env] of [
    ['NODE_ENV only', { NODE_ENV: 'production' }],
    ['NODE_ENV with forced off', { ...forcedOff, NODE_ENV: 'production' }],
    ['LUXEL_ENV with forced off', { ...forcedOff, LUXEL_ENV: 'production' }],
    ['keys only with off', { ...off, LUXEL_PROVENANCE_KEYS: publicKey }],
  ]) {
    await t.test(`the .git rule applies to ${name}`, () => {
      success(check(env));
      const entry = join(app, 'server/.git');
      mkdirSync(entry);
      try {
        success(check());
        refuses(env, /LUXEL-S061 \(provenance-build-files\) reason=git;/);
      } finally {
        rmSync(entry, { recursive: true });
      }
    });
  }
});

test('A1/A3: verify accounts for every path, including installed copies, cache, and directories', async (t) => {
  for (const [name, change, reason] of [
    ['added file', (app) => writeFileSync(join(app, 'extra.txt'), 'added'), /app file added: extra\.txt/],
    ['changed build report', (app) => appendFileSync(join(app, '.luxel/build.json'), ' '), /file changed: \.luxel\/build\.json/],
    ['added nested dependency', (app) => mkdirSync(join(app, 'server/node_modules/tool'), { recursive: true }), /dependency file added: server\/node_modules/],
    ['changed installed copy', (app) => appendFileSync(join(app, 'node_modules/parse5/dist/index.js'), '\n// changed'), /dependency file changed: node_modules\/parse5\/dist\/index\.js/],
    ['added cache entry', (app) => mkdirSync(join(app, 'node_modules/.cache')), /dependency file added: node_modules\/\.cache/],
    ['removed file', (app) => rmSync(join(app, 'server/users.mjs')), /server file missing: server\/users\.mjs/],
    ['added link', (app) => symlinkSync('package.json', join(app, 'alias.json')), /app file added: alias\.json/],
    ['Git metadata', (app) => mkdirSync(join(app, 'server/.git')), /\.git/],
    ['outside link', (app) => symlinkSync('../outside', join(app, 'outside')), /symlink/],
    ['link through an external alias', (app) => {
      symlinkSync('app/package.json', join(dirname(app), 'back-in'));
      symlinkSync('../back-in', join(app, 'alias.json'));
    }, /symlink/],
    ['odd name', (app) => writeFileSync(Buffer.concat([Buffer.from(app + '/'), Buffer.from([255])]), 'bytes'), /UTF-8/],
  ]) {
    await t.test(name, (t) => {
      const app = fixture(t);
      writeFileSync(join(dirname(app), 'outside'), 'outside');
      try {
        change(app);
      } catch (error) {
        // A file name that is not valid UTF-8 cannot be created on a file system that stores names as Unicode
        // (APFS on macOS answers EILSEQ), so there is no such tree to verify there. On Linux this never skips.
        if (name === 'odd name' && error.code === 'EILSEQ' && process.platform !== 'linux') {
          return t.skip('this file system refuses a file name that is not valid UTF-8 (EILSEQ), so the hostile name cannot exist here; runs on Linux');
        }
        throw error;
      }
      const result = verify(app);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, reason);
    });
  }
});

test('A1: verify refuses ancestor package context and installs on the real path', async (t) => {
  for (const entry of ['package.json', 'node_modules']) {
    await t.test(entry, (t) => {
      const app = fixture(t);
      const parent = dirname(app);
      const release = join(parent, 'release');
      renameSync(app, release);
      symlinkSync('release', app);
      success(verify(app));
      if (entry === 'package.json') writeFileSync(join(parent, entry), '{}');
      else mkdirSync(join(parent, entry));
      const result = verify(app);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /ancestor/);
    });
  }
});

test('A3: internal links and hardlinks sign and verify, but retargeting a link changes the tree', (t) => {
  const app = fixture(t);
  mkdirSync(join(app, 'node_modules/.bin'));
  symlinkSync('../parse5/package.json', join(app, 'node_modules/.bin/parse5'));
  linkSync(join(app, 'package.json'), join(app, 'package-hardlink.json'));
  const key = signFixture(tools, app);
  const verifyLinks = () => verify(app, { LUXEL_PROVENANCE_KEYS: key });
  success(verifyLinks());
  const alias = join(app, 'node_modules/.bin/parse5');
  rmSync(alias);
  symlinkSync('../entities/package.json', alias);
  const result = verifyLinks();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /dependency file changed: node_modules\/\.bin\/parse5/);
});

test('A7: gateway entry statically imports only Node built-ins before checking production', () => {
  const compiled = readFileSync(join(ROOT, 'packages/gateway/dist/src/cli.js'), 'utf8');
  const imports = [...compiled.matchAll(/^(?:import|export)\s+(?:['"]([^'"]+)['"]|[^;'"]+?\sfrom\s+['"]([^'"]+)['"])/gm)]
    .map((match) => match[1] ?? match[2]);
  assert.ok(imports.length > 0);
  assert.ok(imports.every((name) => name.startsWith('node:')), imports.join(', '));
  const dynamic = [...compiled.matchAll(/\bimport\(['"]([^'"]+)['"]\)/g)].map((match) => match[1]);
  assert.deepEqual(dynamic, ['./host-cli.js']);
  assert.match(compiled, /bootstrap\(configPath\)[\s\S]*await import\(['"]\.\/host-cli\.js['"]\)/);
});
