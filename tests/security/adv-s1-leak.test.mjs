// Adversarial tests, Sprint 13.5 S1 (gateway-JWT identity), written blind against the invariant, not the code.
//
// Class L (`leak`): the token never leaves the server.
// Invariant: No token, token segment, claim value, subject or session id is written to a log line, by the framework
//   or through an error a handler reports. The request's token never reaches a page, a streamed page, a state, an
//   event answer, a stored event result (so a replay cannot give it back to a renewed token), a cookie, a `Location`
//   or any app-supplied header. Only a token that verified is treated as a credential, so a client cannot name a
//   response's own text as its secret. Without `identity.mode` nothing of this changes an app.
// Source review rounds: S1-7, S1b-5 (the logging half), S1c-3, S1e-4, S1k-3, S1l-4, S1m-1, S1n-2, S1n-3, S1o-1.
//
// Paths: buffered page, streamed page, state, session event, static form, sign-in through the gate, sign-out, the
// app's mapping, the access log, a host without identity.mode; delegated and memory stores. Injections: the token in
// the request path, a handler or mapping error quoting the token / its segments / the subject / a claim / the session
// id, a handler output echoing the token, a stored rejection holding the token replayed with a renewed token, a
// bearer value chosen to match the response's own text.
// NOT TESTED here: an app-supplied cookie or header holding the token (only a hand-written view adapter can supply
// one; luxel-host accepts hand-written adapters only for views compiled without screen handlers, which this fixture
// does not have).
// Item 6 of the owner's S1 boundary (seventh set): no undelivered session's id (or store key) in any log line; checked
// by hashing every id-shaped word of every captured line.
// biome-ignore-all lint/correctness/noUnusedVariables: the shared harness is copied whole into every class file (no helper files are allowed); each file uses only part of it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { constants, createHmac, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { hashSessionId, startHost } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { DEFERRED, startMemorySessionBackend } from './hosts/identity-kit.mjs';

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
let hostCount = 0;
/** A luxel-host over the lab's build. `store`: "kit" (LAB.backend), "memory", or "delegated" (the stub backend: refused in S1-A). */
async function startLabHost({ store = 'kit', identity = {}, extra = {} } = {}) {
  labReady();
  const file = join(LAB.app, `luxel.config.h${++hostCount}.json`);
  writeFileSync(file, JSON.stringify({ ...LAB.base, bindings: `./server/bindings-${store}.mjs`, ...extra, identity: { ...LAB.base.identity, jwksUrl: LAB.jwks.url, jwksMinRefreshSeconds: 1, clockSkewSeconds: 0, ...identity } }));
  const started = await startHost(file, 0);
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
/** Makes the key set fail as a concurrent request would observe it: a refresh (an unknown kid) that fails. */
async function failKeySet(origin) {
  LAB.jwks.state.fail = true;
  await waitUntil(LAB.jwks.state.lastFetchAt + 1_100);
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

/* ── requests ── */
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const api = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
/**
 * One request. `onHeaders(res)` runs synchronously when the response head arrives (to look at the store at that
 * instant); `headersAt` is the shared clock's tick then. `abortAfterMs` destroys the request (a client that left).
 */
function send(origin, path, { method = 'GET', headers = {}, body, onHeaders, abortAfterMs, rawHeaders } = {}) {
  const url = new URL(`${origin}${path}`);
  return new Promise((resolve) => {
    const options = { host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method };
    if (rawHeaders) options.headers = rawHeaders;
    else options.headers = { ...headers, ...(body !== undefined ? { 'Content-Length': Buffer.byteLength(body) } : {}) };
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
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), headersAt, snapshot }));
      res.on('error', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), headersAt, snapshot, cut: true }));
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
let STREAMED;
let MEMORY;
let PLAIN;
before(async () => {
  await labBefore('leak');
  if (LAB.failure) return;
  process.env.LUXEL_ACCESS_LOG = '1';
  ORIGIN = await startLabHost();
  delete process.env.LUXEL_ACCESS_LOG;
  // Stage S1-A: a gateway-jwt host that streams does not start (LUXEL-M001); its cases are deferred to S1-B (below).
  MEMORY = await startLabHost({ store: 'memory' });
  // A host of the same app WITHOUT identity.mode (sessions from the memory store, signed in by the login form).
  const file = join(LAB.app, 'luxel.config.plain.json');
  const { identity, ...plain } = LAB.base;
  void identity;
  writeFileSync(join(LAB.app, 'server', 'bindings-plain.mjs'), ADV_BINDINGS('memory').replace(/export const identityPrincipal = async[\s\S]*?\n\};\n/, ''));
  writeFileSync(file, JSON.stringify({ ...plain, bindings: './server/bindings-plain.mjs' }));
  const started = await startHost(file, 0);
  LAB.hosts.push(started);
  PLAIN = `http://127.0.0.1:${started.port}`;
});
let n = 0;
const sub = (name) => `l-${name}-${++n}-${randomUUID().slice(0, 6)}`;
/** No token, segment, subject, claim value or session id of `who` in any log line since `mark`. */
function assertCleanLogs(where, mark, secrets = []) {
  const lines = logsSince(mark);
  for (const line of lines) {
    assertNoToken(`${where} (log)`, line);
    for (const secret of secrets) if (secret) assert.ok(!line.includes(secret), `${where}: a log line holds "${secret.slice(0, 12)}…"`);
  }
  return lines;
}

