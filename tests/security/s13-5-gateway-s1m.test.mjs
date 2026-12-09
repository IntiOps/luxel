// Sprint 13.5, S1 blind review S1m (ADR-065 §18), under the owner's boundary of 2026-12-04 (ADR-065 §13):
//   1. an event result holding a credential is never stored, so a replay with a renewed token (sharing no segment
//      with the first) cannot give it back; a stored result holding anything JWT-shaped is refused on replay;
//   2. an open whose answer was lost and that lands AFTER its undo is refused (the undo leaves a tombstone): the gate's
//      signed-in open and a visitor open; the memory store and the PostgreSQL store's statements;
//   3. a body refused for holding the request's credential keeps the page's security headers (CSP, Trusted Types);
//   4. the revocation counters are bounded: an idle counter of a user with no session is dropped, and an open that
//      read it is then refused (its value never comes back).
// Part A on the built code; Part B through luxel-host on the fixture app with a screen added here.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { startHost } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createGatewayIdentity, parseIdentityConfig } from '../../packages/gateway/dist/src/identity.js';
import { createMemorySessionStore, newSessionId } from '../../packages/gateway/dist/src/session-store.js';
import { createRateLimiter } from '../../packages/gateway/dist/src/support.js';
import { parseViewKeys } from '../../packages/gateway/dist/src/view-token.js';
import { createPgSessionStore } from '../../packages/postgres/dist/src/index.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer, startMemorySessionBackend } from './hosts/identity-kit.mjs';

/* ── Part A: an open that lands after its undo ────────────────────────────────────────────────── */

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ISS_A = 'https://sso.example.test/realms/acme';
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const signedA = (payload) => {
  const input = `${b64({ alg: 'RS256', kid: 'rsa-1' })}.${b64(payload)}`;
  return `${input}.${sign('sha256', Buffer.from(input), rsa.privateKey).toString('base64url')}`;
};
const CLOCK0 = 1_900_000_000_000;

/** A store whose `rotate` can lose its answer BEFORE the backend inserts (the insert is left pending). */
function lateStore(inner) {
  const state = { loseAnswer: false, pending: null };
  const store = {
    kind: inner.kind,
    shared: inner.shared,
    // S1u (ADR-065 §24): the read's options are passed through (a provisional session is read only by its own request).
    resolve: (id, options) => inner.resolve(id, options),
    createAnonymous: (o) => inner.createAnonymous(o),
    async rotate(previous, principal, options) {
      if (state.loseAnswer) {
        state.loseAnswer = false;
        // The client gave up (a timeout); the backend has not inserted yet and will, later.
        state.pending = () => inner.rotate(previous, principal, options);
        throw new Error('session delegate: open timed out');
      }
      return inner.rotate(previous, principal, options);
    },
    logout: (id) => inner.logout(id),
    revokeUser: (u) => inner.revokeUser(u),
    purgeExpired: (at) => inner.purgeExpired(at),
    ...(inner.revocationEpoch ? { revocationEpoch: (u) => inner.revocationEpoch(u) } : {}),
    ...(inner.abandon ? { abandon: (id) => inner.abandon(id) } : {}),
    // ADR-065 §24 (M-OPEN): the gate's opens are provisional; the store's confirm is passed through.
    ...(inner.confirm ? { confirm: (id) => inner.confirm(id) } : {}),
  };
  return { store, state };
}

async function gateWith(inner) {
  const clock = { now: CLOCK0 };
  const { store, state } = lateStore(inner);
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS_A, authorizedParty: 'luxel-pilot', jwksUrl: 'https://sso.example.test/jwks' }, { production: false }),
    store,
    principal: (c) => ({ userId: `u:${String(c.sub)}` }),
    logger: () => {},
    fetch: async () => new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }] }), { status: 200 }),
    now: () => clock.now,
    establishLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  });
  await identity.warm();
  const token = () => signedA({ iss: ISS_A, sub: 'alice', aud: 'account', azp: 'luxel-pilot', iat: clock.now / 1000 - 5, exp: clock.now / 1000 + 300 });
  const req = (headers) => ({ headers, rawHeaders: Object.entries(headers).flat() });
  return { identity, state, token, req };
}

