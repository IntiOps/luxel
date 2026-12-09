// Sprint 13.5, S1 blind review S1n (ADR-065 §19), under the owner's boundary (ADR-065 §13):
//   1. a tombstone outlives every open that could still land: the longest session lifetime (an anonymous one may be
//      longer than a signed-in one), and a delayed open's expiry is the one fixed when it was sent;
//   2. the credential guard covers every byte that leaves: the body and every header an adapter (or any caller)
//      supplies: Set-Cookie, Location, a custom header.
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { test } from 'node:test';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createDelegatedSessionStore, createMemorySessionStore, newSessionId } from '../../packages/gateway/dist/src/session-store.js';
import { createRateLimiter, sendDynamic, withLogSecrets } from '../../packages/gateway/dist/src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding } from '../../packages/gateway/dist/src/view-token.js';
import { createPgSessionStore } from '../../packages/postgres/dist/src/index.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';

const T0 = 1_900_000_000_000;
const HOUR = 3_600_000;
/** Anonymous sessions live longer than signed-in ones here (the case the S1m tombstone missed). */
const LIFE = { anonymousMs: 2 * HOUR, authenticatedMs: HOUR };

/* ── 1. tombstones ─────────────────────────────────────────────────────────────────────────────── */

test('S1n blocker 1 (memory): with anonymousMs > authenticatedMs, an abandoned id still refuses a visitor open after authenticatedMs (and a purge); control: another id opens, and the tombstone goes after the longest lifetime', async () => {
  const clock = { now: T0 };
  const store = createMemorySessionStore({ map: new Map(), now: () => clock.now, lifetimes: LIFE });
  const id = newSessionId();
  await store.abandon(id);
  clock.now += LIFE.authenticatedMs + 1;
  await store.purgeExpired();
  await assert.rejects(store.createAnonymous({ id }), /abandoned/, 'refused after authenticatedMs');
  assert.equal(await store.resolve(id), null, 'no session');
  const other = await store.createAnonymous({ id: newSessionId() });
  assert.ok(await store.resolve(other.id), 'control: another id opens');
  clock.now = T0 + LIFE.anonymousMs + 1;
  await store.purgeExpired();
  assert.ok(await store.createAnonymous({ id }), 'control: after the longest lifetime the tombstone is gone (no open sent before it can still land)');
});

test('S1n blocker 1 (delegated): the tombstone sent to the backend lasts the longest lifetime (anonymousMs here), not authenticatedMs', async () => {
  const seen = [];
  const store = createDelegatedSessionStore(
    { open: async () => {}, validate: async () => null, revoke: async () => {}, revokeUser: async () => 0, purge: async () => 0, revocationEpoch: async () => 1, abandon: async (_key, until) => void seen.push(until) },
    { now: () => T0, lifetimes: LIFE },
  );
  await store.abandon(newSessionId());
  assert.deepEqual(seen, [T0 + LIFE.anonymousMs]);
});

