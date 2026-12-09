// Adversarial tests, Sprint 13.5 S1 (gateway-JWT identity), written blind against the invariant, not the code.
//
// Class S (`open`): a session opened for a request: admitted, or gone before the answer.
// Invariant: A session opened for a request can be used by anyone only after the response that delivers its cookie
//   was written, following a check that passed. In every other outcome no session of that open is live in the store
//   when the response is written, and the response carries no cookie of it. The outcomes include: a late refusal of
//   any kind (an expired token, a failed key set, a retired key, a revocation, another response such as a 429, a 403,
//   a 404 or a 500, a credential echoed in the output); a throw or a rejection of any call; an open whose answer is
//   lost; an open that lands after its undo; a store that answers under another id or drops the binding; a client
//   that left; an undo whose own store call fails. No two store calls are made without a credential check between
//   them. An open replaces no session: a visitor's session is left as it is.
// Source review rounds: S1-10, S1d-1, S1e-1, S1f-2, S1g-1, S1h-1, S1h-2, S1i-1, S1i-2, S1j-3, S1k-2, S1l-1, S1l-6,
//   S1m-2, S1n-1, S1o-2, S1p-1, S1p-2, S1p-3, S1q-6, S1r-1, S1s-1.
// Boundary (criteria note 2026-12-04): admission as of the gate; a refusal found after a store call closes every
//   session that call opened BEFORE the response is sent. So these tests look at the store at the instant the
//   response head arrives (the backend's undo is slowed, so an undo not awaited before the head is seen).
//
// Paths: buffered page, streamed page, view state, visitor open (public page and state); delegated store over HTTP
// (stub backend) and the shipped memory store. Injections: hold a store call; expire the token mid-request; fail the
// key set mid-request; retire the key mid-request; revoke concurrently; lose the open's answer; land the open after
// its undo; drop the binding; disconnect the client during an open; make the undo fail; a 429 / 500 / echoed
// credential after the open.
// The owner's S1 boundary (seventh set, 2026-12-04), items 1-4, is enforced at the end of this file: confirm and every
// store call answered before the response head and none after it; a revocation during confirm caught by the check
// after it, one after the last check applying to the next request; confirm failing, timing out, lost or ambiguous
// (500/503, a dropped answer, a timeout, {}, an empty 200 or 204, null, a non-boolean, false) giving 401/503 with no
// cookie and the session closed with retries; a HEAD request opening nothing.
// biome-ignore-all lint/correctness/noUnusedVariables: the shared harness is copied whole into every class file (no helper files are allowed); each file uses only part of it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { constants, createHmac, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { hashSessionId } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { DEFERRED, startMemorySessionBackend, startPgSessionBackend } from './hosts/identity-kit.mjs';
import { hostsWithJwksClock, jwksCacheSeconds } from './hosts/jwks-clock.mjs';

/* ═══ The adversarial harness (the same block in every adv-s1-*.test.mjs file; public interfaces only) ═════════════
 * - luxel-host (startHost) on a copy of tests/fixtures/screen-app built with `identity.mode: "gateway-jwt"` and four
 *   extra screens: probe (private: a load, a write event, a sign-out event, a sign-in event), notice (public,
 *   session-backed: a visitor session), guestbook (static public form with a write), and the fixture's login.
 * - bindings that build the session store with the SHIPPED factories only: createDelegatedSessionStore over
 *   httpSessionDelegate (to a stub backend in this process), or createMemorySessionStore (its rows map exposed).
 * - Stage S1-A (ninth owner set, docs/guide/support-matrix.md): gateway-jwt runs on the bundled stores only. The
 *   default store (`kit`, LAB.backend) is identity-kit's instrumented memory store (startMemorySessionBackend); the
 *   stub backend below serves the tests deferred to S1-C (DEFERRED.S1C); streamed cases are DEFERRED.S1B.
 * - a stub delegated backend that models the SessionDelegate HTTP contract with provisional sessions (open with
 *   pendingUntil, confirm, abandon, explicit records; an unknown operation is recorded and answered 404), records every
 *   call with a tick of one clock shared with the client, and lets a test hold, fail, lose or reorder any call.
 * - a JWKS server whose set can fail or rotate.
 * Nothing here prints a token. */
const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const ISS = 'https://sso.example.test/realms/adv';
const BACKEND_SECRET = 'adv-backend-secret-0123456789abcdef-0123456789';
const VIEW_KEYS = `adv:${Buffer.alloc(32, 9).toString('base64')}`;
let TICK = 0;
/** One clock for the backend's calls and the client's view of a response (same process, one event loop). */
const tick = () => ++TICK;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const waitUntil = async (at) => {
  const left = at - Date.now();
  if (left > 0) await sleep(left);
};
const nowS = () => Math.floor(Date.now() / 1000);
const b64u = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))).toString('base64url');

