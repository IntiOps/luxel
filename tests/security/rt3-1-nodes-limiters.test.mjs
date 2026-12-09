import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Server } from 'node:http';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildApp, startHost, servedHashes } from '../../packages/gateway/dist/src/host.js';
import { ownedFiles, parseSigningKey, PROVENANCE_FILE, sha256, SIGNATURE_FILE, signProvenance } from '../../packages/gateway/dist/src/provenance.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';

const gateway = new URL('../../packages/gateway/dist/src/index.js', import.meta.url).href;
const sharedBindings = new URL('../fixtures/rt3-1/bindings.mjs', import.meta.url);
const signing = parseSigningKey(`rt3:${Buffer.alloc(32, 31).toString('base64url')}`);
const memoryLimiter = 'createRateLimiter({ capacity: 1, refillPerSecond: 1 })';
const publicSignIn = { public: true, identity: 'username' };
const defaults = { publicRateLimiter: undefined, anonymousRateLimiter: undefined, sessionStartLimiter: undefined, surfaceStore: undefined };

// Exercise the real startup path with a signed build. The listener is the only mocked host operation.
function signedApp(t, { view = publicSignIn, dynamic = true, bindings = {}, env = {} } = {}) {
  const dir = mkdtempSync(join(import.meta.dirname, '.rt3-1-'));
  const saved = process.env;
  process.env = {
    LUXEL_ENV: 'production', LUXEL_NODES: '3', LUXEL_HOSTS: 'app.example.com', LUXEL_GATEWAY_LOG: '0',
    LUXEL_VIEW_KEYS: `rt3:${Buffer.alloc(32, 32).toString('base64')}`,
    LUXEL_PROVENANCE_KEYS: `rt3:${signing.publicKey}`, ...env,
  };
  // 2026-12-07 (integration with the whole-tree provenance work): a strict in-process start now checks the start
  // environment first and refuses the test runner's own Node flags (LUXEL-S065 exec-argv). These tests target the
  // binding refusals, so they start with provenance forced off; provenance itself is covered through the CLI suites.
  delete process.env.LUXEL_PROVENANCE_KEYS;
  process.env.LUXEL_PROVENANCE_LEVEL = 'off';
  process.env.LUXEL_PROVENANCE_FORCE_OFF = '1';
  t.after(() => {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  });
  const write = (file, data) => writeFileSync(join(dir, file), typeof data === 'string' ? data : JSON.stringify(data));
  mkdirSync(join(dir, 'runtime', 'dist'), { recursive: true });
  mkdirSync(join(dir, '.luxel'));
  const core = 'export {};';
  write('runtime/package.json', {});
  write('runtime/dist/core.js', core);
  write('runtime/dist/runtime-manifest.json', {
    modules: { core: { file: 'core.js', integrity: sha256(core), provides: [{ name: 'zone.text', version: '1.0.0' }] } },
    renderers: { dom: { module: 'core', zones: {} } }, profiles: {},
  });
  write('page.html', '<!doctype html><html><head></head><body></body></html>');
  write('manifest.json', {
    vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'login', title: 'Sign in',
    requires: [{ name: 'zone.text', version: '^1.0.0' }], optional: [], trustDomain: 'self', dataClass: 'public',
    zones: [{ zoneId: 'title', kind: 'text', label: 'Sign in' }], events: [],
  });
  // 2026-12-07 (integration with RT3B-1): a surface contract may not be static or sign-in (LUXEL-S056), so the
  // surface uses its own event-less public view 'helper' instead of 'login'; the binding checks are unchanged.
  write('helper.json', {
    vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'helper', title: 'Helper',
    requires: [{ name: 'zone.text', version: '^1.0.0' }], optional: [], trustDomain: 'self', dataClass: 'public',
    zones: [{ zoneId: 'title', kind: 'text', label: 'Helper' }], events: [],
  });
  write('.luxel/events.json', { views: { login: { zones: {}, events: {} }, ...(dynamic ? { helper: { zones: {}, events: {} } } : {}) } });
  write('events.mjs', 'export {};');
  write('bindings.mjs', `
    export * from ${JSON.stringify(sharedBindings.href)};
    import * as shared from ${JSON.stringify(sharedBindings.href)};
    import { createRateLimiter } from ${JSON.stringify(gateway)};
    const localSurfaceStore = { put: shared.surfaceStore.put, get: shared.surfaceStore.get };
    ${Object.entries(bindings).map(([name, source]) => `export const ${name} = ${source};`).join('\n')}
  `);
  const config = {
    runtime: './runtime', bindings: 'bindings.mjs', events: 'events.mjs', assets: {},
    views: { login: { page: 'page.html', manifest: 'manifest.json', ...view }, ...(dynamic ? { helper: { page: 'page.html', manifest: 'helper.json', public: true } } : {}) },
    variants: { dom: { renderer: 'dom' } }, home: '/dom/login',
    ...(dynamic ? { surfaces: { assistant: { page: 'page.html', contract: 'helper' } } } : {}),
  };
  write('luxel.config.json', config);
  const hashes = (files) => Object.fromEntries(files.map((file) => [file, sha256(readFileSync(join(dir, file)))]));
  const provenance = Buffer.from(JSON.stringify({
    format: 'luxel-provenance/1', files: hashes(ownedFiles(dir)),
    server: hashes(['bindings.mjs', 'events.mjs', 'manifest.json', ...(dynamic ? ['helper.json'] : []), 'page.html', relative(dir, fileURLToPath(sharedBindings))]),
    dependencies: {}, served: servedHashes(buildApp(config, dir), new Map()),
  }));
  writeFileSync(join(dir, PROVENANCE_FILE), provenance);
  writeFileSync(join(dir, SIGNATURE_FILE), signProvenance(provenance, signing));
  const listen = t.mock.method(Server.prototype, 'listen', function (_port, callback) {
    callback();
    return this;
  });
  return { start: () => startHost(join(dir, 'luxel.config.json'), 0), listen };
}

