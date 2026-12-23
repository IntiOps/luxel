// Sprint 11 (H-REDTEAM): the red team's findings, each kept from coming back. Report:
// docs/sprints/sprint-11-report.md and docs/security/CHANGELOG.md (RT-1 … RT-14).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { productionProblems, startHost } from '../../packages/gateway/dist/src/host.js';
import { createMemorySessionStore } from '../../packages/gateway/dist/src/session-store.js';
import { addressGroup, createRateLimiter, isSameOrigin } from '../../packages/gateway/dist/src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { CLASSIC, CLI, ROOT, classicApp } from '../helpers/template-app.mjs';
import { CLI_PATH, command, installFixture, launchService, protect, serviceFixture, signFixture, success, viewEnv } from './provenance-fixture.mjs';
import { SERVICE_HARNESS_SKIP } from '../helpers/service-harness.mjs';

const results = {};
after(() => writeFileSync(join(import.meta.dirname, '.results', 'redteam.json'), `${JSON.stringify(results, null, 2)}\n`));
const keys = parseViewKeys(`r:${Buffer.alloc(32, 6).toString('base64')}`);
const meta = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };

function raw(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}

/** A gateway with one public, non-static sign-in view ("in"), anonymous sessions on demand. */
async function signInGateway({ identity, accountLimit, anonymous = 3, account = 2, starts = 1000 } = {}) {
  let n = 0;
  const sessions = new Map();
  const manifest = {
    vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'in', title: 'in', requires: [{ name: 'zone.text', version: '^1.0.0' }], optional: [], trustDomain: 'app', dataClass: 'public',
    zones: [{ zoneId: 'user', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } }, { zoneId: 'result', kind: 'status' }],
    events: [{ event: 'session.login', fields: [{ name: 'user', type: 'text' }] }],
    addresses: ['user', 'result'],
  };
  const seen = [];
  const gateway = createGateway({
    views: [{ viewId: 'in', public: true, load: async () => ({ stateVersion: 0, zones: {} }), handleEvent: async (_s, e) => (seen.push(e), { ok: false, code: 'VALIDATION', message: 'no', recovery: 'none' }) }],
    manifests: () => manifest,
    resolveSession: (cookie) => sessions.get(/sid=(\w+)/.exec(cookie ?? '')?.[1]) ?? null,
    startSession: () => {
      const id = `s${++n}`.padEnd(43, 'x');
      const s = { id, userId: null, csrfToken: `c-${id}` };
      sessions.set(id, s);
      return { session: s, setCookie: `sid=${id}` };
    },
    viewKeys: keys,
    anonymousRateLimiter: createRateLimiter({ capacity: anonymous, refillPerSecond: 0.001 }),
    publicRateLimiter: createRateLimiter({ capacity: account, refillPerSecond: 0.5 }),
    sessionStartLimiter: createRateLimiter({ capacity: starts, refillPerSecond: 0.001 }),
    ...(identity ? { signInViews: (id) => (id === 'in' ? { identity, ...(accountLimit ? { accountLimit } : {}) } : undefined) } : {}),
    logger: () => {},
  });
  const server = createServer((q, s) => gateway.handle(q, s));
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  const port = server.address().port;
  /** One guess with a fresh anonymous session, as the red team did (RT-1). */
  const guess = async (user = 'demo') => {
    const st = await raw(port, '/_luxel/view/in', { headers: meta });
    if (st.status !== 200) return st.status;
    const sid = /sid=(\w+)/.exec(String(st.headers['set-cookie']))[1];
    const token = mintViewToken(keys, { viewId: 'in', buildId: 'dev', sessionBinding: sessionBinding(sid), issuedAt: Date.now(), expiresAt: Date.now() + 60_000 });
    const r = await raw(port, '/_luxel/event', { method: 'POST', headers: { ...meta, origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, 'content-type': 'application/json', cookie: `sid=${sid}`, 'x-csrf-token': `c-${sid}`, avt: token }, body: JSON.stringify([PROTOCOL_VERSION, 'in', 0, 'e'.repeat(22), 0, [user]]) });
    return r.status;
  };
  return { guess, seen, close: () => (server.closeAllConnections(), server.close()) };
}

