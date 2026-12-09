import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { appendFileSync, closeSync, cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, Server } from 'node:http';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { before, after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { projectSurface } from '@luxel-framework/check';
import { buildProject, formatText, writeBuild } from '@luxel-framework/compiler';
import { buildApp, buildDigest, createGateway, loadViews, mintViewToken, parseViewKeys, readSessionCookie, sessionBinding, startFailure, startHost, storeSessions } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { bundleRuntime } from '../../packages/runtime/build.mjs';
import { CLASSIC, CLI, templateApp } from '../helpers/template-app.mjs';

const origin = 'http://127.0.0.1';
const issuer = 'https://sso.example.test/realms/rt';
const api = { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const cookieOf = (answer) => answer.headers['set-cookie']?.[0]?.split(';')[0];
let dir, config, bindings, login, contacts;
const previousKeys = process.env.LUXEL_VIEW_KEYS;

before(async () => {
  process.env.LUXEL_VIEW_KEYS = `rt3b:${Buffer.alloc(32, 91).toString('base64')}`;
  dir = mkdtempSync(join(import.meta.dirname, '.rt3b-1-'));
  cpSync(CLASSIC, dir, { recursive: true });
  const runtime = join(dir, 'runtime');
  mkdirSync(runtime);
  writeFileSync(join(runtime, 'package.json'), '{}');
  await bundleRuntime({ outDir: join(runtime, 'dist') });
  const source = join(dir, 'luxel.config.ts');
  writeFileSync(source, readFileSync(source, 'utf8')
    .replace("  lang: 'en',", `  lang: 'en', runtime: ${JSON.stringify(runtime)},`)
    .replace("contacts: { loginView: 'login' }", "contacts: { loginView: 'login', normalize: { name: 'NFKC' } },\n    admin: { loginView: 'login' }")
    .replace('  variants: {', "  surfaces: { helper: { title: 'Helper', contract: 'contacts', loginView: 'login' }, staff: { title: 'Staff', contract: 'admin', loginView: 'login' } },\n  variants: {"));
  writeFileSync(join(dir, 'src/views/admin.view.tsx'), `
    import { Action, Status, View } from '@luxel-framework/ui';
    export default () => <View title="Admin" dataClass="internal"><Action id="inspect" event="staff.inspect" status="result">Inspect</Action><Status id="result" /></View>;
  `);
  const contract = join(dir, 'server/contract.ts');
  writeFileSync(contract, readFileSync(contract, 'utf8').replace('  login: {', `
    admin: { state: {}, load: allow(['admin']), events: { 'staff.inspect': allow(['admin'], { effect: 'read' }) } },
    login: {
  `));
  const events = join(dir, 'server/events.ts');
  appendFileSync(events, `
    export const admin = defineLoad(views.admin, async (ctx) => ctx.snapshot(0, {}));
    export const inspect = defineEvent(events.staffInspect, async (_input, ctx) => ctx);
  `);
  const bindingPath = join(dir, 'server/bindings.mjs');
  appendFileSync(bindingPath, `
    import { storeSessions } from '@luxel-framework/gateway';
    const sessions = storeSessions(sessionStore);
    export const flags = { admin: false, blocked: false, publicTakes: 0, eventKeys: [] };
    export async function resolveSession(cookie) {
      const session = await sessions.resolveSession(cookie);
      return session && flags.admin ? { ...session, roles: ['admin'] } : session;
    }
    export const identityPrincipal = () => ({ userId: 'u-demo', roles: ['user'] });
    export const rateLimiter = { take(key) {
      flags.eventKeys.push(key);
      return flags.blocked && key.startsWith('s:') ? { ok: false, retryAfterMs: 1000 } : { ok: true };
    } };
    export const publicRateLimiter = { take() {
      return ++flags.publicTakes <= 6 ? { ok: true } : { ok: false, retryAfterMs: 1000 };
    } };
    const action = (event) => [{ type: 'Action', id: 'go', event, label: 'Go', status: 'result' }, { type: 'Status', id: 'result' }];
    const field = (name, input = 'text') => ({ type: 'Field', name, label: name, input });
    export const proposals = {
      login: [field('username'), field('password', 'password'), ...action('session.login')],
      contacts: [field('name'), field('email'), ...action('contact.add')],
      admin: action('staff.inspect'),
    };
    const produce = (surface, fallback) => async (_session, { params }) => {
      const contract = params.get('c') ?? fallback;
      return { surface, contract, title: 'Helper', dataClass: 'internal', components: proposals[contract] };
    };
    export const surfaces = { helper: produce('helper', 'contacts'), staff: produce('staff', 'admin') };
    export const saved = new Map();
    export const surfaceStore = {
      async put(entry, owner) { saved.set(entry.viewId, { entry, owner }); },
      async get(viewId, owner) { const row = saved.get(viewId); return row?.owner === owner ? row.entry : null; },
    };
  `);
  const build = await buildProject({ root: dir });
  assert.ok(build.ok, formatText(build.diagnostics));
  writeBuild(build);
  config = json(join(dir, 'luxel.config.json'));
  bindings = await import(pathToFileURL(bindingPath).href);
  login = json(join(dir, config.views.login.manifest));
  contacts = json(join(dir, config.views.contacts.manifest));
});

after(() => {
  if (previousKeys === undefined) delete process.env.LUXEL_VIEW_KEYS;
  else process.env.LUXEL_VIEW_KEYS = previousKeys;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// Exercise the actual host listener and HTTP parser over paired streams, with no loopback socket.
async function start(t, path = join(dir, 'luxel.config.json')) {
  let server;
  const listen = t.mock.method(Server.prototype, 'listen', function (_port, ready) {
    server = this;
    ready();
    return this;
  });
  try {
    const host = await startHost(path, 0);
    t.after(() => host.close());
  } finally {
    listen.mock.restore();
  }
  return requestThrough(server);
}

function requestThrough(server) {
  return (path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const endpoint = (deliver) => new Duplex({
      read() {},
      write(chunk, _encoding, done) { deliver(chunk); done(); },
      final(done) { deliver(null); done(); },
    });
    const client = endpoint((chunk) => peer.push(chunk));
    const peer = endpoint((chunk) => client.push(chunk));
    peer.remoteAddress = '127.0.0.1';
    server.emit('connection', peer);
    const req = request({
      host: '127.0.0.1', path, method, createConnection: () => client,
      headers: { Host: '127.0.0.1', Connection: 'close', ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
    }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject).end(body);
  });
}

function state(send, viewId, headers = {}) {
  return send(`/_luxel/view/${viewId}`, { headers: { ...api, ...headers } });
}

function event(send, manifest, loaded, headers, payload, name = manifest.events[0].event) {
  const { viewToken, stateVersion } = JSON.parse(loaded.body);
  return send('/_luxel/event', {
    method: 'POST',
    headers: { ...api, ...headers, 'Content-Type': 'application/json', Avt: viewToken, ...(loaded.headers['x-luxel-csrf'] ? { 'X-CSRF-Token': loaded.headers['x-luxel-csrf'] } : {}) },
    body: encodeEventRequest(manifest, { event: name, eventId: randomUUID(), stateVersion, payload }),
  });
}

function refusal(answer, status, code) {
  assert.equal(answer.status, status, answer.body);
  assert.equal(JSON.parse(answer.body).e, code);
}

async function signIn(send) {
  bindings.flags.publicTakes = 0;
  const form = await state(send, 'login');
  assert.equal(form.status, 200, form.body);
  // The probe's demo account, with its identity entered in compatibility characters.
  const answer = await event(send, login, form, {}, { username: 'ｄｅｍｏ', password: 'demo-password' });
  assert.equal(answer.status, 200, answer.body);
  const cookie = cookieOf(answer);
  assert.ok(cookie);
  return { Cookie: cookie };
}

async function surface(send, path, headers) {
  const page = await send(path, { headers });
  assert.equal(page.status, 200, page.body);
  const url = /data-luxel-manifest="([^"]+)"/.exec(page.body)?.[1];
  assert.ok(url);
  const answer = await send(url, { headers });
  assert.equal(answer.status, 200, answer.body);
  return { url, manifest: JSON.parse(answer.body) };
}

function refusedPage(answer) {
  assert.deepEqual([answer.status, answer.body, answer.headers['cache-control'], cookieOf(answer)], [422, 'Surface refused by policy.', 'no-store', undefined]);
}

function refusedLoginProjection(loaded, headers) {
  const { views } = json(join(dir, '.luxel/events.json'));
  const { manifest } = projectSurface({ surface: 'helper', contract: 'login', title: 'Helper', dataClass: 'internal', components: bindings.proposals.login }, {
    contract: views, manifest: () => login,
  });
  const hash = createHash('sha256').update(JSON.stringify(manifest)).digest('hex').slice(0, 12);
  const issuedAt = Date.now();
  const viewToken = mintViewToken(parseViewKeys(process.env.LUXEL_VIEW_KEYS), {
    viewId: manifest.viewId, buildId: `${hash}.${buildDigest(dir).slice(0, 16)}`,
    sessionBinding: sessionBinding(readSessionCookie(headers.Cookie)), issuedAt, expiresAt: issuedAt + 30_000,
  });
  return { manifest, loaded: { ...loaded, body: JSON.stringify({ ...JSON.parse(loaded.body), viewToken }) } };
}

test('a contacts surface cannot substitute a different role-gated contract', async (t) => {
  const send = await start(t);
  const anonymous = await send('/dom/helper');
  assert.deepEqual([anonymous.status, anonymous.headers.location, cookieOf(anonymous)], [302, '/dom/login', undefined]);
  const headers = await signIn(send);
  const { manifest } = await surface(send, '/dom/helper', headers);
  assert.deepEqual(manifest.events.map((event) => event.event), ['contact.add']);
  refusal(await state(send, 'admin', headers), 403, 'FORBIDDEN');
  const logs = [];
  const write = process.stderr.write;
  const capture = t.mock.method(process.stderr, 'write', function (line, ...args) {
    if (typeof line === 'string' && line.includes('"msg":"luxel.surface.refused"')) logs.push(JSON.parse(line));
    return Reflect.apply(write, this, [line, ...args]);
  });
  try {
    refusedPage(await send('/dom/helper?c=admin', { headers }));
  } finally {
    capture.mock.restore();
  }
  assert.deepEqual(logs.map(({ level, msg, reason, count }) => [level, msg, reason, count]), [['warn', 'luxel.surface.refused', 'policy', 1]]);
});

test('cookie identity refuses sign-in projections and preserves the existing session', async (t) => {
  const send = await start(t);
  const headers = await signIn(send);
  const { manifest } = await surface(send, '/dom/helper', headers);
  const loaded = await state(send, manifest.viewId, headers);
  assert.equal(loaded.status, 200);
  const marker = await event(send, manifest, loaded, headers, { name: 'DemoMarker', email: 'demo@example.test' });
  assert.equal(marker.status, 200, marker.body);

  const wrong = { username: 'demo', password: 'wrong' };
  const right = { username: 'demo', password: 'demo-password' };
  const realForm = await state(send, 'login');
  refusal(await event(send, login, realForm, {}, wrong), 400, 'VALIDATION');
  refusal(await event(send, login, realForm, {}, wrong), 403, 'TOKEN_INVALID');
  refusal(await event(send, login, await state(send, 'login'), {}, wrong), 429, 'RATE_LIMITED');
  const denied = await send('/dom/helper?c=login', { headers });
  // A request to the refused projection must have the same answer for either credential.
  const target = refusedLoginProjection(loaded, headers);
  const missing = await state(send, target.manifest.viewId, headers);
  const answers = await Promise.all([wrong, right].map((input) => event(send, target.manifest, target.loaded, headers, input)));
  refusal(missing, 404, 'NOT_FOUND');
  for (const answer of answers) {
    refusal(answer, 404, 'NOT_FOUND');
    assert.equal(cookieOf(answer), undefined);
  }
  assert.equal(answers[0].body, answers[1].body);
  const stillDemo = await state(send, 'contacts', headers);
  assert.equal(stillDemo.status, 200, stillDemo.body);
  assert.match(stillDemo.body, /DemoMarker/);
  refusedPage(denied);
});

test('gateway-jwt identity refuses sign-in projections and retains the verified session', async (t) => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwksUrl = `${issuer}/jwks`;
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), jwksUrl);
    return Response.json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' }] });
  });
  const now = Math.floor(Date.now() / 1000);
  const jwt = [{ alg: 'RS256', kid: 'test' }, { iss: issuer, sub: 'alice', aud: 'account', iat: now, exp: now + 300 }]
    .map((value) => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  const headers = { Authorization: `Bearer ${jwt}.${sign('sha256', Buffer.from(jwt), keys.privateKey).toString('base64url')}` };
  const path = join(dir, 'jwt.json');
  writeFileSync(join(dir, 'server/jwt.mjs'), "export * from './bindings.mjs';\nexport const resolveSession = undefined;\n");
  writeFileSync(path, JSON.stringify({ ...config, bindings: 'server/jwt.mjs', identity: { mode: 'gateway-jwt', issuer, audience: 'account', jwksUrl } }));
  const send = await start(t, path);
  const opened = await state(send, 'contacts', headers);
  assert.equal(opened.status, 200, opened.body);
  headers.Cookie = cookieOf(opened);
  assert.ok(headers.Cookie);
  const { manifest } = await surface(send, '/dom/helper', headers);
  const loaded = await state(send, manifest.viewId, headers);
  assert.equal(loaded.status, 200);
  const denied = await send('/dom/helper?c=login', { headers });
  const target = refusedLoginProjection(loaded, headers);
  const answers = await Promise.all(['wrong', 'demo-password'].map((password) => event(send, target.manifest, target.loaded, headers, { username: 'demo', password })));
  for (const answer of answers) {
    refusal(answer, 404, 'NOT_FOUND');
    assert.equal(cookieOf(answer), undefined);
  }
  assert.equal(answers[0].body, answers[1].body);
  const stillSignedIn = await state(send, 'contacts', headers);
  assert.equal(stillSignedIn.status, 200, stillSignedIn.body);
  assert.equal(cookieOf(stillSignedIn), undefined);
  refusedPage(denied);
});

