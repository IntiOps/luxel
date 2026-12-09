// Adversarial tests, Sprint 13.5 S1 (gateway-JWT identity), written blind against the invariant, not the code.
//
// Class T (`token`): only a verified token is a credential.
// Invariant: A request is given an identity only by one token, in one field of the configured header, that verifies
//   now: a signature by the key the provider's set holds under the token's `kid`, an allowed asymmetric algorithm,
//   `iss`, `aud` and/or `azp`, `exp`, `nbf`, `iat`, a well-formed `sub`, every required claim as an own property. Two
//   different subjects never share a binding. Verified claims cannot be changed by the app for a later request.
// Source review rounds: S1-2, S1-3, S1-4, S1-6, S1b-1, S1b-7, S1f-3, S1o-4.
//
// Paths: buffered page and state through luxel-host (a request with no session: an identity would open one; a
// request with a session's cookie: an identity would be served it), delegated and memory stores; the exported
// createJwtVerifier for the expiry-during-lookup contract (S1f-3). Injections: forged, malformed, mis-claimed,
// mis-typed and duplicated tokens and token fields; a key replaced under the same kid after a token was cached; a
// key lookup that outlasts the token; subjects that collapse to the same bytes; an app mapping that mutates claims.
// biome-ignore-all lint/correctness/noUnusedVariables: the shared harness is copied whole into every class file (no helper files are allowed); each file uses only part of it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { constants, createHmac, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createJwtVerifier, hashSessionId, startHost } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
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
let MEMORY;
let REQUIRED;
let OAUTH2;
let REQ_CTOR;
before(async () => {
  await labBefore('token');
  if (LAB.failure) return;
  ORIGIN = await startLabHost();
  MEMORY = await startLabHost({ store: 'memory' });
  REQUIRED = await startLabHost({ identity: { requiredClaims: ['toString', 'hasOwnProperty', 'valueOf', 'email'] } });
  OAUTH2 = await startLabHost({ identity: { tokenHeader: 'x-forwarded-access-token' } });
  REQ_CTOR = await startLabHost({ identity: { requiredClaims: ['constructor', 'email'] } });
});
let n = 0;
const sub = (name) => `t-${name}-${++n}-${randomUUID().slice(0, 6)}`;
const base = (s, extra = {}) => ({ iss: ISS, sub: s, aud: 'account', azp: 'luxel-pilot', iat: nowS() - 5, exp: nowS() + 300, ...extra });
/** A request with no session: an identity would open one. Refused: not 200, no session cookie, nothing opened. */
async function assertNoIdentity(where, o, headers, { path = '/dom/probe' } = {}) {
  const mark = LAB.backend.mark();
  const rows = new Set(memoryRows().keys());
  const r = await send(o, path, { headers: { ...(path.startsWith('/_luxel/') ? api(o) : NAV), ...headers } });
  assert.notEqual(r.status, 200, `${where}: served (${r.status})`);
  assert.equal(sessionCookie(r), undefined, `${where}: a session cookie`);
  assert.ok(!r.text.includes('secret-'), `${where}: data`);
  assert.deepEqual(openedSince(mark), [], `${where}: a session was opened in the backend`);
  assert.deepEqual([...memoryRows().keys()].filter((k) => !rows.has(k)), [], `${where}: a row was added to the memory store`);
  return r;
}

test('[S1-T] control: a valid RS256 and ES256 token each open a session (page and state)', async () => {
  labReady();
  resetAdv();
  const rs = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(token(sub('rs'))) } });
  assert.equal(rs.status, 200);
  assert.ok(sessionCookie(rs));
  assert.ok(await LAB.backend.usable(keyOfCookie(sessionCookie(rs))), 'control: the delivered session is confirmed in the store');
  const es = jws({ alg: 'ES256', kid: 'ec-1' }, base(sub('es')), KEYS.ec.privateKey);
  const r = await send(ORIGIN, '/_luxel/view/probe', { headers: { ...api(ORIGIN), ...bearer(es) } });
  assert.equal(r.status, 200, `ES256 state: ${r.status}`);
});

