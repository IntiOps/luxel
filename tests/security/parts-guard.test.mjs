// ADR-072 (0.3.0, VSA 0.9.1): a read's answer in parts. What the gateway guarantees for EVERY line of such a
// response, with stubbed session hooks (no database, no browser): the framing, the response guard per line (answer
// grammar, the closed set of ops a part may hold, collection bounds, the credential scan on the line and on the body
// sent so far), the limits, what an adapter may hand over, the session between parts in a cookie-session host, and
// the response gate under gateway identity (the hooks luxel-host gives under `identity.mode: "gateway-jwt"`:
// sessionLive, sessionsFrozen, credentialNow): the head, each later line, a session revoked or a token expired
// between parts, an outage, a response that delivers a session, and the store calls made after the head.
// The full host with a real token and a real store is tests/security/parts-gateway-jwt.test.mjs.
// ADR-073 (0.4.0), at the end: the reserved read "the load again" on the same gateway (its authorization, its
// lines, its admission), the state a document may hold, and the reserved names in a manifest.
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { after, before, test } from 'node:test';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createRateLimiter } from '../../packages/gateway/dist/src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding } from '../../packages/gateway/dist/src/view-token.js';
import { decodeEventAnswer, loadAgain, PROTOCOL_VERSION, parseJson, validateStaticManifest } from '../../packages/protocol/dist/src/index.js';

const keys = parseViewKeys(`g1:${Buffer.alloc(32, 4).toString('base64')}`);
const EID = 'UYxlmyqh64e3Hycwz5NSjA';
const ZONES = [
  { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 16, required: true } },
  { zoneId: 'go', kind: 'action', action: { event: 'acct.look', statusZone: 'result' } },
  { zoneId: 'result', kind: 'status' },
  { zoneId: 'rows', kind: 'text' },
  { zoneId: 'count', kind: 'text' },
  { zoneId: 'total', kind: 'text' },
  { zoneId: 'facets', kind: 'collection', collection: { itemKind: 'text', maxItems: 3 } },
];
const MANIFEST = {
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId: 'acct',
  title: 'acct',
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones: ZONES,
  events: [
    { event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] },
    { event: 'acct.look', fields: [{ name: 'amount', type: 'text' }], read: true },
  ],
  addresses: ZONES.map((z) => z.zoneId),
};
const WIRE = { viewId: 'acct', zones: new Set(MANIFEST.addresses), addresses: MANIFEST.addresses, texts: undefined };
const SESSIONS = {
  alice: { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' },
  bob: { id: 'b'.repeat(43), userId: 'u-bob', csrfToken: 'csrf-bob-0123456789012' },
};

/** A promise the test settles. */
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
};
const setText = (zoneId, text) => ({ op: 'set', zoneId, state: { text } });
/** A settled part's op as it leaves: the adapter's state, no longer pending. */
const late = (zoneId, text) => ({ op: 'set', zoneId, state: { text, status: 'idle' } });
const base = (late) => ({ ok: true, stateVersion: 4, ops: [setText('rows', 'the rows')], replayed: false, ...(late ? { late } : {}) });

/** One gateway on its own port. `hooks` are read at each call, so a test can change them between parts. */
function host(options = {}) {
  const h = {
    next: null,
    events: [],
    loads: [],
    resolve: (cookie) => SESSIONS[/sid=(\w+)/.exec(cookie ?? '')?.[1]] ?? null,
    live: true,
    frozen: false,
    credential: 'holds',
    liveCalls: 0,
    storeCalls: [],
    clock: 1_800_000_000_000,
  };
  const gateway = createGateway({
    views: [
      {
        viewId: 'acct',
        async load(_session, given) {
          h.loads.push(given);
          return h.loadState?.(given) ?? { stateVersion: 3, zones: {} };
        },
        ...(options.mayLoad ? { mayLoad: (session) => options.mayLoad(session) } : {}),
        async handleEvent(_session, event) {
          h.events.push(event);
          const r = h.next ?? h.always?.() ?? base();
          h.next = null;
          return typeof r === 'function' ? r(event) : r;
        },
      },
    ],
    manifests: () => options.manifest ?? MANIFEST,
    resolveSession: (cookie, req) => {
      h.storeCalls.push('resolve');
      return h.resolve(cookie, req);
    },
    viewKeys: keys,
    viewTokenTtlMs: 900_000,
    buildId: (id) => `build-${id}`,
    rateLimiter: options.rateLimiter ?? createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
    signIn: async () => {
      h.storeCalls.push('signIn');
      return 'sid=new; Path=/; HttpOnly';
    },
    endSession: async () => {
      h.storeCalls.push('end');
      return 'sid=; Max-Age=0';
    },
    ...(options.identity
      ? {
          sessionLive: async () => {
            h.liveCalls += 1;
            h.storeCalls.push('live');
            return h.live;
          },
          sessionsFrozen: () => h.frozen,
          credentialNow: () => h.credential,
          confirmSession: async () => {
            h.storeCalls.push('confirm');
            return true;
          },
        }
      : {}),
    ...(options.parts ? { parts: options.parts } : {}),
    ...(options.staticViews ? { staticViews: options.staticViews } : {}),
    logger: (level, event, fields) => (process.env.DBG ? console.error(level, event, JSON.stringify(fields)) : h.log?.(level, event, fields)),
    now: () => h.clock,
  });
  h.gateway = gateway;
  h.server = createServer((req, res) => {
    if (options.identity) {
      gateway.guard(req, res);
      const session = h.resolve(req.headers.cookie);
      gateway.carry(req, session);
      // A request whose session was opened for it: its response delivers the session (ADR-065 §24).
      if (req.headers['x-test-open']) gateway.holdOpen(req, res, { session, setCookie: 'sid=alice; Path=/; HttpOnly', undo: async () => void h.storeCalls.push('abandon') });
    }
    if (!gateway.handle(req, res)) res.writeHead(599).end('not mine');
  });
  h.start = () =>
    new Promise((done) => {
      h.server.listen(0, '127.0.0.1', () => {
        h.origin = `http://127.0.0.1:${h.server.address().port}`;
        done();
      });
    });
  h.stop = () => {
    h.server.closeAllConnections();
    h.server.close();
  };
  return h;
}

const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const decode = (text) => {
  const parsed = parseJson(text);
  assert.ok(parsed.ok, `a line is JSON: ${text}`);
  const answer = decodeEventAnswer(WIRE, parsed.value, undefined);
  assert.ok(answer.ok, `a line is a valid answer: ${text}`);
  return answer.value.kind === 'success' ? answer.value.response : answer.value.error;
};

/**
 * Sends the read (or `body`) and reads the response as it arrives. `onLine(index, line)` runs when a whole line
 * arrived (before the next one is awaited), so a test can act between parts. Resolves when the response ends.
 */
