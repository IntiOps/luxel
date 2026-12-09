import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, Server } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkProject } from '@luxel-framework/check';
import { checkEventAnswer, encodeEventRequest, PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { wireView } from '../../packages/gateway/dist/src/gateway.js';
import { buildApp, servedHashes, startHost } from '../../packages/gateway/dist/src/host.js';
import { canonicalJson, dependencyHashes, ownedFiles, sha256, signProvenance } from '../../packages/gateway/dist/src/provenance.js';

const issuer = 'https://id.example.test';
const jwksUrl = `${issuer}/jwks`;
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' };
const api = { origin: 'http://localhost', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };
const fields = [{ name: 'name', type: 'text' }];
const manifest = {
  vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'contacts', title: 'Contacts',
  requires: [{ name: 'zone.text', version: '^1.0.0' }], optional: [], trustDomain: 'app', dataClass: 'internal',
  zones: [
    { zoneId: 'summary', kind: 'text' },
    { zoneId: 'name', kind: 'input', label: 'Name', input: { inputType: 'text', maxLength: 32, required: true } },
    { zoneId: 'save', kind: 'action', label: 'Save', action: { event: 'add' } },
  ],
  addresses: ['summary', 'name', 'save'], events: [{ event: 'add', fields }],
};

function token({ kid = jwk.kid, lifetime = 300 } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const input = [{ alg: 'RS256', kid }, { iss: issuer, aud: 'luxel', sub: 'contacts-user', iat: now - 5, exp: now + lifetime }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
  return `${input}.${sign('sha256', Buffer.from(input), keys.privateKey).toString('base64url')}`;
}

function fixture(t, store, { production = false, identity = true } = {}) {
  const dir = mkdtempSync(join(import.meta.dirname, '.tmp-rt3b-2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, value) => writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
  mkdirSync(join(dir, 'runtime', 'dist'), { recursive: true });
  mkdirSync(join(dir, '.luxel'));
  write('package.json', {});
  write('runtime/package.json', {});
  const core = 'export {};';
  const digest = createHash('sha256').update(core).digest('hex');
  const file = `luxel-core.${digest.slice(0, 12)}.js`;
  write(`runtime/dist/${file}`, core);
  write('runtime/dist/runtime-manifest.json', {
    modules: { core: { file, integrity: sha256(core), sha256: digest, provides: [{ name: 'zone.text', version: '1.0.0' }] } },
    renderers: { dom: { module: 'core', zones: {} } }, profiles: {},
  });
  write('contacts.json', manifest);
  write('shell.html', '<!doctype html><html><head>{{luxel:styles}}</head><body>{{luxel:context}}{{luxel:runtime}}</body></html>');
  const config = {
    bindings: 'bindings.mjs', events: '.luxel/events.mjs', runtime: './runtime', assets: {}, home: '/',
    views: { contacts: { manifest: 'contacts.json', page: 'shell.html' } },
    variants: { dom: { renderer: 'dom' } }, routes: [{ path: '/', view: 'contacts' }],
    ...(identity ? { identity: { mode: 'gateway-jwt', issuer, audience: 'luxel', jwksUrl, jwksMinRefreshSeconds: 1, clockSkewSeconds: 0 } } : {}),
  };
  write('luxel.config.json', config);
  write('bindings.mjs', `
    import { createMemorySessionStore } from '@luxel-framework/gateway';
    import { createMemoryEventStore } from '@luxel-framework/server';
    export const sessionStore = createMemorySessionStore();
    export const identityPrincipal = ({ sub }) => ({ userId: sub, roles: ['user'] });
    export let rows = [];
    export const add = (name) => rows.push(name);
    export let afterWrite = async () => {};
    export const pauseWrite = (pause) => { afterWrite = pause; };
    export const formatMoney = String;
    const snapshot = () => {
      const before = [...rows];
      return () => { rows = before; };
    };
    const { rollsBackOnThrow, ...customStore } = createMemoryEventStore();
    export const eventStore = ${store === 'custom' ? 'customStore' : store === 'snapshot' ? 'createMemoryEventStore({ snapshot })' : 'createMemoryEventStore()'};
  `);
  write('.luxel/events.json', { views: { contacts: { subject: 'none',
    lockScope: 'user', zones: { summary: { kind: 'text', bind: 'summary' } },
    load: { roles: ['user'] }, events: { add: { fields: [{ ...fields[0], input: 'text', maxLength: 32, required: true }], policy: { target: 'own', roles: ['user'] } } },
  } } });
  write('.luxel/events.mjs', `
    import { defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
    import { add, afterWrite, rows } from '../bindings.mjs';
    export const load = defineLoad(viewRef('contacts'), (ctx) => ctx.snapshot(rows.length, { summary: rows.at(-1) ?? 'Empty' }));
    export const save = defineEvent(eventRef('contacts', 'add'), async ({ name }, ctx) => {
      add(name);
      await afterWrite();
      return ctx.set('summary', name);
    });
  `);
  if (production) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const hashes = (files) => Object.fromEntries(files.map((name) => [name, sha256(readFileSync(join(dir, name)))]));
    const provenance = Buffer.from(canonicalJson({
      format: 'luxel-provenance/1', files: hashes(ownedFiles(dir)), server: hashes(['bindings.mjs', 'contacts.json', 'shell.html']),
      dependencies: dependencyHashes(dir), served: servedHashes(buildApp(config, dir), new Map()),
    }));
    writeFileSync(join(dir, '.luxel/provenance.json'), provenance);
    writeFileSync(join(dir, '.luxel/provenance.sig'), signProvenance(provenance, { kid: 'test', key: privateKey }));
    return { dir, provenanceKeys: `test:${publicKey.export({ format: 'jwk' }).x}` };
  }
  return { dir };
}

function startOptions(t, provenanceKeys) {
  const env = {
    ...process.env, LUXEL_ENV: provenanceKeys ? 'production' : 'test', LUXEL_HOSTS: 'localhost',
    LUXEL_VIEW_KEYS: `test:${Buffer.alloc(32, 3).toString('base64')}`, LUXEL_NODES: '1', LUXEL_GATEWAY_LOG: '0',
  };
  for (const name of ['LUXEL_STREAM', 'LUXEL_PROVENANCE_KEYS', 'LUXEL_SIGNING_KEY', 'LUXEL_DEV_SESSIONS_FILE', 'LUXEL_REVOKED_BUILDS']) delete env[name];
  // 2026-12-07 (integration with the whole-tree provenance work): a strict in-process start refuses the test
  // runner's own Node flags (LUXEL-S065 exec-argv) before the event-store check under test, so production starts
  // here force provenance off; provenance itself is covered through the CLI suites.
  if (provenanceKeys) Object.assign(env, { LUXEL_PROVENANCE_LEVEL: 'off', LUXEL_PROVENANCE_FORCE_OFF: '1' });
  const originalEnv = process.env;
  process.env = env;
  t.after(() => { process.env = originalEnv; });

  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let failJwks = false;
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, jwksUrl);
    return failJwks ? new Response(null, { status: 503 }) : Response.json({ keys: [jwk] });
  });
  const listen = t.mock.method(Server.prototype, 'listen');
  return {
    fetch, listen, advance: (ms) => { now += ms; }, outage: (fail) => { failJwks = fail; },
    async start(dir) {
      const host = await startHost(join(dir, 'luxel.config.json'), 0);
      t.after(() => host.close());
      return (path, headers, body, method = body === undefined ? 'GET' : 'POST') => request(host.port, path, headers, body, method);
    },
  };
}

