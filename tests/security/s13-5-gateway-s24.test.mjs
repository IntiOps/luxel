// Sprint 13.5, S1 consolidation (ADR-065 §24): the three mechanisms that close the classes S (open), W (write),
// O (outage) and L (leak) by construction, on the built gateway (packages/gateway/dist) with stubbed session hooks.
//
//   M-OPEN  a session opened for a request is provisional (the starter receives its deadline); it is confirmed by
//           the response that delivers it BEFORE anything of that response leaves (S1u: confirm, the check again,
//           then the head with the cookie and the body); every other end closes it, and the response waits until
//           the store acknowledged the close or the deadline (plus the clock margin) has passed.
//   M-GATE  every response of a request under gateway identity passes the response gate at its head, whichever
//           path wrote it (a path that calls no check included).
//   M-CRED  the credential check is synchronous and asked once more in the turn of the write.
//   M-END   a request that ends its own session reads its user's revocation counter before the end and before its
//           answer (M-EPOCH): a user revoked meanwhile gets the refusal with the clearing cookie only.
// Each refusal has its control (the same request without the fault).
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { after, before, test } from 'node:test';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createMemoryReplayGuard, createRateLimiter } from '../../packages/gateway/dist/src/support.js';
import { parseViewKeys } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';

const LIFETIME = 600;
const MARGIN = 200;
/** S1u: how long the response gate waits for the store's confirmation before it refuses. */
const CONFIRM_WAIT = 1_000;
const keys = parseViewKeys(`u1:${Buffer.alloc(32, 9).toString('base64')}`);
const manifest = (viewId, events, zones) => ({
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId,
  title: viewId,
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones,
  events,
  addresses: zones.map((z) => z.zoneId),
});
const MANIFESTS = {
  pub: manifest('pub', [], [{ zoneId: 'result', kind: 'status' }]),
  login: manifest('login', [{ event: 'session.login', fields: [{ name: 'username', type: 'text' }, { name: 'password', type: 'text' }], read: true }], [
    { zoneId: 'username', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
    { zoneId: 'password', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
    { zoneId: 'result', kind: 'status' },
  ]),
};
const ALICE = { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' };
const fresh = () => ({
  live: true,
  frozen: false,
  credential: 'holds',
  starts: [],
  abandons: [],
  confirms: [],
  order: [],
  lines: [],
  abandonFails: false,
  confirmFails: false,
  onStart: null,
  onLoad: null,
  onHandle: null,
  onLive: null,
  liveCalls: 0,
  // What leaves and what the store is asked, in order: head, confirm (asked), confirmed (answered), end.
  wire: [],
  onConfirm: null,
  onEnd: null,
  epoch: 7,
  marks: 0,
});
const g = fresh();
const reset = () => Object.assign(g, fresh());
const adapter = (viewId) => ({
  viewId,
  public: true,
  async load() {
    if (g.onLoad) await g.onLoad();
    return { stateVersion: 1, zones: { result: { text: 'hello' } } };
  },
  async handleEvent() {
    if (g.onHandle) await g.onHandle();
    return { ok: true, stateVersion: 2, ops: [{ op: 'set', zoneId: 'result', state: { text: 'form result' } }], replayed: false };
  },
});
const gateway = createGateway({
  views: [adapter('pub'), adapter('login')],
  manifests: (id) => MANIFESTS[id],
  resolveSession: (cookie) => (/sid=alice/.test(cookie ?? '') ? ALICE : null),
  startSession: async (options) => {
    g.starts.push({ id: options?.id, pendingUntil: options?.pendingUntil, at: Date.now() });
    if (g.onStart) await g.onStart();
    return { session: { id: options.id, userId: null, csrfToken: `csrf-${options.id.slice(0, 8)}` }, setCookie: `sid=v-${options.id.slice(0, 6)}; Path=/; HttpOnly` };
  },
  endSession: async () => {
    if (g.onEnd) await g.onEnd();
    return 'sid=; Max-Age=0';
  },
  revocationMark: async () => {
    g.marks += 1;
    return g.epoch;
  },
  abandonSession: async (session) => {
    g.abandons.push({ id: session.id, at: Date.now() });
    if (g.abandonFails) throw new Error('the store is down');
  },
  confirmSession: async (session) => {
    g.order.push('confirm');
    g.wire.push('confirm');
    g.confirms.push(session.id);
    if (g.onConfirm) await g.onConfirm();
    if (g.confirmFails) throw new Error('the store is down');
    g.wire.push('confirmed');
    return true;
  },
  openDelivery: { lifetimeMs: LIFETIME, marginMs: MARGIN, confirmWaitMs: CONFIRM_WAIT },
  sessionLive: async () => {
    g.liveCalls += 1;
    if (g.onLive) g.onLive();
    return g.live;
  },
  sessionsFrozen: () => g.frozen,
  credentialNow: () => g.credential,
  viewKeys: keys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  sessionStartLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  publicRateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  staticViews: (id) => (id === 'login' ? { identity: 'username', accountLimit: 'refuse' } : undefined),
  formTokenTtlMs: 120_000,
  replayGuard: createMemoryReplayGuard(),
  logger: (level, message, fields) => g.lines.push({ level, message, ...fields }),
});

/** What "a path that calls no check" writes: a page with the framework's security headers, data and an app cookie. */
const DIRECT_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Account': 'alice-account-7',
  'Set-Cookie': 'app-pref=alice-setting',
  ETag: '"alice-data"',
};
let server;
let origin;
before(async () => {
  server = createServer((req, res) => {
    // The head, as it really leaves (under the gate): for the order of the delivery and its confirmation.
    const writeHead = res.writeHead;
    res.writeHead = (...args) => {
      g.order.push('head');
      g.wire.push('head');
      return writeHead.apply(res, args);
    };
    const end = res.end;
    res.end = (...args) => {
      g.wire.push('end');
      return end.apply(res, args);
    };
    if (req.url === '/open-closed-then-200') {
      // A path that goes on after the session opened for its request was closed (a refused open), and writes a success.
      gateway.guard(req, res);
      void (async () => {
        const access = await gateway.pageSession(undefined, ['pub'], null, undefined, req);
        gateway.holdOpen(req, res, { session: access.session, setCookie: access.setCookie, open: access.open });
        gateway.carry(req, access.session);
        await access.open.close('refused');
        res.writeHead(200, { ...DIRECT_HEADERS, 'X-Luxel-CSRF': access.session.csrfToken });
        res.end('<p>data loaded for the closed session</p>');
      })();
      return;
    }
    if (req.url === '/open-then-500') {
      // A request that opens a visitor session and then answers something else than a success: an error written in
      // place of the session's answer, which kept that answer's framework headers (its CSRF token among them).
      gateway.guard(req, res);
      void (async () => {
        const access = await gateway.pageSession(undefined, ['pub'], null, undefined, req);
        gateway.holdOpen(req, res, { session: access.session, setCookie: access.setCookie, open: access.open });
        gateway.carry(req, access.session);
        res.writeHead(500, { ...DIRECT_HEADERS, 'X-Luxel-CSRF': access.session.csrfToken });
        res.end('Internal Server Error');
      })();
      return;
    }
    if (req.url === '/direct') {
      // A path that is not one of the framework's helpers and calls no check: the request is under the gate (as
      // luxel-host puts every request that passed its identity gate), acts with a session, and writes.
      gateway.guard(req, res);
      gateway.carry(req, ALICE);
      res.writeHead(200, DIRECT_HEADERS);
      res.end('<p>alice private data</p>');
      return;
    }
    if (!gateway.handle(req, res)) res.writeHead(599).end('not mine');
  });
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
function call(path, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(`${origin}${path}`);
  const sentAt = Date.now();
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: url.pathname, method, headers }, (res) => {
      const headersAt = Date.now();
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      const answer = (cut) => ({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), cookies: [res.headers['set-cookie'] ?? []].flat(), sentAt, headersAt, endAt: Date.now(), cut });
      res.on('end', () => resolve(answer(false)));
      // A response cut after its head (the connection closed before the body ended).
      res.on('error', () => resolve(answer(true)));
      res.on('close', () => resolve(answer(!res.complete)));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}

test('M-OPEN (S1s finding 1): a refusal after an open whose undo keeps failing is answered only once the session\'s deadline and the clock margin have passed, with no cookie; control: an acknowledged undo answers at once', async () => {
  try {
    // Control: the undo is acknowledged.
    reset();
    g.onStart = () => (g.live = false);
    const asked0 = Date.now();
    const quick = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(quick.status, 401, quick.text);
    assert.deepEqual(quick.cookies, [], 'control: no cookie');
    assert.equal(g.abandons.length, 1, 'control: one undo');
    assert.ok(quick.headersAt - asked0 < LIFETIME, `control: answered at once (${quick.headersAt - asked0} ms)`);

    reset();
    g.onStart = () => (g.live = false);
    g.abandonFails = true;
    const asked = Date.now();
    const late = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(late.status, 401, late.text);
    assert.deepEqual(late.cookies, [], 'no cookie');
    assert.ok(!late.text.includes('hello'), 'no data');
    assert.equal(g.starts.length, 1, 'one session was opened');
    // The session was opened provisional: the starter received the deadline, chosen before the store was called.
    const { pendingUntil, at } = g.starts[0];
    assert.ok(Number.isSafeInteger(pendingUntil), `the starter received a deadline (${pendingUntil})`);
    assert.ok(pendingUntil >= asked + LIFETIME && pendingUntil <= at + LIFETIME, `the deadline is the host clock plus the delivery lifetime (${pendingUntil - at} ms after the open)`);
    assert.ok(g.abandons.length >= 3, `the undo was retried (${g.abandons.length} attempts)`);
    assert.ok(late.headersAt >= pendingUntil + MARGIN, `the refusal left only after the deadline and the margin (${late.headersAt - pendingUntil} ms after the deadline)`);
    assert.ok(late.headersAt - asked < 4 * (LIFETIME + MARGIN), 'and not much later (the wait is bounded by the deadline)');
    assert.ok(g.lines.some((l) => l.message === 'luxel.session.undo' && l.level === 'error'), 'the unacknowledged undo is logged');
    assert.deepEqual(g.confirms, [], 'nothing was confirmed');
  } finally {
    reset();
  }
});

test('M-OPEN (S1u): the open is confirmed before the head that carries its cookie is written; a refusal and an error answer confirm nothing; a confirmation that fails is a refusal (503, no cookie, no data) after the session was ended', async () => {
  try {
    reset();
    const ok = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.cookies.length, 1, 'control: the cookie');
    assert.deepEqual(g.order, ['confirm', 'head'], 'the confirmation first, then the head (nothing leaves before the store confirmed)');
    assert.deepEqual(g.confirms, [g.starts[0].id], 'the session that was opened is the one confirmed');
    assert.deepEqual(g.abandons, [], 'control: nothing undone');

    // An answer that is not a success (the load throws: 500) confirms nothing, carries no cookie, and closes the open.
    reset();
    g.onLoad = () => {
      throw new Error('the view failed');
    };
    const failed = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(failed.status, 500, failed.text);
    assert.deepEqual(failed.cookies, [], 'no cookie on an error answer');
    assert.deepEqual(g.confirms, [], 'not confirmed');
    assert.deepEqual(g.abandons.map((a) => a.id), [g.starts[0].id], 'closed before the answer');
    assert.ok(g.abandons[0].at <= failed.headersAt, 'the close was done when the answer arrived');

    // The confirmation fails (every call): its outcome is unknown, so nothing is delivered. The session is ended in
    // the store, and the answer is the refusal: the generic 503, with no cookie and no data.
    reset();
    g.confirmFails = true;
    const refused = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(refused.status, 503, refused.text);
    assert.equal(refused.cut, false, 'a whole refusal, not a cut response');
    assert.deepEqual(refused.cookies, [], 'no cookie');
    assert.ok(!refused.text.includes('hello'), 'no data');
    assert.equal(refused.headers['x-luxel-csrf'], undefined, 'no CSRF token of the session');
    assert.ok(g.lines.some((l) => l.message === 'luxel.session.confirm' && l.level === 'error'), 'the failed confirmation is logged');
    assert.ok(g.confirms.length >= 2, 'and was retried');
    assert.deepEqual(g.abandons.map((a) => a.id), [g.starts[0].id], 'the session whose confirmation is unknown is ended in the store');
    assert.ok(g.abandons[0].at <= refused.headersAt, 'before the refusal left');
    assert.deepEqual(g.order.filter((entry) => entry === 'head'), ['head'], 'one head: the refusal\'s');
    assert.equal(g.order.at(-1), 'head', 'written after every confirmation call');
  } finally {
    reset();
  }
});

test('M-GATE: a response written by a path that calls no check is refused at its head when the request\'s session is gone (401) or the key set is unusable (503): no data, no app header, the security headers kept; control: sent as written', async () => {
  try {
    reset();
    const ok = await call('/direct', { headers: meta });
    assert.equal(ok.status, 200);
    assert.equal(ok.text, '<p>alice private data</p>', 'control: sent as written');
    assert.equal(ok.headers['x-account'], 'alice-account-7', 'control');
    assert.ok(g.liveCalls >= 1, 'control: the gate asked for the session');
    for (const [name, fault, status] of [
      ['the session is gone', () => (g.live = false), 401],
      ['a key set outage', () => (g.frozen = true), 503],
      ['the credential no longer holds', () => (g.credential = 'invalid'), 401],
      ['the credential check is unavailable', () => (g.credential = 'unavailable'), 503],
    ]) {
      reset();
      fault();
      const r = await call('/direct', { headers: meta });
      assert.equal(r.status, status, `${name}: ${r.text}`);
      assert.ok(!r.text.includes('alice'), `${name}: no data`);
      assert.equal(r.headers['x-account'], undefined, `${name}: no app header`);
      assert.equal(r.headers.etag, undefined, `${name}: nothing that described the body`);
      assert.deepEqual(r.cookies, [], `${name}: no app cookie`);
      assert.equal(r.headers['content-security-policy'], DIRECT_HEADERS['Content-Security-Policy'], `${name}: the CSP of the replaced response is kept`);
      assert.equal(r.headers['cross-origin-opener-policy'], 'same-origin', `${name}: its other security headers too`);
      assert.equal(r.headers['x-content-type-options'], 'nosniff', name);
      assert.equal(r.headers['cache-control'], 'no-store', name);
    }
  } finally {
    reset();
  }
});

test('M-CRED: the credential is asked again after the store answered the gate\'s read: one that stops holding during that read is refused (401; unavailable: 503); control: sent', async () => {
  try {
    for (const [answer, status] of [
      ['invalid', 401],
      ['unavailable', 503],
    ]) {
      reset();
      // The store still holds the session (the read answers true); the credential stops holding while it answers.
      g.onLive = () => (g.credential = answer);
      const r = await call('/direct', { headers: meta });
      assert.equal(r.status, status, `${answer}: ${r.text}`);
      assert.equal(g.liveCalls, 1, `${answer}: the store was read once`);
      assert.ok(!r.text.includes('alice'), `${answer}: no data`);
    }
    reset();
    const ok = await call('/direct', { headers: meta });
    assert.equal(ok.status, 200, 'control');
  } finally {
    reset();
  }
});

const formToken = async () => (await call('/_luxel/view/login', { headers: meta })).text;
let address = 0;
const staticLogin = (token) =>
  call('/_luxel/event', {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: token, 'X-Forwarded-For': `203.0.113.${(address++ % 250) + 1}` },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'pw']]),
  });