test('[S1-L] a token in the request path reaches no log line (gateway log and access log) and no Location', async () => {
  labReady();
  resetAdv();
  const t = token(sub('path'));
  const mark = LAB.backend.mark();
  const logMark = LOGS.length;
  for (const path of [`/_luxel/${t}`, `/_luxel/view/${t}`, `/dom/${t}`, `/${t}`, `/dom/probe/${t}`, `/${t}/`, `/_luxel/m/${t}.json`]) {
    const r = await send(ORIGIN, path, { headers: NAV });
    assertNoToken(`path ${path.slice(0, 12)}: response`, `${r.text}\n${JSON.stringify(r.headers)}`);
  }
  const ev = await send(ORIGIN, `/_luxel/event?t=${t}`, { method: 'POST', body: '[]', headers: { ...api(ORIGIN), 'Content-Type': 'application/json' } });
  assertNoToken('event with the token in its query: response', `${ev.text}\n${JSON.stringify(ev.headers)}`);
  const lines = assertCleanLogs('token in the path', logMark);
  assert.ok(lines.some((l) => l.startsWith('{"access":') || l.includes('"msg":"luxel.access"')), 'control: the access log wrote lines');
  void mark;
});

test('[S1-L] handler errors that quote the token, its signature, the subject, a claim and the session id reach no log line (the streamed page); control: the failure is logged', { skip: DEFERRED.S1B }, async () => {
  labReady();
  resetAdv();
  STREAMED ??= await startLabHost({ extra: { stream: true } });
  for (const [name, o, run] of [['streamed page', STREAMED, (o2, s) => send(o2, '/dom/probe', { headers: { ...NAV, ...bearer(s.token), Cookie: s.cookie } })]]) {
    resetAdv();
    const who = sub(name.split(' ')[0]);
    const s = await signIn(o, who);
    const logMark = LOGS.length;
    adv().loadThrows = true;
    const r = await run(o, s);
    assertNoToken(`${name}: response`, r.text);
    const lines = assertCleanLogs(name, logMark, [who, `${who}@mail.example.test`, s.cookie.split('=')[1]]);
    assert.ok(lines.some((l) => /"level":"error"/.test(l)), `${name}: control, the failure is logged`);
  }
  resetAdv();
});

