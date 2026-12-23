import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, copyFileSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { serverModuleFiles } from '../../packages/compiler/dist/src/index.js';
import { buildApp, canonicalJson, checkServed, dependencyHashes, fillStaticPages, loadViews, parseSigningKey, readHostConfig, sbomFromLock, servedHashes, sha256, signProvenance } from '../../packages/gateway/dist/src/index.js';
import { snapshotTree } from '../../packages/gateway/dist/src/provenance.js';
import { bundleRuntime } from '../../packages/runtime/build.mjs';
import { classicApp, ROOT } from '../helpers/template-app.mjs';

const app = classicApp({ build: false });
// The app's real path: `luxel sign` reports and compares real paths, and the temporary directory may itself be
// reached through a link (macOS: /var -> /private/var). On Linux this changes nothing.
app.dir = realpathSync(app.dir);
const tools = mkdtempSync(`${app.dir}-signing-`);
const installed = (root) => join(root, 'node_modules');
const cliIn = (root) => join(installed(root), '@luxel-framework/cli/dist/src/cli.js');
const CLI = cliIn(tools);
const HOST_CLI = join(installed(tools), '@luxel-framework/gateway/dist/src/cli.js');
after(() => {
  app.remove();
  rmSync(tools, { recursive: true, force: true });
});
const path = (file) => join(app.dir, file);
const manifest = path('.luxel/provenance.json');
const signature = path('.luxel/provenance.sig');
const marker = join(tools, '.probe/app-ran');
const trace = join(tools, '.probe/sign-trace');
const tracer = join(tools, 'trace.mjs');
const tracedCli = join(tools, 'traced-cli.mjs');
const env = { ...process.env, LUXEL_ENV: 'development' };
delete env.LUXEL_SIGNING_KEY;
delete env.LUXEL_PROVENANCE_KEYS;
delete env.ESBUILD_BINARY_PATH;
delete env.NODE_OPTIONS;
delete env.NODE_PATH;
const run = (args, extra = {}, nodeArgs = [], program = CLI) => {
  const stdout = join(tools, '.probe/stdout');
  const stderr = join(tools, '.probe/stderr');
  const out = openSync(stdout, 'w');
  const err = openSync(stderr, 'w');
  try {
    const child = spawnSync(process.execPath, [...nodeArgs, program, ...args], {
      cwd: app.dir, env: { ...env, ...extra }, timeout: 30_000, stdio: ['ignore', out, err],
    });
    assert.ifError(child.error);
    return { status: child.status, stdout: readFileSync(stdout, 'utf8'), stderr: readFileSync(stderr, 'utf8'), pid: child.pid };
  } finally {
    closeSync(out);
    closeSync(err);
  }
};
const runTraced = (args, extra, program = CLI) => run([program, ...args], extra, [], tracedCli);

let signingKey;
let publicKey;
let legacyBytes;
const prepare = (extra) => run(['sign', '--prepare'], extra);
const sign = (nodeArgs) => run(['sign'], { LUXEL_SIGNING_KEY: signingKey }, nodeArgs);
const verify = () => run(['verify'], { LUXEL_PROVENANCE_KEYS: publicKey });
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const finalized = () => Buffer.from(`${canonicalJson({ ...JSON.parse(legacyBytes), format: 'luxel-provenance/2', tree: snapshotTree(app.dir) })}\n`);
const readLines = (file) => readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line));