test('[S1-T] forged and mis-signed tokens give no identity: alg none, HS256 keyed with the public key, RS512 not allowed, another key, an unknown kid, no kid, an embedded jwk/jku, a cut signature', async () => {
  labReady();
  resetAdv();
  const pubPem = KEYS.rsa.publicKey.export({ type: 'spki', format: 'pem' });
  const s = sub('forged');
  const cases = [
    ['alg none', jws({ alg: 'none', kid: 'rsa-1' }, base(s), null)],
    ['alg NONE', jws({ alg: 'NONE', kid: 'rsa-1' }, base(s), null)],
    ['HS256 with the public key as secret', jws({ alg: 'HS256', kid: 'rsa-1' }, base(s), pubPem)],
    ['RS512 (not allowed)', jws({ alg: 'RS512', kid: 'rsa-1' }, base(s), KEYS.rsa.privateKey)],
    ['PS256 (not allowed) with the right key', jws({ alg: 'PS256', kid: 'rsa-1' }, base(s), KEYS.rsa.privateKey)],
    ['ES256 header over the RSA kid', jws({ alg: 'ES256', kid: 'rsa-1' }, base(s), KEYS.ec.privateKey)],
    ['another key under the right kid', jws({ alg: 'RS256', kid: 'rsa-1' }, base(s), KEYS.attacker.privateKey)],
    ['unknown kid', jws({ alg: 'RS256', kid: 'attacker' }, base(s), KEYS.attacker.privateKey)],
    ['no kid', jws({ alg: 'RS256' }, base(s), KEYS.rsa.privateKey)],
    ['embedded jwk of the signer', jws({ alg: 'RS256', kid: 'rsa-1', jwk: jwkOf(KEYS.attacker.publicKey, 'rsa-1') }, base(s), KEYS.attacker.privateKey)],
    ['jku to elsewhere', jws({ alg: 'RS256', kid: 'evil', jku: 'http://127.0.0.1:9/evil-jwks' }, base(s), KEYS.attacker.privateKey)],
    ['signature cut off', `${token(s).split('.').slice(0, 2).join('.')}.`],
    ['two dots more', `${token(s)}.x`],
  ];
  for (const [name, t] of cases) await assertNoIdentity(name, ORIGIN, { Authorization: `Bearer ${t}` });
});

test('[S1-T] claims that do not hold give no identity: iss, aud, azp, exp, nbf, iat in the future, and claims of the wrong type', async () => {
  labReady();
  resetAdv();
  const s = sub('claims');
  const signed = (payload) => jws({ alg: 'RS256', kid: 'rsa-1' }, payload, KEYS.rsa.privateKey);
  const cases = [
    ['wrong iss', base(s, { iss: 'https://evil.example.test/realms/adv' })],
    ['iss with a trailing slash', base(s, { iss: `${ISS}/` })],
    ['iss as a list', base(s, { iss: [ISS] })],
    ['wrong aud and wrong azp', base(s, { aud: 'other', azp: 'other-client' })],
    ['aud and azp missing', (() => { const p = base(s); delete p.aud; delete p.azp; return p; })()],
    ['expired', base(s, { exp: nowS() - 5 })],
    ['exp missing', (() => { const p = base(s); delete p.exp; return p; })()],
    ['exp as a string', base(s, { exp: String(nowS() + 300) })],
    // The JSON text carries 1e400 (it parses to Infinity); JSON.stringify of Infinity would write null instead.
    ['exp as a number that overflows to Infinity', Buffer.from(JSON.stringify(base(s)).replace(/"exp":\d+/, '"exp":1e400'))],
    ['nbf in the future', base(s, { nbf: nowS() + 120 })],
    ['nbf as a string', base(s, { nbf: '0' })],
    ['iat in the future', base(s, { iat: nowS() + 120 })],
    ['sub missing', (() => { const p = base(s); delete p.sub; return p; })()],
    ['sub empty', base('')],
    ['sub a number', base(12345)],
    ['sub an object', base({ id: s })],
    ['sub a list', base([s])],
    ['sub too long', base('x'.repeat(10_000))],
  ];
  for (const [name, payload] of cases) await assertNoIdentity(name, ORIGIN, bearer(signed(payload)));
});

