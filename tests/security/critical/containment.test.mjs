// ADR-075 (graded containment, first delivery: read-only, one event, one view), in process and exactly.
// The gateway is given a snapshot by hand, so each check is tested where it is made: the session events, the static
// form (before its single-use claim), the state route, an answer in parts, and a dynamic surface through its contract
// view. The adapters here are hand-written objects (no @luxel-framework/server): what holds here holds for any
// adapter. Then the list's rules (rule 8 with the ceiling of A2.1, rule 9), the poll, the memory list and the log's
// closed list. This file is the kill set of the mutation group `containment` (criterion C-14).
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { after, before, test } from 'node:test';
import { createGateway } from '../../../packages/gateway/dist/src/gateway.js';
import { LOG_EVENTS, LOG_REASONS, safeRecord } from '../../../packages/gateway/dist/src/log.js';
import { createMemoryReplayGuard, createRateLimiter } from '../../../packages/gateway/dist/src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding } from '../../../packages/gateway/dist/src/view-token.js';
import { ERROR_CODES, errorRecoveryProblem, PROTOCOL_VERSION } from '../../../packages/protocol/dist/src/index.js';

const TEXT = 'Esta acción no está disponible temporalmente.';
const REFUSAL = { e: 'CONTAINED', m: TEXT, r: 'retry' };
const keys = parseViewKeys(`g1:${Buffer.alloc(32, 4).toString('base64')}`);
const EID = 'UYxlmyqh64e3Hycwz5NSjA';
const E1 = 'c-0123456789ab';
const E2 = 'c-ba9876543210';
const ZONES = [
  { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 16, required: true } },
  { zoneId: 'go', kind: 'action', action: { event: 'acct.pay', statusZone: 'result' } },
  { zoneId: 'result', kind: 'status' },
  { zoneId: 'rows', kind: 'text' },
  { zoneId: 'count', kind: 'text' },
  { zoneId: 'total', kind: 'text' },
];
const manifest = (viewId, events) => ({
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId,
  title: viewId,
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones: ZONES,
  events,
  addresses: ZONES.map((z) => z.zoneId),
});
const amount = [{ name: 'amount', type: 'text' }];
const ACCT_EVENTS = [{ event: 'acct.pay', fields: amount }, { event: 'acct.look', fields: amount, read: true }, { event: 'acct.close', fields: amount }];
const MANIFESTS = {
  acct: manifest('acct', ACCT_EVENTS),
  other: manifest('other', ACCT_EVENTS),
  pub: manifest('pub', [{ event: 'acct.look', fields: amount, read: true }]),
  // A static sign-in form declared a WRITE and one declared a read (what the starter template and the classic
  // fixture declare). Containment goes by the declaration (Amendment 3, A3.1).
  login: manifest('login', [{ event: 'session.login', fields: amount }]),
  'login-read': manifest('login-read', [{ event: 'session.login', fields: amount, read: true }]),
  'surface-1': manifest('surface-1', ACCT_EVENTS),
};
const SESSIONS = {
  alice: { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' },
  anon: { id: 'b'.repeat(43), userId: null, csrfToken: 'csrf-anon-0123456789' },
};
const calls = [];
const loads = [];
let next = null;
const adapter = (viewId, extra = {}) => ({
  viewId,
  ...extra,
  async load() {
    loads.push(viewId);
    return { stateVersion: 3, zones: { rows: { text: 'state' } } };
  },
  // A hand-written adapter: it counts the call and "writes" whatever the manifest says about the event.
  async handleEvent(_session, event) {
    calls.push({ viewId, event: event.event, ...('eventId' in event ? { eventId: event.eventId } : {}) });
    if (next) {
      const r = next;
      next = null;
      return typeof r === 'function' ? r() : r;
    }
    return { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'rows', state: { text: 'done' } }], replayed: false };
  },
});
const NONE = Object.freeze({ readOnly: null, staleWrites: false, views: new Map(), events: new Map() });
let snapshot = NONE;
let asked = 0;
const lines = [];
let started = 0;
const options = (containment) => ({
  views: [adapter('acct'), adapter('other'), adapter('pub', { public: true }), adapter('login', { public: true }), adapter('login-read', { public: true })],
  manifests: (id) => MANIFESTS[id],
  resolveSession: (cookie) => SESSIONS[/sid=(\w+)/.exec(cookie ?? '')?.[1]] ?? null,
  startSession: () => {
    started += 1;
    return { session: SESSIONS.anon, setCookie: 'sid=anon; Path=/' };
  },
  viewKeys: keys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 100_000, refillPerSecond: 100_000 }),
  publicRateLimiter: createRateLimiter({ capacity: 100_000, refillPerSecond: 100_000 }),
  signIn: async () => 'sid=new; Path=/; HttpOnly',
  endSession: async () => 'sid=; Max-Age=0',
  staticViews: (id) => (id === 'login' || id === 'login-read' ? {} : undefined),
  formTokenTtlMs: 120_000,
  replayGuard: createMemoryReplayGuard(),
  logger: (level, event, fields) => lines.push({ level, event, ...fields }),
  now: () => 1_800_000_000_000,
  ...(containment ? { containment } : {}),
});
const gateway = createGateway(options(() => {
  asked += 1;
  return snapshot;
}));
gateway.register(adapter('surface-1'), MANIFESTS['surface-1'], 'acct');
// The same gateway with no containment option: what a caller gets today (criterion C-7).
const plain = createGateway(options());
let server;
let plainServer;
let origin;
let plainOrigin;
before(async () => {
  server = createServer((req, res) => void (gateway.handle(req, res) || res.writeHead(599).end()));
  plainServer = createServer((req, res) => void (plain.handle(req, res) || res.writeHead(599).end()));
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  await new Promise((d) => plainServer.listen(0, '127.0.0.1', d));
  origin = `http://127.0.0.1:${server.address().port}`;
  plainOrigin = `http://127.0.0.1:${plainServer.address().port}`;
});
after(() => {
  for (const s of [server, plainServer]) {
    s.closeAllConnections();
    s.close();
  }
});