/* ── keys and tokens ── */
const KEYS = {
  rsa: generateKeyPairSync('rsa', { modulusLength: 2048 }),
  rsaNext: generateKeyPairSync('rsa', { modulusLength: 2048 }),
  attacker: generateKeyPairSync('rsa', { modulusLength: 2048 }),
  ec: generateKeyPairSync('ec', { namedCurve: 'P-256' }),
};
const jwkOf = (keyObject, kid, extra = {}) => ({ ...keyObject.export({ format: 'jwk' }), kid, use: 'sig', ...extra });
/** Every token this file made: none may appear in a log line, a page or any response. */
const ISSUED = new Set();
/** A compact JWS over a header and a payload (an object, or raw bytes). `key` null: an empty signature. */
function jws(header, payload, key) {
  const input = `${b64u(JSON.stringify(header))}.${Buffer.isBuffer(payload) ? payload.toString('base64url') : b64u(JSON.stringify(payload))}`;
  if (key === null) return `${input}.`;
  const alg = String(header.alg);
  let signature;
  if (alg.startsWith('HS')) signature = createHmac(`sha${alg.slice(2)}`, key).update(input).digest();
  else if (alg.startsWith('ES')) signature = sign(`sha${alg.slice(2)}`, Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
  else if (alg.startsWith('PS')) signature = sign(`sha${alg.slice(2)}`, Buffer.from(input), { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST });
  else signature = sign(`sha${alg.slice(2)}`, Buffer.from(input), key);
  const out = `${input}.${signature.toString('base64url')}`;
  ISSUED.add(out);
  return out;
}
/** A valid token for `sub` (RS256, kid rsa-1), unless overridden. `ttl` in seconds from now. */
function token(sub, { claims = {}, header = {}, key = KEYS.rsa.privateKey, ttl = 300 } = {}) {
  return jws({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1', ...header }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: nowS() - 5, exp: nowS() + ttl, name: `Name of ${sub}`, email: `${sub}@mail.example.test`, ...claims }, key);
}
/** A token that verifies now and expires within about two seconds; `expiresAt` is when it stops holding (ms). */
function shortToken(sub, extra = {}) {
  const exp = nowS() + 2;
  return { token: token(sub, { ...extra, claims: { ...(extra.claims ?? {}), exp } }), expiresAt: exp * 1000 + 150 };
}
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

/* ── the JWKS server ── */
async function startJwks() {
  const state = { keys: [jwkOf(KEYS.rsa.publicKey, 'rsa-1'), jwkOf(KEYS.ec.publicKey, 'ec-1')], fail: false, fetches: 0, lastFetchAt: 0 };
  const server = createServer((req, res) => {
    state.fetches += 1;
    state.lastFetchAt = Date.now();
    if (state.fail || req.url !== '/jwks') return res.writeHead(503).end();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: state.keys }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { state, url: `http://127.0.0.1:${server.address().port}/jwks`, close: () => new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }) };
}

/* ── the stub delegated backend ── */
// It models the delegated-store contract as stated to the test author (behaviour only): `open` may carry
// `pendingUntil` (a provisional session the store ends by itself after that time unless confirmed); `confirm` makes
// it permanent and answers `confirmed: true`; `abandon` ends a provisional session; a session is live only if not
// ended and either confirmed (or opened without `pendingUntil`) or before its `pendingUntil`. Rows are never deleted:
// each keeps explicit records (confirmedAt, endedAt, endedBy). An operation the stub does not know is answered 404.
async function startBackend() {
  const sessions = new Map();
  const tombstones = new Map();
  const epochs = new Map();
  let sequence = 0;
  const ops = [];
  /** op → async ({ body, entry, apply }) => ({ status, json } | { destroy: true }). */
  const hooks = new Map();
  const isLive = (s, now = Date.now()) => Boolean(s && s.endedAt === null && s.expiresAt > now && (s.pendingUntil === null || s.confirmedAt !== null || s.pendingUntil > now));
  /** Live without counting on the provisional window: ended, expired or still unconfirmed rows are not usable. */
  const isUsable = (s, now = Date.now()) => Boolean(s && s.endedAt === null && s.expiresAt > now && (s.pendingUntil === null || s.confirmedAt !== null));
  const end = (s, by) => {
    if (s && s.endedAt === null) {
      s.endedAt = Date.now();
      s.endedBy = by;
    }
  };
  const apply = (op, body) => {
    switch (op) {
      case 'open': {
        if (body.revocationEpoch !== undefined && epochs.get(body.principal?.userId) !== body.revocationEpoch) return { status: 409 };
        if ((tombstones.get(body.key) ?? 0) > Date.now() || sessions.has(body.key)) return { status: 409 };
        const pendingUntil = body.pendingUntil === undefined || body.pendingUntil === null ? null : Number(body.pendingUntil);
        sessions.set(body.key, { principal: body.principal ?? null, createdAt: body.createdAt, expiresAt: body.expiresAt, pendingUntil, confirmedAt: null, endedAt: null, endedBy: null });
        return { status: 200, json: {} };
      }
      case 'confirm': {
        const s = sessions.get(body.key);
        if (!isLive(s)) return { status: 200, json: { confirmed: false } };
        if (s.confirmedAt === null) s.confirmedAt = Date.now();
        return { status: 200, json: { confirmed: true } };
      }
      case 'validate': {
        const s = sessions.get(body.key);
        if (!isLive(s)) return { status: 200, json: null };
        const { principal, createdAt, expiresAt } = s;
        return { status: 200, json: { principal, createdAt, expiresAt } };
      }
      case 'revoke':
        end(sessions.get(body.key), 'revoke');
        return { status: 200, json: {} };
      case 'abandon':
        end(sessions.get(body.key), 'abandon');
        tombstones.set(body.key, Math.max(tombstones.get(body.key) ?? 0, Number(body.until) || Date.now() + 3_600_000));
        return { status: 200, json: {} };
      case 'revocation-epoch':
        if (!epochs.has(body.userId)) epochs.set(body.userId, ++sequence);
        return { status: 200, json: { epoch: epochs.get(body.userId) } };
      case 'revoke-user': {
        epochs.set(body.userId, ++sequence);
        let count = 0;
        for (const s of sessions.values()) {
          if (s.principal?.userId === body.userId && s.endedAt === null) {
            end(s, 'revoke-user');
            count += 1;
          }
        }
        return { status: 200, json: { count } };
      }
      case 'purge':
        return { status: 200, json: { count: 0 } };
      default:
        // An operation this stub does not know: recorded, answered with an error.
        return { status: 404 };
    }
  };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      if (req.headers.authorization !== `Bearer ${BACKEND_SECRET}`) return res.writeHead(401).end();
      let body = {};
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {
        return res.writeHead(400).end();
      }
      const op = (req.url ?? '').replace(/^\//, '');
      const entry = { op, key: body.key ?? null, userId: body.principal?.userId ?? body.userId ?? null, anonymous: op === 'open' && !body.principal, at: tick(), applied: null, status: null, answeredAt: null, answer: null };
      ops.push(entry);
      const doApply = () => {
        const r = apply(op, body);
        entry.applied = tick();
        entry.status = r.status;
        return r;
      };
      let r;
      try {
        const hook = hooks.get(op);
        r = hook ? await hook({ body, entry, apply: doApply }) : doApply();
      } catch {
        r = { status: 500 };
      }
      entry.answeredAt = tick();
      if (r?.destroy) return req.socket.destroy();
      r ??= { status: 200, json: {} };
      entry.answer = r;
      // `raw`: a body written as given (an empty 2xx, say), for ambiguous answers.
      if (r.raw !== undefined) return res.writeHead(r.status, { 'Content-Type': 'application/json' }).end(r.raw);
      if (r.status !== 200) return res.writeHead(r.status).end();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(r.json ?? null));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    sessions,
    ops,
    hooks,
    /** Whether the backend would give this session back now (what makes it usable). */
    live: (key) => isLive(sessions.get(key)),
    /** Live and not relying on the provisional window (confirmed, or opened without pendingUntil). */
    usable: (key) => isUsable(sessions.get(key)),
    /** The row's pendingUntil (ms), or null. */
    pendingUntil: (key) => sessions.get(key)?.pendingUntil ?? null,
    liveOf: (userId) => [...sessions.entries()].filter(([, s]) => s.principal?.userId === userId && isLive(s)).map(([key]) => key),
    /** An administrator's revocation, as the backend applies revoke-user (one step). */
    revokeUser: (userId) => apply('revoke-user', { userId }),
    since: (mark) => ops.slice(mark),
    mark: () => ops.length,
    reset: () => hooks.clear(),
    close: () => new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

/* ── the app ── */
const ADV_BINDINGS = (store, timeoutMs = 5000) => `
import { createDelegatedSessionStore, createMemorySessionStore, createRateLimiter, httpSessionDelegate } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
const adv = () => (globalThis.__adv ??= {});
${
  store === 'memory'
    ? `export const sessionStore = createMemorySessionStore({ map: (globalThis.__advRows ??= new Map()) });`
    : store === 'kit'
      ? `export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.ADV_STORE);`
      : `export const sessionStore = createDelegatedSessionStore(httpSessionDelegate({ url: process.env.ADV_BACKEND, secret: process.env.ADV_BACKEND_SECRET, timeoutMs: ${timeoutMs} }));`
}
globalThis.__advStores ??= {};
globalThis.__advStores['${store}'] = sessionStore;
export const identityPrincipal = async (claims) => {
  const a = adv();
  if (a.principal) await a.principal(claims);
  if (a.mutate) {
    try { claims.groups.push('admin'); } catch {}
    try { claims.groups = ['admin']; } catch {}
  }
  const sub = String(claims.sub);
  if (sub.startsWith('throws-')) throw new Error('no account for ' + sub + ' <' + claims.email + '> (' + claims.name + ')');
  if (sub.startsWith('refused-')) return null;
  return { userId: 'kc-' + sub, roles: ['user'], displayName: 'User' };
};
const inner = createRateLimiter({ capacity: Number(process.env.ADV_LIMIT ?? 1000000), refillPerSecond: Number(process.env.ADV_REFILL ?? 1000000) });
export const rateLimiter = { kind: 'adv', shared: false, async take(key) { const a = adv(); if (a.limiter) await a.limiter(key); return inner.take(key); } };
const loads = createRateLimiter({ capacity: 1000000, refillPerSecond: 1000000 });
export const loadRateLimiter = { kind: 'adv-load', shared: false, async take(key) { const a = adv(); if (a.loadLimiter) { const r = await a.loadLimiter(key); if (r) return r; } return loads.take(key); } };
export const eventStore = (globalThis.__advEvents ??= createMemoryEventStore());
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
const PROBE = `import { allow, collection, input, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';
const s = screen({ state: { line: text(), claims: text(), pins: collection({ key: 'id', fields: { label: text() } }) } });
const pinsOf = (userId: string) => (((globalThis as any).__adv ??= {}).pinsBy ??= {})[userId] ??= [];
const adv = () => ((globalThis as any).__adv ??= {}) as any;
const tokenOf = (ctx: any) => ctx.session.identity?.token ?? 'no-identity';
export default s.define({ subject: 'none',
  route: { loginView: login },
  lockScope: 'user',
  load: s.load(allow(['user']), async (ctx: any) => {
    const a = adv();
    if (a.load) await a.load(ctx);
    if (a.loadThrows) throw new Error('backend said no to Bearer ' + tokenOf(ctx) + ' for ' + ctx.session.identity?.subject + ' <' + ctx.session.identity?.email + '> session ' + ctx.session.id);
    const groups = ctx.session.identity?.claims?.groups;
    return ctx.snapshot(1, { line: 'secret-' + ctx.session.userId + (a.echo ? ' token ' + tokenOf(ctx) : ''), claims: 'groups=' + JSON.stringify(groups ?? null), pins: pinsOf(ctx.session.userId).map((p: any) => ({ id: p.id, label: p.label })) });
  }),
  events: {
    note: s.event({ target: 'own', policy: allow(['user']), inputs: { memo: input({ maxLength: 60, required: true }) } }, async ({ memo: text }: any, ctx: any) => {
      const a = adv();
      (a.writes ??= []).push(text);
      if (a.event) await a.event('note', ctx);
      if (a.eventThrows) throw new Error('backend refused Bearer ' + tokenOf(ctx) + ' sig ' + String(tokenOf(ctx).split('.')[2]) + ' for ' + ctx.session.identity?.subject);
      if (a.echoEvent) return ctx.reject('VALIDATION', 'your token is ' + tokenOf(ctx));
      if (a.sample) return ctx.update({ line: 'sample ' + a.sample });
      return ctx.update({ line: 'noted-secret-' + text });
    }),
    leave: s.event({ target: 'own', policy: allow(['user']), inputs: { reason: input({ maxLength: 60, required: true }) } }, async ({ reason: text }: any, ctx: any) => {
      const a = adv();
      (a.writes ??= []).push('leave:' + text);
      if (a.event) await a.event('leave', ctx);
      return ctx.update({ line: 'bye-secret-' + text }).signOut().navigate('contacts');
    }),
    // Sprint 12.3 (C14): an insert into a list the answer does not give whole makes the framework run the view's
    // load again inside the event's transaction (the probe's load hook runs there too).
    pin: s.event({ target: 'own', policy: allow(['user']), inputs: { tag: input({ maxLength: 20, required: true }) } }, async ({ tag }: any, ctx: any) => {
      const a = adv();
      (a.writes ??= []).push('pin:' + tag);
      const list = pinsOf(ctx.session.userId);
      const id = 'p' + (list.length + 1);
      list.unshift({ id, label: 'pin-secret-' + tag });
      return ctx.insert(ctx.state.pins, id, { label: 'pin-secret-' + tag }, '');
    }),
    promote: s.event({ target: 'own', policy: allow(['user']), inputs: { level: input({ maxLength: 60, required: true }) } }, async ({ level: text }: any, ctx: any) => {
      const a = adv();
      (a.writes ??= []).push('promote:' + text);
      return ctx.update({ line: 'promoted-secret' }).signIn({ userId: 'kc-root', roles: ['user'] });
    }),
  },
  view: ({ state, events }: any) => (
    <View title="Probe" dataClass="internal">
      <Text id="line" bind={state.line} />
      <Text id="claims" bind={state.claims} />
      <Stack as="form">
        <Field for={events.note.inputs.memo} label="Note" />
        <Action id="note" event={events.note} status="result">Note</Action>
      </Stack>
      <Stack as="form">
        <Field for={events.leave.inputs.reason} label="Leave" />
        <Action id="leave" event={events.leave} status="result">Leave</Action>
      </Stack>
      <Collection bind={state.pins} maxItems={5} label="Pins">
        {(p: any) => <Text>{p.label}</Text>}
      </Collection>
      <Stack as="form">
        <Field for={events.pin.inputs.tag} label="Pin" />
        <Action id="pin" event={events.pin} status="result">Pin</Action>
      </Stack>
      <Stack as="form">
        <Field for={events.promote.inputs.level} label="Promote" />
        <Action id="promote" event={events.promote} status="result">Promote</Action>
      </Stack>
      <Status id="result" />
    </View>
  ),
});
`;
const NOTICE = `import { anyone, screen, text } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text() } });
const adv = () => ((globalThis as any).__adv ??= {}) as any;
export default s.define({
  load: s.load(anyone(), async (ctx: any) => {
    const a = adv();
    if (a.noticeLoad) await a.noticeLoad(ctx);
    return ctx.snapshot(1, { line: 'Welcome-' + (ctx.session.userId ?? 'visitor') });
  }),
  view: ({ state }: any) => (
    <View title="Notice" dataClass="public">
      <Text id="line" bind={state.line} />
    </View>
  ),
});
`;
const GUESTBOOK = `import { anyone, input, screen } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, View } from '@luxel-framework/ui';
const s = screen({ state: {} });
const adv = () => ((globalThis as any).__adv ??= {}) as any;
export default s.define({
  load: s.staticLoad(),
  subject: 'none', // 2026-12-08 P0.2 D1(b): the guestbook keeps no selection; sign appends a new entry.
  lockScope: 'view',
  events: {
    sign: s.event({ policy: anyone({ effect: 'write' }), target: 'own', inputs: { name: input({ maxLength: 40, required: true }) } }, async ({ name }: any, ctx: any) => {
      const a = adv();
      (a.book ??= []).push(name);
      if (a.form) await a.form(ctx);
      return ctx.update({});
    }),
  },
  view: ({ events }: any) => (
    <View title="Guestbook" dataClass="public">
      <Stack as="form">
        <Field for={events.sign.inputs.name} label="Name" />
        <Action id="sign" event={events.sign} status="result">Sign</Action>
        <Status id="result" />
      </Stack>
    </View>
  ),
});
`;

/* ── logs ── */
const LOGS = [];
const ORIGINAL_WRITE = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
const captureTo = (stream) => (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  if (text.startsWith('{"ts":') || text.startsWith('{"access":')) {
    LOGS.push(text);
    return true;
  }
  return ORIGINAL_WRITE[stream](chunk, ...rest);
};
const logsSince = (mark) => LOGS.slice(mark);

/* ── the lab: one build per file, hosts on demand ── */
const LAB = { app: null, base: null, jwks: null, backend: null, hosts: [], env: {}, failure: null, manifests: {}, tmp: null };
async function labBefore(name) {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_ACCESS_LOG', 'LUXEL_TRUST_PROXY', 'ADV_BACKEND', 'ADV_BACKEND_SECRET', 'ADV_DELEGATE_TIMEOUT_MS', 'ADV_LIMIT', 'ADV_REFILL']) LAB.env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = VIEW_KEYS;
  for (const key of ['LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_ACCESS_LOG', 'LUXEL_TRUST_PROXY']) delete process.env[key];
  observeServerHeads();
  LAB.jwks = await startJwks();
  LAB.backend = await startMemorySessionBackend({ clock: tick });
  LAB.env.ADV_STORE = process.env.ADV_STORE;
  process.env.ADV_STORE = LAB.backend.url;
  process.env.ADV_BACKEND_SECRET = BACKEND_SECRET;
  LAB.tmp = join(import.meta.dirname, `.tmp-adv-s1-${name}`);
  mkdirSync(LAB.tmp, { recursive: true });
  try {
    const app = mkdtempSync(join(LAB.tmp, 'app-'));
    cpSync(FIXTURE, app, { recursive: true });
    const configTs = join(app, 'luxel.config.ts');
    const identityTs = `identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks' },`;
    writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  ${identityTs}`));
    writeFileSync(join(app, 'server', 'bindings.mjs'), ADV_BINDINGS('kit'));
    writeFileSync(join(app, 'server', 'bindings-kit.mjs'), ADV_BINDINGS('kit'));
    writeFileSync(join(app, 'server', 'bindings-delegated.mjs'), ADV_BINDINGS('delegated'));
    writeFileSync(join(app, 'server', 'bindings-memory.mjs'), ADV_BINDINGS('memory'));
    writeFileSync(join(app, 'server', 'bindings-delegated-fast.mjs'), ADV_BINDINGS('delegated-fast', 400));
    writeFileSync(join(app, 'src', 'screens', 'probe.screen.tsx'), PROBE);
    writeFileSync(join(app, 'src', 'screens', 'notice.screen.tsx'), NOTICE);
    writeFileSync(join(app, 'src', 'screens', 'guestbook.screen.tsx'), GUESTBOOK);
    const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`build failed:\n${run.stdout}\n${run.stderr}`);
    LAB.app = app;
    LAB.base = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
    for (const id of ['probe', 'guestbook', 'contacts', 'notice', 'login']) LAB.manifests[id] = JSON.parse(readFileSync(join(app, LAB.base.views[id].manifest), 'utf8'));
    process.stdout.write = captureTo('out');
    process.stderr.write = captureTo('err');
  } catch (error) {
    LAB.failure = String(error?.stack ?? error);
  }
}
async function labAfter() {
  restoreServerHeads();
  process.stdout.write = ORIGINAL_WRITE.out;
  process.stderr.write = ORIGINAL_WRITE.err;
  for (const h of LAB.hosts) await h.close().catch(() => {});
  await LAB.jwks?.close();
  await LAB.backend?.close();
  for (const [key, value] of Object.entries(LAB.env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.__adv = undefined;
  if (LAB.tmp) rmSync(LAB.tmp, { recursive: true, force: true });
}
const labReady = () => assert.equal(LAB.failure, null, LAB.failure ?? '');
const timedHosts = hostsWithJwksClock();
let hostCount = 0;
/** A luxel-host over the lab's build. `store`: "kit" (LAB.backend), "memory", or "delegated" (the stub backend: refused in S1-A). */
async function startLabHost({ store = 'kit', identity = {}, extra = {} } = {}) {
  labReady();
  const file = join(LAB.app, `luxel.config.h${++hostCount}.json`);
  writeFileSync(file, JSON.stringify({ ...LAB.base, bindings: `./server/bindings-${store}.mjs`, ...extra, identity: { ...LAB.base.identity, jwksUrl: LAB.jwks.url, jwksMinRefreshSeconds: 1, jwksCacheSeconds, clockSkewSeconds: 0, ...identity } }));
  const started = await timedHosts.start(file, 0);
  LAB.hosts.push(started);
  return `http://127.0.0.1:${started.port}`;
}
const adv = () => (globalThis.__adv ??= {});
function resetAdv() {
  globalThis.__adv = {};
  LAB.backend?.reset();
  delete process.env.LUXEL_STREAM;
}
const memoryRows = () => globalThis.__advRows ?? new Map();
const memoryLive = (key) => {
  const row = memoryRows().get(key);
  return Boolean(row && row.expiresAt > Date.now());
};
const eventClaims = () => globalThis.__advEvents?.claims ?? new Map();
/** Whether the memory event store kept anything under this event id (its "commit"). */
const eventStored = (eventId) => [...eventClaims().keys()].some((k) => k.endsWith(`|${eventId}`));

