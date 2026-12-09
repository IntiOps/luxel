// 0.2.0-beta.1, B1 (security core): a start-up refusal is a code, its fixed name and parameters from closed sets the
// framework knows. A CANARY goes where the old text quoted a value (an environment value, a configuration or runtime
// manifest key, a path, a callee's message); it must not be printed, and the printed line must be exactly the coded one.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { HostStartError, startFailure, startHost } from '../../packages/gateway/dist/src/host.js';
import { START_CODES } from '../../packages/gateway/dist/src/start-codes.js';
import { CLI_PATH, installFixture } from './provenance-fixture.mjs';
import { classicApp, ROOT } from '../helpers/template-app.mjs';

const HOST_CLI = join(ROOT, 'packages', 'gateway', 'dist', 'src', 'cli.js');
const HOST_MODULE = JSON.stringify(new URL('../../packages/gateway/dist/src/host.js', import.meta.url).href);
const VIEW_KEYS = `b1:${Buffer.alloc(32, 31).toString('base64')}`;
const IDENTITY = { mode: 'gateway-jwt', issuer: 'https://idp.example', audience: 'luxel-app', jwksUrl: 'https://idp.example/jwks' };
const REFUSAL = String.raw`LUXEL-[SM]\d{3} \([A-Za-z0-9-]+\)(?: [a-z]+=[A-Za-z0-9_-]+)*`;
const LINE = new RegExp(String.raw`^luxel-host: not starting: (${REFUSAL}(?:; ${REFUSAL})*); see docs/guide/reference/start-up-codes\.md\n$`);
const canary = (prefix) => `${prefix}${randomBytes(9).toString('hex')}`;

let app;
let base;
before(() => {
  app = classicApp();
  base = JSON.parse(readFileSync(join(app.dir, 'luxel.config.json'), 'utf8'));
});
after(() => app?.remove());

/** The built config with `change` applied, written next to it. */
function configWith(change) {
  const config = structuredClone(base);
  change(config);
  const path = join(app.dir, `b1-${randomBytes(4).toString('hex')}.json`);
  writeFileSync(path, JSON.stringify(config));
  return path;
}

/** No 12-character window of `value` appears in `text`. */
function assertNoWindow(text, value, what) {
  for (let at = 0; at + 12 <= value.length; at += 1) assert.ok(!text.includes(value.slice(at, at + 12)), `${what}: "${value.slice(at, at + 12)}" printed in ${JSON.stringify(text)}`);
}

/** The refusals of a printed line, each code documented under its name. */
function refusalsOf(line, what) {
  const match = LINE.exec(line);
  assert.ok(match, `${what}: the printed line is exactly the coded one: ${JSON.stringify(line)}`);
  return match[1].split('; ').map((text) => {
    const [code, name, ...params] = text.split(' ');
    assert.ok(Object.hasOwn(START_CODES, code), `${what}: ${code} is a start-up code`);
    assert.equal(name, `(${START_CODES[code]})`, `${what}: ${code}'s fixed name`);
    return { code, params: Object.fromEntries(params.map((p) => p.split('='))) };
  });
}