test('M-GATE (S1s finding 2): a static form sent with no session and no token gets no result when a key set outage is observed while its handler runs (503); control: its result', async () => {
  try {
    reset();
    const control = await staticLogin(JSON.parse(await formToken()).viewToken);
    assert.equal(control.status, 200, `control: ${control.text}`);
    assert.ok(control.text.includes('form result'), 'control: the result');
    reset();
    const token = JSON.parse(await formToken()).viewToken;
    g.onHandle = () => (g.frozen = true);
    const refused = await staticLogin(token);
    assert.equal(refused.status, 503, refused.text);
    assert.ok(!refused.text.includes('form result'), 'no result during the outage');
    assert.deepEqual(refused.cookies, [], 'no cookie');
  } finally {
    reset();
  }
});

test('M-GATE delivery (S1u): nothing of the response leaves (no head, no cookie) before the store\'s confirmation has settled and the check after it passed; a refusal found then is the refusal (401, 503), not a cut success; a confirmation that does not settle within its bound is refused after the session was ended; nothing is confirmed again once the key set fails', async () => {
  try {
    // The confirmation takes a while: the client has nothing meanwhile; the head (with the cookie) and the body
    // leave together after the confirmation's answer.
    reset();
    g.onConfirm = () => new Promise((d) => setTimeout(d, 300));
    const ok = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.cookies.length, 1, 'the cookie is on the head');
    assert.ok(ok.text.includes('hello'), 'the whole answer arrived');
    assert.deepEqual(g.wire, ['confirm', 'confirmed', 'head', 'end'], 'the confirmation and its answer, then the head and the rest');
    assert.ok(ok.headersAt - ok.sentAt >= 250, `the head arrived ${ok.headersAt - ok.sentAt} ms after the request (the confirmation was awaited before it)`);
    // So a client that has read anything of the response finds no store call of that request still to come.
    assert.deepEqual(g.confirms, [g.starts[0].id]);

    // A store that never answers the confirmation: its outcome is unknown. After the bound the request is refused
    // (503), the session is ended in the store first, and no head, cookie or data of the success ever left.
    reset();
    g.onConfirm = () => new Promise(() => {});
    const slow = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(slow.status, 503, slow.text);
    assert.equal(slow.cut, false, 'a whole refusal');
    assert.deepEqual(slow.cookies, [], 'no cookie');
    assert.ok(!slow.text.includes('hello'), 'no data');
    assert.ok(slow.headersAt - slow.sentAt >= CONFIRM_WAIT - 100 && slow.headersAt - slow.sentAt < CONFIRM_WAIT + 2_000, `bounded wait (${slow.headersAt - slow.sentAt} ms)`);
    assert.deepEqual(g.abandons.map((a) => a.id), [g.starts[0].id], 'the session is ended in the store (an abandon ends a session whose confirmation was applied late, too)');
    assert.ok(g.abandons[0].at <= slow.headersAt, 'before the refusal left');
    assert.deepEqual(g.wire, ['confirm', 'head', 'end'], 'nothing left before the refusal');
    assert.ok(g.lines.some((l) => l.message === 'luxel.session.confirm' && l.level === 'error' && l.reason === 'confirm-unsettled'), 'logged');

    // The request is checked once more after the confirmation, before anything leaves: a session revoked while the
    // store confirmed it, or a credential that stopped holding, gets the refusal: no head of the success, no cookie.
    for (const [name, fault] of [
      ['revoked while the confirmation is awaited', () => (g.live = false)],
      ['the credential stops holding meanwhile', () => (g.credential = 'invalid')],
    ]) {
      reset();
      g.onConfirm = fault;
      const refused = await call('/_luxel/view/pub', { headers: meta });
      assert.equal(refused.status, 401, `${name}: the refusal (${refused.text})`);
      assert.equal(refused.cut, false, `${name}: a whole refusal, not a cut response`);
      assert.deepEqual(refused.cookies, [], `${name}: no cookie`);
      assert.ok(!refused.text.includes('hello'), `${name}: no data`);
      assert.deepEqual(g.wire, ['confirm', 'confirmed', 'head', 'end'], `${name}: nothing left before the refusal`);
      assert.deepEqual(g.abandons.map((a) => a.id), [g.starts[0].id], `${name}: the confirmed session is ended in the store`);
      assert.ok(g.abandons[0].at <= refused.headersAt, `${name}: before the refusal left`);
      assert.ok(g.lines.some((l) => l.message === 'luxel.session.check' && l.level === 'warn'), `${name}: logged`);
    }

    // The confirmation fails and the key set fails meanwhile: no second confirmation during the outage; the 503.
    reset();
    g.confirmFails = true;
    g.onConfirm = () => (g.frozen = true);
    const during = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(during.status, 503, during.text);
    assert.equal(during.cut, false, 'a whole refusal');
    assert.deepEqual(during.cookies, [], 'no cookie');
    assert.ok(!during.text.includes('hello'), 'no data during the outage');
    await new Promise((d) => setTimeout(d, 400));
    assert.equal(g.confirms.length, 1, 'not retried once the key set failed');
    // S1t (ADR-065 §24, round 20): the confirmation's answer was lost, so it may have been applied: the session
    // opened for the request is ended in the store. S1u: before the refusal leaves (nothing had left before).
    assert.deepEqual(g.abandons.map((a) => a.id), [g.starts[0].id], 'the session is ended in the store: one undo, for the session that was opened');
    assert.ok(g.abandons[0].at <= during.headersAt, 'before the refusal left');
  } finally {
    reset();
  }
});