const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
function call(base, path, { method = 'GET', headers = {}, body, onLine } = {}) {
  const url = new URL(`${base}${path}`);
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: url.pathname, method, headers }, (res) => {
      let text = '';
      let seen = 0;
      res.on('data', (d) => {
        text += d;
        const whole = text.split('\n').length - 1;
        for (; seen < whole; seen += 1) onLine?.(seen);
      });
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode, json, text, headers: res.headers });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
const tokenFor = (session, view) => mintViewToken(keys, { viewId: view, buildId: `build-${view}`, sessionBinding: sessionBinding(session.id), issuedAt: 1_800_000_000_000, expiresAt: 1_800_000_900_000 });
const state = (view, who, base = origin) => call(base, `/_luxel/view/${view}`, { headers: { ...meta, ...(who ? { Cookie: `sid=${who}` } : {}) } });
function event(body, { who = 'alice', base = origin, headers = {}, onLine } = {}) {
  const session = SESSIONS[who];
  return call(base, '/_luxel/event', {
    method: 'POST',
    headers: { ...meta, Origin: base, 'Content-Type': 'application/json', ...(session ? { Cookie: `sid=${who}`, 'X-CSRF-Token': session.csrfToken, Avt: tokenFor(session, body[1]) } : { Avt: 'x'.repeat(20) }), ...headers },
    body: JSON.stringify(body),
    onLine,
  });
}
const pay = (view = 'acct', id = EID) => [PROTOCOL_VERSION, view, 0, id, 3, ['10']];
const look = (view = 'acct') => [PROTOCOL_VERSION, view, 1, 3, ['10']];
const close = (view = 'acct', id = EID) => [PROTOCOL_VERSION, view, 2, id, 3, ['10']];
const snap = (over) => Object.freeze({ ...NONE, ...over });
const reset = () => {
  calls.length = 0;
  loads.length = 0;
  lines.length = 0;
  next = null;
  snapshot = NONE;
};
const refused = (r, name) => {
  assert.equal(r.status, 403, `${name}: ${r.text}`);
  assert.deepEqual(r.json, REFUSAL, name);
  assert.equal(r.headers['retry-after'], undefined, `${name}: no Retry-After (decision 17)`);
};

test('protocol: CONTAINED is a code of the list, with recovery "retry" and no other', () => {
  assert.ok(ERROR_CODES.includes('CONTAINED'));
  assert.equal(errorRecoveryProblem('CONTAINED', 'retry', false), null);
  for (const recovery of ['none', 'refresh', 'full-sync']) assert.equal(errorRecoveryProblem('CONTAINED', recovery, false), 'must be "retry" for CONTAINED');
});

test('C-1 read-only: every event not declared a read is refused and its handler never runs; reads and state answer as before', async () => {
  reset();
  const before = { look: await event(look()), state: await state('acct', 'alice') };
  calls.length = 0;
  snapshot = snap({ readOnly: E1 });
  refused(await event(pay()), 'a declared write');
  refused(await event(close()), 'another declared write');
  assert.equal(calls.length, 0, 'no write reached a handler');
  const during = { look: await event(look()), state: await state('acct', 'alice') };
  assert.equal(during.look.status, 200);
  assert.equal(during.look.text, before.look.text, 'a read answers the same bytes');
  assert.equal(during.state.status, 200);
  assert.deepEqual({ ...during.state.json, viewToken: '' }, { ...before.state.json, viewToken: '' });
  assert.deepEqual(calls.map((c) => c.event), ['acct.look']);
  // The refused request's line: the code, the fixed reason, the entry id; no view, event or user value.
  const line = lines.find((l) => l.event === 'luxel.request' && l.code === 'CONTAINED');
  assert.deepEqual({ status: line.status, reason: line.reason, entry: line.entry, level: line.level }, { status: 403, reason: 'contained-read-only', entry: E1, level: 'warn' });
  // Release: the next snapshot has no entry and the same write runs, on the same gateway (no restart).
  snapshot = NONE;
  assert.equal((await event(pay())).status, 200);
  assert.deepEqual(calls.at(-1), { viewId: 'acct', event: 'acct.pay', eventId: EID });
});

test('C-2 event: that event and no other, on its view and on a surface bound to it; a read can be contained too', async () => {
  reset();
  snapshot = snap({ events: new Map([['acct\nacct.pay', E1]]) });
  refused(await event(pay()), 'the contained event');
  refused(await event(pay('surface-1')), 'the same event of a surface whose contract view is the entry\'s');
  assert.equal(calls.length, 0);
  assert.equal((await event(close())).status, 200, 'another write of the same view');
  assert.equal((await event(look())).status, 200, 'a read of the same view');
  assert.equal((await event(pay('other'))).status, 200, 'the same event name on another view');
  assert.deepEqual(calls.map((c) => `${c.viewId}:${c.event}`), ['acct:acct.close', 'acct:acct.look', 'other:acct.pay']);
  assert.equal(lines.filter((l) => l.code === 'CONTAINED').every((l) => l.reason === 'contained-event' && l.entry === E1), true);
  reset();
  snapshot = snap({ events: new Map([['acct\nacct.look', E2]]) });
  refused(await event(look()), 'a contained read');
  assert.equal((await event(pay())).status, 200);
});