// One request to the host on its ephemeral loopback port (global fetch is mocked for the key set).
function request(port, path, headers, body, method) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const req = httpRequest({ host: '127.0.0.1', port, path, method, agent: false, headers: { host: 'localhost', ...headers } }, (res) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode, headers: new Headers(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)])), body: Buffer.concat(chunks).toString() }));
    res.on('error', reject);
  });
  req.on('error', reject);
  req.end(body);
  return promise;
}

async function signedIn(send, jwt, previousCookie) {
  const authorization = `Bearer ${jwt}`;
  const cookie = previousCookie ?? (await send('/', { authorization })).headers.get('set-cookie')?.split(';', 1)[0];
  assert.ok(cookie, 'the protected page opens a session');
  const state = await send('/_luxel/view/contacts', { ...api, authorization, cookie });
  assert.equal(state.status, 200, state.body);
  const csrf = state.headers.get('x-luxel-csrf');
  assert.ok(csrf);
  return { headers: { ...api, authorization, cookie, 'x-csrf-token': csrf }, state: JSON.parse(state.body) };
}

function add(send, session, eventId, name, version = session.state.stateVersion) {
  const body = encodeEventRequest(manifest, { event: 'add', eventId, stateVersion: version, payload: { name } });
  return send('/_luxel/event', { ...session.headers, 'content-type': 'application/json', avt: session.state.viewToken }, body);
}