test('[S1-T] a required claim must be an own property of the payload (toString, hasOwnProperty, valueOf, constructor); control: present as own properties', async () => {
  labReady();
  resetAdv();
  const all = { toString: 'x', hasOwnProperty: 'z', valueOf: 'w' };
  const s = sub('req');
  const control = jws({ alg: 'RS256', kid: 'rsa-1' }, base(s, { ...all, email: `${s}@mail.example.test` }), KEYS.rsa.privateKey);
  const ok = await send(REQUIRED, '/dom/probe', { headers: { ...NAV, ...bearer(control) } });
  assert.equal(ok.status, 200, `control (every required claim present): ${ok.status} ${ok.text.slice(0, 120)}`);
  for (const missing of Object.keys(all)) {
    const who = sub('req');
    const claims = { ...all, email: `${who}@mail.example.test` };
    delete claims[missing];
    await assertNoIdentity(`required "${missing}" only inherited`, REQUIRED, bearer(jws({ alg: 'RS256', kid: 'rsa-1' }, base(who, claims), KEYS.rsa.privateKey)));
  }
  // A required "constructor" is inherited by every payload: a token without it as its own property gives no identity.
  const ctor = sub('ctor');
  await assertNoIdentity('required "constructor" only inherited', REQ_CTOR, bearer(jws({ alg: 'RS256', kid: 'rsa-1' }, base(ctor, { email: `${ctor}@mail.example.test` }), KEYS.rsa.privateKey)));
});