// The beta.2 calculation, including the in-process call to load views and fill static pages.
async function legacyProvenance() {
  const report = JSON.parse(readFileSync(path('.luxel/build.json'), 'utf8'));
  const { config } = readHostConfig(path('luxel.config.json'));
  const runtimePkg = createRequire(path('package.json')).resolve(`${config.runtime}/package.json`);
  const shipped = JSON.parse(readFileSync(join(dirname(runtimePkg), 'dist/runtime-manifest.json'), 'utf8'));
  const built = buildApp(config, app.dir);
  const { views } = await loadViews(config, app.dir, built);
  const served = servedHashes(built, await fillStaticPages(config, built, views));
  const server = await serverModuleFiles(app.dir, [config.bindings, config.events]);
  return Buffer.from(`${canonicalJson({
    format: 'luxel-provenance/1', compiler: report.compiler, vsa: report.vsa,
    runtime: { version: JSON.parse(readFileSync(runtimePkg, 'utf8')).version, modules: Object.fromEntries(Object.entries(shipped.modules).map(([name, mod]) => [name, mod.integrity])) },
    files: report.files, served,
    server: Object.fromEntries(server.filter((file) => !file.startsWith('.luxel/')).map((file) => [file, sha256(readFileSync(path(file)))])),
    sbom: sbomFromLock(path('package-lock.json')), dependencies: dependencyHashes(app.dir),
  })}\n`);
}

before(async () => {
  // Model two separately installed package trees using the built packages and the available npm dependencies.
  for (const name of ['check', 'cli', 'compiler', 'gateway', 'protocol', 'runtime', 'server', 'ui']) {
    const pkg = join(installed(tools), '@luxel-framework', name);
    mkdirSync(pkg, { recursive: true });
    copyFileSync(join(ROOT, 'packages', name, 'package.json'), join(pkg, 'package.json'));
    cpSync(join(ROOT, 'packages', name, 'dist/src'), join(pkg, 'dist/src'), { recursive: true });
  }
  for (const name of ['parse5', 'entities', 'acorn', 'esbuild', '@esbuild']) {
    cpSync(join(ROOT, 'node_modules', name), join(installed(tools), name), { recursive: true, dereference: true });
  }
  await bundleRuntime({ outDir: join(installed(tools), '@luxel-framework/runtime/dist') });
  rmSync(installed(app.dir)); // Replace the classic fixture's workspace symlink with its own files.
  cpSync(installed(tools), installed(app.dir), { recursive: true });
  const pkg = JSON.parse(readFileSync(path('package.json'), 'utf8'));
  pkg.dependencies['@luxel-framework/cli'] = '*';
  writeFileSync(path('package.json'), JSON.stringify(pkg));
  mkdirSync(join(tools, '.probe'));
  const record = (name) => `appendFileSync(${JSON.stringify(marker)}, JSON.stringify({ name: '${name}', pid: process.pid, keyInEnv: 'LUXEL_SIGNING_KEY' in process.env }) + '\\n');`;
  appendFileSync(path('server/bindings.mjs'), `\nimport { appendFileSync } from 'node:fs';\n${record('bindings')}
    if (process.env.F3_STOP_BINDINGS) throw new Error('stop before listening');
    export const revocations = { kind: 'fixture', async revoke() { ${record('revoke')} } };\n`);
  appendFileSync(path('server/events.ts'), `\nimport { appendFileSync } from 'node:fs';\n${record('events')}
    export const loginLoad = defineLoad(views.login, async (ctx) => { ${record('static load')} return ctx.snapshot(0, {}); });\n`);
  writeFileSync(join(tools, 'trace-loader.mjs'), `
    import { appendFileSync } from 'node:fs';
    export async function load(url, context, nextLoad) {
      const result = await nextLoad(url, context);
      if (url.startsWith('file:')) appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ url }) + '\\n');
      return result;
    }
  `);
  writeFileSync(tracer, `
    import { appendFileSync } from 'node:fs';
    import { createRequire, register, syncBuiltinESMExports } from 'node:module';
    const cp = createRequire(import.meta.url)('node:child_process');
    const spawn = cp.spawn;
    const record = (data) => appendFileSync(${JSON.stringify(trace)}, JSON.stringify(data) + '\\n');
    record({ start: 'LUXEL_SIGNING_KEY' in process.env });
    cp.spawn = function (cmd, args, options) {
      const env = (Array.isArray(args) ? options : args)?.env ?? process.env;
      record({ cmd, keyInEnv: 'LUXEL_SIGNING_KEY' in env });
      return spawn.apply(this, arguments);
    };
    syncBuiltinESMExports();
    if (process.env.F3_TRACE_MODULES) register('./trace-loader.mjs', import.meta.url);
  `);
  // Keep instrumentation in the trusted test installation and give the CLI its normal argv.
  writeFileSync(tracedCli, `
    import { pathToFileURL } from 'node:url';
    import './trace.mjs';
    process.argv.splice(1, 1);
    await import(pathToFileURL(process.argv[1]).href);
  `);
  copyFileSync(join(ROOT, 'package-lock.json'), path('package-lock.json'));
  const built = run(['build']);
  assert.equal(built.status, 0, built.stderr);
  const pair = run(['keygen']);
  assert.equal(pair.status, 0, pair.stderr);
  signingKey = /LUXEL_SIGNING_KEY=(\S+)/.exec(pair.stdout)[1];
  publicKey = /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(pair.stdout)[1];
  legacyBytes = await legacyProvenance();
  assert.deepEqual(readLines(marker).map(({ name, pid }) => [name, pid]), [['bindings', process.pid], ['events', process.pid], ['static load', process.pid]]);
});

