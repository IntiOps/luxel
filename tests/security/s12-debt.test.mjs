// Sprint 12 (SEC-S12): the security debt Sprint 11 left open, closed one item at a time.
//   - LUXEL-E055 at run time: a read's event id cannot be read by code outside the handler either.
//   - The Host header: luxel-host answers only the names in LUXEL_HOSTS (required in production).
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost } from '../../packages/gateway/dist/src/host.js';
import { productionProblems } from '../../packages/gateway/dist/src/host.js';
import { hostName, parseAllowedHosts } from '../../packages/gateway/dist/src/support.js';
import { classicApp } from '../helpers/template-app.mjs';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, viewRef, withoutEventId } from '../../packages/server/dist/src/index.js';
import { SERVICE_HARNESS_SKIP } from '../helpers/service-harness.mjs';

const alice = { id: 's-a', userId: 'u-a', csrfToken: 'c', roles: ['user'] };
const manifest = { viewId: 'v', zones: [{ zoneId: 'out', kind: 'text' }], events: [] };

function adapterWith(events) {
  const contract = { v: { subject: 'none', lockScope: 'user', zones: { out: { bind: 'v.out', kind: 'text' } }, events: Object.fromEntries(Object.entries(events).map(([n, e]) => [n, { fields: [], policy: e.policy && { ...e.policy, ...(e.policy.effect === 'read' ? {} : { target: 'own' }) } }])), messages: {} } };
  const definitions = [defineLoad(viewRef('v'), async (ctx) => ctx.snapshot(1, { 'v.out': 'x' })), ...Object.entries(events).map(([n, e]) => defineEvent(eventRef('v', n), e.handler))];
  return createAdapterFactory({ contract, definitions, store: createMemoryEventStore(), formatMoney: String, manifest: () => manifest, isPublic: () => false }).adapters[0];
}

test('LUXEL-E055 at run time: a read handler (or a helper it calls) that reads the event id fails with a clear error', async () => {
  const helper = (ctx) => ctx.eventId; // code outside the handler's own text, which the build does not see
  const adapter = adapterWith({
    'v.look': { policy: { roles: ['user'], effect: 'read' }, handler: (_i, ctx) => ctx.set('v.out', String(helper(ctx))) },
    'v.peek': { policy: { roles: ['user'], effect: 'read' }, handler: (_i, ctx) => ctx.set('v.out', 'eventId' in ctx ? 'has' : 'none') },
    'v.pay': { policy: { roles: ['user'] }, handler: (_i, ctx) => ctx.set('v.out', ctx.eventId) },
  });
  await assert.rejects(adapter.handleEvent(alice, { event: 'v.look', stateVersion: 1, payload: {} }), (e) => e instanceof Error && e.message.startsWith('LUXEL-E055: v/v.look is a read, and a read has no event id'));
  const peek = await adapter.handleEvent(alice, { event: 'v.peek', stateVersion: 1, payload: {} });
  assert.deepEqual(peek.ops, [{ op: 'set', zoneId: 'out', state: { text: 'none' } }], '`in` still says it is absent');
  const pay = await adapter.handleEvent(alice, { event: 'v.pay', eventId: 'UYxlmyqh64e3Hycwz5NSjA', stateVersion: 1, payload: {} });
  assert.deepEqual(pay.ops, [{ op: 'set', zoneId: 'out', state: { text: 'UYxlmyqh64e3Hycwz5NSjA' } }], 'a write keeps its id');
});

test('withoutEventId: reading throws, `in`, spreads and JSON never see it, other properties pass through', () => {
  const event = withoutEventId({ event: 'v.look', stateVersion: 3, payload: { q: 'a' } }, 'v/v.look');
  assert.throws(() => event.eventId, /^Error: LUXEL-E055: v\/v\.look is a read/);
  assert.equal('eventId' in event, false);
  assert.deepEqual({ ...event }, { event: 'v.look', stateVersion: 3, payload: { q: 'a' } });
  assert.equal(JSON.stringify(event), '{"event":"v.look","stateVersion":3,"payload":{"q":"a"}}');
  assert.equal(event.stateVersion, 3);
  // The pattern a hand-written adapter uses to forward an id to another service:
  assert.equal('eventId' in event ? event.eventId : 'minted', 'minted');
});