/** A fake pg pool for the PostgreSQL store's statements in this file (no concurrency needed here). */
function fakePg() {
  /** S1n: `hold.next = promise` holds the next open's insert until the promise settles (an open still on its way). */
  const hold = { next: null };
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
        if (hold.next) {
          const gate = hold.next;
          hold.next = null;
          await gate;
        }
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
  return { pool, sessions, counters, hold };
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

test('S1n blocker 1 (PostgreSQL statements): with anonymousMs > authenticatedMs, a tombstone survives a purge after authenticatedMs, and a visitor open sent before the abandon that lands then is refused; control: an open that lands after the longest lifetime is already expired', async () => {
  const clock = { now: T0 };
  const pg = fakePg();
  const store = createPgSessionStore({ pool: pg.pool, now: () => clock.now, lifetimes: LIFE });
  await store.resolve(newSessionId()); // runs the migration first
  // An open sent at T0 (its expiry fixed then: T0 + anonymousMs), still on its way when the undo abandons its id.
  const id = newSessionId();
  let release;
  pg.hold.next = new Promise((done) => (release = done));
  const late = store.createAnonymous({ id }).then(
    () => 'opened',
    (error) => `refused: ${error.message}`,
  );
  await new Promise((done) => setImmediate(done));
  clock.now = T0 + 1;
  await store.abandon(id);
  clock.now = T0 + LIFE.authenticatedMs + 2;
  await store.purgeExpired();
  release();
  const outcome = await late;
  assert.equal(await store.resolve(id), null, `no live session (the open was ${outcome})`);
  assert.match(outcome, /^refused/, 'the tombstone was still there: the insert is refused');
  // Control: past the longest lifetime the tombstone is purged, and a delayed open landing then is already expired.
  const id2 = newSessionId();
  clock.now = T0 + 10 * HOUR;
  let release2;
  pg.hold.next = new Promise((done) => (release2 = done));
  const late2 = store.createAnonymous({ id: id2 });
  await new Promise((done) => setImmediate(done));
  await store.abandon(id2);
  clock.now += LIFE.anonymousMs + 1;
  await store.purgeExpired();
  release2();
  await late2;
  assert.equal(await store.resolve(id2), null, 'control: landed, but expired (its expiry was fixed when it was sent)');
});

/* ── 2. every byte that leaves ─────────────────────────────────────────────────────────────────── */

const TOKEN = 'eyJhbGciOiJSUzI1NiIsImtpZCI6InJzYS0xIn0.eyJzdWIiOiJhZGEiLCJhenAiOiJsdXhlbC1waWxvdCJ9.c2lnbmF0dXJlLW9mLXRoZS1nYXRld2F5LXRva2VuLTAxMjM0NTY3';
const SEGMENT = TOKEN.split('.')[2];
function fakeRes() {
  return {
    req: { method: 'GET', headers: {} },
    status: 0,
    headers: {},
    body: undefined,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      return this;
    },
    end(body) {
      this.body = body;
      return this;
    },
  };
}
function assertNoToken(name, res) {
  const text = `${JSON.stringify(res.headers)}\n${res.body ? Buffer.from(res.body).toString('latin1') : ''}`;
  for (const part of [TOKEN, ...TOKEN.split('.')]) assert.ok(!text.includes(part), `${name}: the credential left`);
}

test('S1n blocker 2 (sendDynamic): a clean body with the token in a Set-Cookie, a Location or a custom header is refused (500), and that header is not sent; the other headers are kept; control: clean headers are sent as given', async () => {
  const csp = "default-src 'none'; require-trusted-types-for 'script'; trusted-types 'none'";
  for (const [name, extra] of [
    ['cookie', { 'Set-Cookie': ['sid=abc; Path=/; HttpOnly', `t=${TOKEN}; Path=/`] }],
    ['cookie with a segment', { 'Set-Cookie': `sig=${SEGMENT}` }],
    ['location', { Location: `/back?token=${TOKEN}` }],
    ['custom header', { 'X-Debug-Auth': `Bearer ${SEGMENT}` }],
  ]) {
    const res = fakeRes();
    // S1o (ADR-065 §20): app-supplied headers are passed apart from the framework's (only they are examined).
    withLogSecrets([TOKEN], () => sendDynamic(res, 200, Buffer.from('{"ok":true}'), 'application/json; charset=utf-8', { 'Content-Security-Policy': csp }, extra));
    assert.equal(res.status, 500, `${name}: refused`);
    assertNoToken(name, res);
    assert.equal(res.headers['Content-Security-Policy'], csp, `${name}: the security policy is kept`);
  }
  const kept = fakeRes();
  withLogSecrets([TOKEN], () => sendDynamic(kept, 200, Buffer.from('{"ok":true}'), 'application/json; charset=utf-8', {}, { 'Set-Cookie': ['sid=abc; Path=/; HttpOnly', `t=${TOKEN}`] }));
  assert.deepEqual(kept.headers['Set-Cookie'], ['sid=abc; Path=/; HttpOnly'], 'only the cookie holding the credential is dropped');
  const control = fakeRes();
  withLogSecrets([TOKEN], () => sendDynamic(control, 200, Buffer.from('{"ok":true}'), 'application/json; charset=utf-8', { 'Content-Security-Policy': csp }, { 'Set-Cookie': 'sid=abc', Location: '/dom/home', 'X-Request-Id': 'r-1' }));
  assert.equal(control.status, 200, 'control: sent');
  assert.equal(control.headers['Set-Cookie'], 'sid=abc');
  assert.equal(control.headers.Location, '/dom/home');
  assert.equal(control.headers['X-Request-Id'], 'r-1');
});