function send(h, { who = 'alice', body, onLine, headers = {}, leaveAfter } = {}) {
  const session = SESSIONS[who];
  const token = mintViewToken(keys, { viewId: 'acct', buildId: 'build-acct', sessionBinding: sessionBinding(session.id), issuedAt: h.clock, expiresAt: h.clock + 900_000 });
  const url = new URL(`${h.origin}/_luxel/event`);
  return new Promise((resolve, reject) => {
    const r = request(
      { host: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { ...meta, Origin: h.origin, 'Content-Type': 'application/json', Cookie: `sid=${who}`, 'X-CSRF-Token': session.csrfToken, Avt: token, ...headers } },
      (res) => {
        const lines = [];
        let held = '';
        let text = '';
        const out = { status: res.statusCode, headers: res.headers, lines, raw: () => text, ended: false, cut: false };
        res.on('data', (chunk) => {
          text += chunk;
          held += chunk;
          for (let at = held.indexOf('\n'); at >= 0; at = held.indexOf('\n')) {
            const line = held.slice(0, at);
            held = held.slice(at + 1);
            lines.push(line);
            onLine?.(lines.length - 1, line, out);
            if (leaveAfter === lines.length) r.destroy();
          }
        });
        res.on('end', () => {
          out.ended = true;
          out.rest = held;
          resolve(out);
        });
        res.on('error', () => {
          out.cut = true;
          resolve(out);
        });
        res.on('close', () => resolve(out));
      },
    );
    r.on('error', (error) => (leaveAfter ? undefined : reject(error)));
    r.end(JSON.stringify(body ?? [PROTOCOL_VERSION, 'acct', 1, 3, ['10']]));
  });
}
const tick = (ms = 20) => new Promise((done) => setTimeout(done, ms));
const ops = (line) => decode(line).delta.ops;
const INTERNAL = { type: 'ErrorResponse', code: 'INTERNAL', recovery: 'none' };
const refusedWith = (line, expected) => {
  const got = decode(line);
  assert.equal(got.type, 'ErrorResponse', `a terminal refusal, not state: ${line}`);
  assert.equal(got.code, expected.code);
  assert.equal(got.recovery, expected.recovery);
};

const plain = host();
const gated = host({ identity: true });
const fast = host({ parts: { partMs: 60, totalMs: 150 } });
const tight = host({ parts: { max: 2 } });
const off = host({ parts: { stream: false } });
const all = [plain, gated, fast, tight, off];
const unhandled = [];
const onUnhandled = (reason) => unhandled.push(reason);
before(async () => {
  process.on('unhandledRejection', onUnhandled);
  for (const h of all) await h.start();
});
after(() => {
  process.off('unhandledRejection', onUnhandled);
  for (const h of all) h.stop();
});

/* ── framing ── */

test('ADR-072 framing: one response, the settled answer first, then one answer per part as it settles', async () => {
  const count = deferred();
  const facets = deferred();
  plain.next = base([
    { zones: ['count'], ops: count.promise },
    { zones: ['facets', 'total'], ops: facets.promise },
  ]);
  const seen = [];
  const response = await send(plain, {
    onLine: (index) => {
      seen.push(index);
      // Nothing settles before the first line was RECEIVED: it did not wait for any part.
      if (index === 0) facets.resolve([{ op: 'set', zoneId: 'facets', state: { items: [{ key: 'k1', text: 'One' }] } }, setText('total', '9')]);
      if (index === 1) count.resolve([setText('count', '42')]);
    },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'application/x-ndjson; charset=utf-8');
  assert.equal(response.headers['x-luxel-parts'], '2', 'the number of lines that follow the first');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-accel-buffering'], 'no');
  assert.equal(response.headers['content-length'], undefined);
  assert.equal(response.headers['set-cookie'], undefined);
  assert.equal(response.ended, true);
  assert.equal(response.rest, '', 'every line ends with a line feed');
  assert.equal(response.lines.length, 3);
  const [first, second, third] = response.lines.map(decode);
  assert.deepEqual(first.delta.ops, [
    setText('rows', 'the rows'),
    { op: 'set', zoneId: 'count', state: { status: 'processing', text: '' } },
    { op: 'set', zoneId: 'facets', state: { status: 'processing', items: [] } },
    { op: 'set', zoneId: 'total', state: { status: 'processing', text: '' } },
  ], 'a pending zone is marked processing and emptied: it holds no value');
  assert.deepEqual(second.delta.ops, [{ op: 'set', zoneId: 'facets', state: { items: [{ key: 'k1', text: 'One' }], status: 'idle' } }, late('total', '9')], 'parts leave in the order they settle');
  assert.deepEqual(third.delta.ops, [late('count', '42')]);
  for (const answer of [first, second, third]) assert.equal(answer.stateVersion, 4, 'every line carries the first line\'s version');
  assert.equal(second.viewToken, undefined);
  assert.equal(second.navigate, undefined);
});

test('ADR-072 no pending value: the answer is the 0.9.0 answer, byte for byte the old framing', async () => {
  const response = await send(plain);
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['x-luxel-parts'], undefined);
  assert.ok(response.headers['content-length']);
  assert.deepEqual(decode(response.raw()).delta.ops, [setText('rows', 'the rows')]);
});

test('ADR-072 signal: a read is told when its answer is no longer wanted; a client that leaves gets nothing more', async () => {
  const count = deferred();
  plain.next = base([{ zones: ['count'], ops: count.promise }]);
  plain.events.length = 0;
  const response = await send(plain, { leaveAfter: 1 });
  assert.equal(response.lines.length, 1);
  await tick(50);
  const event = plain.events[0];
  assert.ok(event.signal instanceof AbortSignal, 'a read has a signal');
  assert.equal(event.signal.aborted, true, 'aborted when the client left');
  assert.equal(Object.keys(event).includes('signal'), false, 'not enumerable');
  // A part that fails after nobody waits for it is consumed.
  count.reject(new Error('too late'));
  await tick(30);
  assert.deepEqual(unhandled, []);
  // A write has none.
  plain.events.length = 0;
  await send(plain, { body: [PROTOCOL_VERSION, 'acct', 0, EID, 3, ['10']] });
  assert.equal(plain.events[0].signal, undefined);
});

/* ── the response guard, per line ── */

const refusedParts = [
  ['the request\'s credential in a part (the session id)', () => [setText('count', `id ${SESSIONS.alice.id}`)]],
  ['a part that touches a zone it did not name', () => [setText('rows', 'overwritten')]],
  ['a part with an op that is not a set', () => [{ op: 'insert', zoneId: 'count', key: 'k', state: { text: 'x' }, after: '' }]],
  ['a part that sets its zone twice', () => [setText('count', '1'), setText('count', '2')]],
  ['a part that leaves its zone pending again', () => [{ op: 'set', zoneId: 'count', state: { status: 'processing' } }]],
  ['a part that is not a list of ops', () => 'forty-two'],
  ['a part that leaves a zone it named without a value', () => []],
  ['a part whose state fails the answer grammar', () => [{ op: 'set', zoneId: 'count', state: { text: 42 } }]],
];
for (const [name, value] of refusedParts) {
  test(`ADR-072 guard per part: ${name} is not sent; the terminal refusal takes its place and nothing follows`, async () => {
    const count = deferred();
    const total = deferred();
    plain.next = base([{ zones: ['count'], ops: count.promise }, { zones: ['total'], ops: total.promise }]);
    const lines = [];
    plain.log = (_level, event, fields) => lines.push([event, fields?.reason]);
    const response = await send(plain, {
      onLine: (index) => {
        if (index === 0) count.resolve(value());
        if (index === 1) total.resolve([setText('total', 'never sent')]);
      },
    });
    plain.log = undefined;
    assert.equal(response.lines.length, 2, 'the first line, then the refusal: the body is one line short');
    refusedWith(response.lines[1], INTERNAL);
    assert.equal(response.raw().includes(SESSIONS.alice.id), false, 'the credential did not leave');
    assert.equal(response.raw().includes('never sent'), false, 'nothing follows a terminal refusal');
    assert.equal(response.raw().includes('overwritten'), false);
    assert.ok(lines.some(([event, reason]) => event === 'luxel.response.refused' && reason === 'part'), 'logged as a refused part');
    assert.equal(response.ended, true);
  });
}