test('[S1-T] one token in one field: two Authorization fields, two tokens joined, another scheme, the token in the other headers (Authorization configured)', async () => {
  labReady();
  resetAdv();
  const a = token(sub('dup-a'));
  const b = token(sub('dup-b'));
  const url = new URL(ORIGIN);
  // Two physical Authorization fields: written on the socket (Node's client would join them).
  const twoFields = await new Promise((resolve) => {
    const socket = connect(Number(url.port), url.hostname, () => {
      socket.write(`GET /dom/probe HTTP/1.1\r\nHost: ${url.host}\r\nSec-Fetch-Site: none\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nAuthorization: Bearer ${a}\r\nAuthorization: Bearer ${b}\r\nConnection: close\r\n\r\n`);
    });
    const chunks = [];
    socket.on('data', (d) => chunks.push(d));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
  const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(twoFields)?.[1] ?? 0);
  assert.notEqual(status, 200, `two Authorization fields were served (${status})`);
  assert.ok(!/__Host-luxel_session=[A-Za-z0-9_-]{43};/.test(twoFields), 'two Authorization fields: a session cookie');
  for (const [name, headers] of [
    ['two tokens joined by a comma', { Authorization: `Bearer ${a}, Bearer ${b}` }],
    ['two tokens joined by a space', { Authorization: `Bearer ${a} ${b}` }],
    ['scheme Basic', { Authorization: `Basic ${Buffer.from(`u:${a}`).toString('base64')}` }],
    ['scheme Token', { Authorization: `Token ${a}` }],
    ['no scheme', { Authorization: a }],
    ['the token in X-Forwarded-Access-Token only', { 'X-Forwarded-Access-Token': a }],
    ['the token in Cf-Access-Jwt-Assertion only', { 'Cf-Access-Jwt-Assertion': a }],
    ['the token in a cookie only', { Cookie: `token=${a}; access_token=${a}` }],
    ['the token in the query only', {}],
  ]) await assertNoIdentity(name, ORIGIN, headers, name.includes('query') ? { path: `/dom/probe?access_token=${a}` } : {});
});

test('[S1-T] with tokenHeader x-forwarded-access-token: a valid token in Authorization gives no identity; control: in the configured header', async () => {
  labReady();
  resetAdv();
  const t = token(sub('oauth2'));
  const ok = await send(OAUTH2, '/dom/probe', { headers: { ...NAV, 'X-Forwarded-Access-Token': t } });
  assert.equal(ok.status, 200, `control: ${ok.status}`);
  await assertNoIdentity('Authorization instead of the configured header', OAUTH2, bearer(token(sub('oauth2-wrong'))));
  await assertNoIdentity('Bearer prefix in the configured header', OAUTH2, { 'X-Forwarded-Access-Token': `Bearer ${token(sub('oauth2-bearer'))}` });
});

test('[S1-T] two different subjects never share a binding: a session of one subject is never served to a token of another, even when their strings collapse to the same bytes', async () => {
  labReady();
  resetAdv();
  const signedRaw = (jsonText) => jws({ alg: 'RS256', kid: 'rsa-1' }, Buffer.from(jsonText, 'utf8'), KEYS.rsa.privateKey);
  const rest = `"iss":${JSON.stringify(ISS)},"aud":"account","azp":"luxel-pilot","iat":${nowS() - 5},"exp":${nowS() + 300}`;
  const pairs = [
    ['U+FFFD vs a lone surrogate', `{"sub":"�-adv",${rest}}`, `{"sub":"\\ud800-adv",${rest}}`],
    ['U+FFFD vs malformed UTF-8 bytes', `{"sub":"�-adv2",${rest}}`, null],
    ['a name vs the same name with a trailing NUL', `{"sub":"alice-nul",${rest}}`, `{"sub":"alice-nul\\u0000",${rest}}`],
    ['NFC vs NFD of the same text', `{"sub":"café-adv",${rest}}`, `{"sub":"café-adv",${rest}}`],
    ['the same subject, another issuer-looking prefix', `{"sub":"bob-adv",${rest}}`, `{"sub":"${ISS}\\nbob-adv",${rest}}`],
  ];
  for (const [name, firstText, secondText] of pairs) {
    for (const o of [ORIGIN, MEMORY]) {
      const first = signedRaw(firstText);
      const page = await send(o, '/dom/probe', { headers: { ...NAV, ...bearer(first) } });
      if (page.status !== 200 || !sessionCookie(page)) continue; // the first subject itself was refused: nothing to share
      const cookie = sessionCookie(page);
      let second;
      if (secondText === null) {
        // The same JSON with the U+FFFD bytes (EF BF BD) replaced by an invalid byte (FF).
        const bytes = Buffer.from(firstText, 'utf8');
        const at = bytes.indexOf(Buffer.from([0xef, 0xbf, 0xbd]));
        second = jws({ alg: 'RS256', kid: 'rsa-1' }, Buffer.concat([bytes.subarray(0, at), Buffer.from([0xff]), bytes.subarray(at + 3)]), KEYS.rsa.privateKey);
      } else second = signedRaw(secondText);
      const r = await send(o, '/dom/probe', { headers: { ...NAV, ...bearer(second), Cookie: cookie } });
      assert.ok(!(r.status === 200 && sessionCookie(r) === undefined), `${name}: the session of the first subject was served to the second (${r.status})`);
      const firstData = /secret-kc-[^<"]*/.exec(page.text)?.[0];
      assert.ok(firstData, `${name}: control, the first subject's page holds its data`);
      assert.ok(!r.text.includes(firstData), `${name}: the second subject received the first subject's data (${r.status})`);
    }
  }
  // Control: the same subject renewed is served its session without a new one.
  const s = sub('same');
  const page = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(token(s)) } });
  const again = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(token(s, { claims: { jti: randomUUID() } })), Cookie: sessionCookie(page) } });
  assert.equal(again.status, 200);
  assert.equal(sessionCookie(again), undefined, 'control: the same session');
});