test('[S1-L] handler errors that quote the token, its signature, the subject, a claim and the session id reach no log line (page, state, event; the streamed page: deferred to S1-B, above); control: each failure is logged', async () => {
  labReady();
  resetAdv();
  for (const [name, o, run] of [
    ['page', ORIGIN, (o2, s) => send(o2, '/dom/probe', { headers: { ...NAV, ...bearer(s.token), Cookie: s.cookie } })],
    ['state', ORIGIN, (o2, s) => send(o2, '/_luxel/view/probe', { headers: { ...api(o2), ...bearer(s.token), Cookie: s.cookie } })],
  ]) {
    resetAdv();
    const who = sub(name.split(' ')[0]);
    const s = await signIn(o, who);
    const logMark = LOGS.length;
    adv().loadThrows = true;
    const r = await run(o, s);
    assertNoToken(`${name}: response`, r.text);
    const lines = assertCleanLogs(name, logMark, [who, `${who}@mail.example.test`, s.cookie.split('=')[1]]);
    assert.ok(lines.some((l) => /"level":"error"/.test(l)), `${name}: control, the failure is logged`);
  }
  resetAdv();
  const who = sub('event');
  const s = await signIn(ORIGIN, who);
  const st = await probeState(ORIGIN, s);
  const logMark = LOGS.length;
  adv().eventThrows = true;
  const r = await probeEvent(ORIGIN, s, st, 'note', 'boom');
  assertNoToken('event: response', r.text);
  const lines = assertCleanLogs('event', logMark, [who, s.cookie.split('=')[1]]);
  assert.ok(lines.some((l) => /"level":"error"/.test(l)), 'event: control, the failure is logged');
  resetAdv();
});

test('[S1-L] the app\'s mapping throws quoting the subject, the email and the name: no log line holds them, the answer is generic (the instrumented memory store and a plain one)', async () => {
  labReady();
  resetAdv();
  for (const o of [ORIGIN, MEMORY]) {
    const who = `throws-${sub('map')}`;
    const logMark = LOGS.length;
    const r = await send(o, '/dom/probe', { headers: { ...NAV, ...bearer(token(who)) } });
    assert.ok(r.status >= 500, `refused: ${r.status}`);
    assert.ok(!r.text.includes(who), 'the subject in the answer');
    const lines = assertCleanLogs('mapping error', logMark, [who, `${who}@mail.example.test`, `Name of ${who}`]);
    assert.ok(lines.length > 0, 'control: something was logged');
  }
});

test('[S1-L] a normal life cycle (sign-in, state, event, sign-out, a refusal of another subject) writes no subject, email, session id or token to the log', async () => {
  labReady();
  resetAdv();
  const who = sub('cycle');
  const logMark = LOGS.length;
  const s = await signIn(ORIGIN, who);
  const st = await probeState(ORIGIN, s);
  await probeEvent(ORIGIN, s, st, 'note', 'cycle');
  await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(token(`${who}-other`)), Cookie: s.cookie } });
  const s2 = await signIn(ORIGIN, who);
  const st2 = await probeState(ORIGIN, s2);
  await signOutRoute(ORIGIN, s2, st2);
  assertCleanLogs('life cycle', logMark, [who, `${who}@mail.example.test`, s.cookie.split('=')[1], s2.cookie.split('=')[1]]);
});

test('[S1-L] the request\'s token echoed by a handler never reaches the streamed page', { skip: DEFERRED.S1B }, async () => {
  labReady();
  STREAMED ??= await startLabHost({ extra: { stream: true } });
  for (const [name, o, run] of [['streamed page', STREAMED, (o2, s) => send(o2, '/dom/probe', { headers: { ...NAV, ...bearer(s.token), Cookie: s.cookie } })]]) {
    resetAdv();
    const s = await signIn(o, sub('echo'));
    adv().echo = true;
    const r = await run(o, s);
    assertNoToken(`${name}: body`, r.text);
    assertNoToken(`${name}: headers`, JSON.stringify(r.headers));
  }
  resetAdv();
});

