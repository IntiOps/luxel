import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { canonicalJson, parseSigningKey, signProvenance } from '../../packages/gateway/dist/src/provenance.js';
import { ROOT } from '../helpers/template-app.mjs';
import { CLI_PATH, HOST_PATH, SIGUSR1, cleanEnv, command, installFixture, launchService, protect, serviceFixture, signFixture, startupMedians, success, viewEnv } from './provenance-fixture.mjs';
import { SERVICE_HARNESS_SKIP } from '../helpers/service-harness.mjs';

const base = { ...viewEnv, LUXEL_ENV: 'production' };
const development = { LUXEL_ENV: 'development', LUXEL_PROVENANCE_KEYS: undefined };
const manifest = '.luxel/provenance.json';
const signature = '.luxel/provenance.sig';

function put(dir, file, body) {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body));
}

function install(dir, path, value, pkg = {}) {
  put(dir, `${path}/package.json`, { name: 'sample', version: '1.0.0', main: 'index.cjs', ...pkg });
  put(dir, `${path}/index.cjs`, `module.exports = ${JSON.stringify(value)};\n`);
}

function startOK(result, marker = /fixture bindings/) {
  assert.match(result.stdout, /luxel-host: serving/, result.stderr);
  if (marker) assert.match(result.stdout, marker);
}

function rejects(result, code, reason) {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, new RegExp(`^luxel-host: not starting: LUXEL-${code} \\([^)]*\\)${reason ? ` reason=${reason}` : ''}(?: |;)`, 'm'));
  assert.doesNotMatch(result.stdout, /luxel-host: serving|fixture bindings/);
}

