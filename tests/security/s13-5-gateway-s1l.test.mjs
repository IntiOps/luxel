// Sprint 13.5, S1 blind review S1l (ADR-065 §17), under the owner's boundary of 2026-12-04 (ADR-065 §13):
//   1. after EVERY awaited call on the gate's opening path (the revocation counter, rotate, resolve) the credential and
//      the key set are asked again before the next call starts: the window is one call;
//   2. a PostgreSQL revocation that overlaps an open (paused between its steps) leaves no usable session: the
//      revocation is one transaction and the open is conditional on the counter, atomically (FOR SHARE);
//   3. a request with identity headers and no verified token runs no static form (a valid form token, not spent);
//   4. no response body carries the request's token: a page, a streamed page, a view's state, an event's answer;
//   5. Authorization is an unverified identity header when another header carries the token;
//   6. a visitor open answered under another id closes both ids.
// Part A on the built code (the gate, the gateway, the PostgreSQL store over a fake pool that models the statements,
// the row lock of a transaction and FOR SHARE). Part B: luxel-host on the fixture app with screens added here.
// Each refusal has its control.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createGatewayIdentity, parseIdentityConfig } from '../../packages/gateway/dist/src/identity.js';
import { createMemorySessionStore, SESSION_COOKIE } from '../../packages/gateway/dist/src/session-store.js';
import { createMemoryReplayGuard, createRateLimiter } from '../../packages/gateway/dist/src/support.js';
import { parseViewKeys } from '../../packages/gateway/dist/src/view-token.js';
import { createPgSessionStore } from '../../packages/postgres/dist/src/index.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer, startMemorySessionBackend, DEFERRED } from './hosts/identity-kit.mjs';

/* ── Part A: the gate ─────────────────────────────────────────────────────────────────────────── */

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ISS_A = 'https://sso.example.test/realms/acme';
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const signedA = (header, payload) => {
  const input = `${b64(header)}.${b64(payload)}`;
  return `${input}.${sign('sha256', Buffer.from(input), rsa.privateKey).toString('base64url')}`;
};

/** A store with a hook after each call the opening path makes (they run while the gate awaits that call). */
function hookedStore(inner) {
  const hooks = { epoch: null, rotate: null, resolve: null };
  const calls = [];
  const after = async (name, value) => {
    const hook = hooks[name];
    if (hook) {
      hooks[name] = null;
      await hook(value);
    }
    return value;
  };
  const store = {
    kind: inner.kind,
    shared: inner.shared,
    // S1u (ADR-065 §24): the read's options are passed through (a provisional session is read only by its own request).
    async resolve(id, options) {
      calls.push('resolve');
      return after('resolve', await inner.resolve(id, options));
    },
    createAnonymous: (options) => inner.createAnonymous(options),
    async rotate(previous, principal, options) {
      calls.push('rotate');
      return after('rotate', await inner.rotate(previous, principal, options));
    },
    async logout(id) {
      calls.push('logout');
      return inner.logout(id);
    },
    revokeUser: (userId) => inner.revokeUser(userId),
    async revocationEpoch(userId) {
      calls.push('epoch');
      return after('epoch', await inner.revocationEpoch(userId));
    },
    // S1m (ADR-065 §18): the gate undoes an open with abandon.
    async abandon(id) {
      calls.push('abandon');
      return inner.abandon(id);
    },
    // ADR-065 §24 (M-OPEN): the gate's opens are provisional; the store's confirm is passed through.
    confirm: (id) => inner.confirm(id),
    purgeExpired: (at) => inner.purgeExpired(at),
  };
  return { store, hooks, calls };
}

