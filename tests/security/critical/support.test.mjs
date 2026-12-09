// Sprint 11 (H-MUTATION): the gateway's shared checks, exactly: security headers and CSP, Origin,
// the body limit, the rate limiter's arithmetic, the replay guard, the client address behind a proxy,
// private answers, the revocation list.
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import {
  API_HEADERS,
  addressGroup,
  BUILD_DIGEST,
  COMPRESS_MIN_BYTES,
  clientAddress,
  createMemoryReplayGuard,
  createMemoryRevocationList,
  createRateLimiter,
  isSameOrigin,
  readBody,
  securityHeaders,
  sendDynamic,
} from '../../../packages/gateway/dist/src/support.js';

const H = `sha256-${Buffer.alloc(32, 7).toString('base64')}`;
const H2 = `sha256-${Buffer.alloc(32, 8).toString('base64')}`;
const req = (headers, remoteAddress = '10.0.0.1') => ({ headers, socket: { remoteAddress } });

test('API headers and document headers are exactly the closed set', () => {
  assert.deepEqual({ ...API_HEADERS }, { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
  assert.ok(Object.isFrozen(API_HEADERS));
  const h = securityHeaders({ scripts: [H, H2], styles: [H2] });
  assert.equal(
    h['Content-Security-Policy'],
    `default-src 'none'; script-src '${H}' '${H2}'; style-src 'self' '${H2}'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'`,
  );
  assert.equal(securityHeaders({ scripts: [] })['Content-Security-Policy'].split('; ')[1], "script-src 'none'");
  assert.equal(securityHeaders(H)['Content-Security-Policy'].split('; ')[1], `script-src '${H}'`);
  assert.equal(securityHeaders({ scripts: [H] })['Content-Security-Policy'].split('; ')[2], "style-src 'self'");
  assert.deepEqual(
    Object.fromEntries(Object.entries(h).filter(([k]) => k !== 'Content-Security-Policy')),
    {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), clipboard-read=(), display-capture=()',
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  );
  for (const bad of ['sha256-x', `sha384-${Buffer.alloc(48).toString('base64')}`, `${H}'; script-src *`, `'${H}'`]) {
    assert.throws(() => securityHeaders({ scripts: [bad] }), /hashes must look like/, bad);
    assert.throws(() => securityHeaders({ scripts: [H], styles: [bad] }), /hashes must look like/, bad);
  }
});

test('Origin must name this host: https, or http on loopback only', () => {
  const yes = [
    { origin: 'https://app.example', host: 'app.example' },
    { origin: 'https://app.example:8443', host: 'app.example:8443' },
    { origin: 'http://localhost:3000', host: 'localhost:3000' },
    { origin: 'http://127.0.0.1:9', host: '127.0.0.1:9' },
    { origin: 'http://[::1]:9', host: '[::1]:9' },
  ];
  const no = [
    {},
    { origin: 'https://app.example' },
    { host: 'app.example' },
    { origin: 'https://evil.example', host: 'app.example' },
    { origin: 'https://app.example.evil', host: 'app.example' },
    { origin: 'http://app.example', host: 'app.example' },
    { origin: 'https://app.example:444', host: 'app.example' },
    { origin: 'null', host: 'app.example' },
    { origin: 'not a url', host: 'app.example' },
    { origin: 'ftp://app.example', host: 'app.example' },
    { origin: 'http://10.0.0.1', host: '10.0.0.1' },
  ];
  for (const h of yes) assert.equal(isSameOrigin(req(h)), true, JSON.stringify(h));
  for (const h of no) assert.equal(isSameOrigin(req(h)), false, JSON.stringify(h));
});

test('readBody: refuses a declared or streamed body over the limit, reads one at the limit', async () => {
  const server = createServer(async (r, s) => {
    const result = await readBody(r, 10);
    s.end(JSON.stringify(result));
  });
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  const send = (body, headers = {}) =>
    new Promise((resolve) => {
      const c = request({ host: '127.0.0.1', port: server.address().port, method: 'POST', headers }, (res) => {
        let t = '';
        res.on('data', (d) => (t += d));
        res.on('end', () => resolve(JSON.parse(t)));
      });
      c.on('error', () => resolve({ error: true }));
      if (Array.isArray(body)) for (const part of body) c.write(part);
      else c.write(body);
      c.end();
    });
  try {
    assert.deepEqual(await send('1234567890'), { ok: true, text: '1234567890' });
    assert.deepEqual(await send('12345678901'), { ok: false, reason: 'too-large' });
    // Declared over the limit: refused before reading (the client need not send it all).
    assert.deepEqual(await send('12345678901', { 'Content-Length': '11' }), { ok: false, reason: 'too-large' });
    assert.deepEqual(await send(['123456', '78901'], { 'Transfer-Encoding': 'chunked' }), { ok: false, reason: 'too-large' });
    assert.deepEqual(await send(['12345', '67890'], { 'Transfer-Encoding': 'chunked' }), { ok: true, text: '1234567890' });
    assert.deepEqual(await send('é'), { ok: true, text: 'é' });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('rate limiter: a burst of `capacity`, then refill per second, retry time exact', () => {
  const l = createRateLimiter({ capacity: 3, refillPerSecond: 2 });
  assert.equal(l.kind, 'memory');
  assert.equal(l.shared, false);
  const t = 1_000_000;
  for (let i = 0; i < 3; i += 1) assert.deepEqual(l.take('a', t), { ok: true });
  assert.deepEqual(l.take('a', t), { ok: false, retryAfterMs: 500 });
  assert.deepEqual(l.take('b', t), { ok: true }, 'one bucket per key');
  assert.deepEqual(l.take('a', t + 250), { ok: false, retryAfterMs: 250 });
  assert.deepEqual(l.take('a', t + 500), { ok: true });
  assert.deepEqual(l.take('a', t + 500), { ok: false, retryAfterMs: 500 });
  // Refill never goes above capacity.
  assert.deepEqual(l.take('a', t + 60_000), { ok: true });
  assert.deepEqual(l.take('a', t + 60_000), { ok: true });
  assert.deepEqual(l.take('a', t + 60_000), { ok: true });
  assert.equal(l.take('a', t + 60_000).ok, false);
  const slow = createRateLimiter({ capacity: 1, refillPerSecond: 1 / 6 });
  assert.equal(slow.take('x', 0).ok, true);
  assert.deepEqual(slow.take('x', 0), { ok: false, retryAfterMs: 6000 });
  assert.deepEqual(slow.take('x', 3000), { ok: false, retryAfterMs: 3000 });
});

test('replay guard: once per key until expiry; fails closed when full', () => {
  const g = createMemoryReplayGuard({ max: 3 });
  assert.equal(g.kind, 'memory');
  assert.equal(g.shared, false);
  assert.equal(g.claim('a', 100, 0), true);
  assert.equal(g.claim('a', 100, 99), false);
  assert.equal(g.claim('a', 200, 100), true, 'claimable again at its expiry');
  assert.equal(g.claim('b', 100, 0), true);
  assert.equal(g.claim('c', 100, 0), true);
  assert.equal(g.claim('d', 100, 50), false, 'full of live claims: refused');
  assert.equal(g.claim('d', 300, 150), true, 'expired entries are swept to make room');
  assert.equal(g.claim('a', 300, 150), false, 'a live claim survives the sweep');
  const big = createMemoryReplayGuard();
  for (let i = 0; i < 100_000; i += 1) big.claim(`k${i}`, 10, 0);
  assert.equal(big.claim('over', 10, 1), false, 'the default bound is 100 000');
});

test('client address: the socket, or the last X-Forwarded-For entry only behind a listed proxy', () => {
  assert.equal(clientAddress(req({ 'x-forwarded-for': '1.2.3.4' }), false), '10.0.0.1');
  assert.equal(clientAddress(req({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }), '10.0.0.1'), '5.6.7.8');
  assert.equal(clientAddress(req({ 'x-forwarded-for': ['1.1.1.1', '2.2.2.2'] }), '10.0.0.1'), '2.2.2.2');
  assert.equal(clientAddress(req({ 'x-forwarded-for': ' 2001:db8::1 ' }), '10.0.0.1'), '2001:db8::1');
  // RT3B-4 (2026-12-07): malformed entries use the per-proxy unparseable bucket, reviewed
  assert.equal(clientAddress(req({ 'x-forwarded-for': '1.2.3.4, evil<script>' }), '10.0.0.1'), 'unparseable@10.0.0.1');
  assert.equal(clientAddress(req({ 'x-forwarded-for': '1' }), '10.0.0.1'), 'unparseable@10.0.0.1');
  assert.equal(clientAddress(req({}), '10.0.0.1'), '10.0.0.1');
  assert.equal(clientAddress({ headers: {}, socket: {} }, false), 'unknown');
  const before = process.env.LUXEL_TRUST_PROXY;
  process.env.LUXEL_TRUST_PROXY = '10.0.0.1';
  assert.equal(clientAddress(req({ 'x-forwarded-for': '9.9.9.9' })), '9.9.9.9');
  process.env.LUXEL_TRUST_PROXY = '1';
  assert.equal(clientAddress(req({ 'x-forwarded-for': '9.9.9.9' })), '10.0.0.1', 'no trust-all value');
  process.env.LUXEL_TRUST_PROXY = '0';
  assert.equal(clientAddress(req({ 'x-forwarded-for': '9.9.9.9' })), '10.0.0.1');
  if (before === undefined) delete process.env.LUXEL_TRUST_PROXY;
  else process.env.LUXEL_TRUST_PROXY = before;
});

test('private answers: no-store by default, compressed from 1 KiB on 200 only, Vary merged', async () => {
  assert.equal(COMPRESS_MIN_BYTES, 1024);
  const server = createServer((r, s) => {
    const size = Number(new URL(r.url, 'http://x').searchParams.get('size'));
    const status = Number(new URL(r.url, 'http://x').searchParams.get('status') ?? 200);
    sendDynamic(s, status, Buffer.alloc(size, 97), 'text/plain', r.url.includes('vary') ? { Vary: 'Cookie' } : r.url.includes('cache') ? { 'Cache-Control': 'private' } : {});
  });
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  const get = (path, encoding, method = 'GET') =>
    new Promise((resolve) => {
      request({ host: '127.0.0.1', port: server.address().port, path, method, headers: encoding ? { 'Accept-Encoding': encoding } : {} }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks), status: res.statusCode }));
      }).end();
    });
  try {
    const small = await get('/?size=1023', 'br, gzip');
    assert.equal(small.headers['content-encoding'], undefined);
    assert.equal(small.headers['cache-control'], 'no-store');
    assert.equal(small.headers['content-length'], '1023');
    const br = await get('/?size=1024', 'gzip;q=1, br');
    assert.equal(br.headers['content-encoding'], 'br');
    assert.equal(brotliDecompressSync(br.body).length, 1024);
    assert.equal(br.headers.vary, 'Accept-Encoding');
    const gz = await get('/?size=2048&vary=1', 'gzip');
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(gz.body).length, 2048);
    assert.equal(gz.headers.vary, 'Cookie, Accept-Encoding');
    const none = await get('/?size=2048&vary=1', 'identity');
    assert.equal(none.headers['content-encoding'], undefined);
    assert.equal(none.headers.vary, 'Cookie');
    const err = await get('/?size=4096&status=500', 'br');
    assert.equal(err.headers['content-encoding'], undefined);
    assert.equal(err.status, 500);
    const cached = await get('/?size=10&cache=1');
    assert.equal(cached.headers['cache-control'], 'private');
    const head = await get('/?size=10', undefined, 'HEAD');
    assert.equal(head.body.length, 0);
    assert.equal(head.headers['content-type'], 'text/plain');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('revocation list: digests only, revoke validates, list returns them', async () => {
  const d1 = 'a'.repeat(64);
  const d2 = 'b'.repeat(64);
  assert.ok(BUILD_DIGEST.test(d1));
  assert.ok(!BUILD_DIGEST.test('A'.repeat(64)));
  assert.ok(!BUILD_DIGEST.test('a'.repeat(63)));
  const list = createMemoryRevocationList([d1, 'not-a-digest', '']);
  assert.equal(list.kind, 'memory');
  assert.equal(list.shared, false);
  assert.deepEqual(await list.list(), [d1]);
  await list.revoke(d2);
  assert.deepEqual((await list.list()).sort(), [d1, d2]);
  await assert.rejects(list.revoke('x'), /a build digest is 64 hex characters/);
  assert.deepEqual(await createMemoryRevocationList().list(), []);
});

test('the gaps the first mutation run showed: anchors, boundaries, early refusal, logging, JSON answers', async () => {
  // Hash anchors: nothing before or after the hash.
  for (const bad of [`x${H}`, `${H}x`]) assert.throws(() => securityHeaders({ scripts: [bad] }), /hashes must look like/, bad);
  assert.equal(securityHeaders({ scripts: [H], styles: [H, H2] })['Content-Security-Policy'].split('; ')[2], `style-src 'self' '${H}' '${H2}'`);
  // Only http on loopback, never another scheme on loopback.
  assert.equal(isSameOrigin(req({ origin: 'ftp://localhost:1', host: 'localhost:1' })), false);
  assert.equal(isSameOrigin(req({ origin: 'ws://127.0.0.1:1', host: '127.0.0.1:1' })), false);
  // The replay guard's expiry is inclusive: an entry expiring now is gone.
  const g = createMemoryReplayGuard({ max: 1 });
  assert.equal(g.claim('a', 100, 0), true);
  assert.equal(g.claim('b', 200, 100), true, 'at its expiry, the full guard makes room');
  // RT3B-4 (2026-12-07): malformed entries use the per-proxy unparseable bucket, reviewed
  assert.equal(clientAddress(req({ 'x-forwarded-for': 'x1.2.3.4' }), '10.0.0.1'), 'unparseable@10.0.0.1');
  assert.equal(clientAddress(req({ 'x-forwarded-for': '1.2.3.4!' }), '10.0.0.1'), 'unparseable@10.0.0.1');
  // Build digest anchors.
  assert.equal(BUILD_DIGEST.test(`x${'a'.repeat(64)}`), false);
  assert.equal(BUILD_DIGEST.test(`${'a'.repeat(64)}x`), false);
  // A body declared over the limit is refused at once, without waiting for it.
  const server = createServer(async (r, s) => s.end(JSON.stringify(await readBody(r, 10))));
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  try {
    const answer = await new Promise((resolve) => {
      const c = request({ host: '127.0.0.1', port: server.address().port, method: 'POST', headers: { 'Content-Length': '1000' } }, (res) => {
        let t = '';
        res.on('data', (d) => (t += d));
        res.on('end', () => resolve(JSON.parse(t)));
      });
      c.on('error', () => {});
      c.write('12345');
      setTimeout(() => resolve({ timedOut: true }), 1500);
    });
    assert.deepEqual(answer, { ok: false, reason: 'too-large' });
  } finally {
    server.closeAllConnections();
    server.close();
  }
  // JSON answers: content type and charset.
  const { sendJson, jsonLogger } = await import('../../../packages/gateway/dist/src/support.js');
  const s2 = createServer((r, s) => sendJson(s, 201, { a: 1 }, { 'X-T': '1' }));
  await new Promise((d) => s2.listen(0, '127.0.0.1', d));
  try {
    const res = await fetch(`http://127.0.0.1:${s2.address().port}/`);
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(res.headers.get('x-t'), '1');
    assert.deepEqual(await res.json(), { a: 1 });
  } finally {
    s2.closeAllConnections();
    s2.close();
  }
  // The JSON logger: info to stdout, the rest to stderr, one line each, fields kept.
  const out = [];
  const err = [];
  const [o, e] = [process.stdout.write, process.stderr.write];
  process.stdout.write = (l) => out.push(l) > 0;
  process.stderr.write = (l) => err.push(l) > 0;
  try {
    jsonLogger('info', 'luxel.request', { status: 200 });
    jsonLogger('warn', 'luxel.failure', { b: 'two', count: 2 });
    jsonLogger('error', 'luxel.z', {});
  } finally {
    process.stdout.write = o;
    process.stderr.write = e;
  }
  assert.equal(out.length, 1);
  assert.equal(err.length, 2);
  const first = JSON.parse(out[0]);
  assert.deepEqual({ ...first, ts: 'T' }, { ts: 'T', level: 'info', msg: 'luxel.request', status: 200 });
  assert.match(first.ts, /^\d{4}-\d\d-\d\dT/);
  assert.ok(out[0].endsWith('\n'));
  assert.deepEqual({ ...JSON.parse(err[0]), ts: 'T' }, { ts: 'T', level: 'warn', msg: 'luxel.failure', count: 2, dropped: 1 });
  assert.equal(JSON.parse(err[1]).msg, 'luxel.log.invalid', 'an event outside the closed set');
});

test('Sprint 11 (RT-5): rate-limit address groups — IPv4 as is, IPv4-mapped as IPv4, IPv6 by /64', () => {
  const cases = {
    '203.0.113.7': '203.0.113.7',
    '::ffff:203.0.113.7': '203.0.113.7',
    '::FFFF:198.51.100.1': '198.51.100.1',
    '::ffff:1.2.3': '0:0:0:0::/64',
    '2001:db8::1': '2001:db8:0:0::/64',
    '2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd': '2001:db8:0:1::/64',
    '2001:db8:a:b:c:d:e:f': '2001:db8:a:b::/64',
    'ABCD::': 'abcd:0:0:0::/64',
    '::': '0:0:0:0::/64',
    '::1': '0:0:0:0::/64',
    'fe80::1%lo0': 'fe80:0:0:0::/64',
    '2001:db8:1:2::': '2001:db8:1:2::/64',
    '1:2:3::4:5:6:7': '1:2:3:0::/64',
    '1::2:3:4:5:6': '1:0:0:2::/64',
    '::1:2:3:4:5': '0:0:0:1::/64',
    '1::ffff:198.51.100.1': '1:0:0:0::/64',
    '::ffff:198.51.100.1234': '0:0:0:0::/64',
  };
  for (const [address, group] of Object.entries(cases)) assert.equal(addressGroup(address), group, address);
  assert.equal(addressGroup('2001:db8:1:2:aaaa::1'), addressGroup('2001:db8:1:2:ffff:ffff:ffff:ffff'), 'one /64, one bucket');
  assert.notEqual(addressGroup('2001:db8:1:2::1'), addressGroup('2001:db8:1:3::1'), 'another /64, another bucket');
});

test('Sprint 11 (RT-11): Origin is exactly a serialized origin, with the request\'s scheme', () => {
  const r = (origin, host, { tls = false, proto } = {}) => ({ headers: { origin, host, ...(proto === undefined ? {} : { 'x-forwarded-proto': proto }) }, socket: { remoteAddress: '127.0.0.1', ...(tls ? { encrypted: true } : {}) } });
  const yes = [
    r('http://127.0.0.1:9', '127.0.0.1:9'),
    r('https://localhost:9', 'localhost:9', { tls: true }),
    r('https://localhost:9', 'localhost:9', { proto: 'https' }),
    r('https://localhost:9', 'localhost:9', { proto: 'http, https' }),
    r('https://localhost:9', 'localhost:9', { proto: 'HTTPS' }),
    r('http://localhost:9', 'localhost:9', { proto: 'http' }),
    r('http://localhost:9', 'localhost:9', { proto: 'ftp' }),
    r('https://app.example', 'app.example'),
    r('https://app.example', 'app.example', { proto: 'ftp' }),
    r('https://app.example', 'app.example', { tls: true, proto: 'http' }),
  ];
  const no = [
    r('https://127.0.0.1:9', '127.0.0.1:9'),
    r('http://127.0.0.1:9/', '127.0.0.1:9'),
    r('https://app.example/', 'app.example'),
    r('https://app.example/x', 'app.example'),
    r('https://app.example?x', 'app.example'),
    r('http://localhost:9', 'localhost:9', { tls: true }),
    r('http://localhost:9', 'localhost:9', { proto: 'https' }),
    r('http://localhost:9', 'localhost:9', { proto: 'https, http, https' }),
    r('https://localhost:9', 'localhost:9', { proto: 'https, http' }),
    r('http://app.example', 'app.example', { proto: 'http' }),
    r('https://app.example', 'app.example', { proto: 'http' }),
    r('HTTPS://APP.EXAMPLE', 'app.example'),
  ];
  for (const q of yes) assert.equal(isSameOrigin(q), true, JSON.stringify(q.headers));
  for (const q of no) assert.equal(isSameOrigin(q), false, JSON.stringify(q.headers));
  assert.equal(isSameOrigin({ headers: { origin: 'https://app.example', host: 'app.example' } }), true, 'no socket: TLS terminated in front');
});

test('Sprint 11 (mutation survivors): body limit edges, stream errors, re-claim after expiry, HEAD without a body', async () => {
  const { EventEmitter } = await import('node:events');
  const fakeReq = (headers = {}) => Object.assign(new EventEmitter(), { headers, resumed: 0, resume() { this.resumed += 1; } });
  // A body declared exactly at the limit is read, not refused.
  const atLimit = fakeReq({ 'content-length': '5' });
  const read = readBody(atLimit, 5);
  atLimit.emit('data', Buffer.from('abcde'));
  atLimit.emit('end');
  assert.deepEqual(await read, { ok: true, text: 'abcde' });
  // A body declared over the limit is drained (resume) and refused without reading.
  const over = fakeReq({ 'content-length': '6' });
  assert.deepEqual(await readBody(over, 5), { ok: false, reason: 'too-large' });
  assert.equal(over.resumed, 1, 'the declared-too-large body is drained');
  // An error on the request stream rejects.
  const broken = fakeReq();
  const failing = readBody(broken, 5);
  broken.emit('error', new Error('reset'));
  await assert.rejects(failing, /reset/);
  // The replay guard: a spent key is refused until it expires, then can be claimed again.
  const guard = createMemoryReplayGuard();
  assert.equal(await guard.claim('k', 1_010, 1_000), true);
  assert.equal(await guard.claim('k', 1_010, 1_005), false);
  assert.equal(await guard.claim('k', 1_030, 1_011), true, 'after expiry the key is free again');
  // HEAD: the headers of the GET (length included), no body.
  let ended = 'not called';
  let head = null;
  const res = { req: { method: 'HEAD', headers: {} }, writeHead: (_s, h) => { head = h; }, end: (b) => { ended = b; } };
  sendDynamic(res, 200, Buffer.from('{"a":1}'), 'application/json');
  assert.equal(ended, undefined);
  assert.equal(head['Content-Length'], '7');
});