async function assertRefused(t, binding, options) {
  const app = signedApp(t, options);
  const sessionStore = binding === 'sessionStore';
  await assert.rejects(async () => {
    const host = await app.start();
    await host.close();
  }, {
    code: 'LUXEL-S004',
    params: { binding, ...(sessionStore ? { store: 'postgres' } : {}) },
    message: `LUXEL-S004 (nodes-need-shared-binding) binding=${binding}${sessionStore ? ' store=postgres' : ''}`,
  });
  assert.equal(app.listen.mock.callCount(), 0);
}

for (const [binding, memory] of Object.entries({
  publicRateLimiter: memoryLimiter,
  anonymousRateLimiter: memoryLimiter,
  sessionStartLimiter: memoryLimiter,
  surfaceStore: '{ ...localSurfaceStore, shared: false }',
})) {
  const view = binding === 'publicRateLimiter' ? publicSignIn : { public: binding !== 'surfaceStore' };
  for (const [kind, source] of [
    ['the process-local default', undefined],
    ['an explicit memory binding', memory],
    ['a binding with no shared flag', binding === 'surfaceStore' ? 'localSurfaceStore' : `{ take: shared.${binding}.take }`],
    ['a truthy non-boolean flag', `{ ...shared.${binding}, shared: 'yes' }`],
  ]) {
    test(`RT3-1: three production nodes refuse ${kind} for ${binding}`, (t) =>
      assertRefused(t, binding, { view, dynamic: binding === 'surfaceStore', bindings: { [binding]: source } }));
  }
}

test('RT3-1: a static view without identity still needs a shared public rate limiter', (t) =>
  assertRefused(t, 'publicRateLimiter', { view: { public: true, static: true }, dynamic: false, bindings: { publicRateLimiter: memoryLimiter } }));

for (const binding of ['sessionStore', 'rateLimiter', 'loadRateLimiter', 'replayGuard', 'revocations']) {
  test(`RT3-1: three production nodes refuse a truthy non-boolean shared flag for ${binding}`, (t) =>
    assertRefused(t, binding, {
      view: { public: true, static: true },
      bindings: { [binding]: `{ ...shared.${binding}, shared: 'yes' }` },
    }));
}

test('RT3-1: a surface backed by a static public view still needs the anonymous rate limiter', (t) =>
  assertRefused(t, 'anonymousRateLimiter', { view: { public: true, static: true }, bindings: { anonymousRateLimiter: undefined } }));

for (const [name, options] of [
  ['three production nodes with shared bindings', {}],
  ['three production nodes with a plain public view and no public limiter', { view: { public: true }, bindings: { publicRateLimiter: undefined } }],
  ['three production nodes with a private view and unused defaults', { view: { identity: 'username' }, dynamic: false, bindings: defaults }],
  ['three production nodes with only a static view', { view: { public: true, static: true }, dynamic: false, bindings: { ...defaults, publicRateLimiter: 'shared.publicRateLimiter' } }],
  ['one production node with the defaults', { env: { LUXEL_NODES: '1' }, bindings: defaults }],
  ['development with the defaults', { env: { LUXEL_ENV: 'development' }, bindings: defaults }],
]) {
  test(`RT3-1: accepts ${name}`, async (t) => {
    const app = signedApp(t, options);
    const host = await app.start();
    await host.close();
    assert.equal(app.listen.mock.callCount(), 1);
  });
}