async function gateSetup({ tokenHeader, store: givenStore } = {}) {
  const clock = { now: 1_900_000_000_000 };
  const lines = [];
  const fetchState = { fail: false };
  const fakeFetch = async () => {
    if (fetchState.fail) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }] }), { status: 200 });
  };
  const map = new Map();
  const inner = givenStore ?? createMemorySessionStore({ map, now: () => clock.now });
  const { store, hooks, calls } = hookedStore(inner);
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS_A, authorizedParty: 'luxel-pilot', jwksUrl: 'https://sso.example.test/jwks', jwksMinRefreshSeconds: 1, ...(tokenHeader ? { tokenHeader } : {}) }, { production: false }),
    store,
    principal: (c) => ({ userId: `u:${String(c.sub)}` }),
    logger: (level, event, fields) => lines.push({ level, event, ...fields }),
    fetch: fakeFetch,
    now: () => clock.now,
    establishLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  });
  await identity.warm();
  const token = (extra = {}) => signedA({ alg: 'RS256', kid: 'rsa-1' }, { iss: ISS_A, sub: 'alice', aud: 'account', azp: 'luxel-pilot', iat: clock.now / 1000 - 5, exp: clock.now / 1000 + 300, ...extra });
  const req = (headers) => ({ headers, rawHeaders: Object.entries(headers).flat() });
  /** The token stops holding: past its expiry (300 s) and the skew. */
  const expire = () => {
    clock.now += 400_000;
  };
  /** The key set stops being usable while the token still holds: past jwksCacheSeconds (600) with fetches failing. */
  const outage = () => {
    fetchState.fail = true;
    clock.now += 601_000;
  };
  const sessionsOf = (userId) => [...map.values()].filter((row) => row.principal?.userId === userId).length;
  return { clock, inner, store, hooks, calls, identity, token, req, lines, expire, outage, sessionsOf };
}

test('S1l blocker 1: the credential is asked again after the revocation counter is read, before rotate starts (expired: 401; key set unusable: 503; rotate never called); control: admitted', async () => {
  const control = await gateSetup();
  const ok = await control.identity.gate(control.req({ authorization: `Bearer ${control.token()}` }), { establish: true });
  assert.ok(ok.ok && ok.session, 'control: admitted');
  assert.deepEqual(control.calls, ['epoch', 'rotate', 'resolve', 'epoch'], 'control: the opening path');

  for (const [fault, status] of [
    ['expire', 401],
    ['outage', 503],
  ]) {
    const s = await gateSetup();
    s.hooks.epoch = () => s[fault]();
    const out = await s.identity.gate(s.req({ authorization: `Bearer ${s.token({ exp: s.clock.now / 1000 + (fault === 'outage' ? 3600 : 300) })}` }), { establish: true });
    assert.equal(out.ok, false, `${fault}: refused`);
    assert.equal(out.status, status, `${fault}: ${status}`);
    assert.deepEqual(s.calls, ['epoch'], `${fault}: no store call follows the one during which the credential stopped holding`);
    assert.equal(s.sessionsOf('u:alice'), 0, `${fault}: nothing opened`);
  }
});

test('S1l blocker 1 (every link): a credential that stops holding during rotate starts no resolve, and during resolve no second counter read; the open is undone; control: the full path', async () => {
  for (const [during, expected] of [
    ['rotate', ['epoch', 'rotate', 'abandon']],
    ['resolve', ['epoch', 'rotate', 'resolve', 'abandon']],
  ]) {
    const s = await gateSetup();
    s.hooks[during] = () => s.expire();
    const out = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }), { establish: true });
    assert.deepEqual({ ok: out.ok, status: out.status }, { ok: false, status: 401 }, `${during}: refused`);
    assert.deepEqual(s.calls, expected, `${during}: the next store call is not started; the undo runs`);
    assert.equal(s.sessionsOf('u:alice'), 0, `${during}: the opened session is closed`);
  }
});

test('S1l major 5: Authorization is reported and gives no session when another header carries the token; controls: no header (a visitor), and Authorization as the configured header', async () => {
  const s = await gateSetup({ tokenHeader: 'x-forwarded-access-token' });
  const visitor = await s.inner.createAnonymous();
  const cookie = `${SESSION_COOKIE}=${visitor.id}`;
  const control = await s.identity.gate(s.req({ cookie }), { establish: true });
  assert.ok(control.ok && control.session?.id === visitor.id && !control.noSession, 'control: the visitor session');
  const out = await s.identity.gate(s.req({ cookie, authorization: 'Bearer some-other-credential' }), { establish: true });
  assert.deepEqual({ ok: out.ok, session: out.session, noSession: out.noSession }, { ok: true, session: null, noSession: true });
  const reported = s.lines.find((l) => l.event === 'luxel.identity.untrusted-headers');
  assert.ok(reported && String(reported.headers).split(',').includes('authorization'), `reported: ${JSON.stringify(reported)}`);
  assert.ok(!JSON.stringify(s.lines).includes('some-other-credential'), 'never the value');

  const t = await gateSetup();
  const viaAuth = await t.identity.gate(t.req({ authorization: `Bearer ${t.token()}` }), { establish: true });
  assert.ok(viaAuth.ok && viaAuth.session, 'control: Authorization as the configured header is the token');
});