test('RT-1: a non-static sign-in is limited per address (fresh sessions do not help) and per account when it names its identity', async () => {
  const plain = await signInGateway();
  try {
    const statuses = [];
    for (let i = 0; i < 6; i += 1) statuses.push(await plain.guess());
    results.rt1 = { perAddress: statuses };
    assert.deepEqual(statuses, [400, 400, 400, 429, 429, 429], 'three guesses, then the address bucket refuses, whatever the session');
  } finally {
    plain.close();
  }
  const named = await signInGateway({ identity: 'user', anonymous: 100, account: 2 });
  try {
    const statuses = [await named.guess('Demo'), await named.guess('demo '), await named.guess('demo'), await named.guess('other')];
    results.rt1.perAccount = statuses;
    assert.deepEqual(statuses, [400, 400, 429, 400], 'the account bucket (trimmed, lower-cased) refuses the third guess; another account is untouched');
  } finally {
    named.close();
  }
});

test('RT-2: anonymous sessions never evict a signed-in one; starting them is limited per address', async () => {
  const store = createMemorySessionStore({ maxSessions: 10 });
  const signed = await store.rotate(null, { userId: 'u1' });
  for (let i = 0; i < 100; i += 1) await store.createAnonymous();
  assert.ok(await store.resolve(signed.id), 'the signed-in session survives 100 anonymous ones');
  const anon = [];
  for (let i = 0; i < 10; i += 1) anon.push(await store.createAnonymous());
  assert.equal((await Promise.all(anon.map((a) => store.resolve(a.id)))).filter(Boolean).length, 5, 'anonymous sessions keep at most half the room');
  // Sign-ins take room from anonymous sessions first.
  for (let i = 0; i < 9; i += 1) await store.rotate(null, { userId: `u${i + 2}` });
  assert.ok(await store.resolve(signed.id));
  await store.close();
  const g = await signInGateway({ starts: 2 });
  try {
    const statuses = [await g.guess(), await g.guess(), await g.guess()];
    results.rt2 = { sessionStarts: statuses };
    assert.equal(statuses[2], 429, 'the third anonymous session from one address is refused');
  } finally {
    g.close();
  }
});

test('RT-3: accountLimit "delay" cannot be held: every attempt waits for the next slot and goes on', async () => {
  const g = await signInGateway({ identity: 'user', accountLimit: 'delay', anonymous: 100, account: 1 });
  try {
    assert.equal(await g.guess('demo'), 400);
    const started = Date.now();
    const statuses = await Promise.all([g.guess('demo'), g.guess('demo'), g.guess('demo')]);
    results.rt3 = { statuses, ms: Date.now() - started };
    assert.deepEqual(statuses, [400, 400, 400], 'no attempt is refused (each reached the handler)');
    assert.ok(Date.now() - started >= 1500, 'they waited');
    assert.equal(g.seen.length, 4);
  } finally {
    g.close();
  }
});

test('RT-4 and RT-1: a handler that ignores ctx.throttled under accountLimit "handler" does not build; a sign-in without identity warns', () => {
  const app = classicApp({ build: false });
  try {
    const cfg = join(app.dir, 'luxel.config.ts');
    writeFileSync(cfg, readFileSync(cfg, 'utf8').replace("identity: 'username' },", "identity: 'username', accountLimit: 'handler' },"));
    const run = spawnSync(process.execPath, [CLI, 'build', '--json'], { cwd: app.dir, encoding: 'utf8' });
    const found = JSON.parse(run.stdout).diagnostics.find((d) => d.code === 'LUXEL-E057');
    results.rt4 = found ? `${found.file}:${found.line} ${found.message}` : null;
    assert.equal(run.status, 1);
    assert.ok(found);
    writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(", identity: 'username', accountLimit: 'handler' }", ' }'));
    const warned = spawnSync(process.execPath, [CLI, 'build', '--json'], { cwd: app.dir, encoding: 'utf8' });
    assert.equal(warned.status, 0, warned.stdout.slice(0, 400));
    assert.ok(JSON.parse(warned.stdout).diagnostics.some((d) => d.code === 'LUXEL-W004'), 'a sign-in without identity is a warning');
  } finally {
    app.remove();
  }
});