let app;
before(() => {
  app = classicApp();
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = `s12:${Buffer.alloc(32, 12).toString('base64')}`;
});
after(() => app?.remove());

/** Runs `work` with these environment variables set, restoring the previous values after. */
async function withEnv(vars, work) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await work();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
/** A raw GET with exactly this Host header. */
function get(port, path, host) {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method: 'GET', headers: host === null ? {} : { Host: host } }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    r.on('error', reject);
    r.end();
  });
}

test('LUXEL_HOSTS: names only (no scheme, port or wildcard), compared without port and case', () => {
  assert.deepEqual([...parseAllowedHosts('App.Example.com, www.example.com,[::1],127.0.0.1')], ['app.example.com', 'www.example.com', '[::1]', '127.0.0.1']);
  assert.equal(parseAllowedHosts(undefined), null);
  for (const bad of ['', 'https://app.example.com', 'app.example.com:443', '*.example.com', 'app..example.com', 'a b', ',', 'app.example.com,', '-bad.example']) assert.throws(() => parseAllowedHosts(bad), /LUXEL_HOSTS must list host names/, bad);
  assert.equal(hostName('App.Example.com:8443'), 'app.example.com');
  assert.equal(hostName('[::1]:3000'), '[::1]');
  assert.equal(hostName(undefined), '');
  assert.equal(hostName('evil.example/x'), '');
  assert.equal(hostName('a@b'), '');
});

test('production needs LUXEL_HOSTS; a malformed list is refused everywhere', () => {
  const base = { LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: 'x', LUXEL_PROVENANCE_KEYS: 'y' };
  assert.ok(productionProblems(base, {}).includes('LUXEL_HOSTS is required in production (the host names this app answers to, separated by commas)'));
  assert.ok(!productionProblems({ ...base, LUXEL_HOSTS: 'app.example.com' }, {}).some((p) => p.startsWith('LUXEL_HOSTS')));
  assert.ok(productionProblems({ LUXEL_ENV: 'development', LUXEL_HOSTS: 'https://x' }, {}).some((p) => p.startsWith('LUXEL_HOSTS must list host names')));
});

test('luxel-host with LUXEL_HOSTS: another Host gets 421 before anything runs; /healthz by IP still answers', async () => {
  await withEnv({ LUXEL_HOSTS: 'app.example.com' }, async () => {
    const host = await startHost(join(app.dir, 'luxel.config.json'), 0);
    try {
      const ok = await get(host.port, '/', `app.example.com:${host.port}`);
      assert.notEqual(ok.status, 421);
      for (const [path, h] of [['/', 'evil.example'], ['/', `127.0.0.1:${host.port}`], ['/_luxel/view/login', 'evil.example'], ['/', null], ['/', 'APP.example.com.evil.example']]) {
        const r = await get(host.port, path, h);
        assert.equal(r.status, 421, `${path} with Host ${h}`);
        assert.equal(r.text, 'Misdirected Request');
        assert.equal(r.headers['cache-control'], 'no-store');
      }
      assert.equal((await get(host.port, '/healthz', '10.0.0.5')).status, 200, 'a balancer probes by IP');
    } finally {
      await host.close();
    }
  });
  // Without LUXEL_HOSTS (development), any Host is served as before.
  await withEnv({ LUXEL_HOSTS: undefined }, async () => {
    const host = await startHost(join(app.dir, 'luxel.config.json'), 0);
    try {
      assert.notEqual((await get(host.port, '/', 'anything.example')).status, 421);
    } finally {
      await host.close();
    }
  });
});