test('C-3 view: its state and its events are refused, a surface bound to it too; other views answer; no visitor session is opened', async () => {
  reset();
  snapshot = snap({ views: new Map([['acct', E1], ['pub', E2]]) });
  refused(await state('acct', 'alice'), 'the state');
  refused(await event(pay()), 'a write');
  refused(await event(look()), 'a read');
  refused(await event(look('surface-1')), 'a surface through its contract view');
  refused(await state('surface-1', 'alice'), 'the state of a surface through its contract view');
  assert.equal(calls.length, 0);
  assert.equal(loads.length, 0, 'no load ran');
  assert.equal((await state('other', 'alice')).status, 200);
  assert.equal((await event(pay('other'))).status, 200);
  const opened = started;
  refused(await state('pub'), 'the state of a public view, for a visitor');
  assert.equal(started, opened, 'no visitor session was opened for a contained view');
  assert.equal(lines.filter((l) => l.code === 'CONTAINED').every((l) => l.reason === 'contained-view'), true);
  // Order (decision 11): view before event before read-only.
  reset();
  snapshot = snap({ readOnly: E2, views: new Map([['acct', E1]]), events: new Map([['acct\nacct.pay', E2]]) });
  await event(pay());
  assert.equal(lines.find((l) => l.code === 'CONTAINED').reason, 'contained-view');
  reset();
  snapshot = snap({ readOnly: E1, events: new Map([['acct\nacct.pay', E2]]) });
  await event(pay());
  assert.equal(lines.find((l) => l.code === 'CONTAINED').reason, 'contained-event');
});

test('A2.1 the stale ceiling refuses writes like read-only, with its own reason and no entry; reads and state continue', async () => {
  reset();
  snapshot = snap({ staleWrites: true });
  refused(await event(pay()), 'a write past the ceiling');
  assert.equal(calls.length, 0);
  assert.equal((await event(look())).status, 200);
  assert.equal((await state('acct', 'alice')).status, 200);
  const line = lines.find((l) => l.code === 'CONTAINED');
  assert.equal(line.reason, 'contained-stale');
  assert.equal(line.entry, undefined);
});

test('C-5 / C-22 static form: refused before the single-use claim, so the same token works after release; a sign-in declared a write is refused, one declared a read is not', async () => {
  reset();
  const form = async (_view, token, body) => call(origin, '/_luxel/event', { method: 'POST', headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: token }, body: JSON.stringify(body) });
  const token = (await call(origin, '/_luxel/view/login', { headers: meta })).json.viewToken;
  const write = [PROTOCOL_VERSION, 'login', 0, EID, 0, ['demo']];
  snapshot = snap({ readOnly: E1 });
  refused(await form('login', token, write), 'a sign-in the app declares a write, under read-only: refused like any write');
  refused(await form('login', token, write), 'again: nothing was spent');
  assert.equal(calls.length, 0);
  snapshot = NONE;
  next = { ok: true, stateVersion: 0, ops: [], replayed: false, signIn: { userId: 'u-demo' } };
  const ok = await form('login', token, write);
  assert.equal(ok.status, 200, `the SAME token after release: ${ok.text}`);
  assert.equal(calls.length, 1);
  assert.equal((await form('login', token, write)).json.e, 'TOKEN_INVALID', 'and now it is spent');
  // A3.1: read-only goes by the declaration, so a sign-in the manifest declares a read is not refused.
  snapshot = snap({ readOnly: E1 });
  const readToken = (await call(origin, '/_luxel/view/login-read', { headers: meta })).json.viewToken;
  next = { ok: true, stateVersion: 0, ops: [], replayed: false, signIn: { userId: 'u-demo' } };
  assert.equal((await form('login-read', readToken, [PROTOCOL_VERSION, 'login-read', 0, 0, ['demo']])).status, 200, 'read-only does not stop a sign-in declared effect: read');
  // A view entry refuses the static view's state (no form token is minted) and its form.
  snapshot = snap({ views: new Map([['login', E2]]) });
  refused(await call(origin, '/_luxel/view/login', { headers: meta }), 'the state of a contained static view');
});

test('A3.1 / C-22 the sign-in event contained: an `event` entry refuses the sign-in in the static form before the single-use claim, declared a read or a write; read-only and the stale ceiling do not refuse one declared a read; the sessions that exist keep working', async () => {
  reset();
  const form = (token, body) => call(origin, '/_luxel/event', { method: 'POST', headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: token }, body: JSON.stringify(body) });
  const formToken = async (view) => (await call(origin, `/_luxel/view/${view}`, { headers: meta })).json.viewToken;
  const signedIn = () => ({ ok: true, stateVersion: 0, ops: [], replayed: false, signIn: { userId: 'u-demo' } });
  const bodies = { 'login-read': [PROTOCOL_VERSION, 'login-read', 0, 0, ['demo']], login: [PROTOCOL_VERSION, 'login', 0, EID, 0, ['demo']] };
  for (const view of ['login-read', 'login']) {
    const token = await formToken(view);
    snapshot = snap({ events: new Map([[`${view}\nsession.login`, E1]]) });
    lines.length = 0;
    refused(await form(token, bodies[view]), `${view}: the sign-in event is contained`);
    refused(await form(token, bodies[view]), `${view}: again, the form's token was not spent`);
    assert.equal(calls.length, 0, `${view}: the sign-in never reached its handler`);
    const said = lines.filter((l) => l.code === 'CONTAINED');
    assert.deepEqual(said.map((l) => [l.reason, l.entry]), [['contained-event', E1], ['contained-event', E1]], view);
    // The entry names the event, not the view: the form's page state still answers, with a fresh token.
    const still = await call(origin, `/_luxel/view/${view}`, { headers: meta });
    assert.equal(still.status, 200, `${view}: the static view's state is not refused by an event entry`);
    // Release: the SAME token that was refused signs in.
    snapshot = NONE;
    next = signedIn();
    const ok = await form(token, bodies[view]);
    assert.equal(ok.status, 200, `${view}: the same token after release: ${ok.text}`);
    assert.equal(calls.length, 1, view);
    calls.length = 0;
  }
  // Read-only and the stale ceiling go by the declaration: the sign-in declared a read is accepted under both.
  for (const over of [{ readOnly: E1 }, { staleWrites: true }]) {
    snapshot = snap(over);
    next = signedIn();
    const read = await form(await formToken('login-read'), bodies['login-read']);
    assert.equal(read.status, 200, `a sign-in declared a read under ${JSON.stringify(over)}: ${read.text}`);
    refused(await form(await formToken('login'), bodies.login), `a sign-in declared a write under ${JSON.stringify(over)}`);
  }
  assert.equal(calls.length, 2, 'the two accepted sign-ins reached the handler, the refused ones did not');
  // With the sign-in event contained, a session that exists reads and writes as before.
  snapshot = snap({ events: new Map([['login-read\nsession.login', E1], ['login\nsession.login', E2]]) });
  assert.equal((await event(look())).status, 200);
  assert.equal((await event(pay())).status, 200);
  assert.equal((await state('acct', 'alice')).status, 200);
});