test('[S1-T] a key replaced under the same kid after a token was verified (and cached): the old token gives no identity any more; control: a token of the new key does', async () => {
  labReady();
  resetAdv();
  try {
    const who = sub('cached');
    const old = token(who);
    const s = await signIn(ORIGIN, who, old);
    const again = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(old), Cookie: s.cookie } });
    assert.equal(again.status, 200, 'cached and served');
    await retireKey(ORIGIN);
    const after = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(old), Cookie: s.cookie } });
    assert.notEqual(after.status, 200, `the cached token of the replaced key was served (${after.status})`);
    assert.ok(!after.text.includes('secret-'), 'no data');
    await assertNoIdentity('the old token without a session after the rotation', ORIGIN, bearer(old));
    const fresh = token(sub('new-key'), { key: KEYS.rsaNext.privateKey });
    const ok = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(fresh) } });
    assert.equal(ok.status, 200, `control: the new key's token (${ok.status})`);
  } finally {
    resetAdv();
    await healKeySet(ORIGIN);
  }
});

test('[S1-T] the exported verifier: a token that expires while its key is looked up is refused (S1f-3); control: one that does not is accepted', async () => {
  labReady();
  const clock = { now: 1_900_000_000_000 };
  const rsaPublic = KEYS.rsa.publicKey;
  let slowNext = false;
  const keys = {
    async key(kid, alg) {
      if (slowNext) clock.now += 400_000;
      return kid === 'rsa-1' && alg === 'RS256' ? { ok: true, key: rsaPublic, until: clock.now + 3_600_000 } : { ok: false, reason: 'kid' };
    },
    async available() {
      return true;
    },
  };
  const verifier = createJwtVerifier({ issuer: ISS, audience: ['account'], authorizedParty: [], algorithms: ['RS256'], clockSkewSeconds: 0, requiredClaims: [], keys, now: () => clock.now });
  const t = jws({ alg: 'RS256', kid: 'rsa-1' }, { iss: ISS, sub: 'v', aud: 'account', iat: clock.now / 1000 - 5, exp: clock.now / 1000 + 300 }, KEYS.rsa.privateKey);
  const first = await verifier.verify(t);
  assert.equal(first.ok, true, `control: ${JSON.stringify(first)}`);
  slowNext = true;
  const second = await verifier.verify(t);
  assert.equal(second.ok, false, 'a token that expired during the key lookup was accepted (cache hit)');
  const t2 = jws({ alg: 'RS256', kid: 'rsa-1' }, { iss: ISS, sub: 'v2', aud: 'account', iat: clock.now / 1000 - 5, exp: clock.now / 1000 + 300 }, KEYS.rsa.privateKey);
  const third = await verifier.verify(t2);
  assert.equal(third.ok, false, 'a token that expired during the key lookup was accepted (first verification)');
});

test('[S1-T] the app cannot change verified claims for a later request: a mapping that mutates the claims changes neither this request\'s nor the next one\'s', async () => {
  labReady();
  resetAdv();
  const who = sub('mutate');
  const t = token(who, { claims: { groups: ['staff'] } });
  adv().mutate = true;
  const first = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(t) } });
  assert.equal(first.status, 200, `${first.status}`);
  assert.ok(first.text.includes('groups=[&quot;staff&quot;]') || first.text.includes('groups=["staff"]'), `the claims of this request changed: ${/groups=[^<]*/.exec(first.text)?.[0]}`);
  adv().mutate = false;
  // The same token again, without a session: the mapping runs on the claims the verifier gives (a cache hit).
  const second = await send(ORIGIN, '/dom/probe', { headers: { ...NAV, ...bearer(t) } });
  assert.equal(second.status, 200);
  assert.ok(second.text.includes('groups=[&quot;staff&quot;]') || second.text.includes('groups=["staff"]'), `the claims of a later request changed: ${/groups=[^<]*/.exec(second.text)?.[0]}`);
  const s = sessionCookie(second);
  const third = await send(ORIGIN, '/_luxel/view/probe', { headers: { ...api(ORIGIN), ...bearer(t), Cookie: s } });
  assert.equal(third.status, 200);
  assert.ok(third.text.includes('groups=[\\"staff\\"]'), `the claims of a later state changed: ${/groups=[^,}]*/.exec(third.text)?.[0]}`);
  resetAdv();
});