/** Capture both streams even when the command writes immediately before exiting. */
function runCli(args, cwd, env) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-b1-cli-'));
  const stdout = join(dir, 'stdout');
  const stderr = join(dir, 'stderr');
  const out = openSync(stdout, 'w');
  const err = openSync(stderr, 'w');
  try {
    const run = spawnSync(process.execPath, args, { cwd, env, stdio: ['ignore', out, err], timeout: 60_000 });
    assert.ifError(run.error);
    return { status: run.status, stdout: readFileSync(stdout, 'utf8'), stderr: readFileSync(stderr, 'utf8') };
  } finally {
    closeSync(out);
    closeSync(err);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** luxel-host on `config` with `env` (null unsets), `args` (--check): the run. */
function host(config, env = {}, args = []) {
  const merged = { ...process.env, PORT: '0', LUXEL_GATEWAY_LOG: '0', LUXEL_ENV: 'development', LUXEL_VIEW_KEYS: VIEW_KEYS, ...env };
  for (const [name, value] of Object.entries(merged)) if (value === null) delete merged[name];
  return runCli([HOST_CLI, config, ...args], app.dir, merged);
}

/** luxel-host refused: exit 1, never served, stderr only the coded line. */
function refused(config, env, what, args = []) {
  const run = host(config, env, args);
  assert.equal(run.status, 1, `${what}: exit 1 (${run.stdout}${run.stderr})`);
  assert.ok(!/serving/.test(run.stdout), `${what}: never served`);
  return { refusals: refusalsOf(run.stderr, what), out: `${run.stdout}${run.stderr}` };
}

/** Both a start and --check on `config`: refused with exactly `expected`, `value` never printed. */
function refusedBoth(config, expected, value, what) {
  for (const args of [[], ['--check']]) {
    const { refusals, out } = refused(config, {}, `${what} ${args.join(' ') || 'start'}`, args);
    assert.deepEqual(refusals, expected, `${what} ${args.join(' ') || 'start'}`);
    assertNoWindow(out, value, `${what} ${args.join(' ') || 'start'}`);
  }
}

/** `run()` with process.env holding `env`. */
async function withEnv(env, run) {
  const saved = { ...process.env };
  Object.assign(process.env, { LUXEL_GATEWAY_LOG: '0', LUXEL_ENV: 'development', LUXEL_VIEW_KEYS: VIEW_KEYS, ...env });
  try {
    return await run();
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
}

/** A copy of the framework runtime at <app>/<dir>, its manifest's modules `edit`ed; the config that uses it. */
function runtimeCopy(edit) {
  const dist = join(ROOT, 'packages', 'runtime', 'dist');
  const shipped = JSON.parse(readFileSync(join(dist, 'runtime-manifest.json'), 'utf8'));
  const dir = `rt-${randomBytes(4).toString('hex')}`;
  mkdirSync(join(app.dir, dir, 'dist'), { recursive: true });
  writeFileSync(join(app.dir, dir, 'package.json'), JSON.stringify({ name: dir }));
  for (const info of Object.values(shipped.modules)) copyFileSync(join(dist, info.file), join(app.dir, dir, 'dist', info.file));
  writeFileSync(join(app.dir, dir, 'dist', 'runtime-manifest.json'), JSON.stringify({ ...shipped, modules: edit(structuredClone(shipped.modules)) }));
  return configWith((c) => (c.runtime = `./${dir}`));
}

test('B1 runtime manifest: a module key that is not a framework module is never printed; a framework module name is', async () => {
  const { MODULES } = await import('../../packages/runtime/build.mjs');
  const { RUNTIME_MODULES } = await import('@luxel-framework/check');
  assert.deepEqual([...RUNTIME_MODULES].sort(), MODULES.map((m) => m.name).sort(), "the allowlist is the framework's module list");
  const key = canary('private-canary-');
  // Its integrity matches: --check passes, and its ok line counts the key without naming it.
  const matching = runtimeCopy((modules) => ({ [key]: modules.core, ...modules }));
  const ok = host(matching, {}, ['--check']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /runtime modules core(, [a-z]+)* and 1 other — provenance: strict\n$/);
  assertNoWindow(`${ok.stdout}${ok.stderr}`, key, '--check ok line');
  // Its integrity does not match: refused, the key omitted.
  const changed = runtimeCopy((modules) => ({ [key]: { ...modules.core, integrity: 'sha256-AAAA' }, ...modules }));
  refusedBoth(changed, [{ code: 'LUXEL-S021', params: {} }], key, 'a changed private module');
  // Control: a framework module is named.
  const core = runtimeCopy((modules) => ({ ...modules, core: { ...modules.core, integrity: 'sha256-AAAA' } }));
  refusedBoth(core, [{ code: 'LUXEL-S021', params: { module: 'core' } }], key, 'a changed framework module');
});

test('B1 configuration: a hand-edited surface key and its page path are never printed by --check or a start', () => {
  const key = canary('private-canary-');
  const view = Object.keys(base.views).find((id) => base.views[id].manifest);
  const config = configWith((c) => (c.surfaces = { [key]: { page: `${key}/missing.html`, contract: view } }));
  assert.equal(host(join(app.dir, 'luxel.config.json'), {}, ['--check']).status, 0, 'control: the built config passes --check');
  refusedBoth(config, [{ code: 'LUXEL-S022', params: {} }], key, 'a surface key');
});

test('B1 configuration: a route path, a streamed view key and invalid JSON are refused by code, never quoted', () => {
  const path = canary('/Private-Route-');
  refusedBoth(configWith((c) => (c.routes = [{ path, view: 'contacts' }])), [{ code: 'LUXEL-S018', params: { cause: 'LUXEL-E064', kind: 'path', count: '1' } }], path, 'a route path');
  const viewId = canary('private-streamed-');
  refusedBoth(
    configWith((c) => {
      c.identity = IDENTITY;
      c.views[viewId] = { ...c.views[Object.keys(c.views)[0]], stream: true };
    }),
    [{ code: 'LUXEL-M001', params: { source: 'view' } }],
    viewId,
    'a streamed view',
  );
  const json = canary('private-json-');
  const file = join(app.dir, `b1-${randomBytes(4).toString('hex')}.json`);
  writeFileSync(file, `{"${json}": `);
  refusedBoth(file, [{ code: 'LUXEL-S010', params: { reason: 'not-json' } }], json, 'invalid JSON');
});

test('B1 callee errors: what a callee throws never leaves startHost or luxel-host with its message', async () => {
  // A renderer the runtime does not provide: @luxel-framework/check's modulesFor throws a plain Error quoting it.
  const renderer = canary('private-renderer-');
  const variant = Object.keys(base.variants)[0];
  const config = configWith((c) => (c.variants[variant].renderer = renderer));
  refusedBoth(config, [{ code: 'LUXEL-S022', params: {} }], renderer, 'a renderer');
  await withEnv({}, () => assert.rejects(startHost(config, 0), (error) => error instanceof HostStartError && error.message === 'LUXEL-S022 (build-invalid)' && !`${error.message}${error.stack}`.includes(renderer)));
  // Bindings that throw while they load.
  const message = canary('private-bindings-threw-');
  writeFileSync(join(app.dir, 'server', 'b1-throws.mjs'), `throw new Error(${JSON.stringify(message)});\n`);
  const { refusals, out } = refused(
    configWith((c) => (c.bindings = 'server/b1-throws.mjs')),
    {},
    'bindings throw',
  );
  assert.deepEqual(refusals, [{ code: 'LUXEL-S030', params: {} }]);
  assertNoWindow(out, message, 'bindings throw');
  // Anything else thrown below the host: a session store whose kind getter throws, under gateway identity.
  const getter = canary('private-getter-threw-');
  const lines = ["import { createMemorySessionStore } from '@luxel-framework/gateway';", `export const sessionStore = { ...createMemorySessionStore(), get kind() { throw new Error(${JSON.stringify(getter)}); } };`, 'export const identityPrincipal = (claims) => ({ userId: String(claims.sub) });', ''];
  writeFileSync(join(app.dir, 'server', 'b1-getter.mjs'), lines.join('\n'));
  const identity = configWith((c) => {
    c.identity = IDENTITY;
    c.bindings = 'server/b1-getter.mjs';
    delete c.events;
  });
  await withEnv({}, () => assert.rejects(startHost(identity, 0), (error) => error instanceof HostStartError && /^LUXEL-S099 \(start-failed\) ref=e-[0-9a-f]{16}$/.test(error.message) && !`${error.message}${error.stack}`.includes(getter)));
});

test('B1 callee refusals: luxel-host prints only the code read and validated on the first access', async () => {
  const value = canary('private-refusal-code-');
  writeFileSync(join(app.dir, 'server', 'b1-changing-refusal.mjs'), `
    import { HostStartError } from ${HOST_MODULE};
    let reads = 0;
    throw new HostStartError('LUXEL-S030', {}, [{
      get code() { return ++reads === 1 ? 'LUXEL-S006' : ${JSON.stringify(value)}; },
      get params() { return { binding: 'sessionStore', var: ${JSON.stringify(value)} }; },
    }]);
  `);
  const config = configWith((c) => (c.bindings = 'server/b1-changing-refusal.mjs'));
  const run = host(config);
  assert.equal(run.status, 1);
  assertNoWindow(`${run.stdout}${run.stderr}`, value, 'changing refusal');
  const expected = [{ code: 'LUXEL-S030', params: {} }, { code: 'LUXEL-S006', params: { binding: 'sessionStore' } }];
  assert.deepEqual(refusalsOf(run.stderr, 'changing refusal'), expected);
  await withEnv({}, () => assert.rejects(startHost(config, 0), (error) => {
    assert.deepEqual(error.refusals, expected);
    return true;
  }));
});

test('B1 callee errors: startHost returns a fresh frozen copy of the recorded refusal', async () => {
  const value = canary('private-edited-error-');
  const path = join(app.dir, 'server', 'b1-edited-error.mjs');
  writeFileSync(path, `
    import { HostStartError } from ${HOST_MODULE};
    export * from './bindings.mjs';
    export const original = new HostStartError('LUXEL-S064', { count: 1 }, [{ code: 'LUXEL-S006', params: {} }]);
    export const revocations = { async list() {
      original.message = original.code = ${JSON.stringify(value)};
      original.params = { var: ${JSON.stringify(value)} };
      original.refusals = [];
      throw original;
    } };
  `);
  const config = configWith((c) => (c.bindings = 'server/b1-edited-error.mjs'));
  const { original } = await import(pathToFileURL(path).href);
  await withEnv({}, () => assert.rejects(startHost(config, 0), (error) => {
    assert.equal(error.message, 'LUXEL-S064 (build-revoked) count=1; LUXEL-S006 (dev-session-file-set)');
    assert.equal(error.code, 'LUXEL-S064');
    assert.deepEqual(error.params, { count: 1 });
    assert.deepEqual(error.refusals, [{ code: 'LUXEL-S064', params: { count: 1 } }, { code: 'LUXEL-S006', params: {} }]);
    assert.ok(error instanceof HostStartError);
    assert.notEqual(error, original);
    assert.ok(Object.isFrozen(error) && Object.isFrozen(error.refusals));
    for (const refusal of error.refusals) assert.ok(Object.isFrozen(refusal) && Object.isFrozen(refusal.params));
    for (const field of ['message', 'code', 'params']) assert.equal(Reflect.set(error, field, value), false, field);
    assertNoWindow(error.stack, value, 'rejection stack');
    return true;
  }));
});

test('B1 session stores: the start refusal uses the same kind the host inspected', () => {
  writeFileSync(join(app.dir, 'server', 'b1-changing-store.mjs'), `
    let reads = 0;
    export const sessionStore = { get kind() { return ++reads === 1 ? 'delegated' : 'memory'; } };
  `);
  const config = configWith((c) => {
    c.identity = IDENTITY;
    c.bindings = 'server/b1-changing-store.mjs';
    delete c.events;
  });
  assert.deepEqual(refused(config, {}, 'changing store').refusals, [{ code: 'LUXEL-M002', params: { store: 'delegated' } }]);
});

test('B1 adapters: a static load uses the adapter ID the host validated', () => {
  writeFileSync(join(app.dir, 'server', 'b1-changing-adapter.mjs'), `
    import { HostStartError } from ${HOST_MODULE};
    export * from './bindings.mjs';
    let reads = 0;
    export const views = [{
      get viewId() { return ++reads === 1 ? 'login' : 'other'; },
      public: true,
      version: 0,
      async load() { return { stateVersion: this.version, zones: {} }; },
      async handleEvent() { throw new Error('unused'); },
    }];
    export const revocations = { async list() { throw new HostStartError('LUXEL-S064'); } };
  `);
  const config = configWith((c) => {
    c.bindings = 'server/b1-changing-adapter.mjs';
    delete c.events;
  });
  assert.deepEqual(refused(config, {}, 'changing adapter').refusals, [{ code: 'LUXEL-S064', params: {} }]);
});

test('M1 bindings: startHost refuses an invalid views export', async (t) => {
  for (const [name, expression] of [
    ['an object keyed by view id', '{ login: {} }'],
    ['false', 'false'],
    ['a string', '"login"'],
    ['null', 'null'],
    ['undefined', 'undefined'],
    ['an array without an iterator', 'Object.assign([], { [Symbol.iterator]: undefined })'],
  ]) {
    await t.test(name, async () => {
      const file = `server/b1-views-${randomBytes(4).toString('hex')}.mjs`;
      writeFileSync(join(app.dir, file), `
        import { HostStartError } from ${HOST_MODULE};
        export * from './bindings.mjs';
        export const views = ${expression};
        // Stop before listening if start-up gets past bindings validation.
        export const revocations = { async list() { throw new HostStartError('LUXEL-S064'); } };
      `);
      const config = configWith((c) => (c.bindings = file));
      await withEnv({}, () => assert.rejects(startHost(config, 0), (error) => {
        assert.ok(error instanceof HostStartError);
        assert.deepEqual(error.refusals, [{ code: 'LUXEL-S030', params: { binding: 'views' } }]);
        return true;
      }));
    });
  }
});

test('B1 HostStartError: a reference shaped like a random one cannot carry a callee value', () => {
  const value = `e-${randomBytes(8).toString('hex')}`;
  const error = new HostStartError('LUXEL-S099', { ref: value });
  assert.match(startFailure(error), /^LUXEL-S099 \(start-failed\) ref=e-[0-9a-f]{16}; see /);
  assertNoWindow(startFailure(error), value, 'callee-chosen reference');
});

test('B1 luxel verify checks signature and files without importing bindings', async (t) => {
  const copy = classicApp({ build: false });
  t.after(() => copy.remove());
  const tools = mkdtempSync(join(tmpdir(), 'luxel-verify-tools-'));
  t.after(() => rmSync(tools, { recursive: true, force: true }));
  await installFixture(tools, ['@luxel-framework/cli', '@luxel-framework/ui']);
  const marker = join(tools, 'bindings-imported');
  const bindings = join(copy.dir, 'server', 'bindings.mjs');
  appendFileSync(bindings, `\nimport { writeFileSync } from 'node:fs';
    if (process.env.B1_IMPORT_MARKER) writeFileSync(process.env.B1_IMPORT_MARKER, 'imported');\n`);
  copyFileSync(join(ROOT, 'package-lock.json'), join(copy.dir, 'package-lock.json'));
  const modules = join(copy.dir, 'node_modules');
  const dependency = join(modules, 'b1-dep', 'index.js');
  unlinkSync(modules);
  cpSync(join(tools, 'node_modules'), modules, { recursive: true, dereference: true });
  mkdirSync(join(modules, 'b1-dep'), { recursive: true });
  writeFileSync(join(modules, 'b1-dep', 'package.json'), JSON.stringify({ name: 'b1-dep', version: '1.0.0' }));
  const packageFile = join(copy.dir, 'package.json');
  const pkg = JSON.parse(readFileSync(packageFile, 'utf8'));
  pkg.dependencies['b1-dep'] = '1.0.0';
  writeFileSync(packageFile, JSON.stringify(pkg));
  writeFileSync(dependency, 'module.exports = 1;\n');
  const run = (args, env = {}) => runCli([join(tools, CLI_PATH), ...args], copy.dir, { ...process.env, ...env });
  const built = run(['build']);
  assert.equal(built.status, 0, built.stderr);
  const keys = run(['keygen']);
  assert.equal(keys.status, 0, keys.stderr);
  const signingKey = /LUXEL_SIGNING_KEY=(\S+)/.exec(keys.stdout)[1];
  const provenanceKeys = /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(keys.stdout)[1];
  const verify = () => run(['verify'], { LUXEL_PROVENANCE_KEYS: provenanceKeys, B1_IMPORT_MARKER: marker });
  await t.test('unsigned build', () => {
    const checked = verify();
    assert.equal(checked.status, 1, checked.stderr);
    assert.match(checked.stderr, /has no signed provenance/);
    assert.equal(existsSync(marker), false, 'unsigned bindings ran');
  });
  rmSync(marker, { force: true });
  const prepared = run(['sign', '--prepare'], { B1_IMPORT_MARKER: marker });
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.ok(existsSync(marker), 'control: preparation imported bindings');
  rmSync(marker);
  const signed = run(['sign'], { LUXEL_SIGNING_KEY: signingKey });
  assert.equal(signed.status, 0, signed.stderr);
  const checked = verify();
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(existsSync(marker), false, 'verified bindings were not imported');
  await t.test('tampered dependency', () => {
    writeFileSync(dependency, 'module.exports = 2;\n');
    const checked = verify();
    assert.match(checked.stderr, /dependency file changed: node_modules\/b1-dep\/index\.js/);
    assert.equal(checked.status, 1, 'verification must fail even when stderr already explains the change');
    assert.equal(existsSync(marker), false, 'bindings ran with a tampered dependency');
  });
  writeFileSync(dependency, 'module.exports = 1;\n');
  rmSync(marker, { force: true });
  await t.test('tampered bindings', () => {
    appendFileSync(bindings, '\n// changed after signing\n');
    const checked = verify();
    assert.equal(checked.status, 1, checked.stderr);
    assert.match(checked.stderr, /server file changed: server\/bindings\.mjs/);
    assert.equal(existsSync(marker), false, 'tampered bindings ran');
  });
});

test('B1 environment: a view key, a port and other values are never printed; the variable names are', async () => {
  // Without "kid:" the old refusal quoted the whole entry as the key id: the secret itself.
  const secret = Buffer.from(canary('private-view-key-')).toString('base64');
  const keys = refused(join(app.dir, 'luxel.config.json'), { LUXEL_VIEW_KEYS: secret }, 'a view key without id');
  assert.deepEqual(keys.refusals, [{ code: 'LUXEL-S005', params: {} }]);
  assertNoWindow(keys.out, secret, 'a view key without id');
  const proxy = canary('private-proxy-');
  const env = refused(join(app.dir, 'luxel.config.json'), { LUXEL_TRUST_PROXY: proxy }, 'a trusted proxy');
  assert.deepEqual(env.refusals, [{ code: 'LUXEL-S001', params: { var: 'LUXEL_TRUST_PROXY' } }]);
  assertNoWindow(env.out, proxy, 'a trusted proxy');
  // Production without its required variables: every problem, each by code and variable name.
  const production = refused(join(app.dir, 'luxel.config.json'), { LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: null, LUXEL_HOSTS: null, LUXEL_PROVENANCE_KEYS: null }, 'production without variables');
  assert.deepEqual(production.refusals, ['LUXEL_VIEW_KEYS', 'LUXEL_HOSTS', 'LUXEL_PROVENANCE_KEYS'].map((name) => ({ code: 'LUXEL-S002', params: { var: name } })));
  // A port in use: LUXEL-S070, not a raw exception quoting the port.
  const holder = createServer();
  await new Promise((done) => holder.listen(0, done));
  try {
    const port = String(holder.address().port);
    const run = refused(join(app.dir, 'luxel.config.json'), { PORT: port }, 'a port in use');
    assert.deepEqual(run.refusals, [{ code: 'LUXEL-S070', params: { reason: 'address-in-use' } }]);
    assert.ok(!run.out.includes(port) && !/EADDRINUSE|\n\s+at /.test(run.out), `no port, exception text or stack: ${run.out}`);
  } finally {
    holder.close();
  }
  // Control: the same app starts.
  await new Promise((done, fail) => {
    const child = spawn(process.execPath, [HOST_CLI, 'luxel.config.json'], { cwd: app.dir, env: { ...process.env, PORT: '0', LUXEL_GATEWAY_LOG: '0', LUXEL_ENV: 'development', LUXEL_VIEW_KEYS: VIEW_KEYS }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => child.kill(), 30_000);
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (/luxel-host: serving/.test(out)) child.kill();
    });
    child.on('exit', () => {
      clearTimeout(timer);
      if (/luxel-host: serving/.test(out)) done();
      else fail(new Error(`control did not start: ${out}`));
    });
  });
});

test('B1 HostStartError: only parameters of a closed set, whatever their shape', () => {
  const value = canary('private-param-');
  const error = new HostStartError('LUXEL-S021', { module: value, var: value, view: value, surface: 'home', binding: 'sessionStore', cause: 'LUXEL-E999', count: -1, secret: value });
  assert.equal(error.code, 'LUXEL-S021');
  assert.deepEqual({ ...error.params }, { binding: 'sessionStore' });
  assert.equal(error.message, 'LUXEL-S021 (runtime-module-changed) binding=sessionStore');
  assert.equal(startFailure(error), 'LUXEL-S021 (runtime-module-changed) binding=sessionStore; see docs/guide/reference/start-up-codes.md');
  assertNoWindow(`${error.message}${error.stack}`, value, 'parameters');
  assert.equal(new HostStartError(value).code, 'LUXEL-S099');
  // A HostStartError the host did not build (forged with its prototype) or whose message was changed: never its text.
  const forged = Object.create(HostStartError.prototype, { message: { value: value }, code: { value: 'LUXEL-S002' } });
  assert.match(startFailure(forged), /^LUXEL-S099 \(start-failed\) ref=e-[0-9a-f]{16}; see /);
  const edited = new HostStartError('LUXEL-S006');
  edited.message = value;
  assert.equal(startFailure(edited), 'LUXEL-S006 (dev-session-file-set); see docs/guide/reference/start-up-codes.md');
  assert.match(startFailure(Object.assign(new Error(value), { code: value })), /^LUXEL-S099 \(start-failed\) ref=e-[0-9a-f]{16}; see docs\/guide\/reference\/start-up-codes\.md$/);
  assert.match(startFailure(Object.assign(new Error(value), { code: 'LUXEL-E029' })), /^LUXEL-S099 \(start-failed\) cause=LUXEL-E029 ref=e-[0-9a-f]{16}; see /);
  assert.equal(startFailure(Object.assign(new Error(value), { code: 'LUXEL-M001' })), 'LUXEL-M001 (streamed-pages-need-stage-S1-B); see docs/guide/reference/start-up-codes.md');
});
