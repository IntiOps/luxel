// H-SESSION-CONTRACT (Sprint 9, ADR-039): the SAME cases against the three SessionStore adapters:
// memory (@luxel-framework/gateway), PostgreSQL (@luxel-framework/postgres) and delegated (@luxel-framework/gateway, over HTTP
// to the lab's stand-in app backend, examples/shared/server/session-backend.mjs).
//
// "Several nodes" = two store instances over the same backing store (two pools for PostgreSQL, two
// HTTP clients for the delegated backend). The memory store is one node by definition
// (`shared: false`); its "every node" case checks the one instance and that it says so.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import {
  createDelegatedSessionStore,
  createMemorySessionStore,
  csrfFor,
  csrfMatches,
  hashSessionId,
  httpSessionDelegate,
  readSessionCookie,
  sessionSetCookie,
  storeSessions,
} from '@luxel-framework/gateway';
import { createPgSessionStore } from '@luxel-framework/postgres';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { createSessionBackend } from '../../examples/shared/server/session-backend.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `s9_sessions_${Date.now().toString(36)}`;
const SECRET = randomBytes(32).toString('base64url');
const results = {};

let clock = Date.now();
const now = () => clock;
const lifetimes = { anonymousMs: 60_000, authenticatedMs: 120_000 };
const pools = [];
let server;
const memoryRows = new Map();

const pool = () => {
  const p = new pg.Pool({ connectionString: DATABASE_URL, max: 4, options: `-c search_path=${SCHEMA}` });
  pools.push(p);
  return p;
};

/** Each adapter: two "nodes" and a way to read everything its backing store keeps. */
const adapters = {};

