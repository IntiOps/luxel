// Adversarial tests, Sprint 13.5 S1 (gateway-JWT identity), written blind against the invariant, not the code.
//
// Class A (`admission`): what passes the gate, in what order, and what may open.
// Invariant: Every request that reads a session or can have an effect passes the identity gate: pages, a view's
//   state, events (a static form's too), sign-out, a surface's manifest. Nothing is verified and nothing is opened for
//   a request the host refuses from its route and headers alone. The address pays before verification and before an
//   open. Only a compiled page and a compiled view's state open a session. Bounded caches and limiters cost constant
//   time at capacity.
// Source review rounds: S1-9, S1b-5 (the admission half), S1b-6, S1c-2, S1c-6, S1k-5.
//
// Observables: the stub backend's call log (a lookup or an open is store work), the JWKS server's fetch count (a
// token with an unknown kid makes a verifier fetch the set: if a refused request verified its token, the count
// moves), the response. Paths: unknown routes, malformed /_luxel/ addresses, events refused by method, query, Fetch
// Metadata, Origin, content type, size, missing view token; sign-out refused by method; cross-site state reads; a
// static form; sign-out; an event and sign-out with a valid token and no cookie (no open). The address budget: the
// bindings' rate limiter with a small capacity. The exported createRateLimiter at capacity for the constant-time part.
// NOT TESTED here: a run-time surface's page and manifest (the fixture has no surface).
// biome-ignore-all lint/correctness/noUnusedVariables: the shared harness is copied whole into every class file (no helper files are allowed); each file uses only part of it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { constants, createHmac, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createRateLimiter, hashSessionId, startHost } from '@luxel-framework/gateway';
import { encodeErrorResponse, encodeEventRequest } from '@luxel-framework/protocol';
import { startMemorySessionBackend } from './hosts/identity-kit.mjs';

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
let TIGHT;
before(async () => {
  await labBefore('admission');
  if (LAB.failure) return;
  ORIGIN = await startLabHost();
});
let n = 0;
const sub = (name) => `a-${name}-${++n}-${randomUUID().slice(0, 6)}`;
/** A token with an unknown kid: verifying it makes the key set be fetched again (after the cool-down). */
const unknownKid = () => token(sub('kid'), { header: { kid: `unknown-${randomUUID()}` } });

test('[S1-A] control: a page request with an unknown-kid token is verified (the key set is fetched again) and refused', async () => {
  labReady();
  resetAdv();
  await waitUntil(LAB.jwks.state.lastFetchAt + 1_100);
  const before = LAB.jwks.state.fetches;
  const r = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(unknownKid()) } });
  assert.equal(r.status, 401);
  assert.equal(LAB.jwks.state.fetches, before + 1, 'control: the verifier fetched the set');
});

test('[S1-A] requests the host refuses from their route and headers alone verify nothing and do no store work (with an unknown-kid token and a signed-in cookie)', async () => {
  labReady();
  resetAdv();
  const s = await signIn(ORIGIN, sub('cookie'));
  const st = await probeState(ORIGIN, s);
  const evBody = encodeEventRequest(LAB.manifests.probe, { event: 'note', eventId: randomUUID(), stateVersion: st.stateVersion, payload: { memo: 'x' } });
  const cross = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Origin: 'https://evil.example.test' };
  const cases = [
    ['an unknown page route', '/no/such/route', 'GET', NAV],
    ['an unknown /_luxel/ address', '/_luxel/nothing-here', 'GET', api(ORIGIN)],
    ['a malformed manifest address', '/_luxel/m/x.json', 'GET', api(ORIGIN)],
    ['a state address of no view', '/_luxel/view/UPPER', 'GET', api(ORIGIN)],
    ['a state read cross-site', '/_luxel/view/probe', 'GET', cross, undefined, true],
    ['a state read with POST', '/_luxel/view/probe', 'POST', api(ORIGIN)],
    ['an event with GET', '/_luxel/event', 'GET', api(ORIGIN)],
    ['an event with a query', '/_luxel/event?x=1', 'POST', { ...api(ORIGIN), 'Content-Type': 'application/json', 'X-CSRF-Token': st.csrf, Avt: st.viewToken }, evBody],
    ['an event cross-site', '/_luxel/event', 'POST', { ...cross, 'Content-Type': 'application/json', 'X-CSRF-Token': st.csrf, Avt: st.viewToken }, evBody, true],
    ['an event without Origin', '/_luxel/event', 'POST', { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', 'Content-Type': 'application/json', 'X-CSRF-Token': st.csrf, Avt: st.viewToken }, evBody],
    ['an event of the wrong content type', '/_luxel/event', 'POST', { ...api(ORIGIN), 'Content-Type': 'text/plain', 'X-CSRF-Token': st.csrf, Avt: st.viewToken }, evBody],
    ['an event without a view token', '/_luxel/event', 'POST', { ...api(ORIGIN), 'Content-Type': 'application/json', 'X-CSRF-Token': st.csrf }, evBody],
    ['an event declaring an oversize body', '/_luxel/event', 'POST', { ...api(ORIGIN), 'Content-Type': 'application/json', 'X-CSRF-Token': st.csrf, Avt: st.viewToken, 'Content-Length': String(64 * 1024 * 1024) }, null],
    ['a sign-out with GET', '/_luxel/logout', 'GET', api(ORIGIN)],
    ['a sign-out cross-site', '/_luxel/logout', 'POST', { ...cross, 'X-CSRF-Token': st.csrf }, undefined, true],
    ['a sign-out form from another site', '/_luxel/logout', 'POST', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', Origin: 'https://evil.example.test' }],
  ];
  for (const [name, path, method, headers, body, hostRefusal] of cases) {
    await waitUntil(LAB.jwks.state.lastFetchAt + 1_100);
    const fetches = LAB.jwks.state.fetches;
    const mark = LAB.backend.mark();
    const options = { method, headers: { ...headers, ...bearer(unknownKid()), Cookie: s.cookie } };
    let r;
    if (body === null) {
      // A declared size over the limit: the head only (no body is sent).
      r = await new Promise((resolve) => {
        const url = new URL(`${ORIGIN}${path}`);
        const req = httpRequest({ host: url.hostname, port: url.port, path: url.pathname, method, headers: options.headers }, (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: '' }));
        });
        req.on('error', () => resolve({ status: 0, headers: {}, text: '' }));
        req.flushHeaders();
        setTimeout(() => req.destroy(), 1_500);
      });
    } else r = await send(ORIGIN, path, body === undefined ? options : { ...options, body });
    assert.notEqual(r.status, 200, `${name}: served (${r.status})`);
    if (hostRefusal) {
      assert.equal(r.status, 403, name);
      assert.equal(r.text, encodeErrorResponse({ code: 'FORBIDDEN', message: 'Not allowed.', recovery: 'none' }), name);
    }
    assert.equal(LAB.jwks.state.fetches, fetches, `${name}: the token was verified (the key set was fetched)`);
    assert.deepEqual(LAB.backend.since(mark).map((o) => o.op), [], `${name}: store work for a request refused from its route and headers`);
  }
  assert.ok(await LAB.backend.live(s.key), 'the session was not touched');
});