test('M-GATE: another response of a request that opened a session carries nothing of that session: no cookie and no CSRF token; the session is closed before it leaves; the security headers stay', async () => {
  try {
    reset();
    const r = await call('/open-then-500', { headers: meta });
    assert.equal(r.status, 500, r.text);
    assert.equal(g.starts.length, 1, 'control: a session was opened for the request');
    assert.equal(r.headers['x-luxel-csrf'], undefined, 'no CSRF token of the session that was not delivered');
    assert.ok(!r.cookies.some((c) => c.startsWith('sid=v-')), 'no cookie of it');
    assert.deepEqual(g.abandons.map((a) => a.id), [g.starts[0].id], 'closed');
    assert.ok(g.abandons[0].at <= r.headersAt, 'before the answer left');
    assert.deepEqual(g.confirms, [], 'never confirmed');
    assert.equal(r.headers['content-security-policy'], DIRECT_HEADERS['Content-Security-Policy'], 'the answer\'s own headers are untouched');

    // A success written after the open was closed has no session to stand on: the refusal, with no data.
    reset();
    const late = await call('/open-closed-then-200', { headers: meta });
    assert.equal(late.status, 401, late.text);
    assert.ok(!late.text.includes('data loaded'), 'no data');
    assert.equal(late.headers['x-luxel-csrf'], undefined, 'no CSRF token');
    assert.deepEqual(late.cookies, [], 'no cookie');
    assert.deepEqual(g.confirms, [], 'never confirmed');
    assert.equal(late.headers['content-security-policy'], DIRECT_HEADERS['Content-Security-Policy'], 'the security headers of the replaced response are kept');
  } finally {
    reset();
  }
});