test('ADR-072 guard per part: collection bounds apply to a part (more items than the manifest allows)', async () => {
  const facets = deferred();
  plain.next = base([{ zones: ['facets'], ops: facets.promise }]);
  const items = [1, 2, 3, 4].map((n) => ({ key: `k${n}`, text: `item ${n}` }));
  const response = await send(plain, { onLine: (index) => index === 0 && facets.resolve([{ op: 'set', zoneId: 'facets', state: { items } }]) });
  assert.equal(response.lines.length, 2);
  refusedWith(response.lines[1], INTERNAL);
  assert.equal(response.raw().includes('item 4'), false);
  // Control: within the bound it is sent.
  const ok = deferred();
  plain.next = base([{ zones: ['facets'], ops: ok.promise }]);
  const sent = await send(plain, { onLine: (index) => index === 0 && ok.resolve([{ op: 'set', zoneId: 'facets', state: { items: items.slice(0, 3) } }]) });
  assert.equal(ops(sent.lines[1]).at(-1).state.items.length, 3);
});

test('ADR-072 guard, the first line: a credential in the settled answer is the whole refusal; no part is ever sent', async () => {
  const count = deferred();
  plain.next = { ...base([{ zones: ['count'], ops: count.promise }]), ops: [setText('rows', SESSIONS.alice.id)] };
  count.resolve([setText('count', 'never sent')]);
  const response = await send(plain);
  assert.equal(response.status, 500);
  assert.equal(response.headers['x-luxel-parts'], undefined);
  assert.equal(response.raw().includes(SESSIONS.alice.id), false);
  assert.equal(response.raw().includes('never sent'), false);
});

test('ADR-072 guard across lines: the scan sees the body sent so far with the new line (the response as one piece)', async () => {
  // A later, clean part after a clean part is sent; a part holding the credential after a clean part is not.
  const count = deferred();
  const total = deferred();
  plain.next = base([{ zones: ['count'], ops: count.promise }, { zones: ['total'], ops: total.promise }]);
  const response = await send(plain, {
    onLine: (index) => {
      if (index === 0) count.resolve([setText('count', '42')]);
      if (index === 1) total.resolve([setText('total', SESSIONS.alice.id)]);
    },
  });
  assert.equal(response.lines.length, 3);
  assert.deepEqual(ops(response.lines[1]).at(-1), late('count', '42'));
  refusedWith(response.lines[2], INTERNAL);
  assert.equal(response.raw().includes(SESSIONS.alice.id), false);
});

test('ADR-072 a part that fails: a rejected value is the terminal refusal; the process sees no unhandled rejection', async () => {
  const count = deferred();
  plain.next = base([{ zones: ['count'], ops: count.promise }]);
  const response = await send(plain, { onLine: (index) => index === 0 && count.reject(new Error(`boom ${SESSIONS.alice.id}`)) });
  assert.equal(response.lines.length, 2);
  refusedWith(response.lines[1], INTERNAL);
  assert.equal(response.raw().includes('boom'), false, 'nothing of the failure leaves');
  await tick(30);
  assert.deepEqual(unhandled, []);
});

/* ── limits ── */

test('ADR-072 limits: a part over its time limit, and an answer over the total, end with the terminal refusal', async () => {
  const never = deferred();
  fast.next = base([{ zones: ['count'], ops: never.promise }]);
  let at = Date.now();
  let response = await send(fast);
  assert.equal(response.lines.length, 2);
  refusedWith(response.lines[1], INTERNAL);
  assert.ok(Date.now() - at >= 50 && Date.now() - at < 1000, `the part's limit (60 ms), not for ever: ${Date.now() - at} ms`);
  // The total: parts that each settle within their own limit, but the last one after the total.
  const a = deferred();
  const b = deferred();
  const c = deferred();
  fast.next = base([{ zones: ['count'], ops: a.promise }, { zones: ['total'], ops: b.promise }, { zones: ['facets'], ops: c.promise }]);
  at = Date.now();
  response = await send(fast, { onLine: (index) => index === 0 && a.resolve([setText('count', '1')]) });
  assert.ok(response.lines.length >= 2 && response.lines.length <= 3);
  refusedWith(response.lines.at(-1), INTERNAL);
  assert.ok(Date.now() - at < 1000);
  assert.equal(fast.events.at(-1).signal.aborted, true, 'the handler is told: the limit passed');
});

test('ADR-072 limits: more parts than the limit is refused whole, before anything is sent', async () => {
  const d = [deferred(), deferred(), deferred()];
  tight.next = base([{ zones: ['count'], ops: d[0].promise }, { zones: ['total'], ops: d[1].promise }, { zones: ['facets'], ops: d[2].promise }]);
  const response = await send(tight);
  assert.equal(response.status, 500);
  assert.equal(response.headers['x-luxel-parts'], undefined);
  for (const one of d) one.reject(new Error('abandoned'));
  await tick(30);
  assert.deepEqual(unhandled, []);
});

test('ADR-072 limits: the limits themselves are checked when the gateway is created', () => {
  const make = (parts) => () => createGateway({ views: [], manifests: () => undefined, resolveSession: () => null, viewKeys: keys, parts });
  assert.throws(make({ partMs: 500, totalMs: 100 }), /parts/);
  assert.throws(make({ max: 0 }), /parts/);
  assert.throws(make({ max: 65 }), /parts/);
  assert.throws(make({ partMs: 1.5 }), /parts/);
  assert.doesNotThrow(make({ max: 1, partMs: 100, totalMs: 100 }));
});

test('ADR-072 transport off: every pending value is awaited and one whole 0.9.0 answer is sent', async () => {
  const count = deferred();
  off.next = base([{ zones: ['count'], ops: count.promise }]);
  setTimeout(() => count.resolve([setText('count', '42')]), 40);
  const response = await send(off);
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['x-luxel-parts'], undefined);
  assert.deepEqual(decode(response.raw()).delta.ops, [setText('rows', 'the rows'), late('count', '42')], 'no pending mark: the value itself');
  // A value that fails there fails the event, as a handler that throws does.
  const bad = deferred();
  off.next = base([{ zones: ['count'], ops: bad.promise }]);
  setTimeout(() => bad.reject(new Error('boom')), 30);
  assert.equal((await send(off)).status, 500);
});

/* ── what an adapter may hand over ── */

const invalidAnswers = [
  ['late parts in a write', () => base([{ zones: ['count'], ops: Promise.resolve([]) }]), [PROTOCOL_VERSION, 'acct', 0, EID, 3, ['10']]],
  ['a zone the view does not have', () => base([{ zones: ['nope'], ops: Promise.resolve([]) }])],
  ['a zone that is not a text, an amount or a collection', () => base([{ zones: ['amount'], ops: Promise.resolve([]) }])],
  ['a zone the settled answer also changes', () => base([{ zones: ['rows'], ops: Promise.resolve([]) }])],
  ['a zone named by two parts', () => base([{ zones: ['count'], ops: Promise.resolve([]) }, { zones: ['count'], ops: Promise.resolve([]) }])],
  ['a part without zones', () => base([{ zones: [], ops: Promise.resolve([]) }])],
  // biome-ignore lint/suspicious/noThenProperty: the case is a thenable that is not a native promise.
  ['a part whose value is not a native promise', () => base([{ zones: ['count'], ops: { then: (ok) => ok([]) } }])],
  ['late parts with a cookie', () => ({ ...base([{ zones: ['count'], ops: Promise.resolve([]) }]), setCookies: ['theme=dark; Path=/'] })],
  ['late parts with a sign-in', () => ({ ...base([{ zones: ['count'], ops: Promise.resolve([]) }]), signIn: { userId: 'u-mallory' } })],
  ['late parts with an end of session', () => ({ ...base([{ zones: ['count'], ops: Promise.resolve([]) }]), endSession: true })],
  ['late parts in a replay', () => ({ ...base([{ zones: ['count'], ops: Promise.resolve([]) }]), replayed: true })],
];
for (const [name, answer, body] of invalidAnswers) {
  test(`ADR-072 adapter answer: ${name} is refused whole (500), nothing is streamed`, async () => {
    plain.storeCalls.length = 0;
    plain.next = answer();
    const response = await send(plain, body ? { body } : {});
    assert.equal(response.status, 500);
    assert.equal(response.headers['x-luxel-parts'], undefined);
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(plain.storeCalls.includes('signIn') || plain.storeCalls.includes('end'), false, 'no session action was taken');
  });
}