beforeEach(() => {
  for (const file of [manifest, signature, marker, trace]) rmSync(file, { force: true });
});

test('F3 C1–C2: only preparation without a signing key runs the bindings, events and static load', () => {
  for (const key of [signingKey, '']) {
    const refused = prepare({ LUXEL_SIGNING_KEY: key });
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /LUXEL_SIGNING_KEY is set/);
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(manifest), false);
  }
  const prepared = prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.deepEqual(readLines(marker), ['bindings', 'events', 'static load'].map((name) => ({ name, pid: prepared.pid, keyInEnv: false })));
});

test('F3 C3–C4: prepare preserves the unsigned metadata and clears an obsolete signature', () => {
  writeFileSync(manifest, legacyBytes);
  writeFileSync(signature, signProvenance(legacyBytes, parseSigningKey(signingKey)));
  const old = verify();
  assert.equal(old.status, 1, 'the beta.2 signature is obsolete');
  assert.match(old.stderr, /unknown provenance format/);
  assert.equal(existsSync(marker), false);
  const prepared = prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.deepEqual(readFileSync(manifest), legacyBytes);
  assert.equal(existsSync(signature), false);
  const unsigned = verify();
  assert.equal(unsigned.status, 1, unsigned.stderr);
  assert.match(unsigned.stderr, /no signed provenance/);
  const before = readFileSync(marker);
  const signed = sign();
  assert.equal(signed.status, 0, signed.stderr);
  assert.deepEqual(readFileSync(marker), before);
});

test('F3 C5–C6: sign verifies without running app code or passing the key to esbuild', () => {
  const expected = finalized();
  writeFileSync(manifest, expected);
  writeFileSync(signature, signProvenance(expected, parseSigningKey(signingKey)));
  const verifiedControl = verify();
  assert.equal(verifiedControl.status, 0, verifiedControl.stderr);
  assert.equal(existsSync(marker), false);
  const control = prepare();
  assert.equal(control.status, 0, control.stderr);
  assert.deepEqual(readLines(marker), ['bindings', 'events', 'static load'].map((name) => ({ name, pid: control.pid, keyInEnv: false })));
  assert.equal(existsSync(signature), false);
  const before = readFileSync(marker);
  utimesSync(marker, 1, 1);
  const mtime = statSync(marker).mtimeMs;
  const signed = runTraced(['sign'], { LUXEL_SIGNING_KEY: signingKey });
  assert.equal(signed.status, 0, signed.stderr);
  assert.deepEqual(readFileSync(marker), before);
  assert.equal(statSync(marker).mtimeMs, mtime);
  const [start, ...spawns] = readLines(trace);
  assert.deepEqual(start, { start: true });
  assert.ok(spawns.some(({ cmd }) => /esbuild(?:\.exe)?$/.test(cmd)), 'the trace saw esbuild');
  assert.ok(spawns.every(({ keyInEnv }) => keyInEnv === false));
  assert.deepEqual(readFileSync(manifest), expected);
  assert.deepEqual(readFileSync(signature), signProvenance(expected, parseSigningKey(signingKey)));
  assert.match(signed.stdout, new RegExp(`build digest ${digest(expected)}`));
  const verified = verify();
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, new RegExp(`build digest ${digest(expected)}`));
});