test('RT-6: a state load takes a token of the session load bucket (l:s:…), refused with a 429 and Retry-After', async () => {
  const { createGateway } = await import('../../packages/gateway/dist/src/gateway.js');
  const { parseViewKeys, sessionBinding } = await import('../../packages/gateway/dist/src/view-token.js');
  const { createServer } = await import('node:http');
  const keys = [];
  let refuse = false;
  const loadRateLimiter = { take: async (k) => (keys.push(k), refuse ? { ok: false, retryAfterMs: 2500 } : { ok: true }) };
  const view = { viewId: 'v', async load() { return { stateVersion: 1, zones: {} }; }, async handleEvent() { return { ok: true, stateVersion: 1, ops: [], replayed: false }; } };
  const g = createGateway({ views: [view], manifests: () => undefined, resolveSession: () => alice, viewKeys: parseViewKeys(`k:${Buffer.alloc(32, 3).toString('base64')}`), loadRateLimiter, logger: () => {} });
  const s = createServer((req, res) => g.handle(req, res));
  await new Promise((d) => s.listen(0, '127.0.0.1', d));
  try {
    const at = () => fetch(`http://127.0.0.1:${s.address().port}/_luxel/view/v`, { headers: { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } });
    assert.equal((await at()).status, 200);
    assert.deepEqual(keys, [`l:s:${sessionBinding(alice.id)}`], 'the session binding, never the session id');
    refuse = true;
    const r = await at();
    assert.equal(r.status, 429);
    assert.equal(r.headers.get('retry-after'), '3');
    assert.deepEqual(await r.json(), { e: 'RATE_LIMITED', m: 'Demasiadas solicitudes.', r: 'retry', w: 2500 });
    // takeLoad (pages): the session's bucket, or the address's without a session.
    keys.length = 0;
    refuse = false;
    await g.takeLoad({ headers: {}, socket: { remoteAddress: '192.0.2.7' } }, null);
    await g.takeLoad({ headers: {}, socket: { remoteAddress: '192.0.2.7' } }, alice);
    assert.deepEqual(keys, ['l:a:192.0.2.7', `l:s:${sessionBinding(alice.id)}`]);
  } finally {
    s.closeAllConnections();
    s.close();
  }
});

test('RT-6: luxel-host pages take load tokens too (a static page: the address bucket, 30 then 429)', async () => {
  const host = await withEnv({ LUXEL_HOSTS: undefined }, () => startHost(join(app.dir, 'luxel.config.json'), 0));
  try {
    const statuses = [];
    let last;
    for (let i = 0; i < 31; i += 1) {
      last = await get(host.port, '/dom/login', `127.0.0.1:${host.port}`);
      statuses.push(last.status);
    }
    assert.equal(statuses.filter((s) => s === 200).length, 30, 'a burst of 30 per address (the default)');
    assert.equal(statuses.at(-1), 429);
    assert.equal(last.text, 'Too Many Requests');
    assert.ok(Number(last.headers['retry-after']) >= 1);
    assert.equal(last.headers['cache-control'], 'no-store');
  } finally {
    await host.close();
  }
});

test('RT-13: normalizeText removes zero-width and control characters, then NFC or NFKC', async () => {
  const { normalizeText } = await import('../../packages/gateway/dist/src/support.js');
  const zw = (s) => s.replace(/\|/g, '​');
  assert.equal(normalizeText(zw('vic|tim'), 'NFKC'), 'victim');
  assert.equal(normalizeText('a‌b‍c⁠d﻿e', 'NFC'), 'abcde');
  assert.equal(normalizeText('ｖｉｃｔｉｍ', 'NFKC'), 'victim', 'full-width letters fold under NFKC');
  assert.equal(normalizeText('ｖｉｃ', 'NFC'), 'ｖｉｃ', 'not under NFC');
  assert.equal(normalizeText('é', 'NFC'), 'é');
  assert.equal(normalizeText('a\u0007b\u009Fc\td\ne', 'NFKC'), 'abc\td\ne', 'controls go, tab and line breaks stay');
  assert.equal(normalizeText(zw('vic|tim'), 'none'), zw('vic|tim'));
});