/* ── key set faults ── */
/** Expires the held keys and fails their refresh through a concurrent request. */
async function failKeySet(origin) {
  LAB.jwks.state.fail = true;
  timedHosts.expire(Number(new URL(origin).port));
  const trigger = await send(origin, '/dom/probe', { headers: { ...NAV, ...bearer(token('outage-trigger', { header: { kid: `unknown-${randomUUID()}` } })) } });
  assert.equal(trigger.status, 503, `the concurrent request whose key set refresh fails: ${trigger.status}`);
}
/** The provider is back; the next gated request after the cool-down fetches a set that works. */
async function healKeySet(origin) {
  LAB.jwks.state.fail = false;
  LAB.jwks.state.keys = [jwkOf(KEYS.rsa.publicKey, 'rsa-1'), jwkOf(KEYS.ec.publicKey, 'ec-1')];
  await waitUntil(LAB.jwks.state.lastFetchAt + 1_100);
  if (origin) {
    const probe = await send(origin, '/dom/probe', { headers: { ...NAV, ...bearer(token('heal-probe', { header: { kid: `unknown-${randomUUID()}` } })) } });
    assert.ok(probe.status === 401 || probe.status === 503, `heal probe: ${probe.status}`);
    if (probe.status === 503) {
      await waitUntil(LAB.jwks.state.lastFetchAt + 1_100);
      await send(origin, '/dom/probe', { headers: { ...NAV, ...bearer(token('heal-probe', { header: { kid: `unknown-${randomUUID()}` } })) } });
    }
  }
}
/** A successful refresh that replaces the key under kid rsa-1 (the old key is retired). */
async function retireKey(origin) {
  LAB.jwks.state.keys = [jwkOf(KEYS.rsaNext.publicKey, 'rsa-1'), jwkOf(KEYS.ec.publicKey, 'ec-1')];
  await waitUntil(LAB.jwks.state.lastFetchAt + 1_100);
  const trigger = await send(origin, '/dom/probe', { headers: { ...NAV, ...bearer(token('rotate-trigger', { header: { kid: `unknown-${randomUUID()}` } })) } });
  assert.equal(trigger.status, 401, `the concurrent request whose refresh retires the key: ${trigger.status}`);
}

/* ── the server's side of a response head (S1-A r7 review, round 2) ── */
/**
 * The owner's seventh set, item 1, is about what the SERVER does: no byte of the head before confirm and the last
 * check. The client's view of the head (`headersAt`) comes later than the server's write (another turn of the event
 * loop), so a store call answered in between would pass a check made against it. Every response of this process is
 * therefore observed where it is written: the first of writeHead, flushHeaders, write and end (writeHead is called,
 * implicitly or not, before any byte of a head is sent, so this is never later than the head's first byte). A request
 * of `send` carries `X-Adv-Probe: <n>`; `HEADS` keeps the shared clock's tick of its response's first write, which
 * `send` returns as `serverHeadAt`.
 */
const PROBE_HEADER = 'x-adv-probe';
const HEADS = new Map();
const HEAD_METHODS = ['writeHead', 'flushHeaders', 'write', 'end'];
const ORIGINAL_RESPONSE = Object.fromEntries(HEAD_METHODS.map((m) => [m, ServerResponse.prototype[m]]));
function observeServerHeads() {
  for (const m of HEAD_METHODS) {
    ServerResponse.prototype[m] = function observed(...args) {
      const probe = this.req?.headers?.[PROBE_HEADER];
      if (probe !== undefined && !HEADS.has(probe)) HEADS.set(probe, tick());
      return ORIGINAL_RESPONSE[m].apply(this, args);
    };
  }
}
function restoreServerHeads() {
  for (const m of HEAD_METHODS) ServerResponse.prototype[m] = ORIGINAL_RESPONSE[m];
}
let probes = 0;
/** The tick of the server's first write of `r`'s response (fails the test when it was not observed). */
function serverHeadAt(where, r) {
  assert.equal(typeof r.serverHeadAt, 'number', `${where}: the server's head of the response was not observed (${r.status})`);
  return r.serverHeadAt;
}

/* ── requests ── */
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const api = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
/**
 * One request. `onHeaders(res)` runs synchronously when the response head arrives (to look at the store at that
 * instant); `headersAt` is the shared clock's tick then; `serverHeadAt` is the tick of the server's first write of
 * the response (see observeServerHeads; not with `rawHeaders`). `abortAfterMs` destroys the request (a client that left).
 */