test('ADR-072 adapter answer: the late list is read as data: an accessor on it is refused and never invoked', async () => {
  let invoked = 0;
  const part = {};
  const counted = (value) => () => {
    invoked += 1;
    return value;
  };
  Object.defineProperty(part, 'zones', { enumerable: true, get: counted(['count']) });
  Object.defineProperty(part, 'ops', { enumerable: true, get: counted(Promise.resolve([])) });
  plain.next = base([part]);
  assert.equal((await send(plain)).status, 500);
  assert.equal(invoked, 0);
});

/* ── admission (0.3.1): one rate-limit token per pending value, from a bucket of its own, or the answer is whole ── */

/**
 * A limiter with one bucket per key that never refills; it records every take. `tokens` is what each bucket starts
 * with (`{ s, p }` by key prefix). `fail`: takes from a `p:` bucket throw. `slowMs`: they answer after that long.
 */
const budget = (tokens) => {
  const limiter = {
    kind: 'test',
    shared: false,
    left: new Map(),
    takes: [],
    fail: false,
    slowMs: 0,
    of: (key) => limiter.left.get(key) ?? tokens[key[0]] ?? 0,
    take(key) {
      limiter.takes.push(key);
      const answer = () => {
        if (limiter.of(key) < 1) return { ok: false, retryAfterMs: 1000 };
        limiter.left.set(key, limiter.of(key) - 1);
        return { ok: true };
      };
      if (key[0] !== 'p') return answer();
      if (limiter.fail) throw new Error('limiter down');
      return limiter.slowMs ? new Promise((done) => setTimeout(() => done(answer()), limiter.slowMs)) : answer();
    },
  };
  return limiter;
};
/** A host with that limiter (or `options.rateLimiter`), started and stopped by the test; `logs` holds its log lines. */
async function limited(t, tokens, options = {}) {
  const limiter = options.rateLimiter ?? budget(tokens);
  const h = host({ ...options, rateLimiter: limiter });
  const logs = [];
  h.log = (level, event, fields) => logs.push({ level, event, ...fields });
  await h.start();
  t.after(() => h.stop());
  return { h, limiter, logs };
}
const pendingValues = (count, after = 20) => {
  const zones = ['count', 'total'].slice(0, count);
  return base(
    zones.map((zoneId, index) => {
      const value = deferred();
      setTimeout(() => value.resolve([setText(zoneId, zoneId === 'count' ? '42' : '9')]), after * (zones.length - index));
      return { zones: [zoneId], ops: value.promise };
    }),
  );
};
const twoParts = () => pendingValues(2);
const byZone = (list) => Object.fromEntries(list.map((op) => [op.zoneId, op.state]));
const REQUESTS = `s:${sessionBinding(SESSIONS.alice.id)}`;
const PARTS = `p:${sessionBinding(SESSIONS.alice.id)}`;
const WRITE = [PROTOCOL_VERSION, 'acct', 0, EID, 3, ['10']];

test('ADR-072 admission: a read in parts takes one token per pending value from the parts bucket, not from the requests bucket', async (t) => {
  const { h, limiter, logs } = await limited(t, { s: 10, p: 10 });
  h.next = twoParts();
  const response = await send(h);
  assert.equal(response.status, 200);
  assert.equal(response.headers['x-luxel-parts'], '2');
  assert.deepEqual(limiter.takes, [REQUESTS, PARTS, PARTS], 'the request, then one per pending value under the parts key');
  assert.equal(limiter.of(REQUESTS), 9, 'the requests bucket paid for the request only');
  assert.equal(limiter.of(PARTS), 8);
  assert.ok(!logs.some((entry) => entry.reason === 'part-whole'));
});

test('ADR-072 admission: tokens missing: the read is answered whole, with the same final content, and is not refused', async (t) => {
  // What the same read leaves on the page when it is answered in parts.
  const rich = await limited(t, { s: 10, p: 10 });
  rich.h.next = twoParts();
  const inParts = await send(rich.h);
  const final = { ...byZone(ops(inParts.lines[0])), ...byZone(ops(inParts.lines[1])), ...byZone(ops(inParts.lines[2])) };
  // One token in the parts bucket: one of the two pending values.
  const { h, limiter, logs } = await limited(t, { s: 10, p: 1 });
  h.next = twoParts();
  const response = await send(h);
  assert.equal(response.status, 200, 'never refused for want of the parts tokens');
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8', 'an ordinary single answer');
  assert.equal(response.headers['x-luxel-parts'], undefined);
  const whole = decode(response.raw());
  assert.deepEqual(byZone(whole.delta.ops), final, 'the same final state of every zone');
  assert.equal(whole.stateVersion, decode(inParts.lines[0]).stateVersion);
  assert.ok(!response.raw().includes('processing'), 'no pending mark in a whole answer');
  assert.deepEqual(limiter.takes, [REQUESTS, PARTS, PARTS], 'it stops at the first missing token');
  assert.equal(limiter.of(PARTS), 0, 'parts tokens taken before the missing one are not given back');
  assert.equal(limiter.of(REQUESTS), 9, 'the requests bucket is untouched by admission');
  assert.deepEqual(logs.filter((entry) => entry.event === 'luxel.parts').map(({ level, reason, parts }) => ({ level, reason, parts })), [{ level: 'warn', reason: 'part-whole', parts: 2 }]);
});

test('ADR-072 admission: a spent parts budget never refuses a request: the next read and a write are admitted', async (t) => {
  const { h, limiter } = await limited(t, { s: 10, p: 0 });
  h.next = twoParts();
  const first = await send(h);
  assert.equal(first.status, 200);
  assert.equal(first.headers['x-luxel-parts'], undefined, 'whole: no parts token at all');
  assert.equal((await send(h, { body: WRITE })).status, 200, 'a write right after an exhausted parts budget');
  h.next = twoParts();
  assert.equal((await send(h)).status, 200, 'and the next read, whole again');
  assert.equal((await send(h)).status, 200, 'and an ordinary read');
  assert.equal(limiter.of(REQUESTS), 6, 'four requests, four tokens: what 0.3.0 took');
});