const invalidConfigs = [
  ['static sign-in', config => config.views.login],
  ['non-static sign-in', config => ({ ...config.views.login, static: false })],
  ['static without identity', config => ({ ...config.views.login, identity: undefined })],
  ['identity without public', config => ({ ...config.views.login, static: false, public: false })],
  ['public sign-in without identity', config => ({ ...config.views.login, static: false, identity: undefined })],
];

test('the built starter accepts a contacts surface and refuses a login surface', async (t) => {
  const app = templateApp({ build: false });
  t.after(app.remove);
  const sourcePath = join(app.dir, 'luxel.config.ts');
  const configPath = join(app.dir, 'luxel.config.json');
  const source = readFileSync(sourcePath, 'utf8').replace("  lang: 'en',", `  lang: 'en', runtime: ${JSON.stringify(join(dir, 'runtime'))},`);
  const bindingsPath = join(app.dir, 'server/bindings.mjs');
  const bindings = readFileSync(bindingsPath, 'utf8');
  const addSurface = (contract) => `
    export const surfaces = { helper: async () => ({ surface: 'helper', contract: '${contract}', title: 'Helper', dataClass: 'internal', components: [{ type: 'Text', id: 'intro', text: 'Hello' }] }) };
    const entries = new Map();
    export const surfaceStore = {
      async put(entry, owner) { entries.set(entry.viewId, { entry, owner }); },
      async get(viewId, owner) { const saved = entries.get(viewId); return saved?.owner === owner ? saved.entry : null; },
    };
  `;
  const cli = (command) => {
    const output = join(app.dir, 'cli-output.txt');
    const fd = openSync(output, 'w');
    try {
      const result = spawnSync(process.execPath, [CLI, command, '--json'], { cwd: app.dir, stdio: ['ignore', fd, fd] });
      assert.ifError(result.error);
      return { status: result.status, output: readFileSync(output, 'utf8') };
    } finally {
      closeSync(fd);
    }
  };
  const refusedHost = 'LUXEL-S056 (surface-contract-sign-in); see docs/guide/reference/start-up-codes.md';
  for (const [contract, status, errors, hostResult, handlerPrelude] of [
    ['contacts', 0, [], 'started'],
    ['login', 1, ['LUXEL-E068'], refusedHost],
    ['contacts', 1, ['LUXEL-E068'], refusedHost, `/"/.test(name);\n      if (name === 'x') return ctx[String.fromCharCode(115, 105, 103, 110, 73, 110)]({ userId: email });\n      /"/.test(name);`],
  ]) {
    await t.test(handlerPrelude ? 'contacts with a sign-in hidden between regex quotes (reviewer payload)' : contract, async (subtest) => {
      writeFileSync(sourcePath, source.replace('  variants: {', `  surfaces: { helper: { contract: '${contract}', title: 'Helper', loginView: 'login' } },\n  variants: {`));
      writeFileSync(bindingsPath, bindings + addSurface(contract));
      if (handlerPrelude) {
        const screenPath = join(app.dir, 'src/screens/contacts.screen.tsx');
        const screen = readFileSync(screenPath, 'utf8');
        const marker = 'const cleanName = name.trim();';
        assert.ok(screen.includes(marker));
        writeFileSync(screenPath, screen.replace(marker, `${handlerPrelude}\n      ${marker}`));
      }
      const build = cli('build');
      assert.equal(build.status, 0, build.output);
      if (handlerPrelude) {
        const { events } = json(configPath);
        assert.match(readFileSync(join(app.dir, events), 'utf8'), /\/"\/\.test\(name\);\s+if \(name === "x"\) return ctx\[String\.fromCharCode\(115, 105, 103, 110, 73, 110\)\]\(\{ userId: email \}\);\s+\/"\/\.test\(name\);/);
      }
      const check = cli('check');
      const host = await start(subtest, configPath).then(() => 'started', (error) => startFailure(error));
      assert.deepEqual([check.status, JSON.parse(check.output).diagnostics.filter((d) => d.severity === 'error').map((d) => d.code), host], [status, errors, hostResult], check.output);
    });
  }
});