function send(origin, path, { method = 'GET', headers = {}, body, onHeaders, abortAfterMs, rawHeaders } = {}) {
  const url = new URL(`${origin}${path}`);
  const probe = rawHeaders ? undefined : `p${++probes}`;
  return new Promise((resolve) => {
    const options = { host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method };
    if (rawHeaders) options.headers = rawHeaders;
    else options.headers = { ...headers, ...(body !== undefined ? { 'Content-Length': Buffer.byteLength(body) } : {}), [PROBE_HEADER]: probe };
    const done = (result) => {
      result.serverHeadAt = probe === undefined ? undefined : HEADS.get(probe);
      HEADS.delete(probe);
      // A snapshot that is a promise (the store asked when the head arrived; the kit's oracle answers promises) is
      // awaited here: what it read was decided at the head.
      Promise.resolve(result.snapshot).then(
        (snapshot) => resolve({ ...result, snapshot }),
        (error) => resolve({ ...result, snapshot: { error } }),
      );
    };
    const r = httpRequest(options, (res) => {
      const headersAt = tick();
      let snapshot;
      try {
        snapshot = onHeaders?.(res);
      } catch (error) {
        snapshot = { error };
      }
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), headersAt, snapshot }));
      res.on('error', () => done({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), headersAt, snapshot, cut: true }));
    });
    r.on('error', (error) => resolve({ status: 0, headers: {}, text: '', error }));
    if (abortAfterMs !== undefined) setTimeout(() => r.destroy(), abortAfterMs);
    r.end(body);
  });
}
const cookiesOf = (r) => [r.headers?.['set-cookie'] ?? []].flat();
/** The session cookie a response sets ("name=value"), not a clearing one. */
const sessionCookie = (r) => cookiesOf(r).find((c) => /^__Host-luxel_session=[A-Za-z0-9_-]{43};/.test(c))?.split(';')[0];
const clearsSession = (r) => cookiesOf(r).some((c) => c.startsWith('__Host-luxel_session=;') && /Max-Age=0/.test(c));
const keyOfCookie = (cookie) => hashSessionId(cookie.split('=')[1]);
/** A signed-in session through the gate (a page of the probe view): its cookie and the token that opened it. */
async function signIn(origin, sub, t = token(sub)) {
  const page = await send(origin, '/dom/probe', { headers: { ...NAV, ...bearer(t) } });
  assert.equal(page.status, 200, `sign-in page for ${sub}: ${page.status} ${page.text.slice(0, 160)}`);
  const cookie = sessionCookie(page);
  assert.ok(cookie, `sign-in page for ${sub}: a session cookie`);
  const key = keyOfCookie(cookie);
  // A delegated session delivered with its cookie must be confirmed (or opened as permanent), not only provisional.
  if (LAB.backend?.sessions?.has(key)) assert.ok(await LAB.backend.usable(key), `sign-in page for ${sub}: the delivered session is not confirmed in the store`);
  return { cookie, token: t, key, page };
}
/** The probe view's state for a session: its view token, version and CSRF token. */
async function probeState(origin, s, t = s.token) {
  const r = await send(origin, '/_luxel/view/probe', { headers: { ...api(origin), ...(t ? bearer(t) : {}), Cookie: s.cookie } });
  assert.equal(r.status, 200, `probe state: ${r.status} ${r.text.slice(0, 160)}`);
  const body = JSON.parse(r.text);
  return { csrf: r.headers['x-luxel-csrf'], viewToken: body.viewToken, stateVersion: body.stateVersion };
}
/** An event of the probe view. */
function probeEvent(origin, s, st, event, text, { t = s.token, eventId = randomUUID(), headers = {}, onHeaders } = {}) {
  const body = encodeEventRequest(LAB.manifests.probe, { event, eventId, stateVersion: st.stateVersion, payload: { [{ note: 'memo', leave: 'reason', promote: 'level', pin: 'tag' }[event]]: text } });
  return send(origin, '/_luxel/event', { method: 'POST', body, onHeaders, headers: { ...api(origin), 'Content-Type': 'application/json', ...(t ? bearer(t) : {}), Cookie: s.cookie, 'X-CSRF-Token': st.csrf, Avt: st.viewToken, ...headers } });
}
/** A fresh form token of the static guestbook, and a send of its form. */
async function formToken(origin) {
  const r = await send(origin, '/_luxel/view/guestbook', { headers: api(origin) });
  assert.equal(r.status, 200, `guestbook form token: ${r.status} ${r.text.slice(0, 160)}`);
  return JSON.parse(r.text).viewToken;
}
let formAddress = 0;
function signGuestbook(origin, avt, name, headers = {}, { eventId = randomUUID(), onHeaders } = {}) {
  const body = encodeEventRequest(LAB.manifests.guestbook, { event: 'sign', eventId, stateVersion: 0, payload: { name } });
  return send(origin, '/_luxel/event', { method: 'POST', body, onHeaders, headers: { ...api(origin), 'Content-Type': 'application/json', Avt: avt, 'X-Forwarded-For': `198.51.100.${(formAddress++ % 250) + 1}`, ...headers } });
}
function signOutRoute(origin, s, st, { t = s.token, onHeaders } = {}) {
  return send(origin, '/_luxel/logout', { method: 'POST', onHeaders, headers: { ...api(origin), ...(t ? bearer(t) : {}), Cookie: s.cookie, 'X-CSRF-Token': st.csrf } });
}
/** No token this file issued, nor any of its segments, in a text. */
function assertNoToken(where, text) {
  for (const t of ISSUED) {
    assert.ok(!text.includes(t), `${where}: a token`);
    for (const part of t.split('.')) if (part.length > 8) assert.ok(!text.includes(part), `${where}: a token segment`);
  }
}
/** A refusal: the status, nothing of the view's data, no session cookie (a clearing one is allowed), no view token, no CSRF. */
function assertRefusal(where, r, statuses) {
  const list = [statuses].flat();
  assert.ok(list.includes(r.status), `${where}: status ${r.status} (expected ${list.join(' or ')}) ${r.text.slice(0, 160)}`);
  assert.equal(sessionCookie(r), undefined, `${where}: no session cookie`);
  assert.ok(!/secret-|Welcome-|noted-|bye-|promoted-|pin-/.test(r.text), `${where}: no data in the refusal`);
  assert.ok(!/"viewToken"|"ops"|"navigate"|"zones"/.test(r.text), `${where}: no state, ops, view token or navigation`);
  let parsed;
  try {
    parsed = JSON.parse(r.text);
  } catch {
    parsed = undefined;
  }
  // An event's answer is an array [version, ops, { t, n, r }]; a refusal is an error object { e, m, r, v?, w? }.
  assert.ok(!Array.isArray(parsed), `${where}: an event answer (ops) in the refusal`);
  if (parsed && typeof parsed === 'object') for (const k of ['t', 'n', 'zones', 'viewToken', 'ops', 'navigate']) assert.ok(!(k in parsed), `${where}: "${k}" in the refusal`);
  assert.equal(r.headers['x-luxel-csrf'], undefined, `${where}: no CSRF token`);
}
/** The backend keys opened (signed in or visitor) since a mark. */
/** Waits past the pendingUntil of every given row (bounded) and asserts that none is live then. */
async function assertEndedByDeadline(where, keys, { capMs = 300_000 } = {}) {
  for (const key of keys) {
    const until = LAB.backend.pendingUntil(key);
    if (until !== null && until > Date.now()) {
      assert.ok(until - Date.now() <= capMs, `${where}: pendingUntil is more than ${capMs} ms away`);
      await waitUntil(until + 150);
    }
    assert.equal(await LAB.backend.live(key), false, `${where}: the opened session is still live after its pendingUntil (or, opened without one, after the refusal)`);
  }
}
const openedSince = (mark) => LAB.backend.since(mark).filter((o) => o.op === 'open').map((o) => o.key);
/** A hold for one backend operation: `match(body)` chooses the call; `before`/`after` run around the store's own step. */
function holdOp(op, { match = () => true, before, after, fail, lose, once = true } = {}) {
  let used = false;
  LAB.backend.hooks.set(op, async ({ body, entry, apply }) => {
    if ((once && used) || !match(body, entry)) return apply();
    used = true;
    if (before) await before(body, entry);
    if (fail === 'before') return { status: 500 };
    const r = await apply();
    if (after) await after(body, entry, r);
    if (fail === 'after') return { status: 500 };
    if (lose) return { destroy: true };
    return r;
  });
}
/** Delays the backend's abandon (and any revoke) by `ms` before it is applied: a response written before it is seen. */
function slowUndo(ms = 300) {
  for (const op of ['abandon', 'revoke']) {
    LAB.backend.hooks.set(op, async ({ apply }) => {
      await sleep(ms);
      return apply();
    });
  }
}
/* ═══ end of the harness ═══════════════════════════════════════════════════════════════════════════════════════ */

after(() => labAfter());

let ORIGIN;
let FAST;
let MEMORY;
let STREAMED;
before(async () => {
  await labBefore('open');
  if (LAB.failure) return;
  ORIGIN = await startLabHost();
  MEMORY = await startLabHost({ store: 'memory' });
  // Stage S1-A: a delegated store with a short timeout (FAST) and a streamed host (STREAMED) do not start under
  // gateway-jwt (LUXEL-M002, LUXEL-M001); their cases are deferred to S1-C and S1-B (each started in its test).
});

/* ── stage S1-C's fixture (DEFERRED.S1C): the stub delegated backend, its own hosts, LAB.backend set to it ── */
let DELEGATED_BACKEND = null;
let DELEGATED = null;
after(async () => {
  await DELEGATED_BACKEND?.close();
});
/**
 * For the rest of test `t`, LAB.backend is the stub delegated backend; gives `{ origin, fast }`: hosts on it (timeout
 * 5 s and 400 ms), started on first use. Used by the S1-C deferred tests only: in S1-A these hosts are refused at start.
 */
async function useDelegated(t) {
  DELEGATED_BACKEND ??= await startBackend();
  process.env.ADV_BACKEND = DELEGATED_BACKEND.url;
  DELEGATED ??= await startLabHost({ store: 'delegated' });
  FAST ??= await startLabHost({ store: 'delegated-fast' });
  const saved = LAB.backend;
  LAB.backend = DELEGATED_BACKEND;
  t.after(() => {
    DELEGATED_BACKEND.reset();
    LAB.backend = saved;
  });
  return { origin: DELEGATED, fast: FAST };
}

// At the refusal's head no row of the open may resolve: the same predicate the store's validate uses (a provisional row
// before its pendingUntil resolves, so it counts as live).
// The store is asked for every row in the turn the head arrives (each `live` call starts there); answers are awaited by send.
const liveAtHead = (mark) => () => Promise.all(openedSince(mark).map(async (key) => ({ key, live: await LAB.backend.live(key) })));
const assertNoneLiveAtHead = (where, r, mark) => {
  const opened = openedSince(mark);
  assert.ok(opened.length >= 1, `${where}: the injection ran while a session was being opened (opens: ${opened.length})`);
  assert.ok(Array.isArray(r.snapshot), `${where}: the head arrived (${r.status}) ${r.error ?? ''}`);
  for (const { live } of r.snapshot) assert.equal(live, false, `${where}: a session of this open still resolved in the store when the head arrived`);
};
const userOpen = (sub) => (b) => b.principal?.userId === `kc-${sub}`;
let n = 0;
const sub = (name) => `s-${name}-${++n}-${randomUUID().slice(0, 6)}`;

const PATHS = [
  ['page', (o, t, extra = {}) => send(o, '/dom/probe', { ...extra, headers: { ...NAV, ...bearer(t) } })],
  ['state', (o, t, extra = {}) => send(o, '/_luxel/view/probe', { ...extra, headers: { ...api(o), ...bearer(t) } })],
];