test('S1m blocker 2 (gate, memory): an open whose answer is lost before the insert, and that lands after the undo, is refused: no session; control: an open that answers is kept', async () => {
  const map = new Map();
  const inner = createMemorySessionStore({ map, now: () => CLOCK0 });
  const s = await gateWith(inner);
  const control = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }), { establish: true });
  assert.ok(control.ok && control.session, 'control: admitted');
  await inner.revokeUser('u:alice');
  s.state.loseAnswer = true;
  await assert.rejects(s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }), { establish: true }), /timed out/);
  assert.ok(s.state.pending, 'an open is still pending in the backend');
  await assert.rejects(s.state.pending(), /abandoned|already open/, 'the late insert is refused');
  assert.equal([...map.values()].filter((r) => r.principal?.userId === 'u:alice').length, 0, 'no session of the user');
});

test('S1m blocker 2 (visitor): a visitor open whose answer is lost before the insert, and that lands after the undo, is refused; control: an open that answers is handed on', async () => {
  const inner = createMemorySessionStore({ map: new Map(), now: () => CLOCK0 });
  const g = { lose: false, pending: null, chosen: null };
  const gateway = createGateway({
    views: [{ viewId: 'pub', public: true, load: async () => ({ stateVersion: 1, zones: {} }), handleEvent: async () => ({ ok: true, stateVersion: 1, ops: [], replayed: false }) }],
    manifests: () => ({ vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'pub', title: 'pub', requires: [], optional: [], trustDomain: 'app', dataClass: 'internal', zones: [], events: [], addresses: [] }),
    resolveSession: () => null,
    startSession: async (options) => {
      g.chosen = options?.id;
      if (g.lose) {
        g.lose = false;
        g.pending = () => inner.createAnonymous(options);
        throw new Error('session delegate: open timed out');
      }
      const record = await inner.createAnonymous(options);
      return { session: { id: record.id, userId: null, csrfToken: record.csrfToken }, setCookie: `sid=${record.id}` };
    },
    endSession: async (session) => inner.logout(session.id),
    abandonSession: async (session) => inner.abandon(session.id),
    // ADR-065 §24 (M-OPEN): a visitor open under the identity hooks is provisional and confirmed when delivered.
    confirmSession: async (session) => inner.confirm(session.id),
    // The deadline of a provisional open is judged by the store's clock: the gateway is given the same one.
    now: () => CLOCK0,
    sessionLive: async () => true,
    sessionsFrozen: () => false,
    viewKeys: parseViewKeys(`u1:${Buffer.alloc(32, 9).toString('base64')}`),
    viewTokenTtlMs: 900_000,
    buildId: () => 'b',
    rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
    sessionStartLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
    logger: () => {},
  });
  const vreq = () => ({ headers: {}, rawHeaders: [], socket: { remoteAddress: '203.0.113.9' } });
  const control = await gateway.pageSession(undefined, ['pub'], null, undefined, vreq());
  // S1u (ADR-065 §24): the open is provisional until its response confirms it: read as its own request reads it.
  assert.ok(control?.session?.id && (await inner.resolve(control.session.id, { provisional: true })), 'control: handed on and kept');
  g.lose = true;
  await assert.rejects(gateway.pageSession(undefined, ['pub'], null, undefined, vreq()), /timed out/);
  await assert.rejects(g.pending(), /abandoned|already open/, 'the late insert is refused');
  assert.equal(await inner.resolve(g.chosen), null, 'no session under the chosen id');
});