test('ADR-072 admission, regression against 0.3.0: 12 concurrent reads of 2 pending values and one more request get no 429 from the default limiter', async (t) => {
  // The gateway's own default: a burst of 30, then 10 per second.
  const { h } = await limited(t, null, { rateLimiter: createRateLimiter({ capacity: 30, refillPerSecond: 10 }) });
  h.always = () => pendingValues(2);
  const burst = await Promise.all(Array.from({ length: 12 }, () => send(h)));
  h.always = null;
  const after = await send(h);
  assert.deepEqual([...burst, after].map((response) => response.status), Array(13).fill(200), 'thirteen requests, thirteen answers, as in 0.3.0');
  // The same with more pending values than the parts bucket holds (12 reads of 2, then 12 more of 2 at once):
  // some answers are whole, none is refused, and every one holds the same values.
  h.always = () => pendingValues(2);
  const more = await Promise.all(Array.from({ length: 12 }, () => send(h)));
  h.always = null;
  assert.deepEqual(more.map((response) => response.status), Array(12).fill(200));
  assert.ok(more.some((response) => response.headers['x-luxel-parts'] === undefined), 'past the parts budget some answers are whole');
  for (const response of more) {
    const lines = response.headers['x-luxel-parts'] ? response.lines : [response.raw()];
    assert.deepEqual(Object.assign({}, ...lines.map((line) => byZone(ops(line)))), { rows: { text: 'the rows' }, count: { text: '42', status: 'idle' }, total: { text: '9', status: 'idle' } });
  }
  assert.equal((await send(h, { body: WRITE })).status, 200, 'a write after the parts budget is spent');
});

test('ADR-072 admission: an answer made whole fails as with the transport off when a pending value fails', async (t) => {
  const { h } = await limited(t, { s: 10, p: 0 });
  const bad = deferred();
  h.next = base([{ zones: ['count'], ops: bad.promise }]);
  setTimeout(() => bad.reject(new Error('boom')), 20);
  const response = await send(h);
  assert.equal(response.status, 500);
  assert.equal(response.headers['x-luxel-parts'], undefined);
});

test('ADR-072 admission: a limiter that fails while the parts tokens are taken gives a whole answer', async (t) => {
  const { h, limiter } = await limited(t, { s: 10, p: 10 });
  limiter.fail = true;
  h.next = twoParts();
  const response = await send(h);
  assert.equal(response.status, 200);
  assert.equal(response.headers['x-luxel-parts'], undefined);
  assert.deepEqual(byZone(decode(response.raw()).delta.ops), { rows: { text: 'the rows' }, count: { text: '42', status: 'idle' }, total: { text: '9', status: 'idle' } });
});

test('ADR-072 admission: its time is not charged to the values, a value that fails meanwhile is handled, and a limiter that hangs gives a whole answer', async (t) => {
  // Two takes of 60 ms each: longer than partMs. The values settle 150 ms after the handler returned.
  const { h, limiter } = await limited(t, { s: 10, p: 10 }, { parts: { partMs: 100, totalMs: 400 } });
  limiter.slowMs = 60;
  h.next = pendingValues(2, 75);
  const slow = await send(h);
  assert.equal(slow.headers['x-luxel-parts'], '2');
  assert.deepEqual(ops(slow.lines[2]).at(-1), late('count', '42'), 'the value that settled after partMs of admission time was sent');
  // A value that rejects while the tokens are still being taken.
  const bad = deferred();
  h.next = base([{ zones: ['count'], ops: bad.promise }]);
  setTimeout(() => bad.reject(new Error('boom')), 10);
  const failed = await send(h);
  assert.equal(failed.headers['x-luxel-parts'], '1');
  refusedWith(failed.lines[1], INTERNAL);
  await tick();
  assert.deepEqual(unhandled, []);
  // A limiter that does not answer within totalMs: the answer is whole.
  limiter.slowMs = 600;
  h.next = pendingValues(1, 20);
  const hung = await send(h);
  assert.equal(hung.status, 200);
  assert.equal(hung.headers['x-luxel-parts'], undefined);
  assert.deepEqual(byZone(decode(hung.raw()).delta.ops).count, { text: '42', status: 'idle' });
});

test('ADR-072 admission: ordinary reads, writes and whole answers take one token, as before', async (t) => {
  const { h, limiter } = await limited(t, { s: 3, p: 10 });
  assert.equal((await send(h)).status, 200, 'a read without a pending value');
  assert.equal((await send(h, { body: WRITE })).status, 200, 'a write');
  assert.deepEqual(limiter.takes, [REQUESTS, REQUESTS]);
  assert.equal((await send(h)).status, 200);
  assert.equal((await send(h)).status, 429, 'the requests bucket alone decides a refusal, as in 0.3.0');
  // Transport off: the answer is whole by configuration, so no parts token is taken.
  const off2 = await limited(t, { s: 5, p: 5 }, { parts: { stream: false } });
  off2.h.next = twoParts();
  assert.equal((await send(off2.h)).status, 200);
  assert.deepEqual(off2.limiter.takes, [REQUESTS]);
  // A response that delivers a session is whole by rule (decision 12): no parts token either.
  const held = await limited(t, { s: 5, p: 5 }, { identity: true });
  held.h.next = twoParts();
  const delivered = await send(held.h, { headers: { 'X-Test-Open': '1' } });
  assert.equal(delivered.status, 200);
  assert.equal(delivered.headers['x-luxel-parts'], undefined);
  assert.deepEqual(held.limiter.takes, [REQUESTS]);
});

/* ── the session between parts, cookie sessions ── */

test('ADR-072 cookie session ended between parts: the next line is the terminal UNAUTHENTICATED; its value never leaves', async () => {
  for (const [name, after] of [
    ['gone', () => null],
    ['another user\'s', () => ({ ...SESSIONS.alice, userId: 'u-mallory' })],
    ['another session', () => SESSIONS.bob],
  ]) {
    const h = host();
    await h.start();
    const count = deferred();
    h.next = base([{ zones: ['count'], ops: count.promise }]);
    const response = await send(h, {
      onLine: (index) => {
        if (index !== 0) return;
        h.resolve = after;
        count.resolve([setText('count', 'secret count')]);
      },
    });
    h.stop();
    assert.equal(response.lines.length, 2, name);
    refusedWith(response.lines[1], { code: 'UNAUTHENTICATED', recovery: 'none' });
    assert.equal(response.raw().includes('secret count'), false, `${name}: no state after the session ended`);
  }
});

test('ADR-072 cookie session, a store that fails between parts: the terminal refusal asks to retry; no state leaves', async () => {
  const h = host();
  await h.start();
  const count = deferred();
  h.next = base([{ zones: ['count'], ops: count.promise }]);
  const response = await send(h, {
    onLine: (index) => {
      if (index !== 0) return;
      h.resolve = () => {
        throw new Error('store down');
      };
      count.resolve([setText('count', 'secret count')]);
    },
  });
  h.stop();
  refusedWith(response.lines[1], { code: 'INTERNAL', recovery: 'retry' });
  assert.equal(response.raw().includes('secret count'), false);
});

/* ── gateway identity: the response gate, for every line ── */

const gatedRead = async (act, options = {}) => {
  const count = deferred();
  const total = deferred();
  Object.assign(gated, { live: true, frozen: false, credential: 'holds', liveCalls: 0 });
  gated.storeCalls.length = 0;
  gated.next = base([{ zones: ['count'], ops: count.promise }, { zones: ['total'], ops: total.promise }]);
  const marks = {};
  const response = await send(gated, {
    ...options,
    onLine: (index) => {
      if (index === 0) {
        marks.afterHead = gated.storeCalls.length;
        act?.first?.();
        count.resolve([setText('count', 'secret count')]);
      }
      if (index === 1) {
        act?.second?.();
        total.resolve([setText('total', 'secret total')]);
      }
    },
  });
  Object.assign(gated, { live: true, frozen: false, credential: 'holds' });
  return { response, afterHead: gated.storeCalls.slice(marks.afterHead ?? gated.storeCalls.length) };
};

