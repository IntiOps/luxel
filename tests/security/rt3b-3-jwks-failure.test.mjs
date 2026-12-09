import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { IncomingMessage, Server, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { startHost } from '../../packages/gateway/dist/src/index.js';
import { jwk, makeKeys, sessionCookieOf, signJwt } from './hosts/identity-kit.mjs';

const issuer = 'https://sso.example.test/realms/rt';
const jwksUrl = `${issuer}/jwks`;
const { rsa, rsaOther } = makeKeys();
const original = jwk(rsa.publicKey, 'rsa-1');
const rotated = jwk(rsaOther.publicKey, 'rsa-2');

function writeFixture(dir, identity) {
  const write = (path, value) => writeFileSync(join(dir, path), typeof value === 'string' ? value : JSON.stringify(value));
  const core = 'export {};';
  const digest = createHash('sha256').update(core).digest();
  const file = `luxel-core.${digest.toString('hex').slice(0, 12)}.js`;
  const provides = [{ name: 'zone.text', version: '1.0.0' }, { name: 'projection.slots', version: '1.0.0' }];
  mkdirSync(join(dir, 'runtime/dist'), { recursive: true });
  write('runtime/package.json', {});
  write(`runtime/dist/${file}`, core);
  write('runtime/dist/runtime-manifest.json', {
    modules: { core: { file, integrity: `sha256-${digest.toString('base64')}`, provides } },
    renderers: { dom: { capability: 'render.dom', module: 'core', zones: {} } },
    profiles: {},
  });
  write('contacts.html', '<p data-s="0"></p>');
  write('contacts.slots.json', { type: 'SlotMap', viewId: 'contacts', slots: [{ slot: 0, zone: 'message', kind: 'text', path: 'message.text', escape: 'text' }] });
  write('contacts.json', {
    vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'contacts', title: 'Contacts',
    requires: provides.map(({ name }) => ({ name, version: '^1.0.0' })), optional: [], trustDomain: 'app',
    dataClass: 'public', zones: [{ zoneId: 'message', kind: 'text' }], events: [], addresses: ['message'],
    extensions: { 'projection.slots@1': { template: 'asset:contacts.html', map: 'asset:contacts.slots.json' } },
  });
  write('shell.html', '<!doctype html><html><head>{{luxel:styles}}</head><body>{{luxel:context}}{{luxel:runtime}}</body></html>');
  write('bindings.mjs', `
    import { createMemorySessionStore } from ${JSON.stringify(new URL('../../packages/gateway/dist/src/index.js', import.meta.url).href)};
    export const sessionStore = createMemorySessionStore({ map: new Map() });
    export const identityPrincipal = (claims) => ({ userId: claims.sub });
    export const views = [{
      viewId: 'contacts', checksSessionInTransaction: true,
      load: async () => ({ stateVersion: 1, zones: { message: { text: 'Contacts' } } }),
      handleEvent: async () => { throw new Error('No events in this fixture'); },
    }];
  `);
  write('luxel.config.json', {
    bindings: 'bindings.mjs', runtime: './runtime',
    assets: { 'contacts.html': 'contacts.html', 'contacts.slots.json': 'contacts.slots.json' },
    views: { contacts: { manifest: 'contacts.json', page: 'shell.html' } },
    variants: { dom: { renderer: 'dom', projection: 'slots' } }, home: '/dom/contacts',
    ...(identity && { identity: { mode: 'gateway-jwt', issuer, audience: 'account', jwksUrl, ...identity } }),
  });
  return join(dir, 'luxel.config.json');
}

// Exercise the probe's routes through the actual HTTP request listener without a loopback socket.
async function send(server, path, headers = {}) {
  const chunks = [];
  const socket = new Duplex({ read() {}, write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
  socket.remoteAddress = '127.0.0.1';
  const req = new IncomingMessage(socket);
  req.method = 'GET';
  req.url = path;
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  req.headers = { host: '127.0.0.1', ...headers };
  const res = new ServerResponse(req);
  res.assignSocket(socket);
  res.useChunkedEncodingByDefault = false;
  const finished = once(res, 'finish');
  server.emit('request', req, res);
  await finished;
  const raw = Buffer.concat(chunks).toString();
  const boundary = raw.indexOf('\r\n\r\n');
  const head = raw.slice(0, boundary);
  const responseHeaders = {};
  for (const line of head.split('\r\n').slice(1)) {
    const separator = line.indexOf(':');
    const name = line.slice(0, separator).toLowerCase();
    responseHeaders[name] ??= [];
    responseHeaders[name].push(line.slice(separator + 1).trim());
  }
  socket.destroy();
  return { status: res.statusCode, headers: responseHeaders, text: raw.slice(boundary + 4) };
}

async function start(t, { min = 30, cache = 60, fail = false, gatewayJwt = true } = {}) {
  const env = { LUXEL_ENV: 'test', LUXEL_VIEW_KEYS: `rt:${Buffer.alloc(32, 9).toString('base64')}`, LUXEL_GATEWAY_LOG: '0' };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const dir = mkdtempSync(join(import.meta.dirname, '.tmp-rt3b-3-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const provider = { keys: [original], fail, fetches: 0, beforeReply: null };
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, jwksUrl);
    provider.fetches++;
    if (provider.beforeReply) await provider.beforeReply();
    return provider.fail ? new Response(null, { status: 503 }) : Response.json({ keys: provider.keys });
  });
  let server;
  const listen = t.mock.method(Server.prototype, 'listen', function (_port, callback) {
    server = this;
    callback();
    return this;
  });
  const identity = gatewayJwt ? { jwksMinRefreshSeconds: min, jwksCacheSeconds: cache } : null;
  const host = await startHost(writeFixture(dir, identity), 0);
  listen.mock.restore();
  t.after(() => host.close());

  const auth = (token) => ({ authorization: `Bearer ${token}` });
  const page = (token) => send(server, '/dom/contacts', auth(token));
  const state = ({ token, cookie }) => send(server, '/_luxel/view/contacts', {
    ...auth(token), cookie, origin: 'http://127.0.0.1', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
  });
  const token = (sub, kid = original.kid, key = rsa.privateKey) => {
    const time = Math.floor(now / 1000);
    return signJwt({ alg: 'RS256', typ: 'JWT', kid }, { iss: issuer, sub, aud: 'account', iat: time - 5, exp: time + 300 }, key);
  };
  return {
    provider, page, state, token, advance: (ms) => { now += ms; },
    health: () => send(server, '/healthz'),
    shutdown: host.shutdown,
    async signIn(sub) {
      const signed = token(sub);
      const first = await page(signed);
      assert.equal(first.status, 200, 'control: the protected page signs in');
      const cookie = sessionCookieOf(first);
      assert.match(cookie ?? '', /^__Host-luxel_session=[\w-]+$/);
      const session = { token: signed, cookie };
      assert.equal((await state(session)).status, 200, 'control: the signed-in session reads state');
      return session;
    },
  };
}

test('RT3B-3: a provider blip leaves cached-key sessions and new sign-ins available', async (t) => {
  const lab = await start(t);
  const alice = await lab.signIn('alice');
  lab.advance(30_000);
  lab.provider.fail = true;
  assert.equal((await lab.page(lab.token('visitor', 'missing'))).status, 503);
  assert.equal(lab.provider.fetches, 2);
  lab.provider.fail = false;

  assert.equal((await lab.state(alice)).status, 200, 'the existing session still works');
  assert.equal((await lab.page(lab.token('new-user'))).status, 200, 'a new token signed by the cached key works');
  lab.advance(999);
  assert.equal((await lab.state(alice)).status, 200);
  assert.equal(lab.provider.fetches, 2, 'no retry before the first backoff ends');
  lab.advance(1);
  assert.equal((await lab.state(alice)).status, 200);
  assert.equal(lab.provider.fetches, 3, 'ordinary signed-in traffic retries after one second');
  assert.equal((await lab.page(lab.token('visitor', 'still-missing'))).status, 401, 'a successful fetch restores normal refusals');
});

test('RT3B-3: concurrent unknown kids share failed fetches while cached-key requests keep working', { timeout: 5_000 }, async (t) => {
  const lab = await start(t, { min: 1 });
  const alice = await lab.signIn('alice');
  lab.advance(1_000);
  lab.provider.fail = true;

  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  lab.provider.beforeReply = () => {
    started.resolve();
    return pending.promise;
  };
  const flood = (batch) => Promise.all(Array.from({ length: 8 }, (_, i) => lab.page(lab.token('visitor', `missing-${batch}-${i}`))));
  const first = flood(1);
  try {
    await started.promise;
    lab.advance(400);
    assert.equal((await lab.state(alice)).status, 200, 'a known kid does not wait for the request in flight');
    assert.equal(lab.provider.fetches, 2, 'only one refetch is in flight');
  } finally {
    pending.resolve();
    lab.provider.beforeReply = null;
    await first;
  }
  for (const response of await first) assert.equal(response.status, 503);
  assert.equal((await lab.state(alice)).status, 200, 'the failed fetch leaves the existing session usable');

  lab.advance(999);
  for (const response of await flood(2)) assert.equal(response.status, 503);
  assert.equal(lab.provider.fetches, 2);
  lab.advance(1);
  for (const response of await flood(3)) assert.equal(response.status, 503);
  assert.equal(lab.provider.fetches, 3, 'one retry in the next second');
  assert.equal((await lab.state(alice)).status, 200);
});

test('RT3B-3: a new signing key is picked up after the failure backoff with an hours-long refresh setting', async (t) => {
  const lab = await start(t, { min: 3600, cache: 7200 });
  const alice = await lab.signIn('alice');
  lab.advance(3_600_000);
  const old = { ...alice, token: lab.token('alice') };
  assert.equal((await lab.state(old)).status, 200, 'control: a renewed token from the old key works');
  lab.provider.fail = true;
  const next = { ...alice, token: lab.token('alice', rotated.kid, rsaOther.privateKey) };
  const unavailable = await lab.state(next);
  assert.equal(unavailable.status, 503);
  assert.equal(JSON.parse(unavailable.text).e, 'INTERNAL');
  assert.equal(unavailable.headers['set-cookie'], undefined, 'the refusal keeps the session cookie');
  lab.provider.keys = [original, rotated];
  lab.provider.fail = false;

  lab.advance(999);
  assert.equal((await lab.state(next)).status, 503);
  assert.equal(lab.provider.fetches, 2);
  lab.advance(1);
  assert.equal((await lab.state(next)).status, 200, 'the same session uses the rotated key one second after the failure');
  assert.equal(lab.provider.fetches, 3);
  assert.equal((await lab.state(old)).status, 200, 'the provider still advertises the old key');
});

function assertHealth(response, statusCode, jwks, status = 'ok') {
  assert.equal(response.status, statusCode);
  assert.deepEqual(response.headers['content-type'], ['application/json']);
  assert.equal(response.headers['x-luxel-jwks'], undefined);
  const body = JSON.parse(response.text);
  assert.equal(body.status, status);
  assert.equal(body.jwks, jwks);
}

test('RT3B-3: health reports stale and failing, and retries through the capped backoff', async (t) => {
  const lab = await start(t, { min: 45, cache: 60 });
  const alice = await lab.signIn('alice');
  const health = async (jwks) => assertHealth(await lab.health(), 200, jwks);
  await health('ok');
  lab.advance(45_000);
  lab.provider.fail = true;
  const unknown = lab.token('visitor', 'missing');
  assert.equal((await lab.page(unknown)).status, 503);
  await health('stale');
  for (const [i, delay] of [1, 2, 4, 8, 16, 30, 30].entries()) {
    lab.advance(delay * 1000 - 1);
    await health(i < 4 ? 'stale' : 'failing');
    assert.equal(lab.provider.fetches, i + 2);
    lab.advance(1);
    assert.equal((await lab.page(unknown)).status, 503);
    assert.equal(lab.provider.fetches, i + 3, `retry after ${delay}s`);
  }
  assert.equal((await lab.state(alice)).status, 503, 'the original cache age bounds stale use');
  lab.provider.fail = false;
  lab.advance(30_000);
  await health('failing');
  assert.equal(lab.provider.fetches, 10, 'the probe starts the due retry');
  assert.equal((await lab.state(alice)).status, 200, 'health checks can recover a node without identity traffic');
  assert.equal(lab.provider.fetches, 10, 'identity traffic shares the probe retry');
  await health('ok');
});

test('RT3B-3: a successful unknown-kid refresh keeps the original healthy cache deadline', async (t) => {
  const lab = await start(t);
  const alice = await lab.signIn('alice');
  lab.advance(59_000);
  assert.equal((await lab.page(lab.token('visitor', 'missing'))).status, 401);
  assert.equal(lab.provider.fetches, 2);
  assert.equal((await lab.state(alice)).status, 200, 'the cache remains available until its original deadline');
  lab.provider.fail = true;
  lab.advance(1_000);
  assert.equal((await lab.state(alice)).status, 503, 'the expired set needs a successful refresh');
  assert.equal(lab.provider.fetches, 3, 'the healthy unknown-kid interval cannot suppress an expiry refresh');
});

test('RT3B-3: health detects a failed first fetch and recovers with equal cache and refresh settings', async (t) => {
  const lab = await start(t, { min: 3600, cache: 3600, fail: true });
  const down = await lab.health();
  assertHealth(down, 200, 'failing');
  assert.equal((await lab.page(lab.token('alice'))).status, 503);
  assert.equal(lab.provider.fetches, 1);

  lab.provider.fail = false;
  lab.advance(1_000);
  assertHealth(await lab.health(), 200, 'failing');
  assert.equal(lab.provider.fetches, 2);
  await lab.signIn('alice');
  assertHealth(await lab.health(), 200, 'ok');
});

test('RT3B-3: health finishes before a slow JWKS retry and concurrent probes share it', async (t) => {
  const lab = await start(t, { fail: true });
  lab.advance(1_000);
  const reply = Promise.withResolvers();
  lab.provider.beforeReply = () => reply.promise;
  const probes = Promise.all([lab.health(), lab.health()]);
  const stillWaiting = Symbol('the probes waited for JWKS');
  try {
    const responses = await Promise.race([probes, setImmediate(stillWaiting)]);
    assert.notEqual(responses, stillWaiting, 'both probes finish while the provider is still pending');
    for (const response of responses) assertHealth(response, 200, 'failing');
    assert.equal(lab.provider.fetches, 2, 'two probes start one due retry');
  } finally {
    reply.resolve();
    await probes;
  }
});

test('RT3B-3: health uses JSON without a jwks field in cookie mode', async (t) => {
  const lab = await start(t, { gatewayJwt: false });
  assertHealth(await lab.health(), 200, undefined);
  assert.equal(lab.provider.fetches, 0);
});

test('RT3B-3: draining still returns HTTP 503 and reports JWKS health independently', async (t) => {
  const lab = await start(t, { fail: true });
  const shutdown = lab.shutdown(0, 10);
  try {
    assertHealth(await lab.health(), 503, 'failing', 'draining');
  } finally {
    await shutdown;
  }
});

test('RT3B-3: stale keys verify at one millisecond before expiry and are refused at expiry', async (t) => {
  const lab = await start(t);
  const alice = await lab.signIn('alice');
  lab.advance(59_999);
  lab.provider.fail = true;
  assert.equal((await lab.page(lab.token('visitor', 'missing'))).status, 503);
  assert.equal((await lab.state(alice)).status, 200, 'the cached key still holds at expiry minus one millisecond');
  lab.advance(1);
  const expired = await lab.state(alice);
  assert.equal(expired.status, 503, 'the original expiry is exclusive');
  assert.equal(expired.headers['set-cookie'], undefined, 'the unusable set does not end the session');
  assert.equal(lab.provider.fetches, 2, 'expiry does not bypass the failure backoff');
});