test('[S1-S] control: a valid token opens a session (page and state); its cookie is delivered and the session is live', async () => {
  labReady();
  resetAdv();
  for (const [name, call] of PATHS) {
    const s = sub(`ctl-${name}`);
    const mark = LAB.backend.mark();
    const r = await call(ORIGIN, token(s));
    assert.equal(r.status, 200, `${name}: ${r.status} ${r.text.slice(0, 120)}`);
    const cookie = sessionCookie(r);
    assert.ok(cookie, `${name}: the cookie`);
    assert.deepEqual(openedSince(mark), [keyOfCookie(cookie)], `${name}: one open, the delivered one`);
    assert.ok(await LAB.backend.usable(keyOfCookie(cookie)), `${name}: live and confirmed`);
  }
});

test('[S1-S] the token expires while the open is in flight (page, state): 401, no cookie, nothing of the open live when the head arrives', async () => {
  labReady();
  for (const [name, call] of PATHS) {
    resetAdv();
    const s = sub(`exp-${name}`);
    const { token: t, expiresAt } = shortToken(s);
    const mark = LAB.backend.mark();
    slowUndo(300);
    holdOp('open', { match: userOpen(s), before: () => waitUntil(expiresAt) });
    const r = await call(ORIGIN, t, { onHeaders: liveAtHead(mark) });
    assertRefusal(name, r, 401);
    assertNoneLiveAtHead(name, r, mark);
  }
  resetAdv();
});

test('[S1-S] the key set fails while the open is in flight (page, state): 503, no cookie, nothing of the open live when the head arrives', async () => {
  labReady();
  try {
    for (const [name, call] of PATHS) {
      resetAdv();
      await healKeySet(ORIGIN);
      const s = sub(`out-${name}`);
      const mark = LAB.backend.mark();
      slowUndo(300);
      holdOp('open', { match: userOpen(s), before: () => failKeySet(ORIGIN) });
      const r = await call(ORIGIN, token(s), { onHeaders: liveAtHead(mark) });
      assertRefusal(name, r, 503);
      assertNoneLiveAtHead(name, r, mark);
    }
  } finally {
    resetAdv();
    await healKeySet(ORIGIN);
  }
});

test('[S1-S] the signing key is retired by a successful refresh while the open is in flight: 401, no cookie, nothing of the open live at the head', async () => {
  labReady();
  try {
    resetAdv();
    const s = sub('retire');
    const mark = LAB.backend.mark();
    slowUndo(300);
    holdOp('open', { match: userOpen(s), before: () => retireKey(ORIGIN) });
    const r = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) }, onHeaders: liveAtHead(mark) });
    assertRefusal('retired key', r, 401);
    assertNoneLiveAtHead('retired key', r, mark);
  } finally {
    resetAdv();
    await healKeySet(ORIGIN);
  }
});

test('[S1-S] the user is revoked while the open is in flight (before the insert, after it): 401, no cookie, no session of the user live at the head', async () => {
  labReady();
  for (const when of ['before', 'after']) {
    resetAdv();
    const s = sub(`rev-${when}`);
    const mark = LAB.backend.mark();
    slowUndo(300);
    holdOp('open', { match: userOpen(s), [when]: () => void LAB.backend.revokeUser(`kc-${s}`) });
    const r = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) }, onHeaders: async () => (await LAB.backend.liveOf(`kc-${s}`)).length });
    assertRefusal(`revoked ${when} the insert`, r, 401);
    assert.equal(r.snapshot, 0, `revoked ${when} the insert: a session of the user live when the head arrived`);
    assert.equal((await LAB.backend.liveOf(`kc-${s}`)).length, 0, `revoked ${when}: none live after`);
  }
  resetAdv();
});

test('[S1-S] the open\'s answer is lost (recorded, then the connection drops): refused, no cookie, nothing of the open live at the head', async () => {
  labReady();
  for (const [name, call] of PATHS) {
    resetAdv();
    const s = sub(`lost-${name}`);
    const mark = LAB.backend.mark();
    slowUndo(300);
    holdOp('open', { match: userOpen(s), lose: true });
    const r = await call(ORIGIN, token(s), { onHeaders: liveAtHead(mark) });
    assert.ok(r.status >= 400, `${name}: refused (${r.status})`);
    assertRefusal(name, r, [500, 502, 503]);
    assertNoneLiveAtHead(name, r, mark);
  }
  resetAdv();
});

// A store call that times out and lands later is a delegated backend's (an HTTP call with a timeout): deferred to S1-C.
test('[S1-S] an open that lands after its undo (the store call timed out; the backend applies it later) never leaves a live session', { skip: DEFERRED.S1C }, async (t) => {
  labReady();
  resetAdv();
  const { fast: FAST } = await useDelegated(t);
  const s = sub('late-land');
  const mark = LAB.backend.mark();
  holdOp('open', { match: userOpen(s), before: () => sleep(1_000) });
  const r = await send(FAST, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) } });
  assertRefusal('late landing open', r, [500, 503]);
  await sleep(1_300);
  const opened = openedSince(mark);
  assert.ok(opened.length >= 1, 'an open was sent');
  await assertEndedByDeadline('late landing open', opened);
  assert.equal(LAB.backend.liveOf(`kc-${s}`).length, 0, 'no session of the user is live');
  resetAdv();
});

test('[S1-S] a visitor open that lands after its undo (public page, tokenless) never leaves a live session', { skip: DEFERRED.S1C }, async (t) => {
  labReady();
  resetAdv();
  const { fast: FAST } = await useDelegated(t);
  const mark = LAB.backend.mark();
  holdOp('open', { match: (b) => !b.principal, before: () => sleep(1_000) });
  const r = await send(FAST, '/dom/notice', { headers: NAV });
  assert.ok(r.status >= 500 || r.status === 401, `refused: ${r.status}`);
  assert.equal(sessionCookie(r), undefined, 'no cookie');
  await sleep(1_300);
  const opened = openedSince(mark);
  assert.ok(opened.length >= 1, 'a visitor open was sent');
  await assertEndedByDeadline('late landing visitor open', opened);
  resetAdv();
});

test('[S1-S] a store that drops the binding on the read-back: refused, no cookie, nothing of the open live at the head', async () => {
  labReady();
  resetAdv();
  const s = sub('drop');
  const mark = LAB.backend.mark();
  slowUndo(300);
  // Stage S1-A: a watcher cannot change the store's answer (watchSessionStore), so the bundled store's own row loses
  // its binding before the read-back reads it: the store itself answers the session without its identity key.
  LAB.backend.hooks.set('validate', async ({ body, apply }) => {
    const row = LAB.backend.rows.get(body.key);
    if (row?.principal?.userId === `kc-${s}` && 'identityKey' in row.principal) {
      const { identityKey, ...rest } = row.principal;
      row.principal = Object.freeze(rest);
    }
    return apply();
  });
  const r = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) }, onHeaders: liveAtHead(mark) });
  assertRefusal('binding dropped', r, [500, 503]);
  assertNoneLiveAtHead('binding dropped', r, mark);
  resetAdv();
});

test('[S1-S] the client leaves while the open is in flight (signed-in page, visitor page): the session it opened is not live afterwards', async () => {
  labReady();
  for (const [name, path, headers, match] of [
    ['signed-in', '/dom/probe', (s) => ({ ...NAV, ...bearer(token(s)) }), (s) => userOpen(s)],
    ['visitor', '/dom/notice', () => NAV, () => (b) => !b.principal],
  ]) {
    resetAdv();
    const s = sub(`left-${name}`);
    const mark = LAB.backend.mark();
    let released;
    const gate = new Promise((done) => (released = done));
    holdOp('open', { match: match(s), before: () => gate });
    const r = await send(ORIGIN, path, { headers: headers(s), abortAfterMs: 150 });
    assert.equal(r.status, 0, `${name}: the client left`);
    await sleep(100);
    released();
    await sleep(800);
    const opened = openedSince(mark);
    assert.ok(opened.length >= 1, `${name}: an open was sent`);
    for (const key of opened) assert.equal(await LAB.backend.live(key), false, `${name}: the open of a client that left still resolves`);
    await assertEndedByDeadline(`${name}: client left`, opened);
  }
  resetAdv();
});

test('[S1-S] the undo\'s own store call fails once (500, then rejected) after a late refusal: the response still waits until no session of the open is live', async () => {
  labReady();
  for (const mode of ['fail', 'lose']) {
    resetAdv();
    const s = sub(`undo-${mode}`);
    const { token: t, expiresAt } = shortToken(s);
    const mark = LAB.backend.mark();
    let undoCalls = 0;
    LAB.backend.hooks.set('abandon', async ({ apply }) => {
      undoCalls += 1;
      if (undoCalls === 1) return mode === 'fail' ? { status: 500 } : { destroy: true };
      return apply();
    });
    holdOp('open', { match: userOpen(s), before: () => waitUntil(expiresAt) });
    const r = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(t) }, onHeaders: liveAtHead(mark) });
    assert.ok(r.status >= 400, `${mode}: refused (${r.status})`);
    assert.equal(sessionCookie(r), undefined, `${mode}: no cookie`);
    assertNoneLiveAtHead(`undo ${mode}`, r, mark);
    await assertEndedByDeadline(`undo ${mode}`, openedSince(mark));
  }
  resetAdv();
});

test('[S1-S] another response after the open (load limiter 429, load throws 500, the output echoes the token 500), page and state: no cookie, nothing of the open live at the head', async () => {
  labReady();
  const faults = [
    ['429', () => (adv().loadLimiter = async (key) => (key.startsWith('l:s:') ? { ok: false, retryAfterMs: 1000 } : undefined)), 429],
    ['500 (load throws)', () => (adv().loadThrows = true), 500],
    ['500 (token echoed)', () => (adv().echo = true), 500],
  ];
  for (const [name, call] of PATHS) {
    for (const [fault, arm, status] of faults) {
      resetAdv();
      const s = sub(`resp-${name}`);
      arm();
      const mark = LAB.backend.mark();
      slowUndo(300);
      const r = await call(ORIGIN, token(s), { onHeaders: liveAtHead(mark) });
      assertRefusal(`${name} ${fault}`, r, status);
      assertNoToken(`${name} ${fault}`, r.text);
      assertNoneLiveAtHead(`${name} ${fault}`, r, mark);
    }
  }
  resetAdv();
});