test('ADR-072 gateway identity: a read in parts passes the gate, line by line, and the first line does not wait for a part', async () => {
  const { response, afterHead } = await gatedRead();
  assert.equal(response.status, 200);
  assert.equal(response.headers['x-luxel-parts'], '2');
  assert.equal(response.lines.length, 3);
  assert.deepEqual(ops(response.lines[1]).at(-1), late('count', 'secret count'));
  assert.deepEqual(ops(response.lines[2]).at(-1), late('total', 'secret total'));
  // What replaces "no store call after the head" (S1u): exactly one read of the session per later line, and
  // nothing that opens, confirms or ends a session.
  assert.deepEqual(afterHead, ['live', 'live'], 'after the head: one session read per later line, nothing else');
});

test('ADR-072 gateway identity: a session revoked between parts sends no further state (terminal UNAUTHENTICATED)', async () => {
  const { response, afterHead } = await gatedRead({ first: () => (gated.live = false) });
  assert.equal(response.lines.length, 2);
  refusedWith(response.lines[1], { code: 'UNAUTHENTICATED', recovery: 'none' });
  assert.equal(response.raw().includes('secret'), false, 'neither part left');
  assert.deepEqual(afterHead, ['live'], 'the refusal changes no session: nothing is ended or abandoned after the head');
  // And after the first part: the second is refused, the first was already sent.
  const later = await gatedRead({ second: () => (gated.live = false) });
  assert.equal(later.response.lines.length, 3);
  assert.equal(later.response.raw().includes('secret count'), true);
  refusedWith(later.response.lines[2], { code: 'UNAUTHENTICATED', recovery: 'none' });
  assert.equal(later.response.raw().includes('secret total'), false);
});

test('ADR-072 gateway identity: a token that expires between parts sends no further state', async () => {
  const { response } = await gatedRead({ first: () => (gated.credential = 'invalid') });
  assert.equal(response.lines.length, 2);
  refusedWith(response.lines[1], { code: 'UNAUTHENTICATED', recovery: 'none' });
  assert.equal(response.raw().includes('secret'), false);
});

test('ADR-072 gateway identity: a key-set outage between parts sends no further state (terminal refusal, retry)', async () => {
  for (const act of [() => (gated.frozen = true), () => (gated.credential = 'unavailable')]) {
    const { response } = await gatedRead({ first: act });
    assert.equal(response.lines.length, 2);
    refusedWith(response.lines[1], { code: 'INTERNAL', recovery: 'retry' });
    assert.equal(response.raw().includes('secret'), false);
  }
});

test('ADR-072 gateway identity: a head the gate refuses is the refusal, whole: no line, no header of the answer, parts abandoned', async () => {
  const count = deferred();
  Object.assign(gated, { live: true, frozen: false, credential: 'holds' });
  gated.events.length = 0;
  // The session ends while the handler runs: the gate's check before the head finds it.
  gated.next = () => {
    gated.live = false;
    return base([{ zones: ['count'], ops: count.promise }]);
  };
  const response = await send(gated);
  gated.live = true;
  assert.equal(response.status, 401);
  assert.equal(response.headers['x-luxel-parts'], undefined);
  assert.notEqual(response.headers['content-type'], 'application/x-ndjson; charset=utf-8', 'the identity refusal, not the answer');
  assert.equal(response.raw().includes('the rows'), false, 'not even the settled state');
  count.resolve([setText('count', 'secret count')]);
  await tick(40);
  assert.equal(gated.events[0].signal.aborted, true, 'the handler is told');
  assert.deepEqual(unhandled, []);
});