const unavailable = { e: 'INTERNAL', m: 'Servicio no disponible.', r: 'retry', w: 5000 };
const unauthenticated = { e: 'UNAUTHENTICATED', m: 'Sesión no válida.', r: 'none' };
const errorAnswer = (answer) => ({ status: answer.status, body: JSON.parse(answer.body) });

// Controls: with an event store that rolls back (the only kind production accepts under gateway-jwt, LUXEL-S057),
// a failed last session check during a write rolls the write and its claim back, and the S1 answer is unchanged.
for (const trigger of ['key-set refetch failure', 'token expiry', 'sign-out']) {
  test(`RT3B-2 ${trigger} during a write with a rollback store`, { timeout: 10_000 }, async (t) => {
    for (const mode of ['snapshot']) {
      await t.test(mode, async (t) => {
        const { dir } = fixture(t, mode);
        const lab = startOptions(t);
        const send = await lab.start(dir);
        const app = await import(join(dir, 'bindings.mjs'));
        // RT3B-3 (owner-approved 2026-12-07): cached keys keep verifying until their original expiry (600 s by default), so the
        // key-set trigger outlives that expiry with a longer token and moves past it before failing the refresh.
        const jwt = token({ lifetime: trigger === 'token expiry' ? 10 : trigger === 'key-set refetch failure' ? 1200 : 300 });
        const session = await signedIn(send, jwt);
        const controlId = randomUUID();
        const control = await add(send, session, controlId, 'Control');
        assert.equal(control.status, 200, control.body);
        assert.deepEqual(JSON.parse((await add(send, session, controlId, 'Control')).body), [...JSON.parse(control.body), { r: 1 }]);
        assert.deepEqual(app.rows, ['Control']);

        const current = await signedIn(send, jwt, session.headers.cookie);
        const entered = Promise.withResolvers();
        const resume = Promise.withResolvers();
        app.pauseWrite(async () => { entered.resolve(); await resume.promise; });
        const id = randomUUID();
        const pending = add(send, current, id, 'Pending');
        try {
          await entered.promise;
          assert.deepEqual(app.rows, ['Control', 'Pending']);
          if (trigger === 'key-set refetch failure') {
            lab.advance(600_000 + 1100);
            lab.outage(true);
            const result = await send('/_luxel/view/contacts', { ...api, authorization: `Bearer ${token({ kid: 'unknown' })}` });
            assert.deepEqual(errorAnswer(result), { status: 503, body: { ...unavailable, m: 'Service unavailable.' } });
            assert.equal(lab.fetch.mock.callCount(), 2);
          } else if (trigger === 'token expiry') {
            lab.advance(10_000);
          } else {
            const logout = await send('/_luxel/logout', current.headers, undefined, 'POST');
            assert.equal(logout.status, 204, logout.body);
          }
        } finally {
          resume.resolve();
        }

        const refused = await pending;
        const kept = [...app.rows];
        const claims = app.eventStore.claims.size;
        app.pauseWrite(async () => {});
        lab.outage(false);
        lab.advance(1100);
        const recovered = await signedIn(send, token());
        const version = current.state.stateVersion;
        const replay = await add(send, recovered, id, 'Pending', version);
        assert.deepEqual({ refused: errorAnswer(refused), kept, claims, replay: replay.status, rows: app.rows }, {
          refused: trigger === 'key-set refetch failure' ? { status: 503, body: unavailable } : { status: 401, body: unauthenticated },
          kept: ['Control'], claims: 1, replay: 200, rows: ['Control', 'Pending'],
        });
        assert.equal(refused.headers.has('retry-after'), trigger === 'key-set refetch failure');
        assert.equal(refused.headers.has('set-cookie'), false);
        const answer = checkEventAnswer(wireView(manifest), JSON.parse(replay.body), id);
        assert.equal(answer.ok, true, replay.body);
        // The rolled-back event runs once when sent again: a fresh write, not a replay.
        assert.deepEqual(JSON.parse(replay.body), [2, [[0, { t: 'Pending' }]]]);
      });
    }
  });
}