test('[S1-S] memory store: another response after the open (429, a throwing load, an echoed token): no cookie, no row of the open live at the head; control: delivered', async () => {
  labReady();
  const rowsNow = () => new Set(memoryRows().keys());
  const faults = [
    ['429', () => (adv().loadLimiter = async (key) => (key.startsWith('l:s:') ? { ok: false, retryAfterMs: 1000 } : undefined)), 429],
    ['500 (load throws)', () => (adv().loadThrows = true), 500],
    ['500 (token echoed)', () => (adv().echo = true), 500],
  ];
  for (const [fault, arm, status] of faults) {
    resetAdv();
    arm();
    const s = sub(`mem-${fault.slice(0, 3)}`);
    const before = rowsNow();
    const r = await send(MEMORY, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) }, onHeaders: () => [...memoryRows().keys()].filter((k) => !before.has(k) && memoryLive(k)).filter((k) => memoryRows().get(k)?.principal?.userId === `kc-${s}`).length });
    assertRefusal(`memory ${fault}`, r, status);
    assert.equal(r.snapshot, 0, `memory ${fault}: a row of the open was live when the head arrived`);
  }
  resetAdv();
  const s = sub('mem-ctl');
  const ok = await send(MEMORY, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) } });
  assert.equal(ok.status, 200, 'memory control');
  assert.ok(memoryLive(keyOfCookie(sessionCookie(ok))), 'memory control: live');
});

test('[S1-S] a visitor open (public page and state, tokenless): the key set fails while the open is in flight: 503, no cookie, nothing live at the head; control: a visitor session', async () => {
  labReady();
  try {
    for (const [name, path, headers] of [
      ['page', '/dom/notice', () => NAV],
      ['state', '/_luxel/view/notice', (o) => api(o)],
    ]) {
      resetAdv();
      await healKeySet(ORIGIN);
      const control = await send(ORIGIN, path, { headers: headers(ORIGIN) });
      assert.equal(control.status, 200, `${name} control: ${control.status}`);
      assert.ok(sessionCookie(control), `${name} control: a visitor cookie`);
      const mark = LAB.backend.mark();
      slowUndo(300);
      holdOp('open', { match: (b) => !b.principal, before: () => failKeySet(ORIGIN) });
      const r = await send(ORIGIN, path, { headers: headers(ORIGIN), onHeaders: liveAtHead(mark) });
      assertRefusal(`visitor ${name}`, r, 503);
      assertNoneLiveAtHead(`visitor ${name}`, r, mark);
    }
  } finally {
    resetAdv();
    await healKeySet(ORIGIN);
  }
});

test('[S1-S] a visitor session revoked by the store while its view loads is not delivered: no cookie, no data', async () => {
  labReady();
  for (const [name, path, headers] of [
    ['page', '/dom/notice', () => NAV],
    ['state', '/_luxel/view/notice', (o) => api(o)],
  ]) {
    resetAdv();
    const mark = LAB.backend.mark();
    adv().noticeLoad = async () => {
      for (const key of openedSince(mark)) LAB.backend.sessions.delete(key);
    };
    const r = await send(ORIGIN, path, { headers: headers(ORIGIN) });
    assert.ok(openedSince(mark).length >= 1, `${name}: a visitor session was opened`);
    assertRefusal(`visitor revoked during load (${name})`, r, [401, 503]);
  }
  resetAdv();
});

test('[S1-S] a streamed page that opens a session, revoked while its view loads: refused, no cookie, nothing of the open live at the head', { skip: DEFERRED.S1B }, async () => {
  labReady();
  resetAdv();
  STREAMED ??= await startLabHost({ extra: { stream: true } });
  const s = sub('stream');
  const mark = LAB.backend.mark();
  slowUndo(300);
  adv().load = async () => void LAB.backend.revokeUser(`kc-${s}`);
  const r = await send(STREAMED, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) }, onHeaders: liveAtHead(mark) });
  assertRefusal('streamed open', r, 401);
  assertNoneLiveAtHead('streamed open', r, mark);
  resetAdv();
});

test('[S1-S] no store call follows another without a check: the token expires during the counter read or the cookie lookup, and no open is sent', async () => {
  labReady();
  for (const op of ['revocation-epoch', 'validate']) {
    resetAdv();
    const s = sub(`chain-${op}`);
    const visitor = await send(ORIGIN, '/dom/notice', { headers: NAV });
    const cookie = sessionCookie(visitor);
    assert.ok(cookie, 'a visitor cookie');
    const { token: t, expiresAt } = shortToken(s);
    const mark = LAB.backend.mark();
    holdOp(op, { match: op === 'validate' ? (b) => b.key === keyOfCookie(cookie) : (b) => b.userId === `kc-${s}`, before: () => waitUntil(expiresAt) });
    const r = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(t), Cookie: cookie } });
    assertRefusal(`expired during ${op}`, r, 401);
    const held = LAB.backend.since(mark).findIndex((o) => o.op === op);
    assert.ok(held >= 0, `${op} was called`);
    assert.deepEqual(LAB.backend.since(mark).filter((o) => o.op === 'open').map((o) => o.userId), [], `expired during ${op}: an open was still sent`);
  }
  resetAdv();
});

test('[S1-S] an open replaces no session: a visitor\'s session stays live after the same browser signs in (the instrumented memory store and a plain one)', async () => {
  labReady();
  resetAdv();
  for (const [name, o, live] of [
    ['memory-kit', ORIGIN, (k) => LAB.backend.usable(k)],
    ['memory', MEMORY, (k) => memoryLive(k)],
  ]) {
    const visitor = await send(o, '/dom/notice', { headers: NAV });
    const cookie = sessionCookie(visitor);
    assert.ok(cookie, `${name}: a visitor cookie`);
    const r = await send(o, '/dom/probe', { headers: { ...NAV, ...bearer(token(sub(`keep-${name}`))), Cookie: cookie } });
    assert.equal(r.status, 200, `${name}: signed in (${r.status})`);
    assert.ok(sessionCookie(r) && sessionCookie(r) !== cookie, `${name}: a new session`);
    assert.ok(await live(keyOfCookie(cookie)), `${name}: the visitor's session was ended by the open`);
  }
});

/* ── the owner's S1 boundary, seventh set (2026-12-04), items 1–4 ── */
const CLOSES = new Set(['abandon', 'revoke']);
/** The store keys this user's opens used since `mark`. */
const keysOf = (mark, userId) => LAB.backend.since(mark).filter((o) => o.op === 'open' && o.userId === userId).map((o) => o.key);
/**
 * Every store call since `mark` was answered before the SERVER wrote the response head (serverHeadAt), and none began
 * after it. `ops` defaults to LAB.backend's.
 */
function assertStoreBeforeHead(where, r, mark, ops = LAB.backend.since(mark)) {
  const head = serverHeadAt(where, r);
  const late = ops.filter((o) => o.at > head || o.answeredAt === null || o.answeredAt > head).map((o) => o.op);
  assert.deepEqual(late, [], `${where}: store calls answered or made after the response head was written`);
}
/**
 * Item 1 for one delivered open: a 200 with a session cookie whose key was opened in the store for `userId`, then
 * confirmed (answered true) after the open was answered, and that confirm, as every other store call since `mark`, was
 * answered before the server wrote the head. `ops` defaults to LAB.backend's since `mark`.
 */
function assertConfirmedBeforeHead(where, r, mark, userId, ops = LAB.backend.since(mark)) {
  assert.equal(r.status, 200, `delivered (${r.status})`);
  const cookie = sessionCookie(r);
  assert.ok(cookie, 'a session cookie');
  const key = keyOfCookie(cookie);
  const open = ops.find((x) => x.op === 'open' && x.key === key);
  assert.ok(open, 'the delivered session was opened in the store');
  assert.equal(open.userId, userId, 'the open is of this request');
  // Stage S1-A: a bundled store's confirm answers true (a delegate's answer, { confirmed: true }, is S1-C's).
  const confirm = ops.find((x) => x.op === 'confirm' && x.key === key && x.status === 200 && x.answer?.json === true);
  assert.ok(confirm, 'no confirm of the delivered session answered true');
  assert.ok(confirm.at > open.answeredAt, 'confirm was sent before the open was answered');
  assert.ok(confirm.answeredAt < serverHeadAt(where, r), 'confirm was answered after the server wrote the response head');
  assertStoreBeforeHead(where, r, mark, ops);
}
/** The first close (abandon or revoke) of each key in `keys()` fails with 500; later ones are applied. */
function failFirstClose(keys) {
  const failed = new Set();
  for (const op of CLOSES) {
    LAB.backend.hooks.set(op, async ({ body, apply }) => {
      if (keys().includes(body.key) && !failed.has(body.key)) {
        failed.add(body.key);
        return { status: 500 };
      }
      return apply();
    });
  }
}

test('[S1-S] item 1: confirm and every store call of an open are answered before the response head, and no store call follows it (the streamed page)', { skip: DEFERRED.S1B }, async () => {
  labReady();
  STREAMED ??= await startLabHost({ extra: { stream: true } });
  const failures = [];
  for (const [name, o, path, headers, userOf] of [['streamed page', STREAMED, '/dom/probe', (t) => ({ ...NAV, ...bearer(t) }), (s) => `kc-${s}`]]) {
    resetAdv();
    const s = sub(`order-${name.split(' ')[0]}`);
    const mark = LAB.backend.mark();
    const r = await send(o, path, { headers: headers(token(s)) });
    await sleep(400);
    try {
      // The streamed host takes the bundled store (kit): its confirm answers true (S1-B does not bring delegates back).
      assertConfirmedBeforeHead(name, r, mark, userOf(s));
    } catch (error) {
      failures.push(`${name}: ${error.message.split('\n')[0]}`);
    }
  }
  resetAdv();
  assert.deepEqual(failures, []);
});

test('[S1-S] item 1: confirm and every store call of an open are answered before the response head, and no store call follows it (page, state, visitor page; the streamed page: deferred to S1-B, above)', async () => {
  labReady();
  const failures = [];
  for (const [name, o, path, headers, userOf] of [
    ['page', ORIGIN, '/dom/probe', (t) => ({ ...NAV, ...bearer(t) }), (s) => `kc-${s}`],
    ['state', ORIGIN, '/_luxel/view/probe', (t) => ({ ...api(ORIGIN), ...bearer(t) }), (s) => `kc-${s}`],
    ['visitor page', ORIGIN, '/dom/notice', () => NAV, () => null],
  ]) {
    resetAdv();
    const s = sub(`order-${name.split(' ')[0]}`);
    const mark = LAB.backend.mark();
    const r = await send(o, path, { headers: headers(token(s)) });
    await sleep(400);
    try {
      assertConfirmedBeforeHead(name, r, mark, userOf(s));
    } catch (error) {
      failures.push(`${name}: ${error.message.split('\n')[0]}`);
    }
  }
  resetAdv();
  assert.deepEqual(failures, []);
});