/* ── Part A: PostgreSQL, an overlapping revocation ─────────────────────────────────────────────── */

/**
 * A fake pg pool for the statements of createPgSessionStore. It models what the design relies on: each statement
 * outside a transaction commits when it returns; a transaction's changes are seen by others at COMMIT; the upsert of
 * a counter row in a transaction holds that row until COMMIT; a SELECT … FOR SHARE of that row waits for the holder,
 * then reads the committed row. `pause(after, fn)` runs `fn` after a statement whose text matches `after`.
 */
function fakePg() {
  const sessions = new Map();
  const epochs = new Map();
  const held = new Map();
  let sequence = 0;
  const pauses = [];
  const statements = [];
  const waitFor = async (user, tx) => {
    while (held.has(user) && held.get(user).tx !== tx) await held.get(user).released;
  };
  async function exec(text, values = [], tx) {
    const sql = text.replace(/\s+/g, ' ').trim();
    statements.push(sql.slice(0, 40));
    let result = { rows: [], rowCount: 0 };
    if (/^SELECT pg_advisory|^CREATE TABLE|^-- /.test(sql) || sql.startsWith('CREATE')) result = { rows: [], rowCount: 0 };
    else if (sql === 'BEGIN') Object.assign(tx, { epochs: new Map(), deletes: new Set() });
    else if (sql === 'COMMIT' || sql === 'ROLLBACK') {
      if (sql === 'COMMIT') {
        for (const [user, epoch] of tx.epochs) epochs.set(user, epoch);
        for (const hash of tx.deletes) sessions.delete(hash);
      }
      for (const [user, lock] of [...held]) {
        if (lock.tx === tx) {
          held.delete(user);
          lock.release();
        }
      }
    } else if (/_revocation \(user_id, epoch(, touched_at)?\) VALUES \(\$1, (1|nextval\(\S+\), \$2)\) ON CONFLICT \(user_id\) DO UPDATE/.test(sql)) {
      const user = values[0];
      if (tx?.epochs) {
        await waitFor(user, tx);
        if (!held.has(user)) {
          let release;
          const released = new Promise((r) => (release = r));
          held.set(user, { tx, released, release });
        }
        // S1m: values from one sequence (never given twice).
        tx.epochs.set(user, ++sequence);
      } else epochs.set(user, ++sequence);
      result = { rows: [], rowCount: 1 };
    } else if (/_revocation \(user_id, epoch(, touched_at)?\) VALUES \(\$1, (0|nextval\(\S+\), \$2)\) ON CONFLICT \(user_id\) DO NOTHING/.test(sql)) {
      if (!epochs.has(values[0])) epochs.set(values[0], ++sequence);
    } else if (/^SELECT epoch FROM/.test(sql)) {
      result = epochs.has(values[0]) ? { rows: [{ epoch: String(epochs.get(values[0])) }], rowCount: 1 } : { rows: [], rowCount: 0 };
    } else if (/^WITH gone AS \(DELETE FROM \S+ WHERE id_hash = \$7\) INSERT INTO/.test(sql)) {
      // ADR-065 §24 (M-OPEN): the tenth value is the deadline of a provisional open (null: an ordinary session).
      const [hash, userId, roles, displayName, createdAt, expiresAt, replaced, identityKey, condition, pendingUntil, , , sealedUntil] = values;
      if (replaced) sessions.delete(replaced);
      let insert = true;
      if (/FOR SHARE/.test(sql) && condition !== null && condition !== undefined) {
        await waitFor(userId, null);
        insert = epochs.has(userId) && String(epochs.get(userId)) === String(condition);
      }
      if (insert) sessions.set(hash, { id_hash: hash, user_id: userId, roles, display_name: displayName, created_at: createdAt, expires_at: expiresAt, identity_key: identityKey, pending_until: pendingUntil ?? null, sealed_until: sealedUntil ?? null });
      result = { rows: [], rowCount: insert ? 1 : 0 };
    } else if (/^SELECT \* FROM \S+ WHERE id_hash = \$1 AND expires_at > \$2( AND NOT abandoned)?( AND (\(pending_until IS NULL OR pending_until > \$2\) AND \(sealed_until IS NULL OR sealed_until > \$2\)|pending_until IS NULL AND sealed_until IS NULL))?$/.test(sql)) {
      // Only the opening request can read a provisional or sealed session before its deadline (ADR-065 §24, §26).
      const row = sessions.get(values[0]);
      const provisional = row && row.pending_until !== null && row.pending_until !== undefined;
      const sealed = row && row.sealed_until !== null && row.sealed_until !== undefined;
      const ordinary = / AND pending_until IS NULL AND sealed_until IS NULL$/.test(sql);
      const at = Number(values[1]);
      const live = row && !row.abandoned && Number(row.expires_at) > at
        && (!provisional || (!ordinary && Number(row.pending_until) > at))
        && (!sealed || (!ordinary && Number(row.sealed_until) > at));
      result = live ? { rows: [row], rowCount: 1 } : { rows: [], rowCount: 0 };
    } else if (/^DELETE FROM \S+ WHERE user_id = \$1$/.test(sql)) {
      const hashes = [...sessions.values()].filter((r) => r.user_id === values[0]).map((r) => r.id_hash);
      if (tx?.deletes) for (const h of hashes) tx.deletes.add(h);
      else for (const h of hashes) sessions.delete(h);
      result = { rows: [], rowCount: hashes.length };
    } else if (/^INSERT INTO \S+ \(id_hash, user_id, roles, display_name, created_at, expires_at, identity_key, abandoned\) VALUES/.test(sql)) {
      // S1m (ADR-065 §18): abandon: the id becomes a tombstone row (no user, never a session).
      sessions.set(values[0], { id_hash: values[0], user_id: null, roles: null, display_name: null, created_at: values[1], expires_at: values[2], identity_key: null, abandoned: true });
      result = { rows: [], rowCount: 1 };
    } else if (/^DELETE FROM \S+ WHERE id_hash = \$1$/.test(sql)) {
      result = { rows: [], rowCount: Number(sessions.delete(values[0])) };
    } else throw new Error(`fake pg: unexpected statement ${sql.slice(0, 80)}`);
    for (const pause of pauses) {
      if (!pause.done && pause.after.test(sql)) {
        pause.done = true;
        await pause.fn();
      }
    }
    return result;
  }
  const pool = {
    query: (text, values) => exec(text, values, null),
    connect: async () => {
      const tx = {};
      return { query: (text, values) => exec(text, values, tx), release() {} };
    },
  };
  return { pool, sessions, epochs, statements, pause: (after, fn) => pauses.push({ after, fn, done: false }) };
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

test('S1l blocker 2 (PostgreSQL): a revocation paused after its DELETE while an open runs leaves no session of the user; control: an open with no revocation keeps its session', async () => {
  // Control.
  {
    const pg = fakePg();
    const s = await gateSetup({ store: createPgSessionStore({ pool: pg.pool, now: () => 1_900_000_000_000 }) });
    const ok = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }), { establish: true });
    assert.ok(ok.ok && ok.session, 'control: admitted');
    assert.equal([...pg.sessions.values()].filter((r) => r.user_id === 'u:alice').length, 1, 'control: the session is in the table');
  }
  const pg = fakePg();
  const store = createPgSessionStore({ pool: pg.pool, now: () => 1_900_000_000_000 });
  const s = await gateSetup({ store });
  await store.revocationEpoch('u:alice'); // the table exists (migration done) before the race
  let paused;
  const reached = new Promise((r) => (paused = r));
  // The revocation stops right after its DELETE (before anything that follows it) for 150 ms.
  pg.pause(/^DELETE FROM \S+ WHERE user_id = \$1$/, async () => {
    paused();
    await new Promise((r) => setTimeout(r, 150));
  });
  const revocation = store.revokeUser('u:alice');
  await reached;
  const out = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }), { establish: true });
  await revocation;
  const left = [...pg.sessions.values()].filter((r) => r.user_id === 'u:alice');
  assert.equal(left.length, 0, `no session of the revoked user survives (the gate answered ${JSON.stringify({ ok: out.ok, status: out.status })})`);
  if (out.ok) assert.equal(await store.resolve(out.session.id), null, 'a delivered session is not usable');
});