function tamperAppParser(t) {
  const parser = path('node_modules/parse5/dist/index.js');
  const original = readFileSync(parser);
  t.after(() => writeFileSync(parser, original));
  const loaded = join(tools, '.probe/app-parse5-loaded');
  writeFileSync(parser, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(loaded)}, 'loaded');\n${original}`);
  t.after(() => rmSync(loaded, { force: true }));
  return { parser, loaded };
}

test('F3: an independently installed signer hashes but never loads the prepared app dependencies', (t) => {
  const { parser, loaded } = tamperAppParser(t);
  const prepared = prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  const { dependencies } = JSON.parse(readFileSync(manifest, 'utf8'));
  const parse5 = JSON.parse(readFileSync(path('node_modules/parse5/package.json'), 'utf8'));
  assert.equal(dependencies[`parse5@${parse5.version}/dist/index.js`], sha256(readFileSync(parser)));
  assert.equal(existsSync(loaded), true, 'preparation ran app code that loaded its own parser');
  rmSync(loaded);
  const signed = runTraced(['sign', '--root', app.dir], { LUXEL_SIGNING_KEY: signingKey, F3_TRACE_MODULES: '1' });
  assert.equal(signed.status, 0, signed.stderr);
  const records = readLines(trace);
  const urls = records.flatMap(({ url }) => url ? [url] : []);
  const toolsUrl = pathToFileURL(realpathSync(tools)).href + '/';
  for (const name of ['parse5', 'entities', 'acorn', 'esbuild', '@luxel-framework/compiler', '@luxel-framework/gateway', '@luxel-framework/check', '@luxel-framework/protocol', '@luxel-framework/server']) {
    assert.ok(urls.some((url) => url.startsWith(`${toolsUrl}node_modules/${name}/`)), `the trace saw ${name} from the signing installation`);
  }
  assert.ok(urls.every((url) => url.startsWith(toolsUrl)), 'every file loaded was from the signing installation');
  const binary = records.find(({ cmd }) => /esbuild(?:\.exe)?$/.test(cmd ?? ''));
  assert.ok(binary, 'the trace saw the esbuild binary');
  assert.ok(pathToFileURL(realpathSync(binary.cmd)).href.startsWith(toolsUrl), 'esbuild ran from the signing installation');
  assert.equal(existsSync(loaded), false);
  assert.equal(verify().status, 0, 'the prepared build verifies');
});

test('F3: sign refuses the app-local CLI before loading its dependencies', (t) => {
  const { loaded } = tamperAppParser(t);
  const alias = join(tools, 'app-alias');
  symlinkSync(app.dir, alias, 'dir');
  t.after(() => rmSync(alias));
  const prepared = prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  rmSync(loaded);
  for (const args of [['--root', app.dir], ['--root', alias], ['--root', tools, '--out', app.dir]]) {
    const refused = runTraced(['sign', ...args], { LUXEL_SIGNING_KEY: signingKey, F3_TRACE_MODULES: '1' }, cliIn(app.dir));
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /CLI must be installed outside the build tree/);
    assert.equal(existsSync(signature), false);
    assert.equal(existsSync(loaded), false);
    const urls = readLines(trace).flatMap(({ url }) => url ? [url] : []);
    assert.deepEqual(urls, [pathToFileURL(realpathSync(cliIn(app.dir))).href]);
    rmSync(trace);
  }
});

test('F3: sign refuses an invocation symlink inside the real build root', (t) => {
  const rootAlias = join(tools, 'build-alias');
  const entry = path('sign-entry.js');
  symlinkSync(app.dir, rootAlias, 'dir');
  t.after(() => {
    rmSync(entry);
    rmSync(rootAlias);
  });
  writeFileSync(manifest, legacyBytes);
  const args = ['sign', '--root', rootAlias];
  const key = { LUXEL_SIGNING_KEY: signingKey };
  const control = run(args, key);
  assert.equal(control.status, 0, control.stderr);
  rmSync(signature);
  symlinkSync(CLI, entry);
  const refused = run(args, key, [], entry);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /CLI must be installed outside the build tree/);
  assert.equal(existsSync(signature), false);
});

test('F3: sign treats the directories of both metadata files as part of the tree', async (t) => {
  const key = { LUXEL_SIGNING_KEY: signingKey };
  for (const [ancestorFile, localFile, option] of [
    ['package.json', 'package-lock.json', '--out'],
    ['package-lock.json', 'package.json', '--root'],
  ]) {
    await t.test(`ancestor ${ancestorFile} with ${option}`, (t) => {
      const out = mkdtempSync(path('sub-build-'));
      t.after(() => rmSync(out, { recursive: true, force: true }));
      for (const entry of ['.luxel', 'assets', 'manifests', 'pages', 'server', 'luxel.config.json', localFile]) {
        cpSync(path(entry), join(out, entry), { recursive: true });
      }
      writeFileSync(join(out, '.luxel/provenance.json'), legacyBytes);
      const sig = join(out, '.luxel/provenance.sig');
      const args = ['sign', '--root', path('.probe'), option, out];
      const control = run(args, key);
      assert.equal(control.status, 1, control.stderr);
      assert.match(control.stderr, /ancestor has node_modules or package.json/);
      const refused = run(args, key, [], cliIn(app.dir));
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, /CLI must be installed outside the build tree/);
      assert.equal(existsSync(sig), false);
    });
  }
});

test('F3: sign refuses symbolic links at the signature and its parent directory', async (t) => {
  for (const target of ['.luxel/provenance.sig', '.luxel']) {
    await t.test(target, (t) => {
      const outside = join(tools, 'outside-build');
      const original = 'outside file must stay unchanged';
      writeFileSync(manifest, legacyBytes);
      const control = sign();
      assert.equal(control.status, 0, control.stderr);
      rmSync(signature);
      const isDirectory = target === '.luxel';
      if (isDirectory) renameSync(path(target), outside);
      const outsideFile = isDirectory ? join(outside, 'provenance.sig') : outside;
      writeFileSync(outsideFile, original);
      symlinkSync(outside, path(target), isDirectory ? 'dir' : 'file');
      t.after(() => {
        rmSync(path(target));
        if (isDirectory) renameSync(outside, path(target));
        else rmSync(outside);
        rmSync(signature, { force: true });
      });
      const refused = sign();
      assert.equal(readFileSync(outsideFile, 'utf8'), original);
      assert.equal(refused.status, 1, refused.stderr);
      assert.equal(refused.stderr.trimEnd(), `luxel sign: refused: ${target} is a symbolic link`);
      assert.equal(lstatSync(path(target)).isSymbolicLink(), true);
    });
  }
});

test('F3: preparation and signing refuse a symlink at the provenance manifest', (t) => {
  const target = join(tools, 'outside-provenance');
  writeFileSync(target, legacyBytes);
  symlinkSync(target, manifest);
  t.after(() => {
    rmSync(manifest, { force: true });
    rmSync(target);
  });
  for (const result of [prepare(), sign()]) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /refused: \.luxel\/provenance\.json is a symbolic link/);
  }
  assert.equal(existsSync(signature), false);
  assert.equal(existsSync(marker), false);
  assert.deepEqual(readFileSync(target), legacyBytes);
});

test('F3: sign replaces an existing signature without modifying its hard link', (t) => {
  writeFileSync(manifest, legacyBytes);
  const original = 'previous signature';
  writeFileSync(signature, original);
  const outside = join(tools, 'previous-signature');
  linkSync(signature, outside);
  t.after(() => rmSync(outside));
  const signed = sign();
  assert.equal(signed.status, 0, signed.stderr);
  assert.equal(readFileSync(outside, 'utf8'), original);
  assert.equal(verify().status, 0);
});

test('F3: signing recomputes runtime metadata from the signing installation', (t) => {
  const file = path('node_modules/@luxel-framework/runtime/package.json');
  const original = readFileSync(file);
  t.after(() => writeFileSync(file, original));
  writeFileSync(file, JSON.stringify({ ...JSON.parse(original), version: '9.9.9' }));
  const prepared = prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).runtime.version, '9.9.9');
  const refused = sign();
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /changed since prepare/);
  assert.equal(existsSync(signature), false);
});

test('F3: sign refuses Node preload options and external esbuild binaries', async (t) => {
  const preload = join(tools, 'empty preload.cjs');
  writeFileSync(preload, '');
  t.after(() => rmSync(preload));
  const quoted = JSON.stringify(preload);
  for (const option of [`--import ${quoted}`, `--require=${quoted}`, `-r ${quoted}`, `--loader ${quoted}`, `"--experimental_loader=${preload}"`]) {
    await t.test(option.split(/[ =]/, 1)[0], () => {
      writeFileSync(manifest, legacyBytes);
      const refused = run(['sign'], { LUXEL_SIGNING_KEY: signingKey, NODE_OPTIONS: option });
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, /refused: NODE_OPTIONS contains a Node preload or loader option/);
      assert.equal(existsSync(signature), false);
    });
    rmSync(signature, { force: true });
  }
  for (const [variable, value] of [['ESBUILD_BINARY_PATH', ''], ['ESBUILD_BINARY_PATH', preload], ['NODE_PATH', installed(app.dir)]]) {
    await t.test(`${variable} (${value ? 'populated' : 'empty'})`, () => {
      writeFileSync(manifest, legacyBytes);
      const refused = run(['sign'], { LUXEL_SIGNING_KEY: signingKey, [variable]: value });
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, new RegExp(`refused: ${variable} is set`));
      assert.equal(existsSync(signature), false);
    });
    rmSync(signature, { force: true });
  }
  writeFileSync(manifest, legacyBytes);
  const allowed = run(['sign'], { LUXEL_SIGNING_KEY: signingKey, NODE_OPTIONS: '--no-warnings' });
  assert.equal(allowed.status, 0, allowed.stderr);
});

test('F3: sign refuses unsafe Node command-line flags and symlink preservation in NODE_OPTIONS', async (t) => {
  const config = path('node.config.json');
  const preload = join(tools, 'preload.cjs');
  writeFileSync(config, '{}');
  writeFileSync(preload, '');
  t.after(() => {
    rmSync(config);
    rmSync(preload);
  });
  writeFileSync(manifest, legacyBytes);
  const key = { LUXEL_SIGNING_KEY: signingKey };
  const allowed = run(['sign'], key, ['--no-warnings']);
  assert.equal(allowed.status, 0, allowed.stderr);
  rmSync(signature);
  for (const flag of ['--preserve-symlinks', '--preserve-symlinks-main']) {
    await t.test(`NODE_OPTIONS ${flag}`, () => {
      writeFileSync(manifest, legacyBytes);
      const refused = run(['sign'], { ...key, NODE_OPTIONS: flag });
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, /refused: NODE_OPTIONS/);
      assert.equal(existsSync(signature), false);
    });
    rmSync(signature, { force: true });
  }
  for (const flags of [
    ['--preserve-symlinks'], ['--preserve-symlinks-main'], ['--inspect-port=0'],
    [`--experimental-config-file=${config}`], ['--experimental-default-config-file'],
    ['--import', tracer], ['--require', preload], ['-r', preload], ['--loader', preload],
  ]) {
    await t.test(flags[0].split('=')[0], () => {
      writeFileSync(manifest, legacyBytes);
      const refused = sign(flags);
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, /refused: process.execArgv/);
      if (flags[0] === '--import') {
        assert.deepEqual(readLines(trace), [{ start: true }]);
        assert.match(refused.stderr, /tripwire.*treat the signing key as exposed and rotate it/i);
      }
      assert.equal(existsSync(signature), false);
    });
    rmSync(signature, { force: true });
  }
});

test('F3: a lockfile symlink to malformed JSON reports its path without file bytes', (t) => {
  writeFileSync(manifest, legacyBytes);
  const lock = path('package-lock.json');
  const bytes = readFileSync(lock);
  const outside = join(tools, 'non-json');
  const sentinel = 'F3SECRET';
  writeFileSync(outside, `${sentinel}=synthetic-secret\0`);
  t.after(() => rmSync(outside));
  const control = sign();
  assert.equal(control.status, 0, control.stderr);
  rmSync(signature);
  rmSync(lock);
  symlinkSync(outside, lock);
  t.after(() => {
    rmSync(lock);
    writeFileSync(lock, bytes);
  });
  const refused = sign();
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /invalid or external symlink: package-lock\.json/);
  rmSync(lock);
  writeFileSync(lock, sentinel);
  assert.equal(sign().stderr.trimEnd(), `luxel sign: ${lock} is not valid JSON`);
  assert.ok(!refused.stderr.includes(sentinel));
  assert.equal(existsSync(signature), false);
});

test('F3: malformed app and dependency package.json files report only their paths', async (t) => {
  assert.ok(Object.keys(dependencyHashes(app.dir)).length > 0);
  for (const entry of ['package.json', 'node_modules/parse5/package.json']) {
    await t.test(entry, (t) => {
      const file = path(entry);
      const bytes = readFileSync(file);
      t.after(() => writeFileSync(file, bytes));
      writeFileSync(file, 'F3SECRET=synthetic-secret\0');
      assert.throws(() => dependencyHashes(app.dir), { message: `${file} is not valid JSON` });
    });
  }
});

test('F3: malformed build JSON reports a fixed message without file bytes', (t) => {
  const report = path('.luxel/build.json');
  const original = readFileSync(report);
  t.after(() => writeFileSync(report, original));
  writeFileSync(manifest, legacyBytes);
  const sentinel = 'BUILD_REPORT_MUST_STAY_OUT_OF_LOGS';
  writeFileSync(report, sentinel);
  const refused = sign();
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(refused.stderr.trimEnd(), 'luxel sign: .luxel/build.json is not valid JSON (run luxel build again)');
  assert.ok(!refused.stderr.includes(sentinel));
  assert.equal(existsSync(signature), false);
});

test('F3: with a signing key, test, verify and revoke refuse before running app code', async (t) => {
  const file = path('probe.test.mjs');
  writeFileSync(file, `import { writeFileSync } from 'node:fs';\nimport { test } from 'node:test';
    test('app test', () => writeFileSync(${JSON.stringify(marker)}, 'ran'));\n`);
  t.after(() => rmSync(file));
  for (const args of [['test', file], ['verify'], ['revoke', digest(legacyBytes)]]) {
    await t.test(args[0], () => {
      const bytes = finalized();
      writeFileSync(manifest, bytes);
      writeFileSync(signature, signProvenance(bytes, parseSigningKey(signingKey)));
      const extra = { LUXEL_PROVENANCE_KEYS: publicKey };
      const control = run(args, extra);
      assert.equal(control.status, 0, control.stderr);
      assert.equal(existsSync(marker), args[0] !== 'verify', 'only keyless test and revoke run app code');
      rmSync(marker, { force: true });
      const refused = run(args, { ...extra, LUXEL_SIGNING_KEY: signingKey });
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, new RegExp(`luxel ${args[0]}: refused: LUXEL_SIGNING_KEY is set`));
      assert.ok(!refused.stderr.includes(signingKey));
      assert.equal(existsSync(marker), false);
    });
  }
});

test('F3: luxel-host with a signing key stops before importing the bindings', () => {
  const start = (extra) => run(['luxel.config.json'], {
    LUXEL_VIEW_KEYS: `f3:${Buffer.alloc(32, 7).toString('base64')}`,
    F3_STOP_BINDINGS: '1', ...extra,
  }, [], HOST_CLI);
  const control = start();
  assert.equal(control.status, 1, control.stderr);
  assert.match(control.stderr, /LUXEL-S030 \(bindings-invalid\)/);
  assert.deepEqual(readLines(marker), [{ name: 'bindings', pid: control.pid, keyInEnv: false }]);
  rmSync(marker);
  const refused = start({ LUXEL_SIGNING_KEY: signingKey });
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /LUXEL-S007 \(signing-key-in-host-env\)/);
  assert.equal(existsSync(marker), false);
});

test('F3 C7: a server file change after preparation requires preparing again', (t) => {
  writeFileSync(manifest, legacyBytes);
  const file = path('server/bindings.mjs');
  const original = readFileSync(file);
  t.after(() => writeFileSync(file, original));
  appendFileSync(file, '\n// changed after prepare\n');
  const refused = sign();
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /changed since prepare/);
  assert.equal(existsSync(signature), false);
  assert.equal(existsSync(marker), false);
  writeFileSync(file, original);
  assert.equal(sign().status, 0, 'the unchanged build signs');
  assert.equal(verify().status, 0, 'the unchanged build verifies');
});

test('F3 C8: signing covers edited served metadata and the host served-byte check refuses it', () => {
  writeFileSync(manifest, legacyBytes);
  assert.equal(sign().status, 0);
  assert.equal(verify().status, 0, 'the original hash verifies');
  const edited = JSON.parse(legacyBytes);
  assert.ok(edited.served['static:dom/login']);
  edited.served['static:dom/login'] = sha256('different bytes');
  writeFileSync(manifest, `${canonicalJson(edited)}\n`);
  const signed = sign();
  assert.equal(signed.status, 0, signed.stderr);
  const verified = verify();
  assert.equal(verified.status, 0, verified.stderr);
  const provenance = JSON.parse(readFileSync(manifest, 'utf8'));
  assert.deepEqual(checkServed(provenance, JSON.parse(legacyBytes).served), ['served file changed: static:dom/login']);
});

test('F3 C9: sign requires prepared provenance, a key and the exact canonical bytes', () => {
  const missing = sign();
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /no prepared provenance/);
  writeFileSync(manifest, legacyBytes);
  const noKey = run(['sign']);
  assert.equal(noKey.status, 1, noKey.stderr);
  assert.match(noKey.stderr, /LUXEL_SIGNING_KEY is not set/);
  const invalid = JSON.parse(legacyBytes);
  for (const served of [null, [], { '/asset': 'sha256-no' }, { 'not-a-url': sha256('asset') }]) {
    writeFileSync(manifest, `${canonicalJson({ ...invalid, served })}\n`);
    const refused = sign();
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /bad served list/);
  }
  writeFileSync(manifest, `${legacyBytes}\n`);
  const noncanonical = sign();
  assert.equal(noncanonical.status, 1, noncanonical.stderr);
  assert.match(noncanonical.stderr, /changed since prepare/);
  assert.equal(existsSync(signature), false);
  writeFileSync(manifest, legacyBytes);
  assert.equal(sign().status, 0, 'the canonical prepared bytes are signed');
});