test('C-6 a refused write claimed nothing: the same event id sent after release reaches the handler exactly once', async () => {
  reset();
  snapshot = snap({ readOnly: E1 });
  refused(await event(pay('acct', EID)), 'refused');
  refused(await event(pay('acct', EID)), 'refused again');
  assert.equal(calls.length, 0, 'the adapter (and so its event store) never saw the event id');
  snapshot = NONE;
  assert.equal((await event(pay('acct', EID))).status, 200);
  assert.deepEqual(calls, [{ viewId: 'acct', event: 'acct.pay', eventId: EID }]);
});

test('decision 14: a write in flight when the entry lands finishes (one effect, its answer delivered); the next one is refused', async () => {
  reset();
  let release;
  const inFlight = new Promise((done) => {
    release = done;
  });
  next = async () => {
    await inFlight;
    return { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'rows', state: { text: 'committed' } }], replayed: false };
  };
  const pending = event(pay('acct', EID));
  while (calls.length === 0) await new Promise((d) => setTimeout(d, 5));
  snapshot = snap({ readOnly: E1 });
  refused(await event(pay('acct', 'AYxlmyqh64e3Hycwz5NSjA')), 'a write that arrives after the entry');
  release();
  const done = await pending;
  assert.equal(done.status, 200, 'the admitted write finished');
  assert.equal(calls.length, 1, 'one effect, not two');
  assert.equal(calls[0].eventId, EID, 'its event id was not lost');
});

test('C-7 a caller without a valid session or token gets today\'s refusal, byte for byte, with and without an entry', async () => {
  reset();
  const cases = [
    ['no session, event', (base) => event(pay(), { who: 'nobody', base })],
    ['no session, state', (base) => state('acct', undefined, base)],
    ['an anonymous session on a private view', (base) => state('acct', 'anon', base)],
    ['a wrong CSRF token', (base) => event(pay(), { base, headers: { 'X-CSRF-Token': 'wrong' } })],
    ['a forged view token', (base) => event(pay(), { base, headers: { Avt: `v1.g1.${'A'.repeat(22)}.aaaa.zzzz.${'B'.repeat(22)}` } })],
    ['an unknown view', (base) => event(pay('nope'), { base })],
    ['a cross-site request', (base) => event(pay(), { base, headers: { 'Sec-Fetch-Site': 'cross-site' } })],
    ['a static form with a forged token', (base) => call(base, '/_luxel/event', { method: 'POST', headers: { ...meta, Origin: base, 'Content-Type': 'application/json', Avt: `f1.g1.${'A'.repeat(22)}.aaaa.zzzz.${'B'.repeat(22)}` }, body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, EID, 0, ['demo']]) })],
  ];
  snapshot = snap({ readOnly: E1, views: new Map([['acct', E1], ['login', E1]]), events: new Map([['acct\nacct.pay', E2]]) });
  for (const [name, send] of cases) {
    const today = await send(plainOrigin);
    const contained = await send(origin);
    assert.notEqual(today.status, 200, name);
    assert.equal(contained.status, today.status, name);
    assert.equal(contained.text, today.text, `${name}: the same body`);
    assert.notEqual(contained.json?.e, 'CONTAINED', name);
  }
  assert.equal(calls.length, 0);
});

test('decision 13 parts: an entry that lands while an answer is being sent in parts stops the remaining parts', async () => {
  reset();
  const part = (zone) => {
    let resolve;
    const ops = new Promise((d) => {
      resolve = d;
    });
    return { zones: [zone], ops, resolve };
  };
  const run = async (landing) => {
    const a = part('count');
    const b = part('total');
    next = { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'rows', state: { text: 'first' } }], replayed: false, late: [{ zones: a.zones, ops: a.ops }, { zones: b.zones, ops: b.ops }] };
    const response = await event(look(), {
      onLine: (index) => {
        if (index === 0) {
          snapshot = landing;
          a.resolve([{ op: 'set', zoneId: 'count', state: { text: '42' } }]);
          b.resolve([{ op: 'set', zoneId: 'total', state: { text: '9' } }]);
        }
      },
    });
    snapshot = NONE;
    return response.text.trim().split('\n');
  };
  const whole = await run(NONE);
  assert.equal(whole.length, 3, 'with no entry: the first line and both parts');
  for (const [name, landing] of [['a view entry', snap({ views: new Map([['acct', E1]]) })], ['an entry on the read the parts answer', snap({ events: new Map([['acct\nacct.look', E1]]) })]]) {
    lines.length = 0;
    const cut = await run(landing);
    assert.equal(cut.length, 2, `${name}: the first line, then the refusal, and no part`);
    assert.deepEqual(JSON.parse(cut[1]), REFUSAL, name);
    assert.ok(lines.some((l) => l.event === 'luxel.parts' && l.reason === 'part-refused' && l.sent === 0), `${name}: the existing part-refused ending`);
  }
  // read-only and the stale ceiling do not touch a part: a part answers a read.
  assert.equal((await run(snap({ readOnly: E1, staleWrites: true }))).length, 3);
});