test('A1–A7: whole-tree provenance on the direct production entry', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const root = serviceFixture(t);
  const tools = join(root, 'tools');
  const cli = join(tools, CLI_PATH);
  const pristine = join(root, 'starter');
  success(command([join(ROOT, 'packages/create-luxel/bin.mjs'), pristine], root));
  const pkg = JSON.parse(readFileSync(join(pristine, 'package.json'), 'utf8'));
  await installFixture(tools, Object.keys(pkg.dependencies));
  cpSync(join(tools, 'node_modules'), join(pristine, 'node_modules'), { recursive: true, dereference: true });
  cpSync(join(ROOT, 'package-lock.json'), join(pristine, 'package-lock.json'));
  const generated = join(pristine, 'server/bindings.mjs');
  assert.ok(existsSync(generated));
  appendFileSync(generated, "\nconsole.log('fixture bindings');\n");
  success(command([cli, 'build'], pristine));

  let serial = 0;
  async function trial(sub, options = {}) {
    const parent = join(root, `case-${++serial}`);
    const dir = join(parent, 'app');
    const home = join(parent, 'home');
    const scratch = join(parent, 'scratch');
    mkdirSync(parent, { mode: 0o755 });
    chmodSync(parent, 0o755);
    mkdirSync(home);
    mkdirSync(scratch, { mode: 0o777 });
    chmodSync(scratch, 0o777);
    cpSync(pristine, dir, { recursive: true, verbatimSymlinks: true });
    sub.after(() => rmSync(parent, { recursive: true, force: true }));
    await options.setup?.(dir, { parent, home, scratch });
    const key = signFixture(tools, dir);
    protect(dir);
    protect(home);
    const env = { ...base, LUXEL_PROVENANCE_KEYS: key };
    const launch = (extra = {}, args, node, cwd = dir) => launchService({ dir: cwd, env: { ...env, ...extra }, args, node });
    return { dir, parent, home, scratch, env, launch };
  }

  async function treeCase(sub, { setup, tamper, marker, code = 'S061', reason }) {
    const app = await trial(sub, { setup });
    startOK(await app.launch());
    await tamper(app.dir, app);
    // The root-owned mutation itself never makes the service tree writable.
    startOK(await app.launch(development), marker ?? /fixture bindings/);
    rejects(await app.launch(), code, reason);
  }

  await t.test('A5/A6: generated starter starts and reports median of five starts per mode', async (sub) => {
    const app = await trial(sub);
    success(command([cli, 'verify'], app.dir, app.env));
    sub.diagnostic(JSON.stringify(await startupMedians(app.dir, app.env, { ...app.env, ...development })));
  });

  const bindings = (dir, source) => appendFileSync(join(dir, 'server/bindings.mjs'), `\n${source}\n`);
  const requireLine = "import { createRequire } from 'node:module'; const read = createRequire(import.meta.url);";
  const logRequire = (name) => `${requireLine} console.log('selected', read(${JSON.stringify(name)}));`;
  const changed = (dir, path) => put(dir, path, "module.exports = 'changed';\n");
  const selected = /selected changed/;
  for (const [label, options] of [
    ['P1 nested install', {
      setup(dir) { install(dir, 'node_modules/sample', 'original'); bindings(dir, logRequire('sample')); },
      tamper(dir) { install(dir, 'server/node_modules/sample', 'changed'); }, marker: selected, code: 'S062',
    }],
    ['P1b imports map', {
      setup(dir) {
        put(dir, 'server/first.cjs', "module.exports = 'original';");
        put(dir, 'server/second.cjs', "module.exports = 'changed';");
        const file = join(dir, 'package.json');
        put(dir, 'package.json', { ...JSON.parse(readFileSync(file)), imports: { '#sample': './server/first.cjs' } });
        bindings(dir, logRequire('#sample'));
      },
      tamper(dir) {
        const file = join(dir, 'package.json');
        put(dir, 'package.json', { ...JSON.parse(readFileSync(file)), imports: { '#sample': './server/second.cjs' } });
      }, marker: selected,
    }],
    ...['alone', 'clean nested twin', 'clean root twin'].map((variant) => [`P5 ${variant}`, {
      setup(dir) {
        install(dir, 'node_modules/sample', 'original');
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        pkg.dependencies.sample = '1.0.0';
        if (variant !== 'alone') {
          pkg.dependencies.consumer = '1.0.0';
          install(dir, 'node_modules/consumer', 'original', { name: 'consumer', dependencies: { sample: '1.0.0' } });
          install(dir, 'node_modules/consumer/node_modules/sample', 'original');
        }
        put(dir, 'package.json', pkg);
        bindings(dir, variant === 'clean root twin'
          ? `${requireLine} console.log('selected', createRequire(read.resolve('consumer'))('sample'));`
          : logRequire('sample'));
      },
      tamper(dir) { changed(dir, `node_modules/${variant === 'clean root twin' ? 'consumer/node_modules/' : ''}sample/index.cjs`); },
      marker: selected, code: 'S062',
    }]),
    ...['module-sync', 'node-addons'].map((condition) => [condition, {
      setup(dir) {
        const file = join(dir, 'package.json');
        put(dir, 'package.json', { ...JSON.parse(readFileSync(file)), imports: { '#sample': { [condition]: './server/selected.cjs', default: './server/default.cjs' } } });
        put(dir, 'server/selected.cjs', "module.exports = 'original';");
        put(dir, 'server/default.cjs', "module.exports = 'default';");
        bindings(dir, logRequire('#sample'));
      },
      tamper(dir) { changed(dir, 'server/selected.cjs'); }, marker: selected,
    }]),
    ['.ts and .js siblings', {
      setup(dir) {
        put(dir, 'server/selection.ts', "export default 'typescript';");
        put(dir, 'server/selection.js', "export default 'original';");
        bindings(dir, `${requireLine} console.log('selected', read('./selection').default);`);
      },
      tamper(dir) { put(dir, 'server/selection.js', "export default 'changed';"); }, marker: selected,
    }],
    ['computed dynamic import', {
      setup(dir) { bindings(dir, "const path = '../node_modules/.cache/selection.mjs'; console.log('selected', (await import(path)).default);"); put(dir, 'node_modules/.cache/selection.mjs', "export default 'original';"); },
      tamper(dir) { put(dir, 'node_modules/.cache/selection.mjs', "export default 'changed';"); }, marker: selected, code: 'S062',
    }],
    ['added file', { tamper(dir) { put(dir, 'new/data', 'new'); } }],
    ['removed file', { setup(dir) { put(dir, 'unused.txt', 'present'); }, tamper(dir) { rmSync(join(dir, 'unused.txt')); } }],
    ['changed file', { setup(dir) { put(dir, 'unused.txt', 'original'); }, tamper(dir) { put(dir, 'unused.txt', 'changed'); } }],
    ['.git entry', { tamper(dir) { put(dir, 'server/.git/config', 'Git metadata'); }, reason: 'git' }],
    ['added symlink', { tamper(dir) { symlinkSync('package.json', join(dir, 'alias')); } }],
    ['retargeted .bin symlink', {
      setup(dir) {
        mkdirSync(join(dir, 'node_modules/.bin'));
        symlinkSync('../../package.json', join(dir, 'node_modules/.bin/example'));
        linkSync(join(dir, 'package.json'), join(dir, 'package-hardlink.json'));
      },
      tamper(dir) {
        rmSync(join(dir, 'node_modules/.bin/example'));
        symlinkSync('../../package-hardlink.json', join(dir, 'node_modules/.bin/example'));
      }, code: 'S062',
    }],
    ['link to a signature', { tamper(dir) { symlinkSync(manifest, join(dir, 'alias')); }, reason: 'symlink' }],
    ['external link', { tamper(dir) { symlinkSync('../external.txt', join(dir, 'alias')); put(dir, '../external.txt', 'outside'); }, reason: 'symlink' }],
    ['FIFO', { tamper(dir) { execFileSync('mkfifo', [join(dir, 'fifo')]); }, reason: 'entry-type' }],
    ['odd name', { tamper(dir) { writeFileSync(Buffer.concat([Buffer.from(dir + '/'), Buffer.from([255])]), 'bytes'); }, reason: 'filename' }],
    ['writable tree file', { tamper(dir) { chmodSync(join(dir, 'package.json'), 0o666); }, reason: 'writable-tree' }],
    ['writable tree directory', { tamper(dir) { chmodSync(join(dir, 'server'), 0o777); }, reason: 'writable-tree' }],
    ['writable ancestor', { tamper(dir) { chmodSync(dirname(dir), 0o777); }, reason: 'writable-resolution-path' }],
    ...['npm workspace', 'pnpm workspace'].map((kind) => [kind, {
      tamper(dir) { put(dir, '../package.json', { private: true, ...(kind === 'npm workspace' ? { workspaces: ['app'] } : {}) }); if (kind === 'pnpm workspace') put(dir, '../pnpm-workspace.yaml', 'packages: [app]'); },
      reason: 'ancestor',
    }]),
    ['ancestor node_modules', { tamper(dir) { install(dir, '../node_modules/sample', 'changed'); }, reason: 'ancestor' }],
    ['Yarn PnP', { tamper(dir) { put(dir, '.pnp.cjs', 'module.exports = {};'); }, reason: 'pnp' }],
  ]) {
    await t.test(label, (sub) => treeCase(sub, options));
  }

  await t.test('A2: createRequire runs an added file in development', async (sub) => {
    const app = await trial(sub, { setup(dir) {
      bindings(dir, `${requireLine} if (process.env.EXTRA_TREE_TEST) console.log('selected', read(process.env.EXTRA_TREE_TEST));`);
    } });
    startOK(await app.launch());
    changed(app.dir, 'server/dynamic.cjs');
    const env = { EXTRA_TREE_TEST: './dynamic.cjs' };
    startOK(await app.launch({ ...development, ...env }), selected);
    rejects(await app.launch(env), 'S061');
  });

  await t.test('A1: B1 CommonJS resolution from the environment and ancestors', async (sub) => {
    for (const source of ['node-path', '.node_modules', '.node_libraries', 'exec-prefix', 'ancestor']) {
      await sub.test(source, async (caseTest) => {
        const app = await trial(caseTest, { setup(dir) {
          bindings(dir, `${requireLine} try { console.log('selected', read('sample')); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }`);
        } });
        const { home, scratch, parent } = app;
        let env = {};
        let node;
        if (source === 'node-path') {
          install(scratch, 'modules/sample', 'changed');
          env = { NODE_PATH: join(scratch, 'modules') };
        } else if (source === 'exec-prefix') {
          node = join(parent, 'prefix/bin/node');
          mkdirSync(dirname(node), { recursive: true });
          cpSync(process.execPath, node);
          install(parent, 'prefix/lib/node/sample', 'changed');
        } else if (source === 'ancestor') {
          install(parent, 'node_modules/sample', 'changed');
        } else {
          install(home, `${source}/sample`, 'changed');
          env = { HOME: home };
        }
        // For tree/exec-prefix cases, remove the path for the untampered control.
        const unavailable = source === 'ancestor' ? join(parent, 'node_modules') : source === 'exec-prefix' ? join(parent, 'prefix/lib/node') : undefined;
        if (unavailable) renameSync(unavailable, `${unavailable}-off`);
        startOK(await app.launch({}, undefined, node));
        if (unavailable) renameSync(`${unavailable}-off`, unavailable);
        startOK(await app.launch({ ...development, ...env }, undefined, node), selected);
        rejects(await app.launch(env, undefined, node), 'S061', source === 'ancestor' ? 'ancestor' : 'global-resolution');
      });
    }
  });

  await t.test('A4: HOME writability and release symlinks', async (sub) => {
    const app = await trial(sub);
    const current = join(app.parent, 'current');
    symlinkSync('app', current);
    startOK(await app.launch({ HOME: app.home }, undefined, undefined, current));
    chmodSync(app.home, 0o777);
    startOK(await app.launch({ ...development, HOME: app.home }));
    rejects(await app.launch({ HOME: app.home }), 'S061', 'writable-resolution-path');
  });

  await t.test('A4: host and --check refuse unsafe settings from both flag sources', async (sub) => {
    const app = await trial(sub);
    const safe = [...SIGUSR1, HOST_PATH, 'luxel.config.json'];
    for (const [source, flags] of [
      ['exec-argv', ['--conditions=fixture', '--preserve_symlinks', '--experimental_vm_modules', '--debug_port=0', '--env_file-if-exists=absent.env']],
      ['node-options', ['--conditions=fixture', '--preserve-symlinks-main', '--experimental_vm_modules', '--inspect_port=0']],
    ]) {
      for (const flag of flags) {
        await sub.test(`${source} ${flag}`, async () => {
          startOK(await app.launch());
          const args = source === 'exec-argv' ? [flag, ...safe] : safe;
          const env = source === 'node-options' ? { NODE_OPTIONS: flag } : {};
          startOK(await app.launch({ ...development, ...env }, args));
          rejects(await app.launch(env, args), 'S065', source);
          rejects(await app.launch(env, [...args, '--check']), 'S065', source);
        });
      }
    }
    if (SIGUSR1.length) {
      const args = safe.slice(SIGUSR1.length);
      startOK(await app.launch());
      startOK(await app.launch(development, args));
      rejects(await app.launch({}, args), 'S065', 'sigusr1');
    }
  });

  await t.test('A2/A4: B12 compile cache, Node, OpenSSL and loader environment', async (sub) => {
    const app = await trial(sub);
    const cache = join(app.scratch, 'cache');
    for (const [name, value] of Object.entries({
      NODE_COMPILE_CACHE: cache, NODE_COMPILE_CACHE_PORTABLE: '', NODE_PRESERVE_SYMLINKS: '1',
      NODE_REPL_EXTERNAL_MODULE: '', OPENSSL_CONF: '/dev/null', OPENSSL_CONF_INCLUDE: app.scratch,
      OPENSSL_MODULES: app.scratch, OPENSSL_ENGINES: app.scratch, LD_LIBRARY_PATH: app.scratch, DYLD_LIBRARY_PATH: app.scratch,
    })) {
      await sub.test(name, async () => {
        startOK(await app.launch());
        startOK(await app.launch({ ...development, [name]: value }));
        if (name === 'NODE_COMPILE_CACHE') assert.ok(readdirSync(cache, { recursive: true }).length > 1, 'development populated the cache');
        rejects(await app.launch({ [name]: value }), 'S065', 'node-environment');
      });
    }
    for (const variable of ['LD_PRELOAD', 'LD_AUDIT']) {
      await sub.test(variable, async (loader) => {
        startOK(await app.launch());
        const source = join(app.scratch, 'notice.c');
        const library = join(app.scratch, 'notice.so');
        writeFileSync(source, variable === 'LD_PRELOAD'
          ? '#include <unistd.h>\n__attribute__((constructor)) static void notice(void) { write(2, "fixture loader\\n", 15); }\n'
          : '#define _GNU_SOURCE\n#include <link.h>\n#include <unistd.h>\nunsigned int la_version(unsigned int v) { write(2, "fixture loader\\n", 15); return v; }\n');
        try {
          execFileSync('cc', ['-shared', '-fPIC', '-o', library, source], { stdio: 'ignore' });
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          loader.diagnostic('Development loader control NOT TESTED: no C compiler');
        }
        const env = { [variable]: existsSync(library) ? library : '' };
        if (existsSync(library)) {
          const result = await app.launch({ ...development, ...env });
          startOK(result);
          assert.match(result.stderr, /fixture loader/);
        }
        rejects(await app.launch(env), 'S065', 'node-environment');
      });
    }
  });

  await t.test('A1/A4: B17 naive preload and npm configuration', async (sub) => {
    const app = await trial(sub, { setup(dir) { put(dir, 'preload.cjs', "console.log('fixture preload');"); } });
    const preload = join(app.dir, 'preload.cjs');
    const option = `--require=${preload}`;
    for (const env of [{ NODE_OPTIONS: option }, { NODE_OPTIONS: `"--import=file://${preload}"` }]) {
      startOK(await app.launch());
      startOK(await app.launch({ ...development, ...env }), /fixture preload/);
      rejects(await app.launch(env), 'S065', 'node-options');
    }
    for (const flags of [['-r', preload], [`--require=${preload}`], [`--import=file://${preload}`]]) {
      startOK(await app.launch());
      const args = [...SIGUSR1, ...flags, HOST_PATH, 'luxel.config.json'];
      startOK(await app.launch(development, args), /fixture preload/);
      rejects(await app.launch({}, args), 'S065', 'exec-argv');
    }
    const launcher = [...SIGUSR1, 'scripts/start.mjs'];
    startOK(await app.launch({}, launcher));
    rejects(await app.launch({ NODE_OPTIONS: option }, launcher), 'S065', 'node-options');
    for (const [path, env] of [
      [join(app.dir, '.npmrc'), {}],
      [join(app.parent, '.npmrc'), {}],
      [join(app.home, '.npmrc'), { HOME: app.home }],
      [join(app.scratch, 'user.rc'), { NPM_CONFIG_USERCONFIG: join(app.scratch, 'user.rc') }],
      [join(app.scratch, 'global.rc'), { NPM_CONFIG_GLOBALCONFIG: join(app.scratch, 'global.rc') }],
      [join(app.scratch, 'prefix/etc/npmrc'), { npm_config_prefix: join(app.scratch, 'prefix') }],
      [join(app.scratch, 'npm/npmrc'), { PATH: `${join(app.scratch, 'bin')}:${cleanEnv.PATH}` }],
      [null, { NpM_CoNfIg_NoDe_OpTiOnS: option }],
    ]) {
      startOK(await app.launch());
      if (path) put(dirname(path), path.split('/').at(-1), `node-options=${option}\n`);
      if (path?.endsWith('npm/npmrc')) {
        put(app.scratch, 'npm/bin/npm-cli.js', '');
        mkdirSync(join(app.scratch, 'bin'));
        symlinkSync('../npm/bin/npm-cli.js', join(app.scratch, 'bin/npm'));
      }
      startOK(await app.launch({ ...development, ...env, NODE_OPTIONS: option }), /fixture preload/);
      rejects(await app.launch(env), 'S065', path ? 'npmrc' : 'npm-node-options');
      if (path) rmSync(path);
    }
  });

  await t.test('A7: either trigger verifies, production needs keys, and old signatures are refused', async (sub) => {
    const app = await trial(sub);
    startOK(await app.launch());
    startOK(await app.launch({ LUXEL_ENV: 'development' }));
    startOK(await app.launch(development));
    rejects(await app.launch({ LUXEL_PROVENANCE_KEYS: undefined }), 'S002');
    const pair = success(command([cli, 'keygen'], app.dir));
    const key = /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(pair)[1];
    const signing = /LUXEL_SIGNING_KEY=(\S+)/.exec(pair)[1];
    const { tree, ...old } = JSON.parse(readFileSync(join(app.dir, manifest), 'utf8'));
    assert.ok(Object.keys(tree).length > 0);
    const bytes = Buffer.from(`${canonicalJson({ ...old, format: 'luxel-provenance/1' })}\n`);
    writeFileSync(join(app.dir, manifest), bytes);
    writeFileSync(join(app.dir, signature), signProvenance(bytes, parseSigningKey(signing)));
    startOK(await app.launch(development));
    for (const LUXEL_ENV of ['production', 'development']) {
      rejects(await app.launch({ LUXEL_ENV, LUXEL_PROVENANCE_KEYS: key }), 'S060');
    }
  });

  await t.test('A7: tampered gateway code is never imported before refusal', async (sub) => {
    const app = await trial(sub);
    startOK(await app.launch());
    appendFileSync(join(app.dir, 'node_modules/@luxel-framework/gateway/dist/src/host-cli.js'), "\nconsole.log('gateway fixture ran');\n");
    startOK(await app.launch(development), /gateway fixture ran/);
    const refused = await app.launch();
    rejects(refused, 'S062');
    assert.doesNotMatch(refused.stdout, /gateway fixture ran/);
  });
});