before(async () => {
  const admin = new pg.Pool({ connectionString: DATABASE_URL, max: 1 });
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  pools.push(admin);
  const memory = createMemorySessionStore({ lifetimes, now, map: memoryRows });
  adapters.memory = { nodes: [memory, memory], dump: async () => JSON.stringify([...memoryRows.keys()]) };

  const pgA = createPgSessionStore({ pool: pool(), lifetimes, now });
  const pgB = createPgSessionStore({ pool: pool(), lifetimes, now });
  adapters.postgres = { nodes: [pgA, pgB], dump: async () => JSON.stringify((await admin.query(`SELECT * FROM ${SCHEMA}.luxel_session`)).rows) };

  const backend = createSessionBackend({ pool: pool() });
  server = createServer(backend.handler(SECRET));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${server.address().port}/internal/sessions`;
  // The backend checks expiry with the real clock; the store with the injected one (both must agree).
  const delegated = () => createDelegatedSessionStore(httpSessionDelegate({ url, secret: SECRET }), { lifetimes, now });
  adapters.delegated = { nodes: [delegated(), delegated()], dump: async () => JSON.stringify((await admin.query(`SELECT * FROM ${SCHEMA}.app_session`)).rows), realClock: true };
});

after(async () => {
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'session-store.json'), `${JSON.stringify(results, null, 2)}\n`);
  await new Promise((done) => server?.close(done) ?? done());
  const admin = pools[0];
  await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
  await Promise.all(pools.map((p) => p.end().catch(() => {})));
});

const ALICE = { userId: 'usr-1001', roles: ['customer'], displayName: 'Valeria Quispe' };
const BOB = { userId: 'usr-1002', roles: ['customer'] };

for (const name of ['memory', 'postgres', 'delegated']) {
  describe(`SessionStore: ${name}`, () => {
    const record = (key, value) => {
      results[name] ??= {};
      results[name][key] = value;
    };
    const nodes = () => adapters[name].nodes;

    test('an anonymous session resolves on every node, with a derived CSRF token', async () => {
      const [a, b] = nodes();
      const s = await a.createAnonymous();
      assert.match(s.id, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(s.principal, null);
      assert.equal(s.csrfToken, csrfFor(s.id));
      for (const node of [a, b]) {
        const r = await node.resolve(s.id);
        assert.equal(r?.id, s.id);
        assert.equal(r?.principal, null);
        assert.ok(csrfMatches(r, s.csrfToken));
        assert.ok(!csrfMatches(r, csrfFor(`${s.id.slice(0, -1)}${s.id.endsWith("A") ? "B" : "A"}`)));
      }
      record('anonymous', 'ok');
    });

    test('ids are stored as hashes, never in clear', async () => {
      const [a] = nodes();
      const s = await a.rotate(null, ALICE);
      const kept = await adapters[name].dump();
      assert.ok(!kept.includes(s.id), 'the id is not in the store');
      assert.ok(!kept.includes(s.csrfToken), 'the CSRF token is not in the store');
      assert.ok(kept.includes(hashSessionId(s.id)), 'its hash is the key');
      record('hashed', 'ok');
    });

    test('login rotates: a new id and CSRF token, the previous id refused on every node', async () => {
      const [a, b] = nodes();
      const anon = await a.createAnonymous();
      const signed = await b.rotate(anon.id, ALICE);
      assert.notEqual(signed.id, anon.id);
      assert.notEqual(signed.csrfToken, anon.csrfToken);
      for (const node of [a, b]) {
        assert.equal(await node.resolve(anon.id), null, 'the anonymous id is gone (no fixation)');
        const r = await node.resolve(signed.id);
        assert.equal(r?.principal?.userId, 'usr-1001');
        assert.deepEqual([...(r?.principal?.roles ?? [])], ['customer']);
      }
      record('rotation', 'ok');
    });

    test('logout ends the session on every node', async () => {
      const [a, b] = nodes();
      const s = await a.rotate(null, ALICE);
      assert.ok(await b.resolve(s.id));
      await b.logout(s.id);
      for (const node of [a, b]) assert.equal(await node.resolve(s.id), null);
      assert.equal(a.shared, name !== 'memory', 'only the memory store is single node');
      record('logout', a.shared ? 'every node' : 'one node (shared: false)');
    });

    test("revocation ends every session of a user on every node, and only that user's", async () => {
      const [a, b] = nodes();
      const one = await a.rotate(null, BOB);
      const two = await b.rotate(null, BOB);
      const other = await a.rotate(null, ALICE);
      const count = await a.revokeUser('usr-1002');
      assert.ok(count >= 2, `revoked ${count}`);
      for (const node of [a, b]) {
        assert.equal(await node.resolve(one.id), null);
        assert.equal(await node.resolve(two.id), null);
        assert.ok(await node.resolve(other.id), 'another user keeps their session');
      }
      record('revocation', count);
    });

    test('expiry: a session is refused once its lifetime is over; purge deletes it', async () => {
      const [a, b] = nodes();
      const real = adapters[name].realClock;
      // The delegated backend uses the real clock: its lifetimes run from the store's `now`.
      const s = await a.createAnonymous();
      const live = await a.rotate(null, ALICE);
      if (real) {
        // Move the injected clock: the store refuses what its own clock says expired.
        clock += lifetimes.anonymousMs + 1;
        assert.equal(await b.resolve(s.id), null, 'refused by the store after its lifetime');
        clock -= lifetimes.anonymousMs + 1;
        const purged = await a.purgeExpired(Date.now() + lifetimes.anonymousMs + 1);
        assert.ok(purged >= 1);
        assert.ok(await a.resolve(live.id), 'the authenticated session (longer lifetime) is kept');
        record('expiry', { purged });
        return;
      }
      clock += lifetimes.anonymousMs + 1;
      for (const node of [a, b]) assert.equal(await node.resolve(s.id), null);
      assert.ok(await a.resolve(live.id), 'a session with a longer lifetime is still live');
      const purged = await a.purgeExpired();
      assert.ok(purged >= 1, `purged ${purged}`);
      const kept = await adapters[name].dump();
      assert.ok(!kept.includes(hashSessionId(s.id)), 'the expired row is gone');
      assert.ok(kept.includes(hashSessionId(live.id)));
      clock -= lifetimes.anonymousMs + 1;
      record('expiry', { purged });
    });

    test('malformed ids never reach the store', async () => {
      const [a] = nodes();
      for (const bad of ['', 'x', "' OR 1=1 --", 'a'.repeat(44), `${'a'.repeat(42)}=`]) assert.equal(await a.resolve(bad), null);
      record('malformed', 'ok');
    });

    test('cookie: __Host-, HttpOnly, Secure, SameSite=Strict; only a well-formed id is read', async () => {
      const [a] = nodes();
      const sessions = storeSessions(a, { now });
      const { record: r, setCookie } = await sessions.login(null, ALICE);
      assert.match(setCookie, /^__Host-luxel_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Strict$/);
      assert.equal(readSessionCookie(`a=b; __Host-luxel_session=${r.id}`), r.id);
      assert.equal(readSessionCookie('__Host-luxel_session=not-a-session'), null);
      const resolved = await sessions.resolveSession(`__Host-luxel_session=${r.id}`);
      assert.equal(resolved?.userId, 'usr-1001');
      const cleared = await sessions.logout(r.id);
      assert.match(cleared, /Max-Age=0/);
      assert.equal(await sessions.resolveSession(`__Host-luxel_session=${r.id}`), null);
      assert.ok(sessionSetCookie(r, now()).includes('HttpOnly'));
      record('cookie', 'ok');
    });
  });
}