test('RT-5: rate limits group IPv6 addresses by /64, and IPv4-mapped addresses as IPv4', () => {
  assert.equal(addressGroup('203.0.113.7'), '203.0.113.7');
  assert.equal(addressGroup('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(addressGroup('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(addressGroup('2001:db8:1:2:bbbb:cccc:dddd:eeee'), '2001:db8:1:2::/64');
  assert.equal(addressGroup('2001:DB8:0001:0002::9'), '2001:db8:1:2::/64');
  assert.equal(addressGroup('fe80::1'), 'fe80:0:0:0::/64');
  assert.equal(addressGroup('::1'), '0:0:0:0::/64');
});

test('RT-11: Origin is compared exactly, scheme included', () => {
  const req = (origin, host, { tls = false, proto } = {}) => ({ headers: { origin, host, ...(proto ? { 'x-forwarded-proto': proto } : {}) }, socket: { remoteAddress: '127.0.0.1', ...(tls ? { encrypted: true } : {}) } });
  const cases = {
    'https Origin on a direct http request to loopback': [req('https://127.0.0.1:9882', '127.0.0.1:9882'), false],
    'a trailing slash': [req('http://127.0.0.1:9882/', '127.0.0.1:9882'), false],
    'a path': [req('https://app.example/x', 'app.example'), false],
    'http Origin on a TLS connection': [req('http://localhost:9', 'localhost:9', { tls: true }), false],
    'http Origin when the proxy forwards https': [req('http://localhost:9', 'localhost:9', { proto: 'https' }), false],
    'https Origin behind a TLS proxy on loopback': [req('https://localhost:9', 'localhost:9', { proto: 'https' }), true],
    'http Origin, direct loopback run': [req('http://127.0.0.1:9882', '127.0.0.1:9882'), true],
    'https Origin, TLS terminated in front of a public name': [req('https://app.example', 'app.example'), true],
    'http Origin on a public name, even if a proxy says http': [req('http://app.example', 'app.example', { proto: 'http' }), false],
  };
  results.rt11 = {};
  for (const [name, [r, expected]] of Object.entries(cases)) {
    results.rt11[name] = isSameOrigin(r);
    assert.equal(results.rt11[name], expected, name);
  }
});

test('RT-7: a dynamic surface is usable only by the sessions the host allows', async () => {
  const manifest = { vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'surf-x', title: 's', requires: [{ name: 'zone.text', version: '^1.0.0' }], optional: [], trustDomain: 'app', dataClass: 'internal', zones: [{ zoneId: 'result', kind: 'status' }], events: [], addresses: ['result'] };
  const owner = { id: 'o'.repeat(43), userId: 'u-o', csrfToken: 'c-o' };
  const other = { id: 'p'.repeat(43), userId: 'u-p', csrfToken: 'c-p' };
  const gateway = createGateway({ views: [], manifests: () => undefined, resolveSession: (c) => (c?.includes('owner') ? owner : c?.includes('other') ? other : null), viewKeys: keys, mayUse: (id, s) => id === 'surf-x' && s.id === owner.id, logger: () => {} });
  gateway.register({ viewId: 'surf-x', load: async () => ({ stateVersion: 0, zones: {} }), handleEvent: async () => ({ ok: true, stateVersion: 0, ops: [], replayed: false }) }, manifest);
  const server = createServer((q, s) => gateway.handle(q, s));
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  try {
    const port = server.address().port;
    const mine = await raw(port, '/_luxel/view/surf-x', { headers: { ...meta, cookie: 'sid=owner' } });
    const theirs = await raw(port, '/_luxel/view/surf-x', { headers: { ...meta, cookie: 'sid=other' } });
    const event = await raw(port, '/_luxel/event', { method: 'POST', headers: { ...meta, origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, cookie: 'sid=other', 'x-csrf-token': 'c-p', 'content-type': 'application/json', avt: 'x'.repeat(20) }, body: JSON.stringify([PROTOCOL_VERSION, 'surf-x', 0, 0, []]) });
    results.rt7 = { owner: mine.status, other: theirs.status, otherEvent: event.status };
    assert.equal(mine.status, 200);
    assert.equal(theirs.status, 404);
    assert.equal(event.status, 404);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('RT-8: provenance covers the bindings and the app\'s own server modules', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const parent = serviceFixture(t);
  const dir = join(parent, 'app');
  const tools = join(parent, 'tools');
  const cli = join(tools, CLI_PATH);
  cpSync(CLASSIC, dir, { recursive: true });
  cpSync(join(ROOT, 'package-lock.json'), join(dir, 'package-lock.json'));
  await installFixture(tools, ['@luxel-framework/cli', '@luxel-framework/ui']);
  cpSync(join(tools, 'node_modules'), join(dir, 'node_modules'), { recursive: true, dereference: true });
  success(command([cli, 'build'], dir));
  const verifying = signFixture(tools, dir);
  const provenance = JSON.parse(readFileSync(join(dir, '.luxel/provenance.json'), 'utf8'));
  assert.deepEqual(Object.keys(provenance.server).sort(), ['server/bindings.mjs', 'server/contacts.mjs', 'server/users.mjs']);
  protect(dir);
  const start = (env) => launchService({ dir, env: { ...viewEnv, LUXEL_ENV: 'production', LUXEL_PROVENANCE_KEYS: verifying, ...env } });
  assert.match((await start()).stdout, /luxel-host: serving/);
  const users = join(dir, 'server', 'users.mjs');
  writeFileSync(users, `${readFileSync(users, 'utf8')}\nconsole.log('fixture server module ran');\n`);
  const control = await start({ LUXEL_ENV: 'development', LUXEL_PROVENANCE_KEYS: undefined });
  assert.match(control.stdout, /fixture server module ran/);
  assert.match(control.stdout, /luxel-host: serving/);
  const backdoor = await start();
  results.rt8 = `${backdoor.stdout}${backdoor.stderr}`.trim().split('\n').pop();
  // B1: the host prints the code and a count; luxel verify names the file.
  assert.match(`${backdoor.stdout}${backdoor.stderr}`, /not starting: LUXEL-S061 \(provenance-build-files\) count=1; see /);
  assert.match(command([cli, 'verify'], dir, { LUXEL_PROVENANCE_KEYS: verifying }).stderr, /server file changed: server\/users\.mjs/);
});

test('RT-9: luxel dev answers only its own host names (DNS rebinding)', async () => {
  const app = classicApp({ build: false });
  const child = spawn(process.execPath, [CLI, 'dev', '--port', '0'], { cwd: app.dir, env: { ...process.env, LUXEL_GATEWAY_LOG: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = '';
    const port = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(out)), 30_000);
      child.stdout.on('data', (d) => {
        out += d;
        const m = /on http:\/\/localhost:(\d+)/.exec(out);
        if (m) {
          clearTimeout(t);
          resolve(Number(m[1]));
        }
      });
    });
    const evil = await raw(port, '/dom/login', { headers: { host: `rebind.attacker.example:${port}` } });
    const good = await raw(port, '/dom/login', { headers: { host: `localhost:${port}` } });
    results.rt9 = { evil: evil.status, good: good.status };
    assert.equal(evil.status, 421);
    assert.equal(good.status, 200);
  } finally {
    child.kill();
    app.remove();
  }
});

test('RT-10: production refuses the server-timing switch', () => {
  const problems = productionProblems({ LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: 'x', LUXEL_PROVENANCE_KEYS: 'y', LUXEL_SERVER_TIMING: '1' }, {});
  assert.ok(problems.some((p) => p.startsWith('LUXEL_SERVER_TIMING is a measurement switch')));
});

test('RT-12: the lab assistant answers ?ask=__proto__ with the default proposal, not a 500', async () => {
  const { proposeSurface } = await import('../../examples/shared/server/vsa/assistant.mjs');
  for (const ask of ['__proto__', 'hasOwnProperty', 'constructor']) {
    const surface = await proposeSurface({}, { params: new URLSearchParams({ ask }) });
    assert.equal(surface.surface, 'assistant', ask);
  }
});

test('RT-14: a static file\'s Brotli bytes have their own entity tag, and a 304 varies by encoding', async () => {
  const app = classicApp();
  process.env.LUXEL_VIEW_KEYS = `r:${Buffer.alloc(32, 7).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  const host = await startHost(join(app.dir, 'luxel.config.json'), 0);
  try {
    const plain = await raw(host.port, '/dom/login', { headers: { 'accept-encoding': 'identity' } });
    const br = await raw(host.port, '/dom/login', { headers: { 'accept-encoding': 'br' } });
    assert.notEqual(plain.headers.etag, br.headers.etag);
    const revalidated = await raw(host.port, '/dom/login', { headers: { 'accept-encoding': 'br', 'if-none-match': br.headers.etag } });
    assert.equal(revalidated.status, 304);
    assert.equal(revalidated.headers.vary, 'Accept-Encoding');
    const crossed = await raw(host.port, '/dom/login', { headers: { 'accept-encoding': 'identity', 'if-none-match': br.headers.etag } });
    assert.equal(crossed.status, 200, 'the Brotli tag does not validate the plain bytes');
  } finally {
    await host.close();
    app.remove();
  }
});