test('decision 6: a request asks the snapshot and reads no store; one call per check', async () => {
  reset();
  asked = 0;
  await event(pay());
  assert.equal(asked, 1, 'one snapshot read for an event');
  asked = 0;
  await state('acct', 'alice');
  assert.equal(asked, 1, 'one for a state load');
});

/* ── the list's rules, the poll and the log (packages/gateway/dist/src/containment.js) ── */

const lib = () => import('../../../packages/gateway/dist/src/containment.js');
const declared = { hasView: (v) => ['acct', 'other', 'login'].includes(v), hasEvent: (v, e) => v === 'acct' && ['acct.pay', 'acct.look'].includes(e) };
const DIGEST = 'd'.repeat(64);
const row = (id, level, view, event, extra = {}) => ({ id, level, view: view ?? null, event: event ?? null, change: 1, at: 1, expiresAt: null, expired: false, ...extra });

test('C-11 rule 9 (A3.9): an unknown level and an undeclared target are not applied, are counted, and change nothing the valid entries refuse; a malformed row makes the whole read unreadable', async () => {
  const { applyEntries, containedBy } = await lib();
  const valid = [row(E1, 'event', 'acct', 'acct.pay'), row(E2, 'view', 'other')];
  const base = applyEntries({ change: 2, entries: valid }, declared);
  const noisy = applyEntries({
    change: 9,
    entries: [
      row('c-000000000001', 'user', null, null, { user: 'u-1' }), // a level of a later delivery
      row('c-000000000002', 'sessions'),
      row('c-000000000003', 'everything', 7, { any: 'shape' }), // a level this node does not know: its target is not judged
      row('c-000000000004', 'view', 'not-in-this-build'),
      row('c-000000000005', 'event', 'acct', 'acct.nothing'),
      ...valid,
    ],
  }, declared);
  assert.deepEqual([...noisy.applied], [...base.applied]);
  assert.equal(noisy.snapshot.readOnly, null, 'an unknown row is never read as "refuse everything"');
  assert.deepEqual([...noisy.snapshot.views], [...base.snapshot.views]);
  assert.deepEqual([...noisy.snapshot.events], [...base.snapshot.events]);
  assert.deepEqual({ level: noisy.unknownLevel, target: noisy.unknownTarget }, { level: 3, target: 2 });
  assert.deepEqual(containedBy(noisy.snapshot, 'acct', undefined, 'acct.pay', true), { reason: 'contained-event', entry: E1 });
  assert.equal(containedBy(noisy.snapshot, 'acct', undefined, 'acct.look', false), null);
  // A3.9: a malformed row (one no command could have written for a level this node knows). Nothing of a read that
  // holds one is applied, wherever the row is and whether or not the store says it ended: the read is unreadable.
  const malformed = [
    row('c-000000000006', 'event', 'acct'), // an event entry with no event
    row('c-000000000007', 'read-only', 'acct'), // read-only with a target
    row('c-000000000008', 'view', 'acct', 0), // the first delivery's open point 9: a field that is neither text nor null
    row('c-000000000009', 'read-only', 5),
    row('c-00000000000a', 'view', 'acct', 'acct.pay'), // a view entry with an event
    row('c-00000000000b', 'view'), // a view entry with no view
    row('c-00000000000c', 'view', 'Bad View'), // outside the grammar of a view id
    row('c-00000000000d', 'event', 'acct', 'Acct.Pay'), // outside the grammar of an event name
    row('c-00000000000e', 'view', ['acct']),
    row('not-an-id', 'read-only'),
    row(['c-00000000000f'], 'read-only'),
    row('c-000000000010', 7), // a level that is not text
    row('c-000000000011', 'view', 'acct', 0, { expired: true }),
    null,
    'text',
  ];
  for (const bad of malformed) {
    for (const entries of [[...valid, bad], [bad, ...valid]]) {
      assert.throws(() => applyEntries({ change: 9, entries }, declared), { message: 'containment: a row of the list is malformed' }, JSON.stringify(bad));
    }
  }
  // An entry the store's clock has passed is not applied, whatever this process's clock says.
  const expired = applyEntries({ change: 3, entries: [row(E1, 'read-only', null, null, { expiresAt: Date.now() + 3_600_000, expired: true })] }, declared);
  assert.equal(expired.snapshot.readOnly, null);
  assert.deepEqual([...expired.expired], [E1]);
  const kept = applyEntries({ change: 3, entries: [row(E1, 'read-only', null, null, { expiresAt: 1, expired: false })] }, declared);
  assert.equal(kept.snapshot.readOnly, E1, 'and one the store says is active is applied, though this clock is past its time');
  // More than the cap, or something that is not a list, is unreadable as a whole (rule 8), never partly applied.
  const many = Array.from({ length: 257 }, (_, i) => row(`c-${String(i).padStart(12, '0')}`, 'view', 'acct'));
  assert.throws(() => applyEntries({ change: 1, entries: many }, declared));
  assert.equal(applyEntries({ change: 1, entries: many.slice(0, 256) }, declared).applied.size, 256);
  for (const bad of [null, {}, { change: 1 }, { change: -1, entries: [] }, { change: 1, entries: 'x' }]) assert.throws(() => applyEntries(bad, declared));
});

function fakeLists() {
  const state = { revoked: [], entries: [], change: 0, failRevocations: false, failContainment: false, hang: false, acks: [], failAck: false };
  return {
    state,
    revocations: { kind: 'memory', shared: false, list: async () => (state.failRevocations ? Promise.reject(new Error('down')) : [...state.revoked]), revoke: async () => {} },
    containment: {
      kind: 'memory',
      shared: false,
      read: () => (state.hang ? new Promise(() => {}) : state.failContainment ? Promise.reject(new Error('down')) : Promise.resolve({ change: state.change, entries: [...state.entries] })),
      contain: async () => null,
      release: async () => [],
      ack: async (ack) => {
        if (state.failAck) throw new Error('no grant');
        state.acks.push(ack);
      },
    },
  };
}
const settle = () => new Promise((d) => setTimeout(d, 5));