/* ── Part A: the gateway (static form; visitor open under another id) ─────────────────────────── */

const viewKeys = parseViewKeys(`u1:${Buffer.alloc(32, 9).toString('base64')}`);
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
  form: manifest('form', [{ event: 'guest.sign', fields: [{ name: 'name', type: 'text' }] }], [
    { zoneId: 'name', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
    { zoneId: 'result', kind: 'status' },
  ]),
};
const g = { ignoresId: false, started: [], ended: [], ran: [] };
const reset = () => Object.assign(g, { ignoresId: false, started: [], ended: [], ran: [] });
let serial = 0;
const adapter = (viewId) => ({
  viewId,
  public: true,
  async load() {
    return { stateVersion: 1, zones: { result: { text: 'hello' } } };
  },
  async handleEvent(_session, event) {
    g.ran.push(event);
    return { ok: true, stateVersion: 2, ops: [{ op: 'set', zoneId: 'result', state: { text: 'signed' } }], replayed: false };
  },
});
const gateway = createGateway({
  views: [adapter('pub'), adapter('form')],
  manifests: (id) => MANIFESTS[id],
  resolveSession: () => null,
  startSession: async (options) => {
    const id = g.ignoresId ? String(++serial).padStart(43, 'w') : options?.id;
    g.started.push(id);
    return { session: { id, userId: null, csrfToken: `csrf-${id}` }, setCookie: `sid=${id}; Path=/; HttpOnly` };
  },
  endSession: async (session) => {
    g.ended.push(session.id);
    return 'sid=; Max-Age=0';
  },
  sessionLive: async () => true,
  sessionsFrozen: () => false,
  // ADR-065 §24 (M-OPEN): a visitor open under the identity hooks is provisional and confirmed when delivered.
  confirmSession: async () => true,
  // As luxel-host marks a request the gate answered `noSession` (identity headers, no verified token).
  unverifiedIdentity: (req) => req.headers['x-test-unverified'] === '1',
  mayOpenVisitor: (req) => req.headers['x-test-unverified'] !== '1',
  viewKeys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  sessionStartLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  staticViews: (id) => (id === 'form' ? {} : undefined),
  formTokenTtlMs: 120_000,
  replayGuard: createMemoryReplayGuard(),
  publicRateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  logger: () => {},
});