test('RT-13: the gateway normalizes the identity (NFKC by default) before the account limit and the handler; per input when configured', async () => {
  const { createGateway } = await import('../../packages/gateway/dist/src/gateway.js');
  const { createHash } = await import('node:crypto');
  const { parseViewKeys, mintFormToken } = await import('../../packages/gateway/dist/src/view-token.js');
  const { PROTOCOL_VERSION } = await import('../../packages/protocol/dist/src/index.js');
  const { createServer } = await import('node:http');
  const keys = parseViewKeys(`k:${Buffer.alloc(32, 9).toString('base64')}`);
  const fields = [{ name: 'username', type: 'text' }, { name: 'payee', type: 'text' }];
  const manifest = { vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'login', title: 'login', requires: [], optional: [], trustDomain: 'app', dataClass: 'internal', zones: [{ zoneId: 'username', kind: 'input', input: { inputType: 'text', maxLength: 64 } }, { zoneId: 'payee', kind: 'input', input: { inputType: 'text', maxLength: 64 } }, { zoneId: 'go', kind: 'action', action: { event: 'session.login' } }], events: [{ event: 'session.login', fields, read: true }], addresses: ['username', 'payee', 'go'] };
  const seen = [];
  const view = { viewId: 'login', public: true, async load() { return { stateVersion: 0, zones: {} }; }, async handleEvent(_s, e) { seen.push(e.payload); return { ok: true, stateVersion: 0, ops: [], replayed: false }; } };
  const limiterKeys = [];
  const publicRateLimiter = { take: async (k) => (limiterKeys.push(k), { ok: true }) };
  let modes = { payee: 'NFKC' };
  const g = createGateway({ views: [view], manifests: () => manifest, resolveSession: () => null, viewKeys: keys, buildId: () => 'b', staticViews: () => ({ identity: 'username' }), normalizeInputs: () => modes, publicRateLimiter, logger: () => {} });
  const s = createServer((req, res) => g.handle(req, res));
  await new Promise((d) => s.listen(0, '127.0.0.1', d));
  const o = `http://127.0.0.1:${s.address().port}`;
  const send = (username, payee) => {
    const now = Date.now();
    const token = mintFormToken(keys, { viewId: 'login', buildId: 'b', nonce: createHash('sha256').update(String(Math.random())).digest('base64url').slice(0, 22), issuedAt: now, expiresAt: now + 60_000 });
    return fetch(`${o}/_luxel/event`, { method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Origin: o, 'Content-Type': 'application/json', Avt: token }, body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, [username, payee]]) });
  };
  const accountKey = (name) => `i:${createHash('sha256').update(`identity:login|${name}`).digest('base64url').slice(0, 22)}`;
  try {
    assert.equal((await send('Vic​tim', 'ａｃｍｅ')).status, 200);
    assert.deepEqual(seen.at(-1), { username: 'Victim', payee: 'acme' }, 'the handler sees normalized values');
    assert.ok(limiterKeys.includes(accountKey('victim')), 'a hidden character does not open another account bucket');
    modes = { username: 'none' };
    limiterKeys.length = 0;
    assert.equal((await send('Vic​tim', 'ａ')).status, 200);
    assert.deepEqual(seen.at(-1), { username: 'Vic​tim', payee: 'ａ' }, '"none" opts the identity out; other inputs are left as sent');
    assert.ok(limiterKeys.includes(accountKey('vic​tim')));
  } finally {
    s.closeAllConnections();
    s.close();
  }
});

test('loads need a policy: a missing one, publicLoad() on a private view and roles on a public view do not build (LUXEL-E058)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { CLI } = await import('../helpers/template-app.mjs');
  const cases = {
    missing: (t) => t.replace('    // Who may load the view (deny by default, like events).\n    load: allow(USER),\n', ''),
    'public on a private view': (t) => t.replace('    load: allow(USER),\n', '    load: publicLoad(),\n'),
    'roles on a public view': (t) => t.replace('    load: publicLoad(),\n', '    load: allow(USER),\n'),
    'a policy with refs': (t) => t.replace('    load: allow(USER),\n', "    load: allow(USER, { refs: { param: 'x' } }),\n"),
  };
  for (const [name, change] of Object.entries(cases)) {
    const copy = classicApp({ build: false });
    try {
      const file = join(copy.dir, 'server', 'contract.ts');
      const before = readFileSync(file, 'utf8');
      const after = change(before);
      assert.notEqual(after, before, `${name}: the template changed`);
      writeFileSync(file, after);
      const run = spawnSync(process.execPath, [CLI, 'build', '--json'], { cwd: copy.dir, encoding: 'utf8' });
      const codes = JSON.parse(run.stdout).diagnostics.map((d) => d.code);
      assert.equal(run.status, 1, name);
      assert.ok(codes.includes('LUXEL-E058'), `${name}: ${codes.join(',')}`);
    } finally {
      copy.remove();
    }
  }
  // The template as shipped builds (both views declare their load).
  const ok = spawnSync(process.execPath, [(await import('../helpers/template-app.mjs')).CLI, 'build', '--json'], { cwd: app.dir, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout.slice(0, 400));
});