test('C-10 / C-15 rule 8 with the ceiling: last known list, said once, stale; past the ceiling writes are refused; the first good read lifts it in that tick', async () => {
  const { createControlPoll, containedBy } = await lib();
  const { state, revocations, containment } = fakeLists();
  const said = [];
  let t = 0;
  const poll = createControlPoll({ revocations, containment, digest: DIGEST, declared, staleMaxMs: 1_000, log: (level, event, fields) => said.push({ level, event, ...fields }), now: () => t, node: 'n-0123456789ab' });
  state.entries = [row(E1, 'event', 'acct', 'acct.pay')];
  state.change = 1;
  assert.deepEqual(await poll.first(), { revoked: false });
  assert.equal(poll.controls(), 'ok');
  await settle();
  assert.equal(state.acks.length, 0, 'the first read confirms nothing: the host confirms after its role check');
  poll.confirm();
  await settle();
  assert.deepEqual(state.acks, [{ node: 'n-0123456789ab', build: DIGEST.slice(0, 12), change: 1, unknown: 0 }]);
  assert.deepEqual(said.map((l) => l.reason), ['containment-applied']);
  assert.deepEqual({ entry: said[0].entry, control: said[0].control, level: said[0].level, active: said[0].active }, { entry: E1, control: 'event', level: 'warn', active: 1 }, 'the entry\'s level is the field `control`; `level` is the severity (A3.6)');
  // The store goes away. The entry the operator already made stays; nothing is added.
  state.failContainment = true;
  said.length = 0;
  t = 200;
  await poll.tick();
  assert.equal(poll.controls(), 'stale', 'stale from the first failed read');
  assert.deepEqual(containedBy(poll.snapshot(), 'acct', undefined, 'acct.pay', true), { reason: 'contained-event', entry: E1 });
  assert.equal(containedBy(poll.snapshot(), 'acct', undefined, 'acct.close', true), null, 'before the ceiling: no refusal is added');
  assert.deepEqual(said, [{ level: 'warn', event: 'luxel.control.list', reason: 'list-unreadable', list: 'containment', staleMs: 0 }]);
  t = 800;
  await poll.tick();
  assert.equal(said.length, 1, 'not repeated within a minute');
  assert.equal(poll.snapshot().staleWrites, false);
  // The ceiling: counted from the first failed read, on the monotonic clock.
  t = 1_200;
  await poll.tick();
  assert.equal(poll.snapshot().staleWrites, true);
  assert.deepEqual(containedBy(poll.snapshot(), 'other', undefined, 'acct.close', true), { reason: 'contained-stale' });
  assert.equal(containedBy(poll.snapshot(), 'other', undefined, 'acct.look', false), null, 'reads continue');
  assert.equal(containedBy(poll.snapshot(), 'other', undefined, undefined, false), null, 'state and pages continue');
  assert.deepEqual(said.at(-1), { level: 'error', event: 'luxel.control.list', reason: 'list-stale-ceiling', list: 'containment', staleMs: 1_000 });
  assert.equal(poll.controls(), 'stale');
  assert.equal(poll.revoked(), false, 'a stale list never stops the node');
  // Both lines repeat once a minute while it lasts.
  said.length = 0;
  t = 61_300;
  await poll.tick();
  assert.deepEqual(said.map((l) => l.reason).sort(), ['list-stale-ceiling', 'list-unreadable']);
  // The first good read: entries written meanwhile are applied and writes are accepted again, in the same tick.
  state.failContainment = false;
  state.entries = [row(E1, 'event', 'acct', 'acct.pay'), row(E2, 'view', 'other')];
  state.change = 2;
  said.length = 0;
  t = 61_500;
  await poll.tick();
  assert.equal(poll.controls(), 'ok');
  assert.equal(poll.snapshot().staleWrites, false);
  assert.deepEqual(containedBy(poll.snapshot(), 'other', undefined, undefined, false), { reason: 'contained-view', entry: E2 });
  assert.deepEqual(said.map((l) => l.reason), ['containment-applied', 'list-readable']);
  await settle();
  assert.deepEqual(state.acks.at(-1), { node: 'n-0123456789ab', build: DIGEST.slice(0, 12), change: 2, unknown: 0 });
  // An orderly stop marks the node's confirmation, so the operator's command stops counting it.
  await poll.leave();
  assert.deepEqual(state.acks.at(-1), { node: 'n-0123456789ab', build: DIGEST.slice(0, 12), change: 2, unknown: 0, stopped: true });
  // A read that hangs is a failed read from the next tick on.
  state.hang = true;
  t = 61_700;
  void poll.tick();
  await settle();
  t = 61_900;
  await poll.tick();
  assert.equal(poll.controls(), 'stale');
});