let gwServer;
let gwOrigin;
before(async () => {
  gwServer = createServer((req, res) => {
    if (!gateway.handle(req, res)) res.writeHead(599).end('not mine');
  });
  await new Promise((d) => gwServer.listen(0, '127.0.0.1', d));
  gwOrigin = `http://127.0.0.1:${gwServer.address().port}`;
});
after(() => {
  gwServer.closeAllConnections();
  gwServer.close();
});
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
function call(path, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(`${gwOrigin}${path}`);
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: url.pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode, json, text });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
let address = 0;
const signForm = (token, extra = {}) =>
  call('/_luxel/event', {
    method: 'POST',
    headers: { ...meta, Origin: gwOrigin, 'Content-Type': 'application/json', Avt: token, 'X-Forwarded-For': `203.0.113.${(address++ % 250) + 1}`, ...extra },
    body: JSON.stringify([PROTOCOL_VERSION, 'form', 0, randomUUID(), 0, ['Ada']]),
  });

test('S1l blocker 3: a static form with a valid token and identity headers without a verified token is refused (401), runs nothing, and its token is not spent; control: the same token then runs once', async () => {
  reset();
  const form = await call('/_luxel/view/form', { headers: meta });
  assert.equal(form.status, 200, form.text);
  const token = form.json.viewToken;
  const refused = await signForm(token, { 'X-Test-Unverified': '1' });
  assert.equal(refused.status, 401, refused.text);
  assert.equal(g.ran.length, 0, 'nothing of the form ran');
  const control = await signForm(token);
  assert.equal(control.status, 200, `control: the same token was not spent (${control.text})`);
  assert.equal(g.ran.length, 1, 'control: the form ran once');
  reset();
});

test('S1l major 6: a visitor open answered under another id closes both the chosen id and the answered one; control: a matching open closes nothing', async () => {
  reset();
  const vreq = () => ({ headers: {}, rawHeaders: [], socket: { remoteAddress: '203.0.113.9' } });
  const control = await gateway.pageSession(undefined, ['pub'], null, undefined, vreq());
  assert.ok(control?.session?.id);
  assert.deepEqual(g.ended, [], 'control');
  reset();
  g.ignoresId = true;
  const out = await gateway.pageSession(undefined, ['pub'], null, undefined, vreq());
  assert.ok(!out?.session, 'no session handed on');
  assert.equal(g.ended.length, 2, `both closed: ${JSON.stringify(g.ended)}`);
  assert.ok(g.ended.includes(g.started[0]), 'the answered id');
  assert.ok(g.ended.some((id) => id !== g.started[0] && /^[A-Za-z0-9_-]{43}$/.test(id)), 'and the chosen id');
  reset();
});