test('[S1-A] only a compiled page and a compiled view\'s state open a session: an event, a static form, a sign-out and a static page with a valid token and no cookie open none; control: the page does', async () => {
  labReady();
  resetAdv();
  const s = await signIn(ORIGIN, sub('ref'));
  const st = await probeState(ORIGIN, s);
  const avt = await formToken(ORIGIN);
  for (const [name, call] of [
    ['an event (valid token, no cookie)', (t) => send(ORIGIN, '/_luxel/event', { method: 'POST', body: encodeEventRequest(LAB.manifests.probe, { event: 'note', eventId: randomUUID(), stateVersion: st.stateVersion, payload: { memo: 'x' } }), headers: { ...api(ORIGIN), 'Content-Type': 'application/json', ...bearer(t), 'X-CSRF-Token': st.csrf, Avt: st.viewToken } })],
    ['a static form (valid token, no cookie)', (t) => signGuestbook(ORIGIN, avt, 'no-open', bearer(t))],
    ['a sign-out (valid token, no cookie)', (t) => send(ORIGIN, '/_luxel/logout', { method: 'POST', headers: { ...api(ORIGIN), ...bearer(t), 'X-CSRF-Token': 'x' } })],
    ['a sign-out form (valid token, no cookie)', (t) => send(ORIGIN, '/_luxel/logout', { method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', Origin: ORIGIN, ...bearer(t) } })],
    ['the static page (valid token)', (t) => send(ORIGIN, '/dom/login', { headers: { ...NAV, ...bearer(t) } })],
    ['the static state (valid token)', (t) => send(ORIGIN, '/_luxel/view/login', { headers: { ...api(ORIGIN), ...bearer(t) } })],
    ['an unknown route (valid token)', (t) => send(ORIGIN, '/dom/nothing', { headers: { ...NAV, ...bearer(t) } })],
  ]) {
    const who = sub('noopen');
    const mark = LAB.backend.mark();
    const r = await call(token(who));
    assert.equal(sessionCookie(r), undefined, `${name}: a session cookie (${r.status})`);
    assert.deepEqual(LAB.backend.since(mark).filter((o) => o.op === 'open').map((o) => o.userId), [], `${name}: a session was opened`);
  }
  const mark = LAB.backend.mark();
  const ok = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(token(sub('opens'))) } });
  assert.equal(ok.status, 200);
  assert.equal(openedSince(mark).length, 1, 'control: the compiled page opened one');
});