test('A3.9 / C-11 a node that reads a malformed row keeps the list it had, entirely, and follows rule 8: stale, the ceiling, lifted by the first read without the row; at its first read it does not start', async () => {
  const { createControlPoll, containedBy } = await lib();
  const { state, revocations, containment } = fakeLists();
  const said = [];
  let t = 0;
  const make = () => createControlPoll({ revocations, containment, digest: DIGEST, declared, staleMaxMs: 1_000, log: (level, event, fields) => said.push({ level, event, ...fields }), now: () => t, node: 'n-0123456789ab' });
  const poll = make();
  state.entries = [row(E1, 'event', 'acct', 'acct.pay'), row(E2, 'view', 'other')];
  state.change = 2;
  await poll.first();
  poll.confirm();
  await settle();
  said.length = 0;
  state.acks.length = 0;
  // One read holds a release (E2 is gone), a new read-only entry and one malformed row. None of it is applied.
  const RO = 'c-00000000000d';
  state.entries = [row(E1, 'event', 'acct', 'acct.pay'), row(RO, 'read-only'), row('c-00000000000e', 'view', 'acct', 0)];
  state.change = 5;
  t = 200;
  await poll.tick();
  await settle();
  assert.equal(poll.controls(), 'stale', 'stale from the read that held the row');
  assert.deepEqual(containedBy(poll.snapshot(), 'acct', undefined, 'acct.pay', true), { reason: 'contained-event', entry: E1 });
  assert.deepEqual(containedBy(poll.snapshot(), 'other', undefined, undefined, false), { reason: 'contained-view', entry: E2 }, 'the release in that read is not applied: the list it had, entirely');
  assert.equal(poll.snapshot().readOnly, null, 'the new entry in that read is not applied either');
  assert.equal(containedBy(poll.snapshot(), 'acct', undefined, 'acct.close', true), null, 'and nothing is added: a malformed row is never "refuse everything" before the ceiling');
  assert.deepEqual(said, [{ level: 'warn', event: 'luxel.control.list', reason: 'list-unreadable', list: 'containment', staleMs: 0 }], 'the line of an unreadable list, and no other');
  assert.equal(state.acks.length, 0, 'the node confirms nothing of a read it did not apply');
  // The stale-list rule: past the ceiling writes are refused, reads continue.
  t = 1_200;
  await poll.tick();
  assert.equal(poll.snapshot().staleWrites, true);
  assert.deepEqual(containedBy(poll.snapshot(), 'acct', undefined, 'acct.close', true), { reason: 'contained-stale' });
  assert.equal(containedBy(poll.snapshot(), 'acct', undefined, 'acct.look', false), null);
  assert.deepEqual(said.at(-1), { level: 'error', event: 'luxel.control.list', reason: 'list-stale-ceiling', list: 'containment', staleMs: 1_000 });
  // The first read without the row: that read is applied whole and the ceiling is lifted, in the same tick.
  state.entries = [row(E1, 'event', 'acct', 'acct.pay'), row(RO, 'read-only')];
  said.length = 0;
  t = 1_400;
  await poll.tick();
  await settle();
  assert.equal(poll.controls(), 'ok');
  assert.equal(poll.snapshot().staleWrites, false);
  assert.equal(poll.snapshot().readOnly, RO);
  assert.equal(poll.snapshot().views.size, 0);
  assert.deepEqual(said.map((l) => l.reason).sort(), ['containment-applied', 'containment-released', 'list-readable']);
  assert.equal(state.acks.at(-1).change, 5);
  // A node that has never read the list and meets the row at its first read does not start (rule 8: never read).
  state.entries = [row('c-00000000000e', 'view', 'acct', 0)];
  await assert.rejects(make().first(), { message: 'containment: a row of the list is malformed' });
});

test('C-16 the same ceiling for the build revocation list, with no containment binding; a digest revoked meanwhile stops the node on the first good read', async () => {
  const { createControlPoll, containedBy } = await lib();
  const { state, revocations } = fakeLists();
  const said = [];
  let t = 0;
  const poll = createControlPoll({ revocations, digest: DIGEST, declared, staleMaxMs: 1_000, log: (level, event, fields) => said.push({ level, event, ...fields }), now: () => t });
  await poll.first();
  state.failRevocations = true;
  t = 100;
  await poll.tick();
  assert.equal(poll.controls(), 'stale');
  assert.deepEqual(said[0], { level: 'warn', event: 'luxel.control.list', reason: 'list-unreadable', list: 'revocations', staleMs: 0 });
  assert.equal(containedBy(poll.snapshot(), 'acct', undefined, 'acct.pay', true), null);
  t = 1_100;
  await poll.tick();
  assert.deepEqual(containedBy(poll.snapshot(), 'acct', undefined, 'acct.pay', true), { reason: 'contained-stale' });
  assert.equal(containedBy(poll.snapshot(), 'acct', undefined, 'acct.look', false), null);
  assert.equal(poll.revoked(), false);
  state.revoked = [DIGEST];
  state.failRevocations = false;
  t = 1_300;
  await poll.tick();
  assert.equal(poll.revoked(), true, 'the first good read stops the node');
  assert.equal(poll.snapshot().staleWrites, false);
  assert.ok(said.some((l) => l.event === 'luxel.revoked' && l.build === DIGEST.slice(0, 12)));
  // No ceiling (0, never in production): stale is said, writes are never refused for it.
  const open = fakeLists();
  const none = createControlPoll({ revocations: open.revocations, digest: DIGEST, declared, staleMaxMs: 0, log: () => {}, now: () => t });
  await none.first();
  open.state.failRevocations = true;
  t += 10_000_000;
  await none.tick();
  assert.equal(none.controls(), 'stale');
  assert.equal(none.snapshot().staleWrites, false);
  // A node that has never read a list does not start.
  const never = fakeLists();
  never.state.failContainment = true;
  await assert.rejects(createControlPoll({ ...never, digest: DIGEST, declared, staleMaxMs: 1_000, log: () => {} }).first());
  never.state.failContainment = false;
  never.state.failRevocations = true;
  await assert.rejects(createControlPoll({ ...never, digest: DIGEST, declared, staleMaxMs: 1_000, log: () => {} }).first());
});