// Through the gateway: a hand-written adapter whose result sets a cookie with the token (the request's secrets set as
// luxel-host sets them, with withLogSecrets around the request).
const keys = parseViewKeys(`n1:${Buffer.alloc(32, 7).toString('base64')}`);
const EID = 'UYxlmyqh64e3Hycwz5NSjB';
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
  zones: [
    { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 16, required: true } },
    { zoneId: 'go', kind: 'action', action: { event: 'acct.pay' } },
    { zoneId: 'result', kind: 'status' },
  ],
  events: [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] }],
  addresses: ['amount', 'go', 'result'],
};
const ALICE = { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' };
let cookies = [];
const gateway = createGateway({
  views: [
    {
      viewId: 'acct',
      async load() {
        return { stateVersion: 3, zones: { result: { text: 'hello' } } };
      },
      async handleEvent() {
        return { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'result', state: { text: 'done' } }], replayed: false, setCookies: cookies };
      },
    },
  ],
  manifests: (id) => (id === 'acct' ? MANIFEST : undefined),
  resolveSession: (cookie) => (/sid=alice/.test(cookie ?? '') ? ALICE : null),
  viewKeys: keys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  logger: () => {},
  now: () => T0,
});
function post(origin, body) {
  const avt = mintViewToken(keys, { viewId: 'acct', buildId: 'build-acct', sessionBinding: sessionBinding(ALICE.id), issuedAt: T0, expiresAt: T0 + 900_000 });
  const url = new URL(`${origin}/_luxel/event`);
  return new Promise((resolve, reject) => {
    const r = request(
      { host: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', 'Content-Type': 'application/json', Cookie: 'sid=alice', 'X-CSRF-Token': ALICE.csrfToken, Avt: avt } },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    r.on('error', reject);
    r.end(JSON.stringify(body));
  });
}

test('S1n blocker 2 (gateway): a hand-written adapter setting a cookie with the token gets a 500 and the cookie is not sent; control: a clean cookie is set', async (t) => {
  const server = createServer((req, res) => withLogSecrets([TOKEN], () => (gateway.handle(req, res) ? undefined : res.writeHead(599).end())));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  cookies = [`leak=${TOKEN}; Path=/; HttpOnly`];
  const leaked = await post(origin, [PROTOCOL_VERSION, 'acct', 0, EID, 3, ['10']]);
  assert.equal(leaked.status, 500, leaked.text);
  const all = `${JSON.stringify(leaked.headers)}\n${leaked.text}`;
  for (const part of [TOKEN, ...TOKEN.split('.')]) assert.ok(!all.includes(part), 'the credential left');
  cookies = ['pref=dark; Path=/; HttpOnly'];
  const control = await post(origin, [PROTOCOL_VERSION, 'acct', 0, 'UYxlmyqh64e3Hycwz5NSjC', 3, ['10']]);
  assert.equal(control.status, 200, control.text);
  assert.deepEqual(control.headers['set-cookie'], ['pref=dark; Path=/; HttpOnly'], 'control: set');
});