test('[S1-L] the request\'s token echoed by a handler never reaches the page, the state or the event answer (the streamed page: deferred to S1-B, above)', async () => {
  labReady();
  for (const [name, o, run] of [
    ['page', ORIGIN, (o2, s) => send(o2, '/dom/probe', { headers: { ...NAV, ...bearer(s.token), Cookie: s.cookie } })],
    ['state', ORIGIN, (o2, s) => send(o2, '/_luxel/view/probe', { headers: { ...api(o2), ...bearer(s.token), Cookie: s.cookie } })],
    ['a page that opens the session', ORIGIN, (o2) => send(o2, '/dom/probe', { headers: { ...NAV, ...bearer(token(sub('open-echo'))) } })],
  ]) {
    resetAdv();
    const s = await signIn(o, sub('echo'));
    adv().echo = true;
    const r = await run(o, s);
    assertNoToken(`${name}: body`, r.text);
    assertNoToken(`${name}: headers`, JSON.stringify(r.headers));
  }
  resetAdv();
  const s = await signIn(ORIGIN, sub('echo-ev'));
  const st = await probeState(ORIGIN, s);
  adv().echoEvent = true;
  const r = await probeEvent(ORIGIN, s, st, 'note', 'echo');
  assertNoToken('event answer', `${r.text}\n${JSON.stringify(r.headers)}`);
  resetAdv();
});

test('[S1-L] a rejection that held the token is not given back by a replay with a renewed token of the same subject', async () => {
  labReady();
  resetAdv();
  const who = sub('replay');
  const first = token(who);
  const s = await signIn(ORIGIN, who, first);
  const st = await probeState(ORIGIN, s);
  const eventId = randomUUID();
  adv().echoEvent = true;
  const r1 = await probeEvent(ORIGIN, s, st, 'note', 'echo', { eventId });
  assertNoToken('first answer', r1.text);
  adv().echoEvent = false;
  const renewed = token(who, { claims: { jti: randomUUID(), iat: nowS() - 1 }, ttl: 900 });
  const r2 = await probeEvent(ORIGIN, { ...s, token: renewed }, st, 'note', 'echo', { eventId, t: renewed });
  for (const part of first.split('.')) assert.ok(!r2.text.includes(part), 'the replay gave back the first token (or a segment)');
  resetAdv();
});

test('[S1-L] only a verified token is a credential: a bearer value that matches the response\'s own text changes nothing (host without identity; a static page with identity)', async () => {
  labReady();
  resetAdv();
  // Without identity.mode: the page is served as always, with its policy, whatever Authorization says.
  const control = await send(PLAIN, '/dom/notice', { headers: NAV });
  assert.equal(control.status, 200, `plain host control: ${control.status} ${control.text.slice(0, 120)}`);
  for (const value of ['Welcome-visitor', 'nosniff', 'require-trusted-types-for', 'same-origin', 'DENY']) {
    const r = await send(PLAIN, '/dom/notice', { headers: { ...NAV, Authorization: `Bearer ${value}` } });
    assert.equal(r.status, 200, `plain host, Bearer ${value}: ${r.status}`);
    assert.equal(r.headers['content-security-policy'], control.headers['content-security-policy'], `plain host, Bearer ${value}: the CSP changed`);
    assert.equal(r.headers['x-content-type-options'], 'nosniff', `plain host, Bearer ${value}: nosniff dropped`);
    assert.ok(r.text.includes('Welcome-'), `plain host, Bearer ${value}: the body changed`);
  }
  // With identity.mode: a static page never reads a token; an unverified bearer naming its text changes nothing.
  const login = await send(ORIGIN, '/dom/login', { headers: NAV });
  assert.equal(login.status, 200, 'static page control');
  for (const value of ['Sign', 'require-trusted-types-for', 'nosniff']) {
    const r = await send(ORIGIN, '/dom/login', { headers: { ...NAV, Authorization: `Bearer ${value}` } });
    assert.equal(r.status, 200, `static page, Bearer ${value}: ${r.status}`);
    assert.equal(r.headers['content-security-policy'], login.headers['content-security-policy'], `static page, Bearer ${value}: the CSP changed`);
  }
});