test('RT3B-2 production start requires the bound gateway event store to guarantee rollback', async (t) => {
  for (const [store, identity] of [['snapshot', true], ['memory', false], ['memory', true], ['custom', true]]) {
    await t.test(`${store} with ${identity ? 'gateway' : 'cookie'} identity`, async (t) => {
      const { dir, provenanceKeys } = fixture(t, store, { production: true, identity });
      const lab = startOptions(t, provenanceKeys);
      if (!identity || store === 'snapshot') {
        const send = await lab.start(dir);
        assert.equal((await send('/healthz')).status, 200);
        assert.equal(lab.listen.mock.callCount(), 1);
      } else {
        await assert.rejects(lab.start(dir), { code: 'LUXEL-S057', message: 'LUXEL-S057 (identity-event-store-no-rollback)' });
        assert.equal(lab.listen.mock.callCount(), 0);
        assert.equal(lab.fetch.mock.callCount(), 0);
      }
    });
  }
});

test('RT3B-2 luxel check reports rollback when the gateway binding is visible', (t) => {
  const cases = [['snapshot', true, []], ['memory', false, []], ['memory', true, ['LUXEL-W002']], ['custom', true, ['LUXEL-W002']]];
  for (const [store, identity, codes] of cases) {
    const { dir } = fixture(t, store, { identity });
    const report = checkProject({ dir });
    assert.deepEqual(report.diagnostics.filter((d) => d.message.includes('rollsBackOnThrow')).map((d) => d.code), codes, store);
  }
});

// The residual (documented, not fixed in 0.2.0): outside production the host still starts with an event store that
// cannot roll back under gateway-jwt, and keeps today's S1 behaviour for a failed last session check; `luxel check`
// warns about such a store. Production refuses it (previous test).
test('RT3B-2 outside production a non-rollback store still starts under gateway-jwt, and luxel check warns', async (t) => {
  for (const store of ['memory', 'custom']) {
    await t.test(store, async (t) => {
      const { dir } = fixture(t, store);
      const report = checkProject({ dir });
      assert.deepEqual(report.diagnostics.filter((d) => d.message.includes('rollsBackOnThrow')).map((d) => [d.code, d.severity]), [['LUXEL-W002', 'warning']]);
      const lab = startOptions(t);
      const send = await lab.start(dir);
      assert.equal((await send('/healthz')).status, 200);
      assert.equal(lab.listen.mock.callCount(), 1);
    });
  }
});