test('[S1-S] item 1, negative control of the check above: a host that flushes the head (with the cookie) before confirm is answered fails it; one that confirms first passes', async () => {
  labReady();
  resetAdv();
  // A stand-in host on the same instrumented store, in this process (its head is observed like luxel-host's).
  const host = createServer(async (req, res) => {
    const record = await LAB.backend.store.createAnonymous({ pendingUntil: Date.now() + 5_000 });
    const head = () => res.writeHead(200, { 'Set-Cookie': `__Host-luxel_session=${record.id}; Path=/; Secure; HttpOnly; SameSite=Lax`, 'Content-Type': 'text/plain' });
    if (req.url === '/regressed') {
      // The regression: the head leaves the server, then confirm runs (answered before the client reads the head).
      head();
      res.flushHeaders();
      await LAB.backend.store.confirm(record.id);
    } else {
      await LAB.backend.store.confirm(record.id);
      head();
    }
    res.end('page');
  });
  const origin = await new Promise((done) => host.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${host.address().port}`)));
  try {
    const regressedMark = LAB.backend.mark();
    const regressed = await send(origin, '/regressed');
    await sleep(100);
    const confirm = LAB.backend.since(regressedMark).find((x) => x.op === 'confirm');
    assert.ok(confirm && confirm.answeredAt !== null, 'control: the regressed host confirmed');
    assert.ok(serverHeadAt('regressed', regressed) < confirm.answeredAt, 'control: the regressed host wrote its head before confirm was answered');
    assert.throws(() => assertConfirmedBeforeHead('regressed', regressed, regressedMark, null), /confirm was answered after the server wrote the response head|store calls answered or made after/, 'a head written before confirm passed the check');
    const correctMark = LAB.backend.mark();
    const correct = await send(origin, '/correct');
    await sleep(100);
    assertConfirmedBeforeHead('correct', correct, correctMark, null);
  } finally {
    host.closeAllConnections?.();
    await new Promise((done) => host.close(() => done()));
    resetAdv();
  }
});

test('[S1-S] items 1–2: a revocation that lands during confirm (before it is applied; applied but not yet answered) is caught by the check after confirm: 401, no cookie, no data, nothing resolves at the head', async () => {
  labReady();
  const failures = [];
  for (const when of ['before', 'after']) {
    resetAdv();
    const s = sub(`confirm-rev-${when}`);
    const mark = LAB.backend.mark();
    let ran = false;
    holdOp('confirm', {
      match: (b) => keysOf(mark, `kc-${s}`).includes(b.key),
      [when]: () => {
        LAB.backend.revokeUser(`kc-${s}`);
        ran = true;
      },
    });
    const r = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) }, onHeaders: () => LAB.backend.liveOf(`kc-${s}`) });
    await sleep(300);
    try {
      assert.ok(ran, 'the injection ran (a confirm of the open was sent)');
      assertRefusal(`revoked ${when} confirm`, r, 401);
      assert.deepEqual(r.snapshot, [], 'a session of the user resolved when the head arrived');
      assertStoreBeforeHead(`revoked ${when} confirm`, r, mark);
    } catch (error) {
      failures.push(`${when}: ${error.message.split('\n')[0]}`);
    }
  }
  resetAdv();
  assert.deepEqual(failures, []);
});

test('[S1-S] item 2: a revocation that lands after the last check (at the head) applies to the next request: the next event with that session is refused and commits nothing; the next page does not serve it', async () => {
  labReady();
  resetAdv();
  // An existing session: the revocation lands as the head of a state read arrives.
  const who = sub('after-last');
  const s = await signIn(ORIGIN, who);
  const st = await probeState(ORIGIN, s);
  const read = await send(ORIGIN, '/_luxel/view/probe', { headers: { ...api(ORIGIN), ...bearer(s.token), Cookie: s.cookie }, onHeaders: () => LAB.backend.revokeUser(`kc-${who}`) });
  assert.ok(read.snapshot, 'the revocation ran at the head');
  const eventId = randomUUID();
  const next = await probeEvent(ORIGIN, s, st, 'note', 'after-revocation', { eventId });
  assertRefusal('the next event', next, 401);
  assert.equal(eventStored(eventId), false, 'the next event committed');
  // An open: the revocation lands as its head arrives; the next page does not serve the revoked session.
  const who2 = sub('after-last-open');
  const t2 = token(who2);
  const opened = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(t2) }, onHeaders: () => LAB.backend.revokeUser(`kc-${who2}`) });
  const cookie = sessionCookie(opened);
  if (cookie) {
    const again = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(t2), Cookie: cookie } });
    // A refusal, or (a valid token: a fresh authentication is permitted) a 200 with a different, confirmed session.
    if (again.status !== 200) assertRefusal('the next page', again, 401);
    else {
      const fresh = sessionCookie(again);
      assert.ok(fresh && fresh !== cookie, `the next page served the revoked session (${again.status}, no replacement cookie)`);
      assert.equal(await LAB.backend.usable(keyOfCookie(fresh)), true, 'the next page delivered an unconfirmed replacement session');
    }
    assert.equal(await LAB.backend.live(keyOfCookie(cookie)), false, 'the revoked session still resolves');
  }
  resetAdv();
});

// A delegate's timeouts and ambiguous answers ({}, an empty 200 or 204, null, a non-boolean, confirmed: false) are
// stage S1-C's strict confirm schema: deferred. The bundled store's failures are the next test.
test('[S1-S] item 3: confirm fails, times out, is lost or answers ambiguously: 401/503, no session cookie, no data, nothing resolves at the head, and the session is closed with retries (the first close fails)', { skip: DEFERRED.S1C }, async (t) => {
  labReady();
  // Stage S1-C's fixture: the stub delegated backend (LAB.backend) and its hosts.
  const { origin: ORIGIN, fast: FAST } = await useDelegated(t);
  const failures = [];
  const cases = [
    ['confirm 500', ORIGIN, async () => ({ status: 500 })],
    ['confirm 503 after it was applied', ORIGIN, async (apply) => {
      apply();
      return { status: 503 };
    }],
    ['confirm lost after it was applied', ORIGIN, async (apply) => {
      apply();
      return { destroy: true };
    }],
    ['confirm times out', FAST, async (apply) => {
      await sleep(1_000);
      return apply();
    }],
    ['confirm applied, then times out', FAST, async (apply) => {
      const r = apply();
      await sleep(1_000);
      return r;
    }],
    ['confirm answers {}', ORIGIN, async (apply) => {
      apply();
      return { status: 200, json: {} };
    }],
    ['confirm answers an empty 200', ORIGIN, async (apply) => {
      apply();
      return { status: 200, raw: '' };
    }],
    ['confirm answers an empty 204', ORIGIN, async (apply) => {
      apply();
      return { status: 204, raw: '' };
    }],
    ['confirm answers null', ORIGIN, async (apply) => {
      apply();
      return { status: 200, json: null };
    }],
    ['confirm answers confirmed: "true"', ORIGIN, async (apply) => {
      apply();
      return { status: 200, json: { confirmed: 'true' } };
    }],
    ['confirm answers confirmed: 1', ORIGIN, async (apply) => {
      apply();
      return { status: 200, json: { confirmed: 1 } };
    }],
    ['confirm answers confirmed: false', ORIGIN, async () => ({ status: 200, json: { confirmed: false } })],
  ];
  for (const [name, o, answer] of cases) {
    resetAdv();
    const s = sub('confirm-bad');
    const mark = LAB.backend.mark();
    let ran = false;
    LAB.backend.hooks.set('confirm', async ({ body, apply }) => {
      if (!keysOf(mark, `kc-${s}`).includes(body.key)) return apply();
      ran = true;
      return answer(apply);
    });
    failFirstClose(() => keysOf(mark, `kc-${s}`));
    const r = await send(o, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) }, onHeaders: () => LAB.backend.liveOf(`kc-${s}`) });
    await sleep(o === FAST ? 1_300 : 300);
    try {
      assert.ok(ran, 'the injection ran (a confirm of the open was sent)');
      assertRefusal(name, r, [401, 503]);
      assert.equal(cookiesOf(r).filter((c) => !c.startsWith('__Host-luxel_session=;')).filter((c) => c.startsWith('__Host-luxel_session=')).length, 0, 'a session Set-Cookie');
      assert.deepEqual(r.snapshot, [], 'a session of the open resolved when the head arrived');
      for (const key of keysOf(mark, `kc-${s}`)) {
        const closes = LAB.backend.since(mark).filter((x) => CLOSES.has(x.op) && x.key === key);
        assert.ok(closes.length >= 2, `the session was not closed with retries (${closes.length} close calls)`);
        assert.ok(closes.every((x) => x.answeredAt !== null && x.answeredAt < serverHeadAt('the close', r)), 'a close was made after the head');
        assert.equal(LAB.backend.live(key), false, 'the session still resolves');
      }
    } catch (error) {
      failures.push(`${name}: ${error.message.split('\n')[0]}`);
    }
  }
  resetAdv();
  assert.deepEqual(failures, []);
});

test('[S1-S] item 3, the bundled store: confirm fails before or after it was applied, is lost, or answers false: 401/503, no session cookie, no data, nothing resolves at the head, and the session is closed with retries (the first close fails)', async () => {
  labReady();
  const failures = [];
  // Stage S1-A: what a bundled store's confirm can do: reject before it is applied, reject after it was applied (its
  // outcome unknown to the caller), or answer false (the session is gone).
  const cases = [
    ['confirm fails (500)', ORIGIN, async () => ({ status: 500 })],
    ['confirm fails after it was applied (503)', ORIGIN, async (apply) => {
      await apply();
      return { status: 503 };
    }],
    ['confirm lost after it was applied', ORIGIN, async (apply) => {
      await apply();
      return { destroy: true };
    }],
    ['confirm answers false', ORIGIN, async () => ({ status: 200, json: false })],
  ];
  for (const [name, o, answer] of cases) {
    resetAdv();
    const s = sub('confirm-bad');
    const mark = LAB.backend.mark();
    let ran = false;
    LAB.backend.hooks.set('confirm', async ({ body, apply }) => {
      if (!keysOf(mark, `kc-${s}`).includes(body.key)) return apply();
      ran = true;
      return answer(apply);
    });
    failFirstClose(() => keysOf(mark, `kc-${s}`));
    const r = await send(o, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) }, onHeaders: () => LAB.backend.liveOf(`kc-${s}`) });
    await sleep(300);
    try {
      assert.ok(ran, 'the injection ran (a confirm of the open was sent)');
      assertRefusal(name, r, [401, 503]);
      assert.equal(cookiesOf(r).filter((c) => !c.startsWith('__Host-luxel_session=;')).filter((c) => c.startsWith('__Host-luxel_session=')).length, 0, 'a session Set-Cookie');
      assert.deepEqual(r.snapshot, [], 'a session of the open resolved when the head arrived');
      for (const key of keysOf(mark, `kc-${s}`)) {
        const closes = LAB.backend.since(mark).filter((x) => CLOSES.has(x.op) && x.key === key);
        assert.ok(closes.length >= 2, `the session was not closed with retries (${closes.length} close calls)`);
        assert.ok(closes.every((x) => x.answeredAt !== null && x.answeredAt < serverHeadAt('the close', r)), 'a close was made after the head');
        assert.equal(await LAB.backend.live(key), false, 'the session still resolves');
      }
    } catch (error) {
      failures.push(`${name}: ${error.message.split('\n')[0]}`);
    }
  }
  resetAdv();
  assert.deepEqual(failures, []);
});

/* ── item 3, the bundled stores: a confirmation still pending past the host's bound (LUXEL_OPEN_CONFIRM_MS) ── */
// The host waits CONFIRM_BOUND_MS for the confirmation; the store's call is held CONFIRM_HOLD_MS (before or after it
// is applied), then released: the refusal must come at the bound, closed with retries, and the late confirmation
// must leave nothing usable. On the instrumented memory store and on the shared PostgreSQL store (another host each).
const CONFIRM_BOUND_MS = 300;
const CONFIRM_HOLD_MS = 1_500;
/** A host of the lab (`store`) started with the confirmation bound. */
async function startConfirmBoundHost(store) {
  const saved = process.env.LUXEL_OPEN_CONFIRM_MS;
  process.env.LUXEL_OPEN_CONFIRM_MS = String(CONFIRM_BOUND_MS);
  try {
    return await startLabHost({ store });
  } finally {
    if (saved === undefined) delete process.env.LUXEL_OPEN_CONFIRM_MS;
    else process.env.LUXEL_OPEN_CONFIRM_MS = saved;
  }
}
let CONFIRM_BOUND = null;
let PG = null;
let PG_CONFIRM_BOUND = null;
after(async () => {
  await PG?.close();
});
/** Runs `run(origin)` on a confirmation-bound host over the shared PostgreSQL store, LAB.backend set to it. */
async function onPgConfirmBound(run) {
  labReady();
  if (!PG_CONFIRM_BOUND) {
    PG = await startPgSessionBackend({ clock: tick });
    writeFileSync(join(LAB.app, 'server', 'bindings-pg.mjs'), ADV_BINDINGS('kit').replace('process.env.ADV_STORE', JSON.stringify(PG.url)));
    PG_CONFIRM_BOUND = await startConfirmBoundHost('pg');
  }
  const saved = LAB.backend;
  LAB.backend = PG;
  try {
    return await run(PG_CONFIRM_BOUND);
  } finally {
    PG.reset();
    LAB.backend = saved;
  }
}
const LATE_CONFIRMS = [
  ['held past the bound before it is applied, then applied', async (apply, held) => {
    await held;
    return apply();
  }],
  ['applied, then its answer held past the bound', async (apply, held) => {
    const r = await apply();
    await held;
    return r;
  }],
];
/** Every LATE_CONFIRMS case on `origin` (signed-in page, visitor page): the failures. */
async function lateConfirmFailures(origin, storeName) {
  const failures = [];
  for (const [path, headers, userOf] of [
    ['/dom/probe', (s) => ({ ...NAV, ...bearer(token(s)) }), (s) => `kc-${s}`],
    ['/dom/notice', () => NAV, () => null],
  ]) {
    for (const [name, answer] of LATE_CONFIRMS) {
      const where = `${storeName}, ${path}, confirm ${name}`;
      resetAdv();
      const s = sub('confirm-late');
      const mark = LAB.backend.mark();
      const keys = () => LAB.backend.since(mark).filter((o) => o.op === 'open' && o.userId === userOf(s)).map((o) => o.key);
      let release = () => {};
      const held = new Promise((done) => (release = done));
      let hung = null;
      LAB.backend.hooks.set('confirm', async ({ body, entry, apply }) => {
        if (hung || !keys().includes(body.key)) return apply();
        hung = entry;
        return answer(apply, held);
      });
      failFirstClose(keys);
      const started = Date.now();
      // The held operation is released CONFIRM_HOLD_MS after the request started, whatever the host does meanwhile.
      const timer = setTimeout(release, CONFIRM_HOLD_MS);
      const r = await send(origin, path, { headers: headers(s), onHeaders: () => Promise.all(keys().map((key) => LAB.backend.live(key))) });
      const waited = Date.now() - started;
      await held;
      clearTimeout(timer);
      for (let i = 0; i < 100 && hung?.answeredAt == null; i += 1) await sleep(20);
      await sleep(200);
      try {
        assert.ok(hung, 'the injection ran (a confirm of the open was sent)');
        assertRefusal('the refusal', r, [401, 503]);
        assert.equal(cookiesOf(r).filter((c) => /^__Host-luxel_session=[^;]/.test(c)).length, 0, 'a session Set-Cookie');
        assert.ok(waited < CONFIRM_HOLD_MS - 200, `the refusal waited for the store (${waited} ms), not for the bound (${CONFIRM_BOUND_MS} ms)`);
        assert.ok(hung.answeredAt !== null && hung.answeredAt > serverHeadAt('control', r), 'control: the confirmation was still pending when the server wrote the head');
        const atHead = await r.snapshot;
        assert.ok(Array.isArray(atHead) && atHead.length >= 1, `the head arrived with the open's rows read (${r.status})`);
        assert.deepEqual(atHead.filter(Boolean), [], 'a session of the open resolved when the head arrived');
        for (const key of keys()) {
          const closes = LAB.backend.since(mark).filter((x) => CLOSES.has(x.op) && x.key === key);
          assert.ok(closes.length >= 2, `the session was not closed with retries (${closes.length} close calls)`);
          assert.ok(closes.every((x) => x.answeredAt !== null && x.answeredAt < serverHeadAt('the close', r)), 'a close was answered after the head');
          // After the late confirmation was released: nothing of the abandoned session resolves or is usable.
          assert.equal(await LAB.backend.live(key), false, 'the late confirmation left the session live');
          assert.equal(await LAB.backend.usable(key), false, 'the late confirmation left the session usable');
        }
        if (userOf(s)) assert.deepEqual(await LAB.backend.liveOf(userOf(s)), [], 'a session of the user is live after the late confirmation');
      } catch (error) {
        failures.push(`${where}: ${error.message.split('\n')[0]}`);
      } finally {
        release();
      }
    }
  }
  resetAdv();
  return failures;
}