test('ADR-072 gateway identity: the response that delivers a session is never in parts (held whole, as before)', async () => {
  const count = deferred();
  Object.assign(gated, { live: true, frozen: false, credential: 'holds' });
  gated.storeCalls.length = 0;
  gated.next = base([{ zones: ['count'], ops: count.promise }]);
  setTimeout(() => count.resolve([setText('count', '42')]), 40);
  const response = await send(gated, { headers: { 'x-test-open': '1' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['x-luxel-parts'], undefined, 'one whole answer');
  assert.ok(response.headers['content-length']);
  assert.deepEqual(decode(response.raw()).delta.ops, [setText('rows', 'the rows'), late('count', '42')]);
  assert.ok([response.headers['set-cookie']].flat().some((cookie) => String(cookie).startsWith('sid=alice')), 'it carries the session it delivers');
  assert.ok(gated.storeCalls.includes('confirm'), 'confirmed before anything left, as for any such response');
  assert.equal(gated.storeCalls.lastIndexOf('confirm') < gated.storeCalls.length, true);
});

/* ── review of 2026-12-22: findings 2 and 4 ── */

test('review 2: a read of a STATIC view that gives a pending value fails closed (500), is never dropped silently, and its work is told to stop', async () => {
  const h = host({ staticViews: (viewId) => (viewId === 'acct' ? {} : undefined) });
  await h.start();
  try {
    const state = await fetch(`${h.origin}/_luxel/view/acct`, { headers: { ...meta, Origin: h.origin } });
    assert.equal(state.status, 200, 'the static view gives a form token');
    const formToken = (await state.json()).viewToken;
    const value = deferred();
    h.next = base([{ zones: ['total'], ops: value.promise }]);
    const logs = [];
    h.log = (level, event, fields) => logs.push({ level, event, ...fields });
    const answer = await fetch(`${h.origin}/_luxel/event`, { method: 'POST', headers: { ...meta, Origin: h.origin, 'Content-Type': 'application/json', Avt: formToken }, body: JSON.stringify([PROTOCOL_VERSION, 'acct', 1, 3, ['10']]) });
    const text = await answer.text();
    assert.equal(h.events.length, 1, `the handler ran (status ${answer.status}: ${text.slice(0, 120)})`);
    assert.equal(answer.status, 500, 'refused loudly, like a pending value in a write');
    assert.equal(answer.headers.get('x-luxel-parts'), null);
    assert.ok(!text.includes('the rows'), 'nothing of the answer left');
    assert.ok(logs.some((entry) => entry.level === 'error'), 'and it is logged as a failure');
    await tick();
    assert.equal(h.events[0].signal?.aborted, true, 'the read has a signal, and it aborted when the response ended');
    value.reject(new Error('fails after the refusal'));
    await tick();
    assert.deepEqual(unhandled, [], 'its later failure is not an unhandled rejection');
  } finally {
    h.stop();
  }
});

for (const identity of [true, false]) {
  test(`review 4 (${identity ? 'gateway identity' : 'cookie session'}): a session check that hangs before a later line is inside totalMs: terminal refusal, the signal aborts, the parts are released`, async () => {
    const h = host({ identity, parts: { max: 8, partMs: 300, totalMs: 500, stream: true } });
    await h.start();
    try {
      const logs = [];
      h.log = (level, event, fields) => logs.push({ level, event, ...fields });
      const value = deferred();
      h.next = base([{ zones: ['total'], ops: value.promise }]);
      const started = Date.now();
      const r = await send(h, {
        onLine: (index) => {
          if (index !== 0) return;
          // From now on the store never answers; then the part settles and its line asks for the session.
          if (identity) h.live = new Promise(() => {});
          else h.resolve = () => new Promise(() => {});
          value.resolve([setText('total', 'secret total')]);
        },
      });
      const took = Date.now() - started;
      assert.equal(r.status, 200);
      assert.ok(took < 3000, `the response ended at the limit, not when the store answers (${took} ms)`);
      assert.equal(r.lines.length, 2, r.raw());
      refusedWith(r.lines[1], { code: 'INTERNAL', recovery: 'none' });
      assert.equal(r.raw().includes('secret total'), false, 'the part was not sent');
      await tick();
      assert.equal(h.events[0].signal.aborted, true, 'the signal aborted');
      assert.ok(logs.some((entry) => entry.event === 'luxel.parts' && entry.reason === 'part-limit'), `logged as a limit: ${JSON.stringify(logs.filter((entry) => entry.event === 'luxel.parts'))}`);
      assert.deepEqual(unhandled, []);
    } finally {
      h.stop();
    }
  });

  test(`review 4 (${identity ? 'gateway identity' : 'cookie session'}): the client leaves while the session check hangs: the response is released at once`, async () => {
    const h = host({ identity, parts: { max: 8, partMs: 5000, totalMs: 6000, stream: true } });
    await h.start();
    try {
      const logs = [];
      h.log = (level, event, fields) => logs.push({ level, event, ...fields });
      const value = deferred();
      h.next = base([{ zones: ['total'], ops: value.promise }]);
      await send(h, {
        leaveAfter: 1,
        onLine: (index) => {
          if (index !== 0) return;
          if (identity) h.live = new Promise(() => {});
          else h.resolve = () => new Promise(() => {});
          value.resolve([setText('total', 'secret total')]);
        },
      });
      for (let i = 0; i < 50 && !logs.some((entry) => entry.event === 'luxel.parts'); i += 1) await tick();
      const logged = logs.filter((entry) => entry.event === 'luxel.parts');
      assert.deepEqual(logged.map((entry) => entry.reason), ['part-client-left'], 'released well before any limit');
      assert.equal(h.events[0].signal.aborted, true);
    } finally {
      h.stop();
    }
  });
}

/* ── ADR-073 (0.4.0): the load again ── */

// The same view as a compiled view that may pend carries it: the three generated declarations after its own.
const PENDING_MANIFEST = { ...MANIFEST, zones: [...ZONES, ...loadAgain().zones], events: [...MANIFEST.events, ...loadAgain().events] };
const LOAD_AGAIN = [PROTOCOL_VERSION, 'acct', 2, 3, []];
const pendingHost = (t, tokens = { s: 10, p: 10 }, options = {}) => limited(t, tokens, { manifest: PENDING_MANIFEST, ...options });

test('ADR-073 the load again: a read without an event id, answered in parts like any read (G5): each line is guarded', async (t) => {
  const { h } = await pendingHost(t);
  h.next = twoParts();
  const response = await send(h, { body: LOAD_AGAIN });
  assert.equal(response.status, 200);
  assert.equal(response.headers['x-luxel-parts'], '2');
  assert.equal(response.headers['cache-control'], 'no-store', 'nothing of it is storable');
  assert.match(response.headers['content-type'], /application\/x-ndjson/);
  assert.equal(h.events[0].event, 'luxel.load');
  assert.ok(!('eventId' in h.events[0]), 'a read: no event id reaches the adapter');
  assert.deepEqual(byZone(ops(response.lines[0])), { rows: { text: 'the rows' }, count: { status: 'processing', text: '' }, total: { status: 'processing', text: '' } });
  assert.deepEqual([...ops(response.lines[1]), ...ops(response.lines[2])].map((op) => op.zoneId).sort(), ['count', 'total']);
  // A line of it that holds the request's credential is the terminal refusal, as for any answer in parts.
  const leak = deferred();
  h.next = base([{ zones: ['count'], ops: leak.promise }]);
  const refused = await send(h, { body: LOAD_AGAIN, onLine: (index) => index === 0 && leak.resolve([setText('count', SESSIONS.alice.id)]) });
  assert.ok(!refused.raw().includes(SESSIONS.alice.id), 'the credential never leaves');
  refusedWith(refused.lines.at(-1), INTERNAL);
});

test('ADR-073 gateway identity (decision 14): the load again passes the response gate line by line; a session revoked, a token expired or a key-set outage between lines sends no further state', async (t) => {
  const { h } = await pendingHost(t, { s: 50, p: 50 }, { identity: true });
  const run = async (act) => {
    const count = deferred();
    const total = deferred();
    Object.assign(h, { live: true, frozen: false, credential: 'holds' });
    h.next = base([{ zones: ['count'], ops: count.promise }, { zones: ['total'], ops: total.promise }]);
    let afterHead = 0;
    const response = await send(h, {
      body: LOAD_AGAIN,
      onLine: (index) => {
        if (index === 0) {
          afterHead = h.storeCalls.length;
          act?.first?.();
          count.resolve([setText('count', 'secret count')]);
        }
        if (index === 1) {
          act?.second?.();
          total.resolve([setText('total', 'secret total')]);
        }
      },
    });
    Object.assign(h, { live: true, frozen: false, credential: 'holds' });
    return { response, afterHead: h.storeCalls.slice(afterHead) };
  };
  const whole = await run();
  assert.equal(whole.response.status, 200);
  assert.equal(whole.response.headers['x-luxel-parts'], '2');
  assert.equal(h.events.at(-1).event, 'luxel.load');
  assert.equal(whole.response.lines.length, 3);
  assert.deepEqual(whole.afterHead, ['live', 'live'], 'after the head: one session read per later line, nothing opened, confirmed or ended');
  const revoked = await run({ first: () => (h.live = false) });
  assert.equal(revoked.response.lines.length, 2);
  refusedWith(revoked.response.lines[1], { code: 'UNAUTHENTICATED', recovery: 'none' });
  assert.equal(revoked.response.raw().includes('secret'), false, 'no pending value of the load left');
  const later = await run({ second: () => (h.live = false) });
  assert.equal(later.response.raw().includes('secret count'), true);
  assert.equal(later.response.raw().includes('secret total'), false);
  refusedWith(later.response.lines[2], { code: 'UNAUTHENTICATED', recovery: 'none' });
  const expired = await run({ first: () => (h.credential = 'invalid') });
  refusedWith(expired.response.lines[1], { code: 'UNAUTHENTICATED', recovery: 'none' });
  assert.equal(expired.response.raw().includes('secret'), false);
  const outage = await run({ first: () => (h.frozen = true) });
  assert.equal(outage.response.lines.length, 2);
  assert.equal(outage.response.raw().includes('secret'), false);
});

test('ADR-073 authorization (G4): the load again asks the load policy before any adapter; a session the load refuses gets 403 and nothing runs', async (t) => {
  const { h } = await pendingHost(t, undefined, { mayLoad: (session) => session.userId === 'u-alice' });
  h.next = twoParts();
  const allowed = await send(h, { body: LOAD_AGAIN });
  assert.equal(allowed.status, 200);
  const before = h.events.length;
  const refused = await send(h, { who: 'bob', body: LOAD_AGAIN });
  assert.equal(refused.status, 403);
  assert.equal(h.events.length, before, 'the adapter is never asked');
  // The view's own read is not the load's business: it keeps the event's policy (the adapter's).
  h.next = base();
  assert.equal((await send(h, { who: 'bob' })).status, 200);
});

test('ADR-073 the load again passes what every event passes: no session, a foreign origin, a missing CSRF token, another session\'s view token', async (t) => {
  const { h } = await pendingHost(t, { s: 10, p: 10, a: 10 });
  const before = () => h.events.length;
  const none = before();
  h.resolve = () => null;
  assert.equal((await send(h, { body: LOAD_AGAIN })).status, 401);
  h.resolve = (cookie) => SESSIONS[/sid=(\w+)/.exec(cookie ?? '')?.[1]] ?? null;
  assert.equal((await send(h, { body: LOAD_AGAIN, headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await send(h, { body: LOAD_AGAIN, headers: { 'X-CSRF-Token': 'wrong' } })).status, 403);
  assert.equal((await send(h, { body: LOAD_AGAIN, headers: { Cookie: 'sid=bob', 'X-CSRF-Token': SESSIONS.bob.csrfToken } })).status, 403, 'alice\'s view token under bob\'s session');
  assert.equal(before(), none, 'none of them reached the adapter');
  // A view that does not declare the reserved read does not have it.
  const plainView = await limited(t, { s: 10, p: 10 });
  const unknown = await send(plainView.h, { body: LOAD_AGAIN });
  assert.equal(unknown.status, 400);
  assert.equal(plainView.h.events.length, 0);
});

test('ADR-073 admission (decision 15): the load again takes one parts token per pending value; without them it is answered whole, never refused', async (t) => {
  const admitted = await pendingHost(t, { s: 10, p: 10 });
  admitted.h.next = twoParts();
  assert.equal((await send(admitted.h, { body: LOAD_AGAIN })).headers['x-luxel-parts'], '2');
  assert.deepEqual(admitted.limiter.takes, [REQUESTS, PARTS, PARTS], 'its request token, then one per pending value from the parts bucket');
  const spent = await pendingHost(t, { s: 10, p: 1 });
  spent.h.next = twoParts();
  const whole = await send(spent.h, { body: LOAD_AGAIN });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers['x-luxel-parts'], undefined);
  assert.deepEqual(byZone(decode(whole.raw()).delta.ops), { rows: { text: 'the rows' }, count: { text: '42', status: 'idle' }, total: { text: '9', status: 'idle' } }, 'one whole answer with every value, none left pending');
  assert.ok(spent.logs.some((entry) => entry.event === 'luxel.parts' && entry.reason === 'part-whole'));
  // Its own request token missing: refused like any event (429); the page shows the failure (amendment A2).
  const none = await pendingHost(t, { s: 0, p: 10 });
  assert.equal((await send(none.h, { body: LOAD_AGAIN })).status, 429);
  assert.equal(none.h.events.length, 0);
});

test('ADR-073 the state of a document: held only when asked, with the limits; what the adapter lists as pending is checked', async (t) => {
  const { h } = await pendingHost(t, undefined, { parts: { max: 3, partMs: 500, totalMs: 900 } });
  const held = { stateVersion: 3, zones: { rows: { text: 'the rows' }, count: { text: '' }, facets: { items: [] } }, pending: [['count'], ['facets']] };
  h.loadState = (given) => (given?.hold ? held : { stateVersion: 3, zones: { rows: { text: 'the rows' }, count: { text: '42' }, facets: { items: [] } } });
  const document = await h.gateway.viewState(SESSIONS.alice, 'acct', { hold: true });
  assert.deepEqual(h.loads.at(-1), { hold: true, max: 3 }, 'a document: held, with the limit on pending values');
  assert.deepEqual(document.pending, ['count', 'facets']);
  assert.deepEqual(document.zones.count, { text: '' }, 'no value and no status');
  // A caller that says nothing gets a whole state (G8), and so does a state read.
  const whole = await h.gateway.viewState(SESSIONS.alice, 'acct');
  assert.deepEqual(h.loads.at(-1), { max: 3, withinMs: 900 });
  assert.ok(!('pending' in whole));
  const read = await fetch(`${h.origin}/_luxel/view/acct`, { headers: { ...meta, Cookie: 'sid=alice' } });
  assert.equal(read.status, 200);
  // Whole, with the signal of its response (amendment 2, F3: it aborts when the response closes).
  const { signal, ...limits } = h.loads.at(-1);
  assert.deepEqual(limits, { max: 3, withinMs: 900 }, 'GET /_luxel/view/<id> is always whole');
  assert.ok(signal instanceof AbortSignal);
  assert.equal(read.headers.get('cache-control'), 'no-store');
  // What an adapter may list: zones of the view that may be pending, each once, empty in this state.
  const invalid = [
    ['a zone that holds a value', { ...held, zones: { ...held.zones, count: { text: 'stale' } } }],
    ['a zone with a status', { ...held, zones: { ...held.zones, count: { text: '', status: 'processing' } } }],
    ['a zone that cannot be pending', { ...held, zones: { ...held.zones, amount: { text: '' } }, pending: [['amount']] }],
    ['a zone the view does not have', { ...held, pending: [['nowhere']] }],
    ['a zone listed twice', { ...held, pending: [['count'], ['count']] }],
    ['more pending values than the limit', { ...held, pending: [['count'], ['facets'], ['total'], ['rows']] }],
    ['a list that is not data', { ...held, pending: Object.defineProperty([], 0, { get: () => ['count'], enumerable: true }) }],
  ];
  for (const [name, state] of invalid) {
    h.loadState = () => state;
    await assert.rejects(h.gateway.viewState(SESSIONS.alice, 'acct', { hold: true }), undefined, name);
  }
  // Pending zones in a state nobody asked to hold: refused, never an unexplained empty zone.
  h.loadState = () => held;
  await assert.rejects(h.gateway.viewState(SESSIONS.alice, 'acct'), /pending in a whole state/);
});

test('ADR-073 whole answers: with the transport off, or for a view without the reserved read, a document is never held', async (t) => {
  const offHost = await pendingHost(t, undefined, { parts: { stream: false } });
  await offHost.h.gateway.viewState(SESSIONS.alice, 'acct', { hold: true });
  assert.equal(offHost.h.loads.at(-1).hold, undefined, 'LUXEL_PARTS=0: the load is asked whole');
  const plainView = await limited(t, { s: 10, p: 10 });
  await plainView.h.gateway.viewState(SESSIONS.alice, 'acct', { hold: true });
  assert.equal(plainView.h.loads.at(-1).hold, undefined, 'a view that cannot ask for its pending values');
});

test('ADR-073 reserved names (VSA 0.10.0): a manifest declares the three together, in their one shape, or not at all', () => {
  const ok = (manifest) => validateStaticManifest(manifest).ok;
  assert.equal(ok(MANIFEST), true, 'none of them');
  assert.equal(ok(PENDING_MANIFEST), true, 'the generated shape');
  const [action, status] = loadAgain().zones;
  const [event] = loadAgain().events;
  const variants = {
    'the event alone': { ...MANIFEST, events: [...MANIFEST.events, event] },
    'the zones alone': { ...MANIFEST, zones: [...ZONES, action, status] },
    'the event as a write': { ...PENDING_MANIFEST, events: [...MANIFEST.events, { event: event.event, fields: [] }] },
    'the event with an input': { ...PENDING_MANIFEST, events: [...MANIFEST.events, { ...event, fields: [{ name: 'amount', type: 'text' }] }] },
    'the action with a label': { ...PENDING_MANIFEST, zones: [...ZONES, { ...action, label: 'Reload' }, status] },
    'the action without its status zone': { ...PENDING_MANIFEST, zones: [...ZONES, { ...action, action: { event: event.event } }, status] },
    'another zone sends the reserved event': { ...PENDING_MANIFEST, zones: [{ ...ZONES[1], action: { event: event.event, statusZone: 'result' } }, ...ZONES.filter((_, i) => i !== 1), action, status] },
    'another zone uses the reserved status zone': { ...PENDING_MANIFEST, zones: [{ ...ZONES[1], action: { event: 'acct.look', statusZone: status.zoneId } }, ...ZONES.filter((_, i) => i !== 1), action, status] },
  };
  for (const [name, manifest] of Object.entries(variants)) assert.equal(ok(manifest), false, name);
});