/* ── Part B: luxel-host on the fixture app ─────────────────────────────────────────────────────── */

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1l');
const ISS = 'https://sso.example.test/realms/s1l';
const SECRET = 'test-backend-secret-0123456789abcdef-s1l-0123456789';
const keys = makeKeys();
const issued = new Set();
const now = () => Math.floor(Date.now() / 1000);
function token(sub) {
  const t = signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: now() - 5, exp: now() + 300 }, keys.rsa.privateKey);
  issued.add(t);
  return t;
}

const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
// Stage S1-A: the bundled memory store (identity-kit, startMemorySessionBackend); a delegated one is refused (LUXEL-M002).
export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: 'User' });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
// A private screen that puts the request's token in its output (a slot; an event's answer).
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
// A static public form whose event has an effect (it writes to a list this test reads).
const GUESTBOOK = `import { anyone, input, screen } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, View } from '@luxel-framework/ui';
const s = screen({ state: {} });
export default s.define({
  load: s.staticLoad(),
  subject: 'none', // 2026-12-08 P0.2 D1(b): the guestbook keeps no selection; sign appends a new entry.
  lockScope: 'view',
  events: {
    sign: s.event({ policy: anyone({ effect: 'write' }), target: 'own', inputs: { name: input({ maxLength: 40, required: true }) } }, async ({ name }, ctx) => {
      const book = ((globalThis as unknown as { __s1lGuestbook?: string[] }).__s1lGuestbook ??= []);
      book.push(name);
      return ctx.update({});
    }),
  },
  view: ({ events }) => (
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
const env = {};
const hosts = [];
async function hostWith(name, extra = {}) {
  const file = join(app, `luxel.config.${name}.json`);
  writeFileSync(file, JSON.stringify({ ...baseConfig, ...extra, identity: { ...baseConfig.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
  const started = await startHost(file, 0);
  hosts.push(started);
  return `http://127.0.0.1:${started.port}`;
}
let origin;
let streamed;
let buildFailure = null;

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_TEST_SESSION_SECRET', 'LUXEL_ENV', 'LUXEL_STREAM']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `s1l:${Buffer.alloc(32, 6).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  delete process.env.LUXEL_ENV;
  delete process.env.LUXEL_STREAM;
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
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
  writeFileSync(join(app, 'src', 'screens', 'echo.screen.tsx'), ECHO);
  writeFileSync(join(app, 'src', 'screens', 'guestbook.screen.tsx'), GUESTBOOK);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  if (run.status !== 0) {
    buildFailure = `${run.stdout}\n${run.stderr}`;
    return;
  }
  baseConfig = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  echoManifest = JSON.parse(readFileSync(join(app, baseConfig.views.echo.manifest), 'utf8'));
  process.stdout.write = capture('out');
  process.stderr.write = capture('err');
  origin = await hostWith('main');
  // Stage S1-A: a gateway-jwt host that streams does not start (LUXEL-M001); its case is deferred to S1-B (below).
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
/** A request whose connection may be cut: what arrived, or the error. */
const sendSafe = (o, path, options) => send(o, path, options).catch((error) => ({ status: 0, text: '', headers: {}, error }));

function assertNoTokenIn(name, answer) {
  for (const t of issued) {
    assert.ok(!answer.text.includes(t), `${name}: the token in the body`);
    for (const part of t.split('.')) assert.ok(!answer.text.includes(part), `${name}: a token segment in the body`);
  }
}

test('S1l blocker 4 (host), the streamed page: a handler output holding the request token is never sent (error state); logged without the value', { skip: DEFERRED.S1B }, async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  streamed = await hostWith('streamed', { stream: true });
  const name = 'streamed page';
  const from = logs.length;
  const answer = await sendSafe(streamed, '/dom/echo', { headers: { ...nav, Authorization: `Bearer ${token(`echo-${name.length}`)}` } });
  assertNoTokenIn(name, answer);
  assert.ok(logs.slice(from).some((l) => l.includes('luxel.response.refused')), `${name}: logged (${logs.slice(from).join(' | ')})`);
  for (const line of logs.slice(from)) for (const t of issued) assert.ok(!line.includes(t.split('.')[2]), `${name}: no token in the log`);
});