test('S1m major 4 (memory): an idle counter of a user with no session is dropped by purge; an open that read it is then refused and a new read gives a new value; control: a user with a session keeps it', async () => {
  const clock = { now: CLOCK0 };
  const store = createMemorySessionStore({ map: new Map(), now: () => clock.now, lifetimes: { authenticatedMs: 3_600_000 } });
  const idle = await store.revocationEpoch('u:idle');
  const holding = await store.revocationEpoch('u:holding');
  await store.rotate(null, { userId: 'u:holding' }, { revocationEpoch: holding });
  clock.now += 600_001;
  await store.purgeExpired();
  await assert.rejects(store.rotate(null, { userId: 'u:idle' }, { revocationEpoch: idle }), (e) => e?.name === 'SessionRevokedError', 'an open that read the dropped counter is refused');
  const again = await store.revocationEpoch('u:idle');
  assert.notEqual(again, idle, 'the dropped value never comes back');
  assert.ok(await store.rotate(null, { userId: 'u:idle' }, { revocationEpoch: again }), 'a fresh read opens');
  assert.equal(await store.revocationEpoch('u:holding'), holding, 'control: kept while the user has a session');
});

/** A fake pg pool for the PostgreSQL store's statements in this file (no concurrency needed here). */
function fakePg() {
  const sessions = new Map();
  const counters = new Map();
  let sequence = 0;
  const pool = {
    async query(text, values = []) {
      const sql = text.replace(/\s+/g, ' ').trim();
      if (/^SELECT pg_advisory|^CREATE|^-- |^BEGIN|^COMMIT|^ROLLBACK/.test(sql)) return { rows: [], rowCount: 0 };
      if (/_revocation \(user_id, epoch, touched_at\) VALUES \(\$1, nextval\(\S+\), \$2\) ON CONFLICT \(user_id\) DO NOTHING/.test(sql)) {
        if (!counters.has(values[0])) counters.set(values[0], { epoch: ++sequence, touched: values[1] });
        return { rows: [], rowCount: 1 };
      }
      if (/^SELECT epoch FROM \S+_revocation WHERE user_id = \$1$/.test(sql)) {
        const row = counters.get(values[0]);
        return row ? { rows: [{ epoch: String(row.epoch) }], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (/_revocation \(user_id, epoch, touched_at\) VALUES \(\$1, nextval\(\S+\), \$2\) ON CONFLICT \(user_id\) DO UPDATE SET epoch = nextval/.test(sql)) {
        counters.set(values[0], { epoch: ++sequence, touched: values[1] });
        return { rows: [], rowCount: 1 };
      }
      if (/^WITH gone AS \(DELETE FROM \S+ WHERE id_hash = \$7\) INSERT INTO/.test(sql)) {
        // ADR-065 §24 (M-OPEN): the tenth value is the deadline of a provisional open (null: an ordinary session).
        // 0.2.0-beta.1 (B4): the twelfth value is its purge deadline (null: an ordinary session).
        const [hash, userId, roles, displayName, createdAt, expiresAt, replaced, identityKey, condition, pendingUntil, , pendingPurgeAt, sealedUntil] = values;
        if (replaced) sessions.delete(replaced);
        if (condition !== null && condition !== undefined && String(counters.get(userId)?.epoch) !== String(condition)) return { rows: [], rowCount: 0 };
        if (sessions.has(hash)) throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
        sessions.set(hash, { id_hash: hash, user_id: userId, roles, display_name: displayName, created_at: createdAt, expires_at: expiresAt, identity_key: identityKey, abandoned: false, pending_until: pendingUntil ?? null, pending_purge_at: pendingPurgeAt ?? null, sealed_until: sealedUntil ?? null });
        return { rows: [], rowCount: 1 };
      }
      if (/^INSERT INTO \S+ \(id_hash, user_id, roles, display_name, created_at, expires_at, identity_key, abandoned\) VALUES/.test(sql)) {
        sessions.set(values[0], { id_hash: values[0], user_id: null, roles: null, display_name: null, created_at: values[1], expires_at: values[2], identity_key: null, abandoned: true });
        return { rows: [], rowCount: 1 };
      }
      if (/^SELECT \* FROM \S+ WHERE id_hash = \$1 AND expires_at > \$2( AND NOT abandoned)?( AND (\(pending_until IS NULL OR pending_until > \$2\) AND \(sealed_until IS NULL OR sealed_until > \$2\)|pending_until IS NULL AND sealed_until IS NULL))?$/.test(sql)) {
        // Only the opening request can read a provisional or sealed session before its deadline (ADR-065 §24, §26).
        const row = sessions.get(values[0]);
        const provisional = row && row.pending_until !== null && row.pending_until !== undefined;
        const sealed = row && row.sealed_until !== null && row.sealed_until !== undefined;
        const ordinary = / AND pending_until IS NULL AND sealed_until IS NULL$/.test(sql);
        const at = Number(values[1]);
        const live = row && Number(row.expires_at) > at && (!/NOT abandoned/.test(sql) || !row.abandoned)
          && (!provisional || (!ordinary && Number(row.pending_until) > at))
          && (!sealed || (!ordinary && Number(row.sealed_until) > at));
        return live ? { rows: [row], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (/^DELETE FROM \S+ WHERE user_id = \$1$/.test(sql)) {
        let n = 0;
        for (const [h, r] of sessions) if (r.user_id === values[0]) n += Number(sessions.delete(h));
        return { rows: [], rowCount: n };
      }
      if (/^DELETE FROM \S+ WHERE id_hash = \$1$/.test(sql)) return { rows: [], rowCount: Number(sessions.delete(values[0])) };
      const purge = /^DELETE FROM \S+ WHERE expires_at <= \$1( OR pending_until <= \$1)?( OR unused_until <= \$1)?$/.test(sql);
      // 0.2.0-beta.1 (B4): the purge of 0.2.0-beta.1 judges a provisional row by its purge deadline (its deadline plus
      // twice the opener's clock margin; for a row without one, its unused mark, then its deadline).
      const purgeBySkew = /^DELETE FROM \S+ WHERE expires_at <= \$1 OR \(pending_until IS NOT NULL AND COALESCE\(pending_purge_at, unused_until, pending_until\) <= \$1\) OR unused_until <= \$1$/.test(sql);
      if (purge || purgeBySkew) {
        // ADR-065 §24 (M-OPEN): the purge also removes a provisional session past its deadline (a tombstone has none).
        // Sprint 12.6, E6: and a session opened for a request and never read since its confirmation, past its bound.
        let n = 0;
        for (const [h, r] of sessions) {
          const provisional = r.pending_until !== null && r.pending_until !== undefined;
          const unused = r.unused_until !== null && r.unused_until !== undefined;
          const purgeAt = purgeBySkew ? (r.pending_purge_at ?? r.unused_until ?? r.pending_until) : r.pending_until;
          if (Number(r.expires_at) <= Number(values[0]) || (provisional && Number(purgeAt) <= Number(values[0])) || (unused && Number(r.unused_until) <= Number(values[0]))) n += Number(sessions.delete(h));
        }
        return { rows: [], rowCount: n };
      }
      if (/^DELETE FROM \S+_revocation r WHERE r.touched_at <= \$1 AND NOT EXISTS/.test(sql)) {
        let n = 0;
        for (const [user, row] of counters) if (row.touched <= Number(values[0]) && ![...sessions.values()].some((s) => s.user_id === user)) n += Number(counters.delete(user));
        return { rows: [], rowCount: n };
      }
      throw new Error(`fake pg: unexpected statement ${sql.slice(0, 90)}`);
    },
    connect: async () => ({ query: (t, v) => pool.query(t, v), release() {} }),
  };
  return { pool, sessions, counters };
}

test('B3 fake pool: only the opener reads a confirmed sealed session before its deadline', async () => {
  const pg = fakePg();
  let now = 1_900_000_000_000;
  const pendingUntil = now + 1_000;
  const store = createPgSessionStore({ pool: pg.pool, now: () => now });
  const { id } = await store.createAnonymous({ pendingUntil, sealed: true });
  const [row] = pg.sessions.values();
  row.pending_until = null; // The session's confirmation cleared the provisional deadline.
  assert.equal(await store.resolve(id), null, 'the ordinary read excludes the sealed session');
  assert.equal(row.sealed_until, pendingUntil, 'the insert retained the seal deadline');
  assert.ok(await store.resolve(id, { provisional: true }), 'the opener can still read it');
  now = pendingUntil;
  assert.equal(await store.resolve(id, { provisional: true }), null, 'the opener sees nothing at the seal deadline');
});

test('S1m blocker 2 + major 4 (PostgreSQL statements): an abandoned id refuses its late insert (a tombstone row, the primary key); an idle counter is removed and its value never returns; controls', async () => {
  const clock = { now: CLOCK0 };
  const pg = fakePg();
  const store = createPgSessionStore({ pool: pg.pool, now: () => clock.now });
  const epoch = await store.revocationEpoch('u:pg');
  const id = newSessionId();
  await store.abandon(id);
  await assert.rejects(store.rotate(null, { userId: 'u:pg' }, { id, revocationEpoch: epoch }), /abandoned/, 'the late open under the abandoned id is refused');
  assert.equal(await store.resolve(id), null, 'the tombstone is no session');
  const opened = await store.rotate(null, { userId: 'u:pg' }, { id: newSessionId(), revocationEpoch: epoch });
  assert.ok(await store.resolve(opened.id), 'control: another id opens');
  await store.abandon(opened.id);
  assert.equal(await store.resolve(opened.id), null, 'an abandon after the open ends the session');
  // Retention: the user has no live session (the tombstones carry no user), the counter is idle for 10 minutes.
  const idle = await store.revocationEpoch('u:idle');
  clock.now += 600_001;
  await store.purgeExpired();
  assert.equal(pg.counters.has('u:idle'), false, 'the idle counter is removed');
  await assert.rejects(store.rotate(null, { userId: 'u:idle' }, { revocationEpoch: idle }), (e) => e?.name === 'SessionRevokedError');
  assert.notEqual(await store.revocationEpoch('u:idle'), idle, 'a new value');
});

/* ── Part B: luxel-host ───────────────────────────────────────────────────────────────────────── */

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1m');
const ISS = 'https://sso.example.test/realms/s1m';
const SECRET = 'test-backend-secret-0123456789abcdef-s1m-0123456789';
const keys = makeKeys();
const issued = new Set();
const now = () => Math.floor(Date.now() / 1000);
/** RS256 (kid rsa-1) or ES256 (kid ec-1): a renewal by the other key shares no segment with the first token. */
function token(sub, { ec = false } = {}) {
  const t = ec
    ? signJwt({ alg: 'ES256', typ: 'at+jwt', kid: 'ec-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: now() - 3, exp: now() + 600, renewed: true }, keys.ec.privateKey)
    : signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: now() - 5, exp: now() + 300 }, keys.rsa.privateKey);
  issued.add(t);
  return t;
}

const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
import { sharedNote } from './shared-note.mjs';
// Stage S1-A: the bundled memory store (identity-kit, startMemorySessionBackend); a delegated one is refused (LUXEL-M002).
export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: 'User' });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore({ snapshot: () => {
  const before = { ...sharedNote };
  return () => Object.assign(sharedNote, before);
} });
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
const ECHO = `import { allow, input, screen, text } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';
const s = screen({ state: { line: text() } });
const tokenOf = (ctx: { session: { identity?: { token: string } } }) => ctx.session.identity?.token ?? 'no-identity';
export default s.define({ subject: 'none',
  route: { loginView: login },
  lockScope: 'user',
  load: s.load(allow(['user']), async (ctx) => ctx.snapshot(1, { line: ctx.session.userId.startsWith('kc-echo') ? 'token ' + tokenOf(ctx) : 'plain' })),
  events: {
    go: s.event({ target: 'own', policy: allow(['user']), inputs: { note: input({ maxLength: 40, required: true }) } }, async (_input, ctx) => ctx.reject('VALIDATION', 'your token is ' + tokenOf(ctx))),
  },
  view: ({ state, events }) => (
    <View title="Echo" dataClass="internal">
      <Text id="line" bind={state.line} />
      <Stack as="form">
        <Field for={events.go.inputs.note} label="Note" />
        <Action id="go" event={events.go} status="result">Go</Action>
        <Status id="result" />
      </Stack>
    </View>
  ),
});
`;

const SHARED = `import { allow, input, screen, text } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
import { sharedNote } from '../../server/shared-note.mjs';
import login from './login.screen.js';
const s = screen({ state: { line: text() } });
export default s.define({ subject: 'none',
  route: { loginView: login },
  lockScope: 'view',
  load: s.load(allow(['user']), async (ctx) => {
    const identity = ctx.session.identity;
    const line = identity?.subject === 'h1-read-token' ? identity.token
      : identity?.subject === 'h1-read-signature' ? identity.token.split('.')[2] ?? ''
      : sharedNote.line;
    return ctx.snapshot(sharedNote.version, { line });
  }),
  events: {
    save: s.event({ target: 'own', policy: allow(['user']), inputs: { part: input({ maxLength: 16, required: true }) } }, async ({ part }, ctx) => {
      const token = ctx.session.identity?.token ?? '';
      const [header, payload, signature] = token.split('.');
      const values: Record<string, string | undefined> = { header, payload, signature, token, plain: 'plain note' };
      const line = Object.hasOwn(values, part) ? values[part] : undefined;
      if (!line) return ctx.reject('VALIDATION', 'Unknown part');
      sharedNote.line = line;
      sharedNote.version += 1;
      return ctx.update({ line });
    }),
  },
  view: ({ state, events }) => (
    <View title="Shared note" dataClass="internal">
      <Text id="line" bind={state.line} />
      <Stack as="form">
        <Field for={events.save.inputs.part} label="Part" />
        <Action id="save" event={events.save} status="result">Save</Action>
        <Status id="result" />
      </Stack>
    </View>
  ),
});
`;

const logs = [];
const original = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
const capture = (stream) => (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  if (text.startsWith('{"ts":') || text.startsWith('{"access":')) {
    logs.push(text);
    return true;
  }
  return original[stream](chunk, ...rest);
};
let app;
let baseConfig;
let jwks;
let backend;
let echoManifest;
let sharedManifest;
let sharedNote;
let origin;
const env = {};
const hosts = [];
let buildFailure = null;

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_TEST_SESSION_SECRET', 'LUXEL_ENV', 'LUXEL_STREAM']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `s1m:${Buffer.alloc(32, 4).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  delete process.env.LUXEL_ENV;
  delete process.env.LUXEL_STREAM;
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1'), jwk(keys.ec.publicKey, 'ec-1')]);
  backend = await startMemorySessionBackend();
  process.env.LUXEL_TEST_SESSION_BACKEND = backend.url;
  process.env.LUXEL_TEST_SESSION_SECRET = SECRET;
  mkdirSync(TMP, { recursive: true });
  app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  const identityTs = `identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks' },`;
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  ${identityTs}`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  const sharedFile = join(app, 'server', 'shared-note.mjs');
  writeFileSync(sharedFile, "export const sharedNote = { line: 'initial note', version: 1 };\n");
  writeFileSync(join(app, 'src', 'screens', 'echo.screen.tsx'), ECHO);
  writeFileSync(join(app, 'src', 'screens', 'shared.screen.tsx'), SHARED);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  if (run.status !== 0) {
    buildFailure = `${run.stdout}\n${run.stderr}`;
    return;
  }
  baseConfig = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  echoManifest = JSON.parse(readFileSync(join(app, baseConfig.views.echo.manifest), 'utf8'));
  sharedManifest = JSON.parse(readFileSync(join(app, baseConfig.views.shared.manifest), 'utf8'));
  ({ sharedNote } = await import(pathToFileURL(sharedFile).href));
  process.stdout.write = capture('out');
  process.stderr.write = capture('err');
  const file = join(app, 'luxel.config.main.json');
  writeFileSync(file, JSON.stringify({ ...baseConfig, identity: { ...baseConfig.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
  const started = await startHost(file, 0);
  hosts.push(started);
  origin = `http://127.0.0.1:${started.port}`;
});
after(async () => {
  process.stdout.write = original.out;
  process.stderr.write = original.err;
  for (const h of hosts) await h.close();
  await jwks?.close();
  await backend?.close();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

const api = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
const nav = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
function assertNoToken(name, text) {
  for (const t of issued) {
    assert.ok(!text.includes(t), `${name}: a token`);
    for (const part of t.split('.')) assert.ok(!text.includes(part), `${name}: a token segment`);
  }
}

test('S1m major 3 (host): a page refused for holding the token keeps the page security headers (CSP, Trusted Types, framing); control: the same headers as a sent page', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  const control = await send(origin, '/dom/echo', { headers: { ...nav, Authorization: `Bearer ${token('plain-user')}` } });
  assert.equal(control.status, 200);
  const csp = control.headers['content-security-policy'];
  assert.match(String(csp), /require-trusted-types-for 'script'/, 'control: the page has its CSP');
  const refused = await send(origin, '/dom/echo', { headers: { ...nav, Authorization: `Bearer ${token('echo-headers')}` } });
  assert.equal(refused.status, 500);
  assertNoToken('refused page', refused.text);
  assert.equal(refused.headers['content-security-policy'], csp, 'the same CSP on the refusal');
  for (const name of ['x-frame-options', 'referrer-policy', 'x-content-type-options', 'cross-origin-opener-policy']) {
    if (control.headers[name] !== undefined) assert.equal(refused.headers[name], control.headers[name], name);
  }
});

test('S1m blocker 1 (host): an event result holding the token is not stored, so a replay with a renewed token sharing no segment gets no token back; control: plain results are answered', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  const first = token('replayer');
  const renewed = token('replayer', { ec: true });
  for (const part of first.split('.')) assert.ok(!renewed.includes(part), 'the renewed token shares no segment with the first');
  const page = await send(origin, '/dom/echo', { headers: { ...nav, Authorization: `Bearer ${first}` } });
  assert.equal(page.status, 200, `the page: ${page.status}`);
  const cookie = sessionCookieOf(page);
  const state = await send(origin, '/_luxel/view/echo', { headers: { ...api(origin), Authorization: `Bearer ${first}`, Cookie: cookie } });
  assert.equal(state.status, 200);
  const view = JSON.parse(state.text);
  const eventId = randomUUID();
  const body = encodeEventRequest(echoManifest, { event: 'go', eventId, stateVersion: view.stateVersion, payload: { note: 'x' } });
  const headersFor = (t) => ({ ...api(origin), Authorization: `Bearer ${t}`, 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': state.headers['x-luxel-csrf'], Avt: view.viewToken });
  const answer = await send(origin, '/_luxel/event', { method: 'POST', body, headers: headersFor(first) });
  assert.equal(answer.status, 500, `first: ${answer.status}`);
  assertNoToken('first answer', answer.text);
  // The gateway renews the token (another key, another header): the same event is sent again (a retry).
  const replay = await send(origin, '/_luxel/event', { method: 'POST', body, headers: headersFor(renewed) });
  assertNoToken('replay', replay.text);
  assert.equal(replay.status, 500, `replay: ${replay.status} ${replay.text.slice(0, 120)}`);
  // Control: the session is still served with the renewed token (the plain page).
  const after2 = await send(origin, '/_luxel/view/echo', { headers: { ...api(origin), Authorization: `Bearer ${renewed}`, Cookie: cookie } });
  assert.equal(after2.status, 200, 'control: the renewed token keeps the session');
});

async function noteSession(sub) {
  assert.equal(buildFailure, null, buildFailure ?? '');
  const jwt = token(sub);
  const auth = { Authorization: `Bearer ${jwt}` };
  const page = await send(origin, '/dom/echo', { headers: { ...nav, ...auth } });
  assert.equal(page.status, 200, 'control: an ordinary page opens the session');
  const cookie = sessionCookieOf(page);
  assert.ok(cookie);
  return { jwt, headers: { ...auth, Cookie: cookie } };
}

const noteState = ({ headers }) => send(origin, '/_luxel/view/shared', { headers: { ...api(origin), ...headers } });
const notePage = ({ headers }) => send(origin, '/dom/shared', { headers: { ...nav, ...headers } });

async function saveNote(session, part) {
  const state = await noteState(session);
  assert.equal(state.status, 200);
  const { stateVersion, viewToken } = JSON.parse(state.text);
  const body = encodeEventRequest(sharedManifest, { event: 'save', eventId: randomUUID(), stateVersion, payload: { part } });
  return send(origin, '/_luxel/event', {
    method: 'POST',
    body,
    headers: { ...api(origin), ...session.headers, 'Content-Type': 'application/json', 'X-CSRF-Token': state.headers['x-luxel-csrf'], Avt: viewToken },
  });
}

test('H1 (host): public JWT segments commit through events and appear in another subject’s state and page', async (t) => {
  const alice = await noteSession('h1-alice');
  const bob = await noteSession('h1-bob');
  const [header, payload] = alice.jwt.split('.');
  const [bobHeader, bobPayload] = bob.jwt.split('.');
  assert.equal(header, bobHeader);
  assert.notEqual(payload, bobPayload);

  const control = await saveNote(alice, 'plain');
  assert.equal(control.status, 200, 'control: a plain write succeeds');
  assert.equal(sharedNote.line, 'plain note');
  for (const [part, expected] of [['header', header], ['payload', payload]]) {
    await t.test(part, async () => {
      const answer = await saveNote(alice, part);
      assert.equal(answer.status, 200, answer.text);
      assert.ok(answer.text.includes(expected), 'the event result contains the stored segment');
      assert.equal(sharedNote.line, expected, 'the write committed');
      for (const read of [noteState, notePage]) {
        const response = await read(bob);
        assert.equal(response.status, 200, read.name);
        assert.ok(response.text.includes(expected), `${read.name} shows the shared value`);
      }
    });
  }
});

test('H1 (host): events returning the requester’s token or signature answer 500 and roll back the shared write', async (t) => {
  const alice = await noteSession('h1-writer');
  assert.equal((await saveNote(alice, 'plain')).status, 200, 'control: a plain write succeeds');
  assert.equal(sharedNote.line, 'plain note');
  for (const part of ['token', 'signature']) {
    await t.test(part, async () => {
      const before = { ...sharedNote };
      const answer = await saveNote(alice, part);
      assert.equal(answer.status, 500);
      assertNoToken(part, answer.text);
      assert.deepEqual(sharedNote, before, 'no new value or version in the store');
    });
  }
});

test('H1 (host): state and page refuse the requester’s own token and signature', async (t) => {
  const plain = await noteSession('h1-plain');
  for (const read of [noteState, notePage]) {
    assert.equal((await read(plain)).status, 200, `control: ${read.name} serves ordinary data`);
  }
  for (const part of ['token', 'signature']) {
    await t.test(part, async () => {
      const reader = await noteSession(`h1-read-${part}`);
      for (const read of [noteState, notePage]) {
        const response = await read(reader);
        assert.equal(response.status, 500, read.name);
        assertNoToken(read.name, response.text);
      }
    });
  }
});