test('the poll\'s swap: a release and an expiry are applied and said; unknown rows are said once; a failed confirmation never affects serving', async () => {
  const { createControlPoll } = await lib();
  const { state, revocations, containment } = fakeLists();
  const said = [];
  const poll = createControlPoll({ revocations, containment, digest: DIGEST, declared, staleMaxMs: 0, log: (level, event, fields) => said.push({ level, event, ...fields }), now: () => 0 });
  state.entries = [row(E1, 'read-only'), row(E2, 'view', 'other', null, { expiresAt: 5 })];
  state.change = 2;
  await poll.first();
  assert.equal(poll.snapshot().readOnly, E1);
  said.length = 0;
  // E1 is released (gone from the list); E2 is returned as expired by the store's clock.
  state.entries = [row(E2, 'view', 'other', null, { expiresAt: 5, expired: true }), row('c-00000000000a', 'user'), row('c-00000000000b', 'view', 'gone')];
  state.change = 3;
  state.failAck = true;
  await poll.tick();
  await settle();
  assert.equal(poll.snapshot().readOnly, null);
  assert.equal(poll.snapshot().views.size, 0);
  assert.deepEqual(said.map((l) => `${l.event} ${l.reason}`).sort(), ['luxel.containment containment-expired', 'luxel.containment containment-released', 'luxel.containment unknown-level', 'luxel.containment unknown-target', 'luxel.control.list ack-failed']);
  assert.deepEqual(said.find((l) => l.reason === 'containment-released').entry, E1);
  assert.deepEqual(said.find((l) => l.reason === 'containment-expired').entry, E2);
  assert.equal(poll.controls(), 'ok', 'a confirmation that cannot be written is not a stale list');
  said.length = 0;
  await poll.tick();
  await settle();
  assert.deepEqual(said, [], 'nothing is repeated while nothing changes');
});

test('C-12 the memory list: one audit row per change with level, target, time, role and actor; an identical entry changes nothing; an expiry is one more change', async () => {
  const { createMemoryContainmentList } = await lib();
  let t = 1_000;
  const list = createMemoryContainmentList({ now: () => t });
  const by = { actor: 'ana', ref: 'INC-1' };
  await assert.rejects(list.contain({ level: 'read-only' }, { actor: '' }), /actor/);
  await assert.rejects(list.contain({ level: 'user', view: 'x' }, by), /level/);
  await assert.rejects(list.contain({ level: 'event', view: 'acct' }, by), /event name/);
  await assert.rejects(list.contain({ level: 'view', view: 'Bad View' }, by), /view id/);
  const a = await list.contain({ level: 'event', view: 'acct', event: 'acct.pay' }, by);
  assert.match(a.entry, /^c-[0-9a-f]{12}$/);
  assert.deepEqual({ ...a, entry: '' }, { entry: '', action: 'contain', level: 'event', target: 'acct acct.pay', change: 1, at: 1_000, expiresAt: null, active: 1 });
  assert.equal(await list.contain({ level: 'event', view: 'acct', event: 'acct.pay' }, by), null, 'nothing to change');
  const b = await list.contain({ level: 'read-only', forMs: 60_000 }, by);
  assert.equal(b.expiresAt, 61_000);
  assert.equal((await list.read()).entries.find((e) => e.id === b.entry).leftMs, 60_000);
  t = 61_000;
  const read = await list.read();
  assert.equal(read.entries.find((e) => e.id === b.entry).expired, true, 'expired by the list\'s clock at the read');
  assert.equal(read.entries.find((e) => e.id === a.entry).expired, false, 'an entry without --for never expires');
  const swept = await list.sweep();
  assert.deepEqual(swept.map((c) => ({ action: c.action, entry: c.entry, at: c.at })), [{ action: 'expire', entry: b.entry, at: 61_000 }]);
  assert.deepEqual(await list.release('c-ffffffffffff', by), [], 'nothing to release');
  const released = await list.release('all', { actor: 'luis' });
  assert.deepEqual(released.map((c) => c.entry), [a.entry]);
  const audit = await list.audit();
  assert.deepEqual(audit.map((r) => [r.change, r.action, r.entry, r.level, r.view, r.event, r.actor, r.ref]), [
    [1, 'contain', a.entry, 'event', 'acct', 'acct.pay', 'ana', 'INC-1'],
    [2, 'contain', b.entry, 'read-only', null, null, 'ana', 'INC-1'],
    [3, 'expire', b.entry, 'read-only', null, null, null, null],
    [4, 'release', a.entry, 'event', 'acct', 'acct.pay', 'luis', null],
  ]);
  assert.equal(audit[2].at, 61_000, 'the expire row carries the expiry\'s own time');
  assert.equal((await list.read()).change, 4);
});

test('C-12 the log\'s closed list: the new events, reasons and fields pass; a target, a view, an event or a user never does', () => {
  for (const event of ['luxel.containment', 'luxel.control.list']) assert.ok(LOG_EVENTS.includes(event), event);
  const reasons = ['containment-applied', 'containment-released', 'containment-expired', 'unknown-level', 'unknown-target', 'list-unreadable', 'list-readable', 'list-stale-ceiling', 'list-writable', 'ack-failed', 'contained-read-only', 'contained-event', 'contained-view', 'contained-stale'];
  for (const reason of reasons) assert.ok(LOG_REASONS.includes(reason), reason);
  for (const later of ['contained-user', 'contained-sessions']) assert.equal(LOG_REASONS.includes(later), false, `${later} belongs to a later delivery`);
  assert.deepEqual(safeRecord({ reason: 'containment-applied', entry: E1, control: 'event', active: 3, staleMs: 12.5, list: 'containment', containment: 'postgres', code: 'CONTAINED' }), { code: 'CONTAINED', reason: 'containment-applied', control: 'event', entry: E1, active: 3, staleMs: 12.5, list: 'containment', containment: 'postgres' });
  // A3.6: no field is named `level`, so no field of a line can take the place of its severity.
  for (const level of ['read-only', 'event', 'view', 'warn']) assert.deepEqual(safeRecord({ reason: 'containment-applied', level }), { reason: 'containment-applied', dropped: 1 }, level);
  for (const control of ['read-only', 'event', 'view']) assert.deepEqual(safeRecord({ control }), { control });
  // Whatever a caller adds, a line keeps only what the allowlist names, each value of its kind.
  const hostile = safeRecord({ reason: 'contained-view', entry: 'acct', control: 'user', level: 'user', list: 'luxel_containment', view: 'acct', target: 'acct acct.pay', event: 'acct.pay', user: 'u-alice', userId: 'u-alice', actor: 'ana', viewId: 'acct' });
  assert.deepEqual(hostile, { reason: 'contained-view', dropped: 11 });
});