test('M-END (M-EPOCH): a sign-out whose user is revoked while the session is being ended answers the refusal with the clearing cookie only; control: the sign-out\'s own answer', async () => {
  const signOut = () => call('/_luxel/logout', { method: 'POST', headers: { ...meta, Origin: origin, Cookie: 'sid=alice', 'X-CSRF-Token': ALICE.csrfToken } });
  try {
    reset();
    const control = await signOut();
    assert.equal(control.status, 204, control.text);
    assert.deepEqual(control.cookies, ['sid=; Max-Age=0'], 'control: the clearing cookie');
    assert.equal(g.marks, 2, 'control: the counter is read before the end and before the answer');
    // The user is revoked while the store ends the session (the counter moves).
    reset();
    g.onEnd = () => (g.epoch += 1);
    const revoked = await signOut();
    assert.equal(revoked.status, 401, revoked.text);
    assert.deepEqual(revoked.cookies, ['sid=; Max-Age=0'], 'only the clearing cookie');
    assert.equal(revoked.headers['x-luxel-csrf'], undefined);
    // The key set fails while the session is being ended: the generic 503, with the clearing cookie (the session is gone).
    reset();
    g.onEnd = () => (g.frozen = true);
    const outage = await signOut();
    assert.equal(outage.status, 503, outage.text);
    assert.deepEqual(outage.cookies, ['sid=; Max-Age=0']);
  } finally {
    reset();
  }
});