test('loads need a policy at run time: roles are checked before the load, by the adapter, the state endpoint, pages and viewState', async () => {
  const { createGateway } = await import('../../packages/gateway/dist/src/gateway.js');
  const { parseViewKeys } = await import('../../packages/gateway/dist/src/view-token.js');
  const { createServer } = await import('node:http');
  const contract = { v: { load: { roles: ['admin'] }, zones: { out: { bind: 'v.out', kind: 'text' } }, events: {}, messages: {} }, p: { load: { public: true }, zones: { out: { bind: 'p.out', kind: 'text' } }, events: {}, messages: {} } };
  let loads = 0;
  const definitions = [defineLoad(viewRef('v'), async (ctx) => (loads++, ctx.snapshot(1, { 'v.out': 'secret' }))), defineLoad(viewRef('p'), async (ctx) => ctx.snapshot(1, { 'p.out': 'open' }))];
  const factory = createAdapterFactory({ contract, definitions, store: createMemoryEventStore(), formatMoney: String, manifest: (id) => ({ viewId: id, zones: [{ zoneId: 'out', kind: 'text' }], events: [] }), isPublic: (id) => id === 'p' });
  const [adapter, open] = factory.adapters;
  const admin = { ...alice, id: 's-admin', roles: ['admin'] };
  const anon = { id: 's-anon', userId: null, csrfToken: 'c' };
  assert.equal(adapter.mayLoad(alice), false, 'signed in, without the role');
  assert.equal(adapter.mayLoad(admin), true);
  assert.equal(adapter.mayLoad(anon), false);
  assert.equal(open.mayLoad(anon), true, 'publicLoad: anyone');
  await assert.rejects(adapter.load(alice), { message: 'view v: this session may not load it (its load policy)' });
  assert.equal(loads, 0, 'the load never ran');
  assert.deepEqual((await adapter.load(admin)).zones, { out: { text: 'secret' } });
  const sessions = { alice, admin };
  const g = createGateway({ views: factory.adapters, manifests: () => undefined, resolveSession: (c) => sessions[/sid=(\w+)/.exec(c ?? '')?.[1]] ?? null, viewKeys: parseViewKeys(`k:${Buffer.alloc(32, 4).toString('base64')}`), logger: () => {} });
  const s = createServer((req, res) => g.handle(req, res));
  await new Promise((d) => s.listen(0, '127.0.0.1', d));
  try {
    const read = (who) => fetch(`http://127.0.0.1:${s.address().port}/_luxel/view/v`, { headers: { Cookie: `sid=${who}`, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } });
    const denied = await read('alice');
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { e: 'FORBIDDEN', m: 'Vista no permitida.', r: 'none' });
    assert.equal((await read('admin')).status, 200);
  } finally {
    s.closeAllConnections();
    s.close();
  }
  assert.deepEqual(await g.pageSession('sid=alice', ['v']), { forbidden: true });
  assert.deepEqual(await g.pageSession('sid=admin', ['v']), { session: admin });
  await assert.rejects(g.viewState(alice, 'v'), { message: 'view v is not available to this session' });
  assert.equal(loads, 2, 'only the admin\'s loads ran (adapter, then the state endpoint)');
});