test('[S1-L] without identity.mode an event may show a JWT-shaped sample and a page may hold one: nothing is refused', async () => {
  labReady();
  resetAdv();
  const sample = jws({ alg: 'RS256', kid: 'sample' }, { sub: 'sample-user', note: 'a sample token shown as text' }, KEYS.attacker.privateKey);
  ISSUED.delete(sample);
  // Sign in through the static login form (the plain host's own sessions).
  const formRes = await send(PLAIN, '/_luxel/view/login', { headers: api(PLAIN) });
  assert.equal(formRes.status, 200, `login form: ${formRes.status}`);
  const avt = JSON.parse(formRes.text).viewToken;
  const body = encodeEventRequest(LAB.manifests.login, { event: LAB.manifests.login.events.find((e) => e.fields.some((f) => f.name === 'username'))?.event ?? 'signIn', eventId: randomUUID(), stateVersion: 0, payload: { username: 'demo', password: 'demo-password' } });
  const login = await send(PLAIN, '/_luxel/event', { method: 'POST', body, headers: { ...api(PLAIN), 'Content-Type': 'application/json', Avt: avt, 'X-Forwarded-For': '192.0.2.77' } });
  assert.equal(login.status, 200, `sign-in: ${login.status} ${login.text.slice(0, 120)}`);
  const cookie = sessionCookie(login);
  assert.ok(cookie, 'signed in');
  const st = await probeState(PLAIN, { cookie, token: null }, null);
  adv().sample = sample;
  const r = await probeEvent(PLAIN, { cookie }, st, 'note', 'sample', { t: null });
  assert.equal(r.status, 200, `the event with a sample JWT: ${r.status} ${r.text.slice(0, 120)}`);
  assert.ok(r.text.includes(sample), 'the sample is shown');
  resetAdv();
});

test('[S1-L] item 6: the id of an undelivered session (nor its store key) never reaches a log line (expiry during the open, 429 / echo / revocation after the open, confirm failing, the close failing)', async () => {
  labReady();
  const logMark = LOGS.length;
  const mark = LAB.backend.mark();
  const scenarios = [
    ['expired during the open', () => {
      const who = sub('und-exp');
      const { token: t, expiresAt } = shortToken(who);
      holdOp('open', { match: (b) => b.principal?.userId === `kc-${who}`, before: () => waitUntil(expiresAt) });
      return t;
    }],
    ['429 after the open', () => {
      adv().loadLimiter = async (key) => (key.startsWith('l:s:') ? { ok: false, retryAfterMs: 1000 } : undefined);
      return token(sub('und-429'));
    }],
    ['token echoed after the open', () => {
      adv().echo = true;
      return token(sub('und-echo'));
    }],
    ['revoked during the load', () => {
      const who = sub('und-rev');
      adv().load = async () => void LAB.backend.revokeUser(`kc-${who}`);
      return token(who);
    }],
    ['confirm fails', () => {
      LAB.backend.hooks.set('confirm', async () => ({ status: 500 }));
      return token(sub('und-confirm'));
    }],
    ['the close fails every time (after a 429)', () => {
      adv().loadLimiter = async (key) => (key.startsWith('l:s:') ? { ok: false, retryAfterMs: 1000 } : undefined);
      for (const op of ['abandon', 'revoke']) LAB.backend.hooks.set(op, async () => ({ status: 500 }));
      return token(sub('und-close'));
    }],
  ];
  const delivered = new Set();
  for (const [, arm] of scenarios) {
    resetAdv();
    const t = arm();
    const r = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(t) } });
    const cookie = sessionCookie(r);
    if (cookie) delivered.add(keyOfCookie(cookie));
    await sleep(200);
  }
  resetAdv();
  const undelivered = new Set(openedSince(mark).filter((k) => !delivered.has(k)));
  assert.ok(undelivered.size >= 3, `the scenarios left undelivered sessions (${undelivered.size})`);
  const lines = logsSince(logMark);
  assert.ok(lines.length > 0, 'control: something was logged');
  const leaks = [];
  for (const line of lines) {
    for (const candidate of line.match(/[A-Za-z0-9_-]{16,}/g) ?? []) {
      if (undelivered.has(candidate)) leaks.push(`the store key of an undelivered session: ${line.replaceAll(candidate, '<key>').slice(0, 100)}`);
      else if (undelivered.has(hashSessionId(candidate))) leaks.push(`the id of an undelivered session: ${line.replaceAll(candidate, '<id>').slice(0, 100)}`);
    }
  }
  assert.deepEqual(leaks, []);
});