test('luxel check and host start refuse sign-in and static contracts', async (t) => {
  const path = join(dir, 'luxel.config.json');
  const output = join(dir, 'check.json');
  const check = () => {
    const fd = openSync(output, 'w');
    try {
      const result = spawnSync(process.execPath, [CLI, 'check', '--json'], { cwd: dir, stdio: ['ignore', fd, fd] });
      assert.ifError(result.error);
      return { status: result.status, output: readFileSync(output, 'utf8') };
    } finally {
      closeSync(fd);
    }
  };
  const control = check();
  assert.equal(control.status, 0, control.output);
  await start(t);
  try {
    for (const [name, loginConfig] of invalidConfigs) {
      await t.test(name, async (subtest) => {
        writeFileSync(path, JSON.stringify({ ...config, views: { ...config.views, login: loginConfig(config) }, surfaces: { ...config.surfaces, helper: { ...config.surfaces.helper, contract: 'login' } } }));
        const result = check();
        const host = await start(subtest).then(() => 'started', (error) => startFailure(error));
        assert.deepEqual([result.status, JSON.parse(result.output).diagnostics.filter((d) => d.severity === 'error').map((d) => d.code), host], [1, ['LUXEL-E068'], 'LUXEL-S056 (surface-contract-sign-in); see docs/guide/reference/start-up-codes.md'], result.output);
      });
    }
    const bundlePath = join(dir, config.events);
    const bundle = readFileSync(bundlePath, 'utf8');
    for (const [name, substitute] of [
      ['computed context call', 'return ctx[username === "demo" ? "sign" + "In" : "reject"]({ userId: user.id });'],
      ['context returned by a nested function', 'const getContext = () => ctx;\n  getContext()[username === "demo" ? "sign" + "In" : "reject"]({ userId: user.id });\n  return ctx;'],
      ['returned sign-in result', 'return { ok: true, signIn: { userId: user.id } };'],
    ]) {
      await t.test(name, async (subtest) => {
        const events = `./.luxel/${name.replaceAll(' ', '-')}.mjs`;
        const altered = bundle.replace(/return ctx\.signIn\([^\n]+/, substitute);
        assert.notEqual(altered, bundle);
        writeFileSync(join(dir, events), altered);
        writeFileSync(path, JSON.stringify({ ...config, events, views: { ...config.views, login: { ...config.views.login, static: false, identity: undefined } }, surfaces: { ...config.surfaces, helper: { ...config.surfaces.helper, contract: 'login' } } }));
        const result = check();
        const error = JSON.parse(result.output).diagnostics.find((diagnostic) => diagnostic.code === 'LUXEL-E068');
        const host = await start(subtest).then(() => 'started', (failure) => startFailure(failure));
        assert.deepEqual([result.status, error?.code, host], [1, 'LUXEL-E068', 'LUXEL-S056 (surface-contract-sign-in); see docs/guide/reference/start-up-codes.md']);
        assert.match(error.suggestion, /explicit context calls/);
      });
    }
    await t.test('a contract is refused even when the proposal omits its sign-in event', async (subtest) => {
      const events = './.luxel/unprojected-sign-in.mjs';
      const altered = bundle.replace('contactOps.remove(ctx.session.userId, ctx.param);', 'return ctx.signIn({ userId: "u-demo" });');
      assert.notEqual(altered, bundle);
      writeFileSync(join(dir, events), altered);
      writeFileSync(path, JSON.stringify({ ...config, events }));
      const result = check();
      const host = await start(subtest).then(() => 'started', (failure) => startFailure(failure));
      assert.deepEqual([result.status, JSON.parse(result.output).diagnostics.filter((d) => d.severity === 'error').map((d) => d.code), host], [1, ['LUXEL-E068'], 'LUXEL-S056 (surface-contract-sign-in); see docs/guide/reference/start-up-codes.md'], result.output);
    });
  } finally {
    writeFileSync(path, JSON.stringify(config));
  }
});

test('a restored projection follows the receiving host’s configured contract', async (t) => {
  const send = await start(t);
  const other = await start(t);
  const headers = await signIn(send);
  const { url, manifest } = await surface(send, '/dom/helper', headers);
  assert.equal((await other(url, { headers })).status, 200);
  assert.equal((await state(other, manifest.viewId, headers)).status, 200);
  const loaded = await state(send, manifest.viewId, headers);
  const path = join(dir, 'changed.json');
  writeFileSync(path, JSON.stringify({ ...config, surfaces: { ...config.surfaces, helper: { ...config.surfaces.helper, contract: 'admin' } } }));
  const changed = await start(t, path);
  const assertMissing = async (receiver, manifestUrl = url) => {
    assert.equal((await receiver(manifestUrl, { headers })).status, 404);
    refusal(await state(receiver, manifest.viewId, headers), 404, 'NOT_FOUND');
    refusal(await event(receiver, manifest, loaded, headers, { name: 'Test', email: 'test@example.test' }), 404, 'NOT_FOUND');
  };
  await t.test('contract changed', () => assertMissing(changed));
  const alterStored = (change) => async (subtest) => {
    const row = bindings.saved.get(manifest.viewId);
    const entry = change(row.entry);
    bindings.saved.set(manifest.viewId, { ...row, entry });
    try {
      await assertMissing(await start(subtest), entry.url);
    } finally {
      bindings.saved.set(manifest.viewId, row);
    }
  };
  await t.test('extra event with a matching URL hash', alterStored((entry) => {
    const body = JSON.stringify({ ...manifest, events: [...manifest.events, { event: 'staff.inspect', fields: [] }] });
    const hash = createHash('sha256').update(body).digest('hex').slice(0, 12);
    return { ...entry, body, url: `/_luxel/m/${manifest.viewId}.${hash}.json` };
  }));
  await t.test('changed zone bindings', alterStored((entry) => ({ ...entry, zones: { go: { kind: 'text', bind: 'contacts.summary' } } })));
  await t.test('legacy record without its configured route', async (subtest) => {
    const row = bindings.saved.get(manifest.viewId);
    bindings.saved.set(manifest.viewId, { ...row, entry: { ...row.entry, surfaceId: undefined } });
    try {
      await assertMissing(await start(subtest));
    } finally {
      bindings.saved.set(manifest.viewId, row);
    }
  });
});

test('the gateway only registers dynamic views on the normal event path', () => {
  const gateway = createGateway({
    views: [], manifests: () => undefined, resolveSession: () => null, viewKeys: parseViewKeys(process.env.LUXEL_VIEW_KEYS),
    staticViews: (id) => id === 'static-form' ? {} : undefined,
    signInViews: (id) => id === 'sign-in' ? { identity: 'username' } : undefined,
  });
  const register = (viewId, contract) => gateway.register({
    viewId, load: async () => ({ stateVersion: 0, zones: {} }), handleEvent: async () => ({ ok: true, ops: [], stateVersion: 0, replayed: false }),
  }, { ...contacts, viewId }, contract);
  assert.doesNotThrow(() => register('allowed-surface', 'contacts'));
  for (const viewId of ['static-form', 'sign-in']) {
    const error = { message: 'register: a dynamic surface cannot use a static or sign-in view' };
    assert.throws(() => register(viewId, 'contacts'), error);
    assert.throws(() => register('other-surface', viewId), error);
  }
});

test('allowed surfaces share their contract’s input normalization, validation and rate limit', async (t) => {
  const send = await start(t);
  const headers = await signIn(send);
  const { manifest } = await surface(send, '/dom/helper', headers);
  const eventStart = bindings.flags.eventKeys.length;
  const post = async (target, name) => event(send, target, await state(send, target.viewId, headers), headers, { name, email: 'test@example.test' }, 'contact.add');
  for (const target of [contacts, manifest]) {
    const accepted = await post(target, 'Ｎｏｒｍａｌｉｚｅｄ');
    assert.equal(accepted.status, 200, accepted.body);
    refusal(await post(target, 'x'.repeat(61)), 400, 'VALIDATION');
  }
  const current = await state(send, 'contacts', headers);
  assert.equal(current.status, 200, current.body);
  assert.match(current.body, /Normalized/);
  assert.doesNotMatch(current.body, /Ｎｏｒｍａｌｉｚｅｄ/);
  bindings.flags.blocked = true;
  try {
    for (const target of [contacts, manifest]) refusal(await post(target, 'Test'), 429, 'RATE_LIMITED');
  } finally {
    bindings.flags.blocked = false;
  }
  const eventKeys = bindings.flags.eventKeys.slice(eventStart).filter((key) => key.startsWith('s:'));
  assert.equal(eventKeys.length, 6);
  assert.equal(new Set(eventKeys).size, 1);
});

test('only the ordinary view can change a session using a handler that returns signIn', async (t) => {
  const headers = await signIn(await start(t));
  // Exercise the gateway's transaction guard directly. Host startup now refuses this contract.
  const lowLevelConfig = { ...config, surfaces: undefined, events: './.luxel/session-change.mjs' };
  const code = readFileSync(join(dir, config.events), 'utf8');
  const marker = 'const cleanName = name.trim();';
  assert.ok(code.includes(marker));
  writeFileSync(join(dir, lowLevelConfig.events), code.replace(marker, `if (name === 'SessionChange') return ctx.signIn({ userId: 'u-demo', roles: ['user'] });\n  ${marker}`));
  const app = buildApp(lowLevelConfig, dir);
  const { views, contract, surface: adapter } = await loadViews(lowLevelConfig, dir, app);
  const sessions = storeSessions(bindings.sessionStore);
  const gateway = createGateway({
    views, manifests: (viewId) => app.manifests.get(viewId)?.manifest,
    viewKeys: parseViewKeys(process.env.LUXEL_VIEW_KEYS), resolveSession: sessions.resolveSession,
    signIn: async (previous, principal) => (await sessions.login(previous?.id ?? null, principal)).setCookie,
  });
  const projected = projectSurface({ surface: 'helper', contract: 'contacts', title: 'Helper', dataClass: 'internal', components: bindings.proposals.contacts }, {
    contract, manifest: (viewId) => app.manifests.get(viewId)?.manifest,
  });
  gateway.register(adapter({ ...projected, contractView: 'contacts' }), projected.manifest, 'contacts');
  const send = requestThrough(createServer(gateway.handle));
  const { manifest } = projected;
  const input = { name: 'SessionChange', email: 'test@example.test' };
  const denied = await event(send, manifest, await state(send, manifest.viewId, headers), headers, input);
  refusal(denied, 500, 'INTERNAL');
  assert.equal(cookieOf(denied), undefined);
  const direct = await state(send, 'contacts', headers);
  assert.equal(direct.status, 200, direct.body);
  const accepted = await event(send, contacts, direct, headers, input, 'contact.add');
  assert.equal(accepted.status, 200, accepted.body);
  assert.ok(cookieOf(accepted));
  refusal(await state(send, 'contacts', headers), 401, 'UNAUTHENTICATED');
});

test('only the ordinary public view without identity can change a session using a sign-in handler', async (t) => {
  const headers = await signIn(await start(t));
  const path = join(dir, 'public-login.json');
  writeFileSync(path, JSON.stringify({ ...config, views: { ...config.views, login: { ...config.views.login, static: false, identity: undefined } } }));
  const send = await start(t, path);
  const input = { username: 'demo', password: 'demo-password' };
  const loaded = await state(send, 'contacts', headers);
  refusedPage(await send('/dom/helper?c=login', { headers }));
  const target = refusedLoginProjection(loaded, headers);
  const denied = await event(send, target.manifest, target.loaded, headers, input);
  refusal(denied, 404, 'NOT_FOUND');
  assert.equal(cookieOf(denied), undefined);
  const direct = await state(send, 'login', headers);
  assert.equal(direct.status, 200, direct.body);
  const accepted = await event(send, login, direct, headers, input);
  assert.equal(accepted.status, 200, accepted.body);
  assert.ok(cookieOf(accepted));
  refusal(await state(send, 'contacts', headers), 401, 'UNAUTHENTICATED');
});

test('a configured role-gated surface and its contract both deny loads and events after a role change', async (t) => {
  const send = await start(t);
  const headers = await signIn(send);
  const { manifest } = await surface(send, '/dom/staff', headers);
  const admin = json(join(dir, config.views.admin.manifest));
  const loaded = new Map();
  bindings.flags.admin = true;
  try {
    for (const target of [admin, manifest]) {
      const answer = await state(send, target.viewId, headers);
      assert.equal(answer.status, 200, answer.body);
      loaded.set(target, answer);
      assert.equal((await event(send, target, answer, headers, {})).status, 200);
    }
  } finally {
    bindings.flags.admin = false;
  }
  for (const target of [admin, manifest]) {
    refusal(await state(send, target.viewId, headers), 403, 'FORBIDDEN');
    refusal(await event(send, target, loaded.get(target), headers, {}), 403, 'FORBIDDEN');
  }
  refusedPage(await send('/dom/helper?c=admin', { headers }));
});