test('provenance: the installed production dependencies are signed file by file; luxel-host refuses a changed, added or removed one', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { CLASSIC, ROOT } = await import('../helpers/template-app.mjs');
  const { CLI_PATH, command, installFixture, launchService, protect, serviceFixture, viewEnv } = await import('./provenance-fixture.mjs');
  const parent = serviceFixture(t);
  const copy = { dir: join(parent, 'app') };
  const tools = join(parent, 'tools');
  cpSync(CLASSIC, copy.dir, { recursive: true });
  await installFixture(tools, ['@luxel-framework/cli', '@luxel-framework/ui']);
  cpSync(join(tools, 'node_modules'), join(copy.dir, 'node_modules'), { recursive: true, dereference: true });
  try {
    const nm = join(copy.dir, 'node_modules');
    mkdirSync(join(nm, 'fake-dep'));
    writeFileSync(join(nm, 'fake-dep', 'package.json'), JSON.stringify({ name: 'fake-dep', version: '1.0.0', main: 'index.js' }));
    writeFileSync(join(nm, 'fake-dep', 'index.js'), 'module.exports = 1;\n');
    const pkgPath = join(copy.dir, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    pkg.dependencies = { '@luxel-framework/gateway': '0.1.0-beta.1', '@luxel-framework/server': '0.1.0-beta.1', '@luxel-framework/runtime': '0.1.0-beta.1', 'fake-dep': '1.0.0' };
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    copyFileSync(join(ROOT, 'package-lock.json'), join(copy.dir, 'package-lock.json'));
    const run = (args, env = {}) => command([join(tools, CLI_PATH), ...args], copy.dir, env);
    assert.equal(run(['build']).status, 0);
    const keys = run(['keygen', '--kid', 's12']).stdout;
    const signing = /LUXEL_SIGNING_KEY=(\S+)/.exec(keys)[1];
    const provenanceKeys = /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(keys)[1];
    const prepared = run(['sign', '--prepare']);
    assert.equal(prepared.status, 0, prepared.stderr);
    assert.equal(run(['sign'], { LUXEL_SIGNING_KEY: signing }).status, 0);
    const signed = JSON.parse(readFileSync(join(copy.dir, '.luxel', 'provenance.json'), 'utf8'));
    const deps = Object.keys(signed.dependencies);
    assert.ok(deps.includes('fake-dep@1.0.0/index.js'));
    assert.ok(deps.some((k) => k.startsWith('@luxel-framework/gateway@') && k.endsWith('/package.json')), 'luxel-host itself is listed');
    protect(copy.dir);
    const start = async (development = false) => {
      const env = development ? { LUXEL_ENV: 'development' } : { LUXEL_ENV: 'production', LUXEL_PROVENANCE_KEYS: provenanceKeys };
      const { stdout, stderr } = await launchService({ dir: copy.dir, env: { ...viewEnv, ...env } });
      return stdout + stderr;
    };
    assert.match(await start(), /luxel-host: serving/, 'the signed build starts');
    assert.equal(run(['verify'], { LUXEL_PROVENANCE_KEYS: provenanceKeys }).status, 0, 'luxel verify agrees');
    writeFileSync(join(nm, 'fake-dep', 'index.js'), 'module.exports = 2; // tampered\n');
    // B1: the host prints the code and a count; luxel verify names the file.
    const verified = () => {
      const result = run(['verify'], { LUXEL_PROVENANCE_KEYS: provenanceKeys });
      assert.equal(result.status, 1, result.stderr);
      return result.stderr;
    };
    assert.match(await start(true), /luxel-host: serving/);
    assert.match(await start(), /not starting: LUXEL-S062 \(provenance-dependencies\) count=1; see /);
    assert.match(verified(), /dependency file changed: node_modules\/fake-dep\/index\.js/);
    writeFileSync(join(nm, 'fake-dep', 'index.js'), 'module.exports = 1;\n');
    writeFileSync(join(nm, 'fake-dep', 'extra.js'), 'require("child_process");\n');
    assert.match(await start(true), /luxel-host: serving/);
    assert.match(await start(), /not starting: LUXEL-S062 \(provenance-dependencies\) count=1; see /);
    assert.match(verified(), /dependency file added: node_modules\/fake-dep\/extra\.js/);
    rmSync(join(nm, 'fake-dep', 'extra.js'));
    rmSync(join(nm, 'fake-dep', 'index.js'));
    assert.match(await start(true), /luxel-host: serving/);
    assert.match(await start(), /not starting: LUXEL-S062 \(provenance-dependencies\) count=1; see /);
    assert.match(verified(), /dependency file missing: node_modules\/fake-dep\/index\.js/);
  } finally {
    rmSync(copy.dir, { recursive: true, force: true });
  }
});
