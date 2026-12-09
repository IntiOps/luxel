// K6 acceptance. T6 and T9 use Chromium and HTTP. The others exercise the real host's request listener in-process.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { after, before, test } from 'node:test';
import { createRateLimiter, startHost } from '@luxel-framework/gateway';
import { encodeErrorResponse, PROTOCOL_VERSION } from '@luxel-framework/protocol';

const ISSUER = 'https://id.example.test';
const JWKS = `${ISSUER}/jwks`;
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' };
const env = {
  LUXEL_ENV: 'test',
  LUXEL_VIEW_KEYS: `k6:${Buffer.alloc(32, 6).toString('base64')}`,
  LUXEL_ACCESS_LOG: '1',
  LUXEL_BOOT_PRELOAD: '0',
};
const previousEnv = {};
let scratch;
let labId = 0;

before(() => {
  for (const name of [...Object.keys(env), 'LUXEL_HOSTS', 'LUXEL_STREAM', 'LUXEL_GATEWAY_LOG', 'LUXEL_PROVENANCE_KEYS', 'LUXEL_TRUST_PROXY']) {
    previousEnv[name] = process.env[name];
    if (name in env) process.env[name] = env[name];
    else delete process.env[name];
  }
  scratch = mkdtempSync(join(import.meta.dirname, '../../packages/gateway/test/.tmp-k6-'));
});
after(() => {
  for (const [name, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const metadata = (site, mode, dest) => ({ 'sec-fetch-site': site, 'sec-fetch-mode': mode, 'sec-fetch-dest': dest });
const image = metadata('cross-site', 'no-cors', 'image');
const sameOriginImage = metadata('same-origin', 'no-cors', 'image');
const navigation = metadata('none', 'navigate', 'document');
const crossNavigation = metadata('cross-site', 'navigate', 'document');
const sameOriginApi = metadata('same-origin', 'cors', 'empty');
const shapes = [
  image,
  metadata('cross-site', 'navigate', 'iframe'),
  metadata('cross-site', 'cors', 'empty'),
  metadata('cross-site', 'no-cors', 'script'),
  metadata('cross-site', 'cors', 'document'),
  { 'sec-fetch-site': 'cross-site' },
];
const jsonForbidden = encodeErrorResponse({ code: 'FORBIDDEN', message: 'Not allowed.', recovery: 'none' });
const bearer = (sub, kid = jwk.kid) => {
  const now = Math.floor(Date.now() / 1000);
  const input = [{ alg: 'RS256', kid }, { iss: ISSUER, sub, aud: 'luxel', iat: now - 5, exp: now + 300 }]
    .map((value) => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  const sig = sign('sha256', Buffer.from(input), keys.privateKey).toString('base64url');
  return { authorization: `Bearer ${input}.${sig}` };
};

/** A protected page, an identity-exempt static sign-in page, and a tiny runtime fixture. */
function fixture(dir, identity) {
  const write = (name, value) => writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
  const core = 'export {};';
  const hash = createHash('sha256').update(core).digest('hex').slice(0, 12);
  const file = `luxel-core.${hash}.js`;
  const provides = [{ name: 'zone.text', version: '1.0.0' }, { name: 'projection.slots', version: '1.0.0' }];
  mkdirSync(join(dir, 'runtime', 'dist'), { recursive: true });
  write('runtime/package.json', {});
  write(`runtime/dist/${file}`, core);
  write('runtime/dist/runtime-manifest.json', {
    modules: { core: { file, integrity: `sha256-${createHash('sha256').update(core).digest('base64')}`, provides } },
    renderers: { dom: { capability: 'render.dom', module: 'core', zones: {} } },
    profiles: {},
  });

  const assets = {};
  const views = {};
  for (const [id, title] of [['contacts', 'Contacts'], ['login', 'Sign in']]) {
    const template = `${id}.html`;
    const map = `${id}.slots.json`;
    assets[template] = template;
    assets[map] = map;
    write(template, '<p data-s="0"></p>');
    write(map, { type: 'SlotMap', viewId: id, slots: [{ slot: 0, zone: 'message', kind: 'text', path: 'message.text', escape: 'text' }] });
    write(`${id}.json`, {
      vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId: id, title,
      requires: provides.map(({ name }) => ({ name, version: '^1.0.0' })), optional: [], trustDomain: 'app',
      dataClass: 'public', zones: [{ zoneId: 'message', kind: 'text' }], events: [], addresses: ['message'],
      extensions: { 'projection.slots@1': { template: `asset:${template}`, map: `asset:${map}` } },
    });
    views[id] = { manifest: `${id}.json`, page: 'shell.html', ...(id === 'login' ? { public: true, static: true } : {}) };
  }
  write('shell.html', '<!doctype html><html><head>{{luxel:styles}}</head><body>{{luxel:context}}{{luxel:runtime}}</body></html>');
  write('luxel.config.json', {
    bindings: 'bindings.mjs', runtime: './runtime', assets, views, variants: { dom: { renderer: 'dom', projection: 'slots' } }, home: '/',
    routes: [{ path: '/', view: 'contacts' }, { path: '/sign-in', view: 'login' }],
    ...(identity ? { identity: { mode: 'gateway-jwt', issuer: ISSUER, audience: 'luxel', jwksUrl: JWKS, jwksMinRefreshSeconds: 1 } } : {}),
  });
  const recorder = Symbol.for(`luxel.test.k6.${++labId}`);
  write('bindings.mjs', `
    import { createMemorySessionStore, watchSessionStore } from '@luxel-framework/gateway';
    const record = globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(recorder))})];
    export const rateLimiter = record.rateLimiter;
    export const sessionStore = watchSessionStore(createMemorySessionStore({ map: new Map() }), {
      before: (call) => { record.storeCalls.push(call.method); },
    });
    export const identityPrincipal = (claims) => ({ userId: claims.sub, roles: [] });
    export const views = ['contacts', 'login'].map((viewId) => ({
      viewId, public: viewId === 'login', checksSessionInTransaction: true,
      load: async () => ({ stateVersion: 1, zones: { message: { text: viewId === 'login' ? 'Sign in' : 'Contacts' } } }),
      handleEvent: async () => { throw new Error('No events in this fixture'); },
    }));
  `);
  return { recorder, buildFile: `/_luxel/r/${file}` };
}

async function startLab(t, { identity = true, wire = false } = {}) {
  const dir = mkdtempSync(join(scratch, 'host-'));
  const { recorder, buildFile } = fixture(dir, identity);
  const inner = createRateLimiter({ capacity: 30, refillPerSecond: 10 });
  const now = Date.now();
  const takes = [];
  const storeCalls = [];
  globalThis[recorder] = {
    storeCalls,
    rateLimiter: { ...inner, take(key) { takes.push(key); return inner.take(key, now); } },
  };

  const requests = [];
  const listen = Server.prototype.listen;
  let server;
  const listener = t.mock.method(Server.prototype, 'listen', function (...args) {
    server = this;
    if (!wire) {
      args.at(-1)();
      return this;
    }
    server.prependListener('request', (req, res) => {
      if (!req.url.startsWith('/?image=') && !req.url.startsWith('/sign-in?prefetch=')) return;
      res.once('finish', () => requests.push({ status: res.statusCode, headers: req.headers }));
    });
    return listen.apply(this, args);
  });
  const jwks = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, JWKS);
    return Response.json({ keys: [jwk] });
  });
  let host;
  try {
    host = await startHost(join(dir, 'luxel.config.json'), 0, '127.0.0.1');
  } finally {
    listener.mock.restore();
    jwks.mock.restore();
    delete globalThis[recorder];
  }
  t.after(() => host.close());
  return {
    buildFile, takes, storeCalls, jwks, requests, origin: `http://127.0.0.1:${host.port}`,
    send: (path, headers, method) => requestListener(server, path, headers, method),
  };
}

/** Use Node's request and response classes with an in-memory transport. Observe credential header accesses. */
async function requestListener(server, path, headers = {}, method = 'GET') {
  const chunks = [];
  const socket = new Duplex({ read() {}, write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
  socket.remoteAddress = '127.0.0.1';
  const req = new IncomingMessage(socket);
  req.url = path;
  req.method = method;
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  const credentials = [];
  req.headers = new Proxy({ host: '127.0.0.1', ...headers }, {
    get(target, name) {
      if (['authorization', 'cookie', 'x-forwarded-access-token', 'cf-access-jwt-assertion'].includes(name)) credentials.push(name);
      return Reflect.get(target, name);
    },
  });
  const res = new ServerResponse(req);
  res.assignSocket(socket);
  res.useChunkedEncodingByDefault = false;
  const finished = once(res, 'finish');
  server.emit('request', req, res);
  await finished;
  const raw = Buffer.concat(chunks).toString();
  const boundary = raw.indexOf('\r\n\r\n');
  const responseHeaders = new Headers(raw.slice(0, boundary).split('\r\n').slice(1).map((line) => {
    const separator = line.indexOf(':');
    return [line.slice(0, separator), line.slice(separator + 1).trim()];
  }));
  return { status: res.statusCode, headers: responseHeaders, body: raw.slice(boundary + 4), credentials };
}

function captureLogs(t) {
  const lines = [];
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write;
    t.mock.method(stream, 'write', function (chunk, ...args) {
      if (typeof chunk === 'string' && chunk.startsWith('{"ts":') && chunk.includes('"msg":"luxel.')) {
        lines.push(JSON.parse(chunk));
        return true;
      }
      return write.call(this, chunk, ...args);
    });
  }
  return lines;
}

function assertRefused(answer, path) {
  assert.equal(answer.status, 403, path);
  assert.equal(answer.body, path.startsWith('/_luxel/') ? jsonForbidden : 'Forbidden', path);
  assert.equal(answer.headers.get('cache-control'), 'no-store', path);
  assert.equal(answer.headers.get('cross-origin-resource-policy'), 'same-origin', path);
  assert.equal(answer.headers.has('set-cookie'), false, path);
  assert.deepEqual(answer.credentials, [], path);
}

const sessionCookie = (response) => {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith('__Host-luxel_session='));
  assert.ok(cookie, 'the page started a session');
  return cookie.split(';')[0];
};

test('T1: 60 cross-site images cost nothing and leave fresh and held sessions usable', { timeout: 10_000 }, async (t) => {
  const log = captureLogs(t);
  for (const [shape, blocked] of [[image, true], [sameOriginImage, false]]) {
    const lab = await startLab(t);
    const auth = bearer('held');
    const signedIn = await lab.send('/', auth);
    assert.equal(signedIn.status, 200);
    const cookie = sessionCookie(signedIn);
    assert.ok(lab.storeCalls.length > 0, 'control: the recorder saw the session open');
    const mark = { takes: lab.takes.length, store: lab.storeCalls.length, logs: log.length };
    const flood = [];
    for (let i = 0; i < 60; i += 1) flood.push(await lab.send('/', shape));
    const charges = lab.takes.slice(mark.takes);
    if (blocked) {
      assert.equal(charges.length, 0, 'the cross-site flood must spend no budget');
      assert.deepEqual(lab.storeCalls.slice(mark.store), []);
      assert.deepEqual(log.slice(mark.logs), []);
      for (const answer of flood) assertRefused(answer, '/');
    } else {
      assert.equal(charges.filter((key) => key.startsWith('id:a:')).length, 60);
      assert.ok(flood.some((answer) => answer.status === 302), 'control: requests reached the page');
      assert.ok(flood.some((answer) => answer.status === 429), 'control: the bucket ran out');
      assert.ok(log.slice(mark.logs).some((entry) => entry.msg === 'luxel.access'), 'control: access logging was enabled');
    }
    const fresh = await lab.send('/', bearer('fresh'));
    assert.equal(fresh.status, blocked ? 200 : 429, 'fresh session after flood');
    if (blocked) sessionCookie(fresh);
    assert.equal((await lab.send('/', { ...auth, cookie })).status, blocked ? 200 : 429, 'held session after flood');
  }
});

test('T2: embedded shapes are refused across routes, even with credentials', { timeout: 10_000 }, async (t) => {
  const logs = captureLogs(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const lab = await startLab(t);
  const auth = bearer('held');
  const signedIn = await lab.send('/', auth);
  assert.equal(signedIn.status, 200);
  const cookie = sessionCookie(signedIn);
  const credentials = { ...auth, cookie };
  const unknownKid = { ...bearer('held', 'unknown'), cookie };
  const cases = [
    ['/', 'GET', sameOriginImage, 200, true],
    ['/sign-in', 'GET', sameOriginImage, 200, true],
    ['/_luxel/view/contacts', 'GET', sameOriginApi, 200, true],
    ['/_luxel/m/missing.0123456789ab.json', 'GET', sameOriginApi, 404, true],
    ['/_luxel/event', 'POST', sameOriginApi, 403, true],
    ['/nope', 'GET', sameOriginImage, 404, false],
  ];
  const mark = { takes: lab.takes.length, store: lab.storeCalls.length, jwks: lab.jwks.mock.callCount(), logs: logs.length };
  t.mock.timers.tick(1100);
  for (const [path, method] of cases) {
    for (const shape of shapes) {
      for (const headers of [{}, credentials, unknownKid]) {
        assertRefused(await lab.send(path, { ...shape, ...headers }, method), path);
      }
    }
  }
  assert.equal(lab.takes.length, mark.takes);
  assert.equal(lab.storeCalls.length, mark.store);
  assert.equal(lab.jwks.mock.callCount(), mark.jwks);
  assert.equal(logs.length, mark.logs);
  for (const [path, method, shape, status, charged] of cases) {
    const before = lab.takes.length;
    const answer = await lab.send(path, { ...shape, ...credentials }, method);
    assert.equal(answer.status, status, path);
    assert.equal(lab.takes.length > before, charged, path);
    assert.ok(answer.credentials.includes('cookie'), path);
  }
  const invalid = await lab.send('/', { ...navigation, ...bearer('invalid', 'unknown') });
  assert.equal(invalid.status, 401);
  assert.equal(lab.jwks.mock.callCount(), mark.jwks + 1, 'control: verification fetched keys for an unknown kid');
  assert.ok(logs.slice(mark.logs).some((entry) => entry.msg === 'luxel.request'), 'control: gateway logging was enabled');
});

test('T3: navigation and missing Fetch Metadata use normal admission', { timeout: 10_000 }, async (t) => {
  const lab = await startLab(t);
  const auth = bearer('visitor');
  const signedIn = await lab.send('/', auth);
  assert.equal(signedIn.status, 200);
  const credentials = { ...auth, cookie: sessionCookie(signedIn) };
  for (const [path, headers, status] of [
    ['/', crossNavigation, 302],
    ['/', { ...crossNavigation, ...credentials }, 200],
    ['/', { ...navigation, ...credentials }, 200],
    ['/', { ...metadata('same-origin', 'navigate', 'document'), ...credentials }, 200],
    ['/_luxel/view/contacts', { ...sameOriginApi, ...credentials }, 200],
    ['/', credentials, 200],
  ]) {
    const before = lab.takes.length;
    assert.equal((await lab.send(path, headers)).status, status, path);
    assert.ok(lab.takes.slice(before).some((key) => key.startsWith('id:a:')), path);
  }
  const before = lab.takes.length;
  assertRefused(await lab.send('/', { ...image, ...credentials }), '/');
  assert.equal(lab.takes.length, before);
});

test('T4: both modes still serve health checks and build files', { timeout: 10_000 }, async (t) => {
  for (const identity of [true, false]) {
    const lab = await startLab(t, { identity });
    for (const headers of [image, { ...navigation, 'sec-purpose': 'prefetch' }]) {
      const health = await lab.send('/healthz', headers);
      assert.equal(health.status, 200);
      assert.equal(JSON.parse(health.body).status, 'ok');
      for (const method of ['GET', 'HEAD']) {
        const file = await lab.send(lab.buildFile, headers, method);
        assert.equal(file.status, 200);
        assert.match(file.headers.get('cache-control'), /immutable/);
        assert.equal(file.body, method === 'GET' ? 'export {};' : '');
      }
    }
    const page = identity ? '/' : '/sign-in';
    assertRefused(await lab.send(page, image), page);
    assert.deepEqual(lab.takes, []);
    assert.deepEqual(lab.storeCalls, []);
  }
});

test('T5: cookie mode protects the address budget of a public page', { timeout: 10_000 }, async (t) => {
  const logs = captureLogs(t);
  for (const [shape, blocked] of [[image, true], [sameOriginImage, false], [{ ...navigation, 'sec-purpose': 'prefetch' }, true]]) {
    const lab = await startLab(t, { identity: false });
    const logCount = logs.length;
    for (let i = 0; i < 60; i += 1) {
      const response = await lab.send('/sign-in', shape);
      if (blocked) assertRefused(response, '/sign-in');
      else assert.equal(response.status, i < 30 ? 200 : 429);
    }
    if (blocked) {
      assert.deepEqual(lab.takes, []);
      assert.equal(logs.length, logCount);
      assert.equal((await lab.send('/sign-in', crossNavigation)).status, 200);
    } else {
      assert.equal(lab.takes.filter((key) => key.startsWith('a:')).length, 60);
    }
    assert.deepEqual(lab.storeCalls, []);
    assert.equal((await lab.send('/sign-in')).status, blocked ? 200 : 429);
  }
});

test('T6: Chromium sends cross-site image metadata and the victim can still navigate', { timeout: 45_000 }, async (t) => {
  const labs = [await startLab(t, { wire: true }), await startLab(t, { wire: true })];
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [lab, sourceHost, site, victimStatus] of [
    [labs[0], 'localhost', 'cross-site', 200],
    [labs[1], '127.0.0.1', 'same-site', 429],
  ]) {
    const source = createServer((_req, res) => {
      const images = Array.from({ length: 60 }, (_, i) => `<img src="${lab.origin}/?image=${i}">`);
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>${images.join('')}<a href="${lab.origin}/">Contacts</a>`);
    });
    source.listen(0, '127.0.0.1');
    await once(source, 'listening');
    t.after(() => new Promise((done) => { source.closeAllConnections(); source.close(done); }));
    const page = await browser.newPage();
    try {
      await page.goto(`http://${sourceHost}:${source.address().port}/`, { waitUntil: 'load' });
      assert.equal(lab.requests.length, 60);
      for (const { status, headers } of lab.requests) {
        assert.equal(headers['sec-fetch-site'], site);
        assert.equal(headers['sec-fetch-mode'], 'no-cors');
        assert.equal(headers['sec-fetch-dest'], 'image');
        if (site === 'cross-site') assert.equal(status, 403);
      }
      if (site === 'cross-site') {
        assert.deepEqual(lab.takes, []);
        assert.deepEqual(lab.storeCalls, []);
      } else {
        assert.equal(lab.takes.filter((key) => key.startsWith('id:a:')).length, 60);
        assert.ok(lab.requests.some(({ status }) => status === 429));
      }
      await page.setExtraHTTPHeaders(bearer('browser-victim'));
      const [response] = await Promise.all([
        page.waitForResponse((answer) => answer.url() === `${lab.origin}/` && answer.request().isNavigationRequest()),
        page.getByRole('link', { name: 'Contacts' }).click(),
      ]);
      assert.equal(response.status(), victimStatus);
      if (victimStatus === 200) assert.equal(await page.getByText('Contacts', { exact: true }).textContent(), 'Contacts');
    } finally {
      await page.close();
    }
  }
});

test('T7: prefetch and prerender navigations are refused before admission in both modes', { timeout: 10_000 }, async (t) => {
  const logs = captureLogs(t);
  const purposeHeaders = [
    { 'sec-purpose': 'prefetch' },
    { 'sec-purpose': 'prefetch;prerender' },
    { 'sec-purpose': 'other, PrEfEtCh;prerender' },
    { purpose: 'PREFETCH' },
    { 'sec-purpose': 'other', purpose: 'other, prefetch' },
  ];
  for (const [mode, identity] of [['gateway-jwt', true], ['cookie', false]]) {
    await t.test(mode, async (t) => {
      const lab = await startLab(t, { identity });
      const path = identity ? '/' : '/sign-in';
      const credentials = identity ? bearer('visitor') : {};
      for (const shape of [navigation, crossNavigation]) {
        for (const purpose of purposeHeaders) {
          await t.test(`${shape['sec-fetch-site']}, ${JSON.stringify(purpose)}`, async () => {
            const before = { takes: lab.takes.length, store: lab.storeCalls.length, logs: logs.length };
            assertRefused(await lab.send(path, { ...shape, ...credentials, ...purpose }), path);
            assert.deepEqual(lab.takes.slice(before.takes), []);
            assert.deepEqual(lab.storeCalls.slice(before.store), []);
            assert.deepEqual(logs.slice(before.logs), []);
          });
        }
        const before = lab.takes.length;
        assert.equal((await lab.send(path, { ...shape, ...credentials })).status, 200);
        assert.ok(lab.takes.length > before, 'control: the same navigation without a purpose header uses the limiter');
      }
      assertRefused(await lab.send('/favicon.ico', { ...navigation, 'sec-purpose': 'prefetch' }), '/favicon.ico');
      assert.equal((await lab.send('/favicon.ico', navigation)).status, 204);
    });
  }
});

test('T8: the gate matches whole tokens in case-insensitive and comma-joined header values', { timeout: 10_000 }, async (t) => {
  for (const [mode, identity] of [['gateway-jwt', true], ['cookie', false]]) {
    await t.test(mode, async (t) => {
      const lab = await startLab(t, { identity });
      for (const site of ['CrOsS-SiTe', 'same-origin, cross-site', 'cross-site, same-site']) {
        await t.test(site, async () => {
          const before = lab.takes.length;
          assertRefused(await lab.send('/sign-in', { ...image, 'sec-fetch-site': site }), '/sign-in');
          assert.equal(lab.takes.length, before);
        });
      }
      for (const headers of [
        { ...image, 'sec-fetch-site': 'not-cross-site' },
        { ...navigation, 'sec-purpose': 'x-prefetch, prefetch-more, prefetching' },
        { ...navigation, purpose: 'not_prefetch' },
      ]) {
        const before = lab.takes.length;
        assert.equal((await lab.send('/sign-in', headers)).status, 200);
        assert.ok(lab.takes.length > before, 'control: a substring does not trigger the gate');
      }
    });
  }
});

test('T9: Chromium cross-origin speculation prefetches leave the cookieless victim budget intact', { timeout: 45_000 }, async (t) => {
  const lab = await startLab(t, { identity: false, wire: true });
  const { chromium, expect } = await import('@playwright/test');
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const source = createServer((req, res) => {
    const index = /^\/(\d+)$/.exec(req.url)?.[1];
    if (index === undefined) return res.writeHead(404).end();
    const urls = [`${lab.origin}/sign-in?prefetch=${index}`];
    const rules = { prefetch: [{ source: 'list', urls, eagerness: 'immediate', referrer_policy: 'no-referrer' }] };
    res.writeHead(200, { 'Content-Type': 'text/html' })
      .end(`<!doctype html><script type="speculationrules">${JSON.stringify(rules)}</script>`);
  });
  source.listen(0, '127.0.0.1');
  await once(source, 'listening');
  t.after(() => new Promise((done) => { source.closeAllConnections(); source.close(done); }));

  const attacker = await browser.newPage();
  const sourceOrigin = `http://127.0.0.1:${source.address().port}`;
  assert.notEqual(sourceOrigin, lab.origin);
  // Use one rule per document to stay below Chromium's per-document prefetch limit.
  for (let i = 0; i < 40; i += 1) {
    await attacker.goto(`${sourceOrigin}/${i}`);
    await expect.poll(() => lab.requests.length, { timeout: 5_000 }).toBe(i + 1);
  }
  for (const { headers } of lab.requests) {
    assert.equal(headers['sec-fetch-mode'], 'navigate');
    assert.equal(headers['sec-fetch-dest'], 'document');
    assert.equal(headers['sec-purpose'], 'prefetch');
    assert.equal(headers.cookie, undefined);
  }
  const statuses = [...new Set(lab.requests.map(({ status }) => status))].sort();
  const charges = lab.takes.length;
  const victim = await browser.newPage();
  const response = await victim.goto(`${lab.origin}/sign-in`);
  assert.equal(await response.request().headerValue('cookie'), null);
  assert.deepEqual({ statuses, charges, victim: response.status() }, { statuses: [403], charges: 0, victim: 200 });
  assert.equal(await victim.getByText('Sign in', { exact: true }).textContent(), 'Sign in');
});