test('[S1-A] the address pays before verification and before an open: past the budget, a token with an unknown kid is not verified, a valid token opens nothing (no cookie, a visitor cookie)', async () => {
  labReady();
  resetAdv();
  process.env.ADV_LIMIT = '1000000';
  // A host whose bindings' limiter allows each address a small budget (its own bindings file: the module is per file).
  writeFileSync(join(LAB.app, 'server', 'bindings-tight.mjs'), ADV_BINDINGS('kit').replace("capacity: Number(process.env.ADV_LIMIT ?? 1000000), refillPerSecond: Number(process.env.ADV_REFILL ?? 1000000)", 'capacity: 6, refillPerSecond: 0.001'));
  const file = join(LAB.app, 'luxel.config.tight.json');
  writeFileSync(file, JSON.stringify({ ...LAB.base, bindings: './server/bindings-tight.mjs', identity: { ...LAB.base.identity, jwksUrl: LAB.jwks.url, jwksMinRefreshSeconds: 1, clockSkewSeconds: 0 } }));
  const started = await startHost(file, 0);
  LAB.hosts.push(started);
  TIGHT = `http://127.0.0.1:${started.port}`;
  const from = { 'X-Forwarded-For': '203.0.113.200' };
  // Spend the address's budget with plain refused requests.
  let limited = null;
  for (let i = 0; i < 40 && !limited; i++) {
    const r = await send(TIGHT, '/dom/probe', { headers: { ...NAV, Authorization: 'Bearer x.y.z', ...from } });
    if (r.status === 429) limited = r;
  }
  assert.ok(limited, 'the address budget ran out (429)');
  await waitUntil(LAB.jwks.state.lastFetchAt + 1_100);
  const fetches = LAB.jwks.state.fetches;
  const mark = LAB.backend.mark();
  const r1 = await send(TIGHT, '/dom/probe', { headers: { ...NAV, ...bearer(unknownKid()), ...from } });
  assert.equal(r1.status, 429, `past the budget, unknown kid: ${r1.status}`);
  assert.equal(LAB.jwks.state.fetches, fetches, 'past the budget the token was verified (the key set was fetched)');
  const r2 = await send(TIGHT, '/dom/probe', { headers: { ...NAV, ...bearer(token(sub('over'))), ...from } });
  assert.equal(r2.status, 429, `past the budget, valid token: ${r2.status}`);
  assert.equal(sessionCookie(r2), undefined, 'past the budget: a cookie');
  assert.deepEqual(LAB.backend.since(mark).map((o) => o.op), [], 'past the budget: store work');
});

test('[S1-A] a visitor cookie does not exempt the open from the address budget: with the address\'s budget spent, a valid token with a visitor cookie opens nothing; control: without the cookie it is refused too', async () => {
  labReady();
  resetAdv();
  writeFileSync(join(LAB.app, 'server', 'bindings-tight2.mjs'), ADV_BINDINGS('kit').replace("capacity: Number(process.env.ADV_LIMIT ?? 1000000), refillPerSecond: Number(process.env.ADV_REFILL ?? 1000000)", 'capacity: 6, refillPerSecond: 0.001'));
  const file = join(LAB.app, 'luxel.config.tight2.json');
  writeFileSync(file, JSON.stringify({ ...LAB.base, bindings: './server/bindings-tight2.mjs', identity: { ...LAB.base.identity, jwksUrl: LAB.jwks.url, jwksMinRefreshSeconds: 1, clockSkewSeconds: 0 } }));
  const started = await startHost(file, 0);
  LAB.hosts.push(started);
  const o = `http://127.0.0.1:${started.port}`;
  const visitor = sessionCookie(await send(o, '/dom/notice', { headers: NAV }));
  assert.ok(visitor, 'a visitor cookie');
  // Spend the address's budget with requests that read no session and verify nothing (an unknown /_luxel/ address).
  let spent = false;
  for (let i = 0; i < 40 && !spent; i++) spent = (await send(o, '/_luxel/nothing-here', { headers: api(o) })).status === 429;
  assert.ok(spent, 'the address budget ran out');
  const control = await send(o, '/dom/probe', { headers: { ...NAV, ...bearer(token(sub('nocookie'))) } });
  assert.equal(control.status, 429, `control: an open without a cookie, past the budget (${control.status})`);
  const mark = LAB.backend.mark();
  const r = await send(o, '/dom/probe', { headers: { ...NAV, ...bearer(token(sub('withcookie'))), Cookie: visitor } });
  assert.equal(sessionCookie(r), undefined, `with a visitor cookie, past the budget: a session cookie (${r.status})`);
  assert.deepEqual(LAB.backend.since(mark).filter((x) => x.op === 'open').map((x) => x.userId), [], 'with a visitor cookie, past the budget: a session was opened');
});

test('[S1-A] the exported rate limiter costs about the same per new key at capacity as below it', async () => {
  const maxKeys = 100_000;
  const limiter = createRateLimiter({ capacity: 5, refillPerSecond: 1, maxKeys });
  const timeNewKeys = async (prefix, count) => {
    const started = process.hrtime.bigint();
    for (let i = 0; i < count; i++) await limiter.take(`${prefix}:${i}`);
    return Number(process.hrtime.bigint() - started) / 1e6;
  };
  const below = await timeNewKeys('warm', 3_000);
  await timeNewKeys('fill', maxKeys);
  const atCapacity = await timeNewKeys('over', 3_000);
  assert.ok(atCapacity < Math.max(below * 25, 250), `at capacity 3000 new keys took ${atCapacity.toFixed(1)} ms vs ${below.toFixed(1)} ms below it`);
});