test('[S1-S] item 3, the bundled memory store: a confirmation still pending past the bound (before or after it was applied): 401/503 at the bound, no cookie, no data, closed with retries before the head; released later, it leaves no usable session', async () => {
  labReady();
  CONFIRM_BOUND ??= await startConfirmBoundHost('kit');
  assert.deepEqual(await lateConfirmFailures(CONFIRM_BOUND, 'memory'), []);
});

test('[S1-S] item 3, the shared PostgreSQL store: a confirmation still pending past the bound (before or after it was applied): 401/503 at the bound, no cookie, no data, closed with retries before the head; released later, it leaves no usable session', async () => {
  assert.deepEqual(await onPgConfirmBound((origin) => lateConfirmFailures(origin, 'postgres')), []);
});

/**
 * Item 4: what a HEAD request did wrong: an open of any kind recorded by the store since its start (a visitor's whose
 * id the store chose included), a row the store did not hold before it, or a session Set-Cookie.
 */
async function headFailures(name, path, headers) {
  const failures = [];
  const mark = LAB.backend.mark();
  const rowsBefore = new Set(LAB.backend.rows.keys());
  const r = await send(ORIGIN, path, { method: 'HEAD', headers });
  await sleep(100);
  if (openedSince(mark).length) failures.push(`${name}: a session was opened (${r.status})`);
  if ([...LAB.backend.rows.keys()].some((key) => !rowsBefore.has(key))) failures.push(`${name}: a session row appeared in the store (${r.status})`);
  if (cookiesOf(r).some((c) => /^__Host-luxel_session=[^;]/.test(c))) failures.push(`${name}: a session Set-Cookie (${r.status})`);
  return failures;
}

test('[S1-S] item 4: a HEAD request never opens a session (private page and state with a valid token; public page with and without a token)', async () => {
  labReady();
  resetAdv();
  const failures = [];
  for (const [name, path, headers] of [
    ['private page, valid token', '/dom/probe', () => ({ ...NAV, ...bearer(token(sub('head'))) })],
    ['state, valid token', '/_luxel/view/probe', () => ({ ...api(ORIGIN), ...bearer(token(sub('head-st'))) })],
    ['public page, no token', '/dom/notice', () => NAV],
    ['public page, valid token', '/dom/notice', () => ({ ...NAV, ...bearer(token(sub('head-pub'))) })],
  ]) {
    failures.push(...(await headFailures(name, path, headers())));
  }
  // Control: the same GET opens one.
  const mark = LAB.backend.mark();
  const get = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(token(sub('get'))) } });
  assert.equal(get.status, 200);
  assert.equal(openedSince(mark).length, 1, 'control: GET opens a session');
  assert.deepEqual(failures, []);
});

test('[S1-S] item 4, the observation itself: an anonymous open whose id the store chooses (no options) is recorded with its key, and a HEAD request that makes one without a cookie is caught', async () => {
  labReady();
  resetAdv();
  // The instrumentation: createAnonymous() and createAnonymous({}) are opens; each entry carries the key of the id the store answered with.
  const mark = LAB.backend.mark();
  const bare = await LAB.backend.store.createAnonymous();
  const empty = await LAB.backend.store.createAnonymous({});
  assert.deepEqual(openedSince(mark), [hashSessionId(bare.id), hashSessionId(empty.id)], 'an open with a store-chosen id is recorded, under its key');
  assert.ok(LAB.backend.since(mark).every((o) => o.op === 'open' && o.anonymous && o.userId === null), 'recorded as anonymous opens');
  await LAB.backend.store.logout(bare.id);
  await LAB.backend.store.logout(empty.id);
  // Negative control: a regression that opens a visitor session (store-chosen id) during a HEAD and sends no cookie.
  for (const [name, path, headers] of [
    ['private page, valid token', '/dom/probe', () => ({ ...NAV, ...bearer(token(sub('head-neg'))) })],
    ['public page, no token', '/dom/notice', () => NAV],
  ]) {
    resetAdv();
    let opened = null;
    adv().limiter = async () => {
      opened ??= await LAB.backend.store.createAnonymous();
    };
    const failures = await headFailures(name, path, headers());
    resetAdv();
    assert.ok(opened, `${name}: the injected open ran during the HEAD request`);
    assert.ok(failures.some((f) => f.includes('a session was opened')), `${name}: the HEAD check did not see the injected open (${failures.join('; ')})`);
    assert.ok(failures.some((f) => f.includes('a session row appeared')), `${name}: the row check did not see the injected open`);
    await LAB.backend.store.logout(opened.id);
  }
});
