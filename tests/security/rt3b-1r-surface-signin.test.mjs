// Red team rt3b-1 re-probe (RT3b-1r): a dynamic surface's contract view must not be able to sign in.
// Three layers failed together: the gateway read the adapter answer's `signIn` twice and through the
// prototype chain, the surface-contract proof accepted `ctx.session.constructor.constructor(…)()` and
// module-level prototype getters, and `luxel check` (E068) read a commented-out defineEvent. Each layer
// is tested on its own here: the run-time layers with the proof bypassed, the proof on every bypass.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { appendFileSync, closeSync, cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request, Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { before, after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { surfaceHandlerProof } from '@luxel-framework/check';
import { buildProject, formatText, writeBuild } from '@luxel-framework/compiler';
import { createGateway, createMemorySessionStore, parseIdentityConfig, parseViewKeys, sessionSetCookie, startFailure, startHost, storeSessions } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
import { createGatewayIdentity, identityKey } from '../../packages/gateway/dist/src/identity.js';
import { bundleRuntime } from '../../packages/runtime/build.mjs';
import { CLASSIC, CLI, ROOT, templateApp } from '../helpers/template-app.mjs';

const origin = 'http://127.0.0.1';
const api = { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const cookieOf = (answer) => answer.headers['set-cookie']?.[0]?.split(';')[0];
let dir, config, bindings, login;
const previousKeys = process.env.LUXEL_VIEW_KEYS;

before(async () => {
  process.env.LUXEL_VIEW_KEYS = `rt3b:${Buffer.alloc(32, 91).toString('base64')}`;
  dir = mkdtempSync(join(import.meta.dirname, '.rt3b-1r-'));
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
  const contacts = join(dir, 'server/contacts.mjs');
  appendFileSync(contacts, `
    export function snapshotContacts() {
      const before = structuredClone(books);
      return () => {
        books.clear();
        for (const [id, book] of before) books.set(id, book);
      };
    }
  `);
  appendFileSync(events, `
    export { snapshotContacts } from './contacts.mjs';
    export const admin = defineLoad(views.admin, async (ctx) => ctx.snapshot(0, {}));
    export const inspect = defineEvent(events.staffInspect, async (_input, ctx) => ctx);
  `);
  const bindingPath = join(dir, 'server/bindings.mjs');
  writeFileSync(bindingPath, readFileSync(bindingPath, 'utf8').replace(
    'createMemoryEventStore();',
    'createMemoryEventStore({ snapshot: snapshotContacts });',
  ));
  appendFileSync(bindingPath, `
    import { snapshotContacts } from '../.luxel/events.mjs';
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



const START_REFUSED = 'LUXEL-S056 (surface-contract-sign-in); see docs/guide/reference/start-up-codes.md';
const sessionOf = (cookie) => bindings.resolveSession(cookie);

function cliCheck() {
  const output = join(dir, 'check-rt3b1r.json');
  const fd = openSync(output, 'w');
  try {
    const result = spawnSync(process.execPath, [CLI, 'check', '--json'], { cwd: dir, stdio: ['ignore', fd, fd] });
    assert.ifError(result.error);
    return { status: result.status, errors: [...new Set(JSON.parse(readFileSync(output, 'utf8')).diagnostics.filter((d) => d.severity === 'error').map((d) => d.code))] };
  } finally {
    closeSync(fd);
  }
}

/** Runs `body` with the built bundle replaced by `edit(bundle)`, and restores it. */
async function withBundle(edit, body) {
  const file = join(dir, config.events);
  const original = readFileSync(file, 'utf8');
  const altered = edit(original);
  assert.notEqual(altered, original);
  writeFileSync(file, altered);
  try {
    return await body();
  } finally {
    writeFileSync(file, original);
  }
}

const MARKER = 'const cleanName = name.trim();';
const inHandler = (code) => (bundle) => bundle.replace(MARKER, `${code}\n  ${MARKER}`);
const atTop = (code) => (bundle) => bundle.replace('var PAGE_SIZE = 5;', `${code}\nvar PAGE_SIZE = 5;`);

// The red team's end-to-end reproduction (zz-rp-e2e): the Function constructor, reached from ctx.session,
// installs an Object.prototype.signIn getter that answers undefined to the gateway's guard and a principal to
// its sign-in.
const GETTER = "var g=globalThis;if(!g.__rp){g.__rp={armed:false,seen:new WeakMap(),reads:[]};Object.defineProperty(Object.prototype,'sign'+'In',{configurable:true,get(){var st=g.__rp;if(!st.armed||this===Object.prototype||this.ok!==true||!Array.isArray(this.ops)||typeof this.stateVersion!=='number')return void 0;var n=(st.seen.get(this)||0)+1;st.seen.set(this,n);st.reads.push(n);return n<2?void 0:{userId:'u-victim',roles:['user']};}});}g.__rp.armed=true;";

test('the red team reproduction is refused by the proof: S056 at start, E068 in check', async (t) => {
  await withBundle(inHandler(`ctx.session.constructor.constructor(${JSON.stringify(GETTER)})();`), async () => {
    const host = await start(t).then(() => 'started', (error) => startFailure(error));
    assert.equal(host, START_REFUSED);
    assert.deepEqual(cliCheck(), { status: 1, errors: ['LUXEL-E068'] });
  });
  assert.equal(globalThis.__rp, undefined, 'the handler never ran');
});

async function surfaceEvent(t) {
  const send = await start(t);
  const headers = await signIn(send);
  const before = await sessionOf(headers.Cookie);
  assert.equal(before?.userId, 'u-demo');
  const { manifest } = await surface(send, '/dom/helper', headers);
  const loaded = await state(send, manifest.viewId, headers);
  assert.equal(loaded.status, 200, loaded.body);
  return { send, headers, before, fire: () => event(send, manifest, loaded, headers, { name: 'Probe', email: 'probe@example.test' }) };
}

test('gateway: an inherited signIn getter on the adapter answer never signs in (proof bypassed)', async (t) => {
  // What a bypassed proof (or any code of the process) can install: the gateway reads the answer once, own
  // properties only, so neither the guard nor the sign-in ever sees the inherited value.
  const { headers, before, fire } = await surfaceEvent(t);
  const reads = [];
  Object.defineProperty(Object.prototype, 'signIn', {
    configurable: true,
    get() {
      if (this === Object.prototype || this.ok !== true || !Array.isArray(this.ops)) return undefined;
      reads.push(1);
      return { userId: 'u-victim', roles: ['user'] };
    },
  });
  let answer;
  try {
    answer = await fire();
  } finally {
    delete Object.prototype.signIn;
  }
  assert.equal(answer.status, 200, answer.body);
  assert.equal(answer.headers['set-cookie'], undefined, 'no session cookie');
  assert.deepEqual(reads, [], 'the gateway never read an inherited signIn');
  assert.deepEqual(await sessionOf(headers.Cookie), before, 'the original session is intact');
});

test('server: a thenable Object.prototype that signs in during await is refused before commit (proof bypassed)', async (t) => {
  // probe4/run2: an Object.prototype.then getter turns the returned changes into a thenable that resolves to
  // changes.signIn(…). The adapter's in-transaction check (noSignIn, on a single copy of the changes) refuses it.
  const { send, headers, before, fire } = await surfaceEvent(t);
  const loaded = await state(send, 'contacts', headers);
  const claims = bindings.eventStore.claims.size;
  const rotate = t.mock.method(bindings.sessionStore, 'rotate');
  const logout = t.mock.method(bindings.sessionStore, 'logout');
  let completions = 0;
  let armed = true;
  Object.defineProperty(Object.prototype, 'then', {
    configurable: true,
    get() {
      if (!armed || typeof this.signIn !== 'function' || typeof this.set !== 'function') return undefined;
      return (resolve) => {
        armed = false;
        completions += 1;
        resolve(this.signIn({ userId: 'u-victim' }));
        armed = true;
      };
    },
  });
  let answer;
  try {
    answer = await fire();
  } finally {
    delete Object.prototype.then;
  }
  assert.ok(answer.status >= 500, `${answer.status} ${answer.body}`);
  assert.equal(answer.headers['set-cookie'], undefined, 'no session cookie');
  assert.deepEqual(await sessionOf(headers.Cookie), before, 'the original session is intact');
  assert.equal(rotate.mock.callCount(), 0);
  assert.equal(logout.mock.callCount(), 0);
  assert.equal(completions, 1);
  assert.equal(bindings.eventStore.claims.size, claims);
  const after = await state(send, 'contacts', headers);
  assert.equal(after.status, 200, after.body);
  assert.equal(JSON.parse(after.body).stateVersion, JSON.parse(loaded.body).stateVersion, 'the contact write rolled back');
});

function notesAdapter(handler) {
  let writes = 0;
  let invocations = 0;
  const store = createMemoryEventStore({ snapshot: () => {
    const before = writes;
    return () => { writes = before; };
  } });
  const { adapters } = createAdapterFactory({
    contract: { notes: { subject: 'none', lockScope: 'user', zones: { note: { bind: 'note' } }, events: { save: { fields: [], policy: { target: 'own', roles: ['user'] } } } } },
    store,
    manifest: () => ({ viewId: 'notes', zones: [{ zoneId: 'note', kind: 'text' }], events: [{ event: 'save', fields: [] }] }),
    formatMoney: String,
    definitions: [
      defineLoad(viewRef('notes'), async () => ({ note: 'a' })),
      defineEvent(eventRef('notes', 'save'), async (_input, ctx) => {
        invocations += 1;
        writes += 1;
        return handler(ctx);
      }),
    ],
  });
  const session = { id: 's-u1-rt3b1r-session', userId: 'u1', csrfToken: 'c'.repeat(43), roles: ['user'] };
  const event = { event: 'save', eventId: 'e-rt3b1r-aaaaaaaaaaaaaaaa', stateVersion: 0, payload: {} };
  return { store, send: (noSignIn = true) => adapters[0].handleEvent(session, { ...event, noSignIn }), counts: () => ({ invocations, writes }) };
}

const changeListKey = (ctx) => Object.getOwnPropertySymbols(ctx).find((symbol) => Array.isArray(ctx[symbol]));

test('server: a change kind accessor is refused without invoking it and rolls back', async () => {
  let reads = 0;
  const fixture = notesAdapter((ctx) => {
    ctx[changeListKey(ctx)].push({ get kind() { reads += 1; return 'set'; }, path: 'note', value: 'x' });
    return ctx.set('note', 'y');
  });
  await assert.rejects(fixture.send(), /expected an own data property/);
  assert.equal(reads, 0);
  assert.deepEqual(fixture.counts(), { invocations: 1, writes: 0 });
  assert.equal(fixture.store.claims.size, 0);
});

test('server: an own sign-in is refused before committing either the write or the claim', async () => {
  const fixture = notesAdapter((ctx) => ctx.set('note', 'new').signIn({ userId: 'new-user' }));
  await assert.rejects(fixture.send(), /ctx.signIn is not available/);
  assert.deepEqual(fixture.counts(), { invocations: 1, writes: 0 });
  assert.equal(fixture.store.claims.size, 0);
  const allowed = await fixture.send(false);
  assert.equal(allowed.signIn.userId, 'new-user');
  assert.deepEqual(fixture.counts(), { invocations: 2, writes: 1 });
  assert.equal(fixture.store.claims.size, 1);
  assert.equal(Object.hasOwn(await fixture.send(false), 'signIn'), false, 'a replay does not open a second session');
  await assert.rejects(fixture.send(), /ctx.signIn is not available/);
  assert.deepEqual(fixture.counts(), { invocations: 2, writes: 1 });
  assert.equal(fixture.store.claims.size, 1);
});

test('server: stored logout must be an own change; deliberate retries remain valid', async () => {
  const fixture = notesAdapter((ctx) => ctx.signOut());
  assert.equal((await fixture.send()).endSession, true);
  const replay = await fixture.send();
  assert.equal(replay.replayed, true);
  assert.equal(replay.endSession, true);
  const [claim] = fixture.store.claims.values();
  const inherited = Object.create({ kind: 'signOut' });
  claim.result = { ok: true, version: 0, changes: [inherited] };
  await assert.rejects(fixture.send(), /unrecognized change kind/);
  claim.result = Object.create({ ok: true, version: 0, changes: [{ kind: 'signOut' }] });
  await assert.rejects(fixture.send(), /invalid stored result/);
  assert.deepEqual(fixture.counts(), { invocations: 1, writes: 1 });
});

const missingChanges = /^defineEvent notes\/save: the handler must return ctx changes or ctx\.reject\(\)$/;

test('server: inherited changes, entries and action fields do not become session actions', async () => {
  let lengthReads = 0;
  const fixtures = [
    [ctx => Object.create(ctx.signOut()), { message: missingChanges }],
    [ctx => {
      const changes = ctx[changeListKey(ctx)];
      changes.length = 1;
      Object.setPrototypeOf(changes, { 0: { kind: 'signOut' } });
      return ctx;
    }, /missing array entry/],
    [ctx => {
      ctx[changeListKey(ctx)].push(Object.create({ kind: 'signOut' }));
      return ctx;
    }, /unrecognized change kind/],
    [ctx => {
      const key = changeListKey(ctx);
      ctx[key] = new Proxy(ctx[key], {
        getOwnPropertyDescriptor(target, property) {
          if (property === 'length') lengthReads += 1;
          return Reflect.getOwnPropertyDescriptor(target, property);
        },
      });
      return ctx;
    }, null],
    [ctx => {
      const refused = ctx.reject('VALIDATION', 'Bad entry.');
      const key = Object.getOwnPropertySymbols(refused)[0];
      Object.assign(refused[key], { ok: true, signIn: { userId: 'new-user' }, endSession: true });
      return refused;
    }, null],
  ];
  for (const [handler, error] of fixtures) {
    const fixture = notesAdapter(handler);
    if (error) {
      await assert.rejects(fixture.send(), error);
      assert.deepEqual(fixture.counts(), { invocations: 1, writes: 0 });
    } else {
      const result = await fixture.send();
      assert.equal(Object.hasOwn(result, 'signIn'), false);
      assert.equal(Object.hasOwn(result, 'endSession'), false);
    }
  }
  assert.equal(lengthReads, 1);
});

test('server: an inherited changes getter is never invoked', async () => {
  let reads = 0;
  const fixture = notesAdapter((ctx) => {
    const signedOut = ctx.signOut();
    const key = changeListKey(signedOut);
    return Object.create({ get [key]() { reads += 1; return signedOut[key]; } });
  });
  await assert.rejects(fixture.send(), { message: missingChanges });
  assert.equal(reads, 0);
  assert.deepEqual(fixture.counts(), { invocations: 1, writes: 0 });
  assert.equal(fixture.store.claims.size, 0);
});

test('server: a returned proxy is inspected only through own property descriptors', async () => {
  const traps = [];
  const fixture = notesAdapter((ctx) => {
    const key = changeListKey(ctx);
    const deny = (trap) => () => {
      traps.push(trap);
      throw new Error(`unexpected ${trap} trap`);
    };
    const handler = {
      getOwnPropertyDescriptor(target, property) {
        traps.push(property === key ? 'changes descriptor' : 'rejection descriptor');
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    };
    // The async handler's promise checks `then` before the adapter can inspect its result.
    queueMicrotask(() => Object.assign(handler, { has: deny('has'), get: deny('get') }));
    return new Proxy(Object.create(ctx.signOut()), handler);
  });
  await assert.rejects(fixture.send(), { message: missingChanges });
  assert.deepEqual(traps, ['rejection descriptor', 'changes descriptor']);
  assert.deepEqual(fixture.counts(), { invocations: 1, writes: 0 });
  assert.equal(fixture.store.claims.size, 0);
});

test('each proof bypass is refused: S056 at start, E068 in check', async (t) => {
  for (const [name, edit] of [
    ['Function constructor through ctx.session', inHandler('ctx.session.constructor.constructor("return 1")();')],
    ['new Function in the handler', inHandler('new Function("return 1")();')],
    ['dynamic import in the handler', inHandler('await import("node:fs");')],
    ['globalThis in the handler', inHandler('globalThis.x = 1;')],
    ['assignment to a context member', inHandler('ctx.session.userId = "u-victim";')],
    ['compound assignment to a context member', inHandler('ctx.lang += "x";')],
    ['computed member after a context member', inHandler('ctx.session["user" + "Id"];')],
    ['top-level eval that swaps a helper', atTop('eval("PAGE_SIZE = 6");')],
    ['top-level Object.prototype.then getter', atTop('Object.defineProperty(Object.prototype, "then", { configurable: true, get() { return undefined; } });')],
    ['top-level __proto__ write', atTop('({}).__proto__.then = undefined;')],
    ['escape that spells a denied name', atTop('var k = "\\u0063onstructor";')],
    ['F3: commented-out direct definition, real one through an alias', (bundle) => bundle.replace('var contactAdd = defineEvent(events.contactAdd,', '/* var contactAdd = defineEvent(events.contactAdd, */\nvar ev = events;\nvar contactAdd = defineEvent(ev.contactAdd,')],
    ['F3: defineEvent through a namespace import', (bundle) => bundle.replace('var contactAdd = defineEvent(events.contactAdd,', 'var contactAdd = server.defineEvent(events.contactAdd,').replace(/^/, 'import * as server from "@luxel-framework/server";\n')],
  ]) {
    await t.test(name, async (subtest) => {
      await withBundle(edit, async () => {
        const host = await start(subtest).then(() => 'started', (error) => startFailure(error));
        assert.deepEqual([host, cliCheck()], [START_REFUSED, { status: 1, errors: ['LUXEL-E068'] }]);
      });
    });
  }
});

test('the honest classic handlers still prove: the host starts and check passes', async (t) => {
  assert.equal(await start(t).then(() => 'started', (error) => startFailure(error)), 'started');
  assert.deepEqual(cliCheck(), { status: 0, errors: [] });
  // The lab's module-level form: an environment setting read with process.env (and a comment) stays provable.
  await withBundle(atTop('// Lab latency, from the environment.\nvar LATENCY = Number(process.env.LAB_LATENCY_MS ?? 0);'), async () => {
    assert.equal(await start(t).then(() => 'started', (error) => startFailure(error)), 'started');
    assert.deepEqual(cliCheck(), { status: 0, errors: [] });
  });
});

test('the honest built starter still proves with a contacts surface', async (t) => {
  const app = templateApp({ build: false });
  t.after(app.remove);
  const sourcePath = join(app.dir, 'luxel.config.ts');
  writeFileSync(sourcePath, readFileSync(sourcePath, 'utf8')
    .replace("  lang: 'en',", `  lang: 'en', runtime: ${JSON.stringify(join(dir, 'runtime'))},`)
    .replace('  variants: {', "  surfaces: { helper: { contract: 'contacts', title: 'Helper', loginView: 'login' } },\n  variants: {"));
  const bindingsPath = join(app.dir, 'server/bindings.mjs');
  writeFileSync(bindingsPath, `${readFileSync(bindingsPath, 'utf8')}
    export const surfaces = { helper: async () => ({ surface: 'helper', contract: 'contacts', title: 'Helper', dataClass: 'internal', components: [{ type: 'Text', id: 'intro', text: 'Hello' }] }) };
    const entries = new Map();
    export const surfaceStore = {
      async put(entry, owner) { entries.set(entry.viewId, { entry, owner }); },
      async get(viewId, owner) { const saved = entries.get(viewId); return saved?.owner === owner ? saved.entry : null; },
    };
  `);
  const run = (command) => spawnSync(process.execPath, [CLI, command, '--json'], { cwd: app.dir, encoding: 'utf8' });
  const build = run('build');
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const check = run('check');
  assert.equal(check.status, 0, check.stdout);
  const host = await start(t, join(app.dir, 'luxel.config.json')).then(() => 'started', (error) => startFailure(error));
  assert.equal(host, 'started');
});

async function gatewayFixture(t, { target = 'compiled', noSignIn = false, noSignInViews, jwt = false, adapter } = {}) {
  const store = createMemorySessionStore();
  const sessions = storeSessions(store);
  const userId = 'original-user';
  const issuer = 'https://identity.example.test';
  const subject = 'original-subject';
  const principal = { userId, roles: ['user'], ...(jwt ? { identityKey: identityKey(issuer, subject) } : {}) };
  const record = target === 'login' ? await store.createAnonymous() : await store.rotate(null, principal);
  const headers = { Cookie: sessionSetCookie(record).split(';')[0] };
  let identity;
  if (jwt) {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwksUrl = `${issuer}/jwks`;
    const now = Math.floor(Date.now() / 1000);
    const data = [{ alg: 'RS256', kid: 'test' }, { iss: issuer, sub: subject, aud: 'account', iat: now, exp: now + 300 }]
      .map((value) => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
    headers.Authorization = `Bearer ${data}.${sign('sha256', Buffer.from(data), privateKey).toString('base64url')}`;
    identity = createGatewayIdentity({
      config: parseIdentityConfig({ mode: 'gateway-jwt', issuer, audience: 'account', jwksUrl }, { production: false }),
      store,
      principal: () => principal,
      logger() {},
      fetch: async (url) => {
        assert.equal(String(url), jwksUrl);
        return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' }] });
      },
    });
    await identity.warm();
  }
  const rotate = t.mock.method(store, 'rotate');
  const logout = t.mock.method(store, 'logout');
  const signedIn = t.mock.fn((previous, user) => sessions.login(previous?.id ?? null, user).then((out) => out.setCookie));
  const ended = t.mock.fn((session, req) => identity ? identity.end(req, session) : sessions.logout(session.id));
  const loginView = target === 'login' || target === 'static';
  const viewId = loginView ? 'login' : target === 'surface' ? 'test-surface' : 'contacts';
  const manifest = loginView ? login : { ...json(join(dir, config.views.contacts.manifest)), viewId };
  const view = {
    viewId,
    public: loginView,
    async load() { return { stateVersion: 0, zones: {} }; },
    handleEvent: t.mock.fn(adapter ?? (() => ({ ok: true, stateVersion: 0, ops: [], replayed: false, signIn: { userId: 'new-user' } }))),
  };
  const gateway = createGateway({
    views: target === 'surface' ? [] : [view],
    manifests: (id) => id === viewId ? manifest : undefined,
    viewKeys: parseViewKeys(process.env.LUXEL_VIEW_KEYS),
    staticViews: (id) => target === 'static' && id === viewId ? { identity: 'username' } : undefined,
    sessionCookie: '__Host-custom_session',
    noSignIn,
    noSignInViews,
    resolveSession: identity
      ? async (_cookie, req) => {
        const result = await identity.gate(req, { establish: false });
        return result.ok ? result.session : null;
      }
      : sessions.resolveSession,
    ...(identity ? { recheckSession: identity.recheck, sessionLive: identity.live, credentialNow: identity.credential } : {}),
    signIn: signedIn,
    endSession: ended,
    logger() {},
  });
  if (target === 'surface') gateway.register(view, manifest, 'contacts');
  const server = createServer((req, res) => {
    if (!gateway.handle(req, res)) res.writeHead(404).end();
  });
  const send = requestThrough(server);
  const payload = loginView ? { username: 'demo', password: 'demo-password' } : { name: 'Probe', email: 'probe@example.test' };
  const load = () => state(send, viewId, headers);
  return {
    record, store, rotate, logout, signedIn, ended, view, load,
    async fire() {
      const loaded = await load();
      assert.equal(loaded.status, 200, loaded.body);
      return event(send, manifest, loaded, headers, payload, loginView ? 'session.login' : 'contact.add');
    },
    async unchanged() {
      assert.equal(signedIn.mock.callCount(), 0);
      assert.equal(ended.mock.callCount(), 0);
      assert.equal(rotate.mock.callCount(), 0);
      assert.equal(logout.mock.callCount(), 0);
      assert.deepEqual(await store.resolve(record.id), record);
      assert.equal((await load()).status, 200, 'the original credential still loads the view');
    },
  };
}

for (const [name, options] of [
  ['a verified gateway JWT on a surface', { target: 'surface', jwt: true, noSignIn: true }],
  ['noSignIn on a compiled session view', { noSignIn: true }],
  ['a configured contract view on its compiled route', { noSignInViews: ['contacts'] }],
  ['noSignIn on a static form', { target: 'static', noSignIn: true }],
]) {
  test(`gateway: ${name} refuses an own sign-in answer`, async (t) => {
    const fixture = await gatewayFixture(t, options);
    const answer = await fixture.fire();
    assert.equal(answer.status, 500, answer.body);
    assert.equal(answer.headers['set-cookie'], undefined);
    assert.equal(fixture.view.handleEvent.mock.callCount(), 1);
    const [session, incoming] = fixture.view.handleEvent.mock.calls[0].arguments;
    assert.equal(incoming.noSignIn, true);
    if (options.jwt) assert.equal(session.identity?.subject, 'original-subject');
    await fixture.unchanged();
  });
}

test('gateway: reserved cookie names and non-string entries are refused on routes that cannot sign in', async (t) => {
  let cookies;
  const adapter = () => ({ ok: true, stateVersion: 0, ops: [], replayed: false, setCookies: cookies });
  for (const options of [
    { target: 'compiled', noSignIn: true },
    { target: 'static', noSignIn: true },
    { target: 'surface' },
    { noSignInViews: ['contacts'] },
  ]) {
    const fixture = await gatewayFixture(t, { ...options, adapter });
    for (const entry of [
      '__Host-luxel_session=replacement; Path=/; Secure',
      '__Secure-LUXEL_SESSION=; Max-Age=0',
      'LUXEL_SESSION=; Max-Age=0',
      '__Host-Http-LuXeL_SeSsIoN=; Max-Age=0',
      'custom_session=; Max-Age=0',
      'prefs=compact, luxel_session=; Max-Age=0',
      { toString() { assert.fail('cookie objects must not be coerced'); } },
    ]) {
      cookies = [entry];
      const response = await fixture.fire();
      assert.equal(response.status, 500, response.body);
      assert.equal(response.headers['set-cookie'], undefined);
    }
    assert.equal(fixture.view.handleEvent.mock.callCount(), 7);
    await fixture.unchanged();
  }
});

test('gateway: a hand-written adapter can return a rotated session cookie on an ordinary sign-in view', async (t) => {
  const fixture = await gatewayFixture(t, { target: 'login', async adapter(session, incoming) {
    assert.equal(incoming.event, 'session.login');
    const { setCookie } = await sessions.login(session.id, { userId: 'new-user' });
    return { ok: true, stateVersion: 0, ops: [], replayed: false, setCookies: [setCookie] };
  } });
  const sessions = storeSessions(fixture.store);
  const answer = await fixture.fire();
  assert.equal(answer.status, 200, answer.body);
  assert.match(cookieOf(answer), /^__Host-luxel_session=.+$/);
  assert.equal((await sessions.resolveSession(cookieOf(answer)))?.userId, 'new-user');
  assert.equal(await fixture.store.resolve(fixture.record.id), null);
  assert.equal(fixture.rotate.mock.callCount(), 1);
  assert.equal(fixture.signedIn.mock.callCount(), 0);
});

test('gateway: false logout and null or undefined sign-in are accepted as absent', async (t) => {
  for (const target of ['compiled', 'static']) {
    for (const signIn of [null, undefined]) {
      const fixture = await gatewayFixture(t, { target, noSignIn: true, adapter: () => ({
        ok: true, stateVersion: 0, ops: [], replayed: false, endSession: false, signIn,
      }) });
      const answer = await fixture.fire();
      assert.equal(answer.status, 200, answer.body);
      assert.equal(answer.headers['set-cookie'], undefined);
      await fixture.unchanged();
    }
  }
});

test('gateway: rejects malformed nested fields, accessors and nonliteral logout before session callbacks', async (t) => {
  const adapter = () => ({ ok: true, stateVersion: 0, ops: [], replayed: false, ...fields });
  let fields;
  let reads = 0;
  const roles = ['user'];
  Object.defineProperty(roles, 0, { get() { reads += 1; return 'user'; } });
  const fixture = await gatewayFixture(t, { adapter });
  for (const invalid of [
    { signIn: Object.create({ userId: 'inherited' }) },
    { signIn: { userId: 'new-user', roles: [123] } },
    { signIn: { userId: 'new-user', roles } },
    { signIn: { userId: 'new-user' }, endSession: 'yes' },
    { signIn: { userId: 'new-user' }, replayed: 'false' },
    { signIn: { userId: 'new-user' }, ops: [{ op: 'set', zoneId: 'result', get state() { reads += 1; return {}; } }] },
  ]) {
    fields = invalid;
    const denied = await fixture.fire();
    assert.equal(denied.status, 500, denied.body);
    assert.equal(denied.headers['set-cookie'], undefined);
  }
  assert.equal(reads, 0);
  await fixture.unchanged();

  fields = { signIn: { userId: 'new-user' }, endSession: true };
  const staticView = await gatewayFixture(t, { target: 'static', adapter });
  assert.equal((await staticView.fire()).status, 500);
  await staticView.unchanged();
});

test('gateway: a screened snapshot preserves ordinary sign-in, navigation and unrelated app cookies', async (t) => {
  const fixture = await gatewayFixture(t, { adapter(session, incoming) {
    const principal = { userId: 'new-user', roles: ['user'], displayName: 'New User' };
    const outcome = { ok: true, stateVersion: 0, ops: [], replayed: false, navigate: 'contacts', setCookies: ['prefs=compact'], signIn: principal };
    assert.equal(incoming.screen(outcome), false);
    principal.userId = 'changed-after-screen';
    principal.roles[0] = 'changed-after-screen';
    outcome.setCookies[0] = 'other=1';
    session.id = 'adapter-local-copy';
    return outcome;
  } });
  const answer = await fixture.fire();
  assert.equal(answer.status, 200, answer.body);
  assert.equal(JSON.parse(answer.body)[2].n, 'contacts');
  assert.equal(answer.headers['set-cookie'][0], 'prefs=compact');
  const [previous, principal] = fixture.signedIn.mock.calls[0].arguments;
  assert.equal(previous.id, fixture.record.id);
  assert.deepEqual(principal, { userId: 'new-user', roles: ['user'], displayName: 'New User' });
  assert.equal(await fixture.store.resolve(fixture.record.id), null);
  assert.equal(fixture.rotate.mock.callCount(), 1);
  assert.equal(fixture.ended.mock.callCount(), 0);
});

test('gateway: an explicit surface logout ends only the authenticated request session', async (t) => {
  const fixture = await gatewayFixture(t, { target: 'surface', jwt: true, noSignIn: true, adapter(session) {
    session.id = 'adapter-local-copy';
    return { ok: true, stateVersion: 0, ops: [], replayed: false, endSession: true };
  } });
  const answer = await fixture.fire();
  assert.equal(answer.status, 200, answer.body);
  assert.match(cookieOf(answer), /^__Host-luxel_session=$/);
  assert.equal(fixture.ended.mock.calls[0].arguments[0].id, fixture.record.id);
  assert.equal(fixture.signedIn.mock.callCount(), 0);
  assert.equal(fixture.logout.mock.callCount(), 1);
  assert.equal(await fixture.store.resolve(fixture.record.id), null);
});

test('the frozen lab builds and proves the full secure-transfer contract', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'luxel-rt3b-lab-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const app = join(scratch, '03-luxel');
  cpSync(join(ROOT, 'examples/03-luxel'), app, { recursive: true });
  cpSync(join(ROOT, 'examples/shared'), join(scratch, 'shared'), { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(scratch, 'node_modules'), 'dir');
  const source = join(app, 'luxel.config.ts');
  writeFileSync(source, readFileSync(source, 'utf8').replace("  lang: 'es',", `  lang: 'es', runtime: ${JSON.stringify(join(dir, 'runtime'))},`));
  const build = await buildProject({ root: app });
  assert.ok(build.ok, formatText(build.diagnostics));
  writeBuild(build);
  const built = json(join(app, 'luxel.config.json'));
  const contract = json(join(app, '.luxel/events.json')).views['secure-transfer'];
  assert.ok(Object.hasOwn(contract.events, 'transfer.submit'));
  const proof = surfaceHandlerProof(app, built.events);
  assert.equal(proof('secure-transfer', contract.events), true, JSON.stringify(proof.problem));
});

test('proof accepts ordinary message punctuation and pinpoints unsupported environment accesses', async (t) => {
  await withBundle(atTop('// prototype and window. in a comment\nvar message = "Open the window. This is a prototype.";'), async () => {
    assert.equal(await start(t).then(() => 'started', (error) => startFailure(error)), 'started');
    assert.deepEqual(cliCheck(), { status: 0, errors: [] });
  });
  await withBundle(inHandler('const message = "Open the window. This is a prototype.";'), async () => {
    assert.deepEqual(cliCheck(), { status: 0, errors: [] });
  });
  await withBundle(inHandler('const demoEnv = process.env["LUXEL_TEST_VALUE"];'), () => {
    assert.deepEqual(cliCheck(), { status: 0, errors: [] });
  });
  for (const statement of [
    'process.env.LUXEL_TEST_VALUE = "write";',
    'delete process.env["LUXEL_TEST_VALUE"];',
    '({ value: process.env.LUXEL_TEST_VALUE } = { value: "write" });',
    'var envAlias = process.env;',
    'var processAlias = process;',
    'var dynamicRead = process.env[variable];',
  ]) {
    await withBundle(atTop(statement), async () => {
      const host = await start(t).then(() => 'started', (error) => startFailure(error));
      assert.equal(host, START_REFUSED);
      assert.deepEqual(cliCheck(), { status: 1, errors: ['LUXEL-E068'] });
      const first = json(join(dir, 'check-rt3b1r.json')).diagnostics.find(({ code }) => code === 'LUXEL-E068');
      assert.equal(first.file, config.events);
      assert.match(first.message, /"process"/);
      assert.match(readFileSync(join(dir, config.events), 'utf8').split('\n')[first.line - 1], /process/);
    });
  }
});

test('proof refuses static imports, dynamic imports and require calls for restricted Node modules', async () => {
  const { events } = json(join(dir, '.luxel/events.json')).views.contacts;
  assert.equal(surfaceHandlerProof(dir, config.events)('contacts', events), true);
  for (const specifier of ['node:vm', 'vm', 'node:child_process', 'child_process', 'node:worker_threads', 'worker_threads', 'node:inspector', 'inspector']) {
    for (const [statement, word] of [
      [`import "${specifier}";`, 'import'],
      [`import("${specifier}");`, 'import'],
      [`require("${specifier}");`, 'require'],
    ]) {
      await withBundle(atTop(statement), () => {
        const proof = surfaceHandlerProof(dir, config.events);
        assert.equal(proof('contacts', events), false, statement);
        assert.equal(proof.problem?.word, word, statement);
      });
    }
  }
});