test('S1l blocker 4 (host): a handler output holding the request token is never sent: the page (500), the state (500), the event answer (500) (the streamed page: deferred to S1-B, above); logged without the value; control: plain output is sent', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  // Control: the same screen, without the token in its output.
  {
    const t = token('plain-user');
    const page = await send(origin, '/dom/echo', { headers: { ...nav, Authorization: `Bearer ${t}` } });
    assert.equal(page.status, 200, `control page: ${page.status}`);
    assert.ok(page.text.includes('plain'), 'control: the slot is filled');
  }
  for (const [name, o] of [['page', origin]]) {
    const from = logs.length;
    const answer = await sendSafe(o, '/dom/echo', { headers: { ...nav, Authorization: `Bearer ${token(`echo-${name.length}`)}` } });
    assertNoTokenIn(name, answer);
    if (name === 'page') assert.equal(answer.status, 500, `page: ${answer.status}`);
    assert.ok(logs.slice(from).some((l) => l.includes('luxel.response.refused')), `${name}: logged (${logs.slice(from).join(' | ')})`);
    for (const line of logs.slice(from)) for (const t of issued) assert.ok(!line.includes(t.split('.')[2]), `${name}: no token in the log`);
  }
  {
    const t = token('echo-state');
    const page = await sendSafe(origin, '/dom/contacts', { headers: { ...nav, Authorization: `Bearer ${t}` } });
    const cookie = sessionCookieOf(page);
    assert.ok(cookie, 'a signed-in session');
    const from = logs.length;
    const answer = await send(origin, '/_luxel/view/echo', { headers: { ...api(origin), Authorization: `Bearer ${t}`, Cookie: cookie } });
    assert.equal(answer.status, 500, `state: ${answer.status}`);
    assertNoTokenIn('state', answer);
    assert.ok(logs.slice(from).some((l) => l.includes('luxel.response.refused')), 'state: logged');
  }
  {
    const t = token('plain-event');
    const page = await send(origin, '/dom/echo', { headers: { ...nav, Authorization: `Bearer ${t}` } });
    assert.equal(page.status, 200);
    const cookie = sessionCookieOf(page);
    const state = await send(origin, '/_luxel/view/echo', { headers: { ...api(origin), Authorization: `Bearer ${t}`, Cookie: cookie } });
    assert.equal(state.status, 200, 'control: the state without the token is sent');
    const view = JSON.parse(state.text);
    const from = logs.length;
    const body = encodeEventRequest(echoManifest, { event: 'go', eventId: randomUUID(), stateVersion: view.stateVersion, payload: { note: 'x' } });
    const answer = await send(origin, '/_luxel/event', { method: 'POST', body, headers: { ...api(origin), Authorization: `Bearer ${t}`, 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': state.headers['x-luxel-csrf'], Avt: view.viewToken } });
    assert.equal(answer.status, 500, `event: ${answer.status} ${answer.text.slice(0, 80)}`);
    assertNoTokenIn('event', answer);
    // S1m (ADR-065 §18): the result is now refused before it is stored (logged as the event's failure, without the value).
    assert.ok(logs.slice(from).some((l) => l.includes('luxel.response.refused') || l.includes('"error":"uncoded"')), 'event: logged');
  }
});

test('S1l blocker 3 (host): a static public form with a valid token and forged identity headers is refused with no effect and its token is not spent; control: the same token then signs once', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  globalThis.__s1lGuestbook = [];
  const form = await send(origin, '/_luxel/view/guestbook', { headers: api(origin) });
  assert.equal(form.status, 200, form.text.slice(0, 120));
  const formToken = JSON.parse(form.text).viewToken;
  const sign = (headers = {}) =>
    send(origin, '/_luxel/event', {
      method: 'POST',
      body: JSON.stringify([PROTOCOL_VERSION, 'guestbook', 0, randomUUID(), 0, ['Ada']]),
      headers: { ...api(origin), 'Content-Type': 'application/json', Avt: formToken, ...headers },
    });
  const refused = await sign({ 'X-User-Id': 'alice', 'X-Actor': 'alice' });
  assert.equal(refused.status, 401, `forged: ${refused.status} ${refused.text.slice(0, 120)}`);
  assert.deepEqual(globalThis.__s1lGuestbook, [], 'no effect');
  const control = await sign();
  assert.equal(control.status, 200, `control: ${control.status} ${control.text.slice(0, 120)}`);
  assert.deepEqual(globalThis.__s1lGuestbook, ['Ada'], 'control: the token was not spent; the form ran once');
});
