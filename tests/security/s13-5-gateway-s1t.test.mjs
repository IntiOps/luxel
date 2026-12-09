// Sprint 13.5, S1 consolidation, blind review S1t (ADR-065 §24, M-GATE and M-OPEN): the response gate's invariant.
//
//   No exit from the gate leaves a session that was opened for the request live, unless the response that delivers
//   that session is sent whole.
//
// The finding: the head with the cookie leaves before the store's confirmation; the confirmation succeeds while a key
// set refresh fails; the check after the confirmation refuses and the response was cut, but the session stayed
// confirmed, and after the outage its cookie with a token that was still valid reused it. A delivered session was
// final; now every exit of the gate goes through one finalizer that ends it (the store's abandon, retried until the
// store acknowledges it, awaited) before anything is written, replaced or cut.
//
// Part A, the real luxel-host (the fixture app built with identity.mode "gateway-jwt"), once per session store: the
// memory store, the delegated store over HTTP (httpSessionDelegate and a backend), and the PostgreSQL store over a
// fake pool that models its statements. NOT a PostgreSQL server: the real one is tests/sessions.
// Part B, the gateway with stubbed session hooks: every exit of the gate, in order, with a small model of the store.
// Each refusal has its control (the same request without the fault).
//
// S1u (blind review, round 21): THE RESPONSE IS THE REFUSAL. Nothing of a response leaves (no head, no cookie, for GET
// or HEAD) until the store's confirmation has settled and the check after it passed. So every refusal in this file is
// a whole 401, 503 or 500 without cookie or data, written after the session was ended; before S1u it was a 200 head
// with the cookie followed by a cut. The assertions that required "the head had left, then the response was cut" were
// changed to that, and "before the response was cut" became "before the refusal left". The invariant of the file is
// unchanged: no exit of the gate leaves the session live.
//
// The owner's seventh decision set (2026-12-04, docs/sprints/13.5-owner-decisions-2026-12-04-set7.md) then fixed the
// boundary, and two statements of this file changed with it (the tests of the set itself are s13-5-gateway-s1u):
//  - the close of a session is retried WITHIN A BOUND (its deadline plus the clock margin), not until the store
//    acknowledges it: the refusal is sent when the close is acknowledged or the bound has passed, and a confirmed
//    session whose close was never acknowledged is reported as an orphan (item 7, GAPS);
//  - after the head is written there are no store calls (item 1): a response that delivered its session with its
//    head and whose client leaves in the middle of the body KEEPS the session (the check after confirm was the last
//    one); a client that leaves before anything was written still has its session closed.
// So the invariant reads: no exit of the gate leaves a session of the request live unless the head of the response
// that delivers it was written, the one exception being the reported orphan.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createDelegatedSessionStore, createGateway, createMemoryReplayGuard, createMemorySessionStore, createRateLimiter, httpSessionDelegate, parseViewKeys, watchSessionStore } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { createPgSessionStore } from '../../packages/postgres/dist/src/index.js';
import { jwk, makeKeys, sessionCookieOf, signJwt, startJwksServer, startSessionBackend, DEFERRED } from './hosts/identity-kit.mjs';
import { hostsWithJwksClock, jwksCacheSeconds } from './hosts/jwks-clock.mjs';

const timedHosts = hostsWithJwksClock();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Waits until `check()` is true (at most `ms`). */
async function until(check, ms = 4_000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(10);
  return check();
}

/**
 * One request on its own connection. A response cut after its head resolves too (`cut`). `leave`: the client closes
 * its connection when the head arrives ('head'), with the first data ('data'), or that many milliseconds after it
 * sent the request, whatever has arrived (a number: `left` when nothing had).
 */
function call(origin, path, { method = 'GET', headers = {}, body, leave } = {}) {
  const url = new URL(`${origin}${path}`);
  const sentAt = Date.now();
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method, headers, agent: false }, (res) => {
      const headersAt = Date.now();
      const chunks = [];
      let done = false;
      const answer = (cut) => {
        if (done) return;
        done = true;
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), cookies: [res.headers['set-cookie'] ?? []].flat(), sentAt, headersAt, endAt: Date.now(), cut });
      };
      res.on('error', () => answer(true));
      if (leave === 'head') {
        r.destroy();
        return answer(true);
      }
      res.on('data', (d) => {
        chunks.push(d);
        if (leave === 'data') {
          r.destroy();
          answer(true);
        }
      });
      res.on('end', () => answer(false));
      res.on('close', () => answer(!res.complete));
    });
    r.on('error', (error) => (typeof leave === 'number' ? undefined : reject(error)));
    if (typeof leave === 'number') {
      setTimeout(() => {
        r.destroy();
        // Resolves only when no response had arrived (a response resolves by itself).
        resolve({ status: undefined, headers: {}, text: '', cookies: [], sentAt, headersAt: undefined, endAt: Date.now(), cut: true, left: true });
      }, leave);
    }
    if (body !== undefined) r.write(body);
    r.end();
  });
}

/* ════════════════════════════════════════════════════════════════════════════════════════════════════════════════
 * Part A: the real luxel-host, once per session store
 * ════════════════════════════════════════════════════════════════════════════════════════════════════════════════ */

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1t');
const ISS = 'https://sso.example.test/realms/pilot';
const SECRET = 'test-backend-secret-0123456789abcdef-0123456789';
const KINDS = ['memory', 'delegated', 'postgres'];
/** Ninth owner set (stage S1-A): a gateway-jwt host on the delegated store does not start (LUXEL-M002): its tests are deferred to S1-C. */
const DEFERRED_KINDS = { delegated: DEFERRED.S1C };
const keys = makeKeys();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const token = (sub, header = {}) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1', ...header }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: nowSeconds() - 5, exp: nowSeconds() + 3600, name: `Name of ${sub}` }, keys.rsa.privateKey);
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const idOf = (cookie) => cookie.slice(cookie.indexOf('=') + 1);

/** The session store of each host is the test's: the bindings take it from here when luxel-host imports them. */
const REGISTRY = Symbol.for('luxel.test.s1t');
const handedOver = [];
globalThis[REGISTRY] = { take: () => handedOver.shift() };
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
// The test's store (memory, delegated or PostgreSQL over a fake pool), wrapped so the test can act while a call is in flight.
export const sessionStore = globalThis[Symbol.for('luxel.test.s1t')]?.take();
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: String(claims.name ?? '') });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;

/**
 * A fake pg pool for the statements of createPgSessionStore that this file's requests run. It models what the gate's
 * undo relies on: a row is live when it is not expired, not a tombstone and (provisional) before its deadline; the
 * confirmation clears the deadline of a live row; the abandon turns the row, confirmed or not, into a tombstone. Each
 * statement outside a transaction commits when it returns; a transaction's changes are applied at COMMIT.
 */
function fakePg() {
  const sessions = new Map();
  const epochs = new Map();
  let sequence = 0;
  /** B3 fix round 3 (ADR-065 §26): a sealed row is live only before its delivery deadline (and only for its own request). */
  const sealed = (row) => row.sealed_until !== null && row.sealed_until !== undefined;
  const live = (row, at) => Boolean(row) && !row.abandoned && Number(row.expires_at) > Number(at) && (row.pending_until === null || Number(row.pending_until) > Number(at)) && (!sealed(row) || Number(row.sealed_until) > Number(at));
  async function exec(text, values = [], tx) {
    const sql = text.replace(/\s+/g, ' ').trim();
    if (/^SELECT pg_advisory/.test(sql) || sql.startsWith('CREATE')) return { rows: [], rowCount: 0 };
    if (sql === 'BEGIN') return Object.assign(tx, { epochs: new Map(), deletes: new Set() }) && { rows: [], rowCount: 0 };
    // B3 (0.2.0-beta.1): the final read's transaction bounds its statements by the time left (nothing to model here).
    if (/^SELECT set_config\('statement_timeout', \$1, true\), set_config\('idle_in_transaction_session_timeout', \$2, true\)$/.test(sql)) return { rows: [{}], rowCount: 1 };
    if (sql === 'COMMIT' || sql === 'ROLLBACK') {
      if (sql === 'COMMIT') {
        for (const [user, epoch] of tx.epochs ?? []) epochs.set(user, epoch);
        for (const hash of tx.deletes ?? []) sessions.delete(hash);
      }
      return { rows: [], rowCount: 0 };
    }
    if (/_revocation \(user_id, epoch, touched_at\) VALUES \(\$1, nextval\(\S+\), \$2\) ON CONFLICT \(user_id\) DO UPDATE/.test(sql)) {
      (tx?.epochs ?? epochs).set(values[0], ++sequence);
      return { rows: [], rowCount: 1 };
    }
    if (/_revocation \(user_id, epoch, touched_at\) VALUES \(\$1, nextval\(\S+\), \$2\) ON CONFLICT \(user_id\) DO NOTHING/.test(sql)) {
      if (!epochs.has(values[0])) epochs.set(values[0], ++sequence);
      return { rows: [], rowCount: 1 };
    }
    if (/^SELECT epoch FROM/.test(sql)) return epochs.has(values[0]) ? { rows: [{ epoch: String(epochs.get(values[0])) }], rowCount: 1 } : { rows: [], rowCount: 0 };
    if (/^WITH gone AS \(DELETE FROM \S+ WHERE id_hash = \$7\) INSERT INTO/.test(sql)) {
      // 0.2.0-beta.1 (B4): the twelfth value is the purge deadline of a provisional open.
      // B3 fix round 3: the thirteenth is the seal of an open made for a request.
      const [hash, userId, roles, displayName, createdAt, expiresAt, replaced, identityKey, condition, pendingUntil, , pendingPurgeAt, sealedUntil] = values;
      if (sessions.has(hash)) throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
      if (replaced) sessions.delete(replaced);
      const insert = condition === null || condition === undefined || (epochs.has(userId) && String(epochs.get(userId)) === String(condition));
      if (insert) sessions.set(hash, { id_hash: hash, user_id: userId, roles, display_name: displayName, created_at: createdAt, expires_at: expiresAt, identity_key: identityKey, abandoned: false, pending_until: pendingUntil ?? null, pending_purge_at: pendingPurgeAt ?? null, sealed_until: sealedUntil ?? null });
      return { rows: [], rowCount: insert ? 1 : 0 };
    }
    if (/^SELECT \* FROM \S+ WHERE id_hash = \$1 AND expires_at > \$2 AND NOT abandoned AND \(pending_until IS NULL OR pending_until > \$2\) AND \(sealed_until IS NULL OR sealed_until > \$2\)$/.test(sql)) {
      // The read of the request that opened the session (S1u): a provisional row before its deadline is returned.
      const row = sessions.get(values[0]);
      return live(row, values[1]) ? { rows: [row], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (/^SELECT \* FROM \S+ WHERE id_hash = \$1 AND expires_at > \$2 AND NOT abandoned AND pending_until IS NULL AND sealed_until IS NULL$/.test(sql)) {
      // The ordinary read (S1u): a provisional row is never returned, whatever its deadline.
      const row = sessions.get(values[0]);
      return live(row, values[1]) && row.pending_until === null && !sealed(row) ? { rows: [row], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (/^UPDATE \S+ SET sealed_until = NULL, unused_until = NULL WHERE id_hash = \$1 AND pending_until IS NULL AND expires_at > \$2 AND NOT abandoned AND \(pending_until IS NULL OR pending_until > \$2\) AND \(sealed_until IS NULL OR sealed_until > \$2\)$/.test(sql)) {
      // unseal (B3 fix round 3): one statement; a live, confirmed row becomes an ordinary session.
      const row = sessions.get(values[0]);
      if (!live(row, values[1]) || row.pending_until !== null) return { rows: [], rowCount: 0 };
      row.sealed_until = null;
      row.unused_until = null;
      return { rows: [], rowCount: 1 };
    }
    if (/^UPDATE \S+ SET pending_until = NULL WHERE id_hash = \$1 AND expires_at > \$2 AND NOT abandoned AND \(pending_until IS NULL OR pending_until > \$2\) AND \(sealed_until IS NULL OR sealed_until > \$2\)$/.test(sql)) {
      // confirm: one statement; true only for a row that is live.
      const row = sessions.get(values[0]);
      if (!live(row, values[1])) return { rows: [], rowCount: 0 };
      row.pending_until = null;
      return { rows: [], rowCount: 1 };
    }
    if (/^INSERT INTO \S+ \(id_hash, user_id, roles, display_name, created_at, expires_at, identity_key, abandoned\) VALUES .* ON CONFLICT \(id_hash\) DO UPDATE SET .*abandoned = true, pending_until = NULL$/.test(sql)) {
      // abandon: the row, whatever it was (a confirmed session too), becomes a tombstone.
      sessions.set(values[0], { id_hash: values[0], user_id: null, roles: null, display_name: null, created_at: values[1], expires_at: values[2], identity_key: null, abandoned: true, pending_until: null });
      return { rows: [], rowCount: 1 };
    }
    if (/^DELETE FROM \S+ WHERE user_id = \$1$/.test(sql)) {
      const hashes = [...sessions.values()].filter((row) => row.user_id === values[0]).map((row) => row.id_hash);
      for (const hash of hashes) {
        if (tx?.deletes) tx.deletes.add(hash);
        else sessions.delete(hash);
      }
      return { rows: [], rowCount: hashes.length };
    }
    if (/^DELETE FROM \S+ WHERE id_hash = \$1$/.test(sql)) return { rows: [], rowCount: Number(sessions.delete(values[0])) };
    const purgeBySkew = /^DELETE FROM \S+ WHERE expires_at <= \$1 OR \(pending_until IS NOT NULL AND COALESCE\(pending_purge_at, unused_until, pending_until\) <= \$1\) OR unused_until <= \$1$/.test(sql);
    if (purgeBySkew || /^DELETE FROM \S+ WHERE expires_at <= \$1 OR pending_until <= \$1 OR unused_until <= \$1$/.test(sql)) {
      // Sprint 12.6, E6: also a session opened for a request and never read since its confirmation, past its bound.
      // 0.2.0-beta.1 (B4): a provisional row is judged by its purge deadline (for a row without one, its unused mark,
      // then its deadline).
      let count = 0;
      const purgeAt = (row) => (purgeBySkew ? (row.pending_purge_at ?? row.unused_until ?? row.pending_until) : row.pending_until);
      for (const [hash, row] of sessions) if (Number(row.expires_at) <= Number(values[0]) || (row.pending_until !== null && Number(purgeAt(row)) <= Number(values[0])) || (row.unused_until != null && Number(row.unused_until) <= Number(values[0]))) count += Number(sessions.delete(hash));
      return { rows: [], rowCount: count };
    }
    if (/^DELETE FROM \S+_revocation r WHERE/.test(sql)) return { rows: [], rowCount: 0 };
    throw new Error(`fake pg: unexpected statement ${sql.slice(0, 90)}`);
  }
  const pool = {
    query: (text, values) => exec(text, values, null),
    connect: async () => {
      const tx = {};
      return { query: (text, values) => exec(text, values, tx), release() {} };
    },
  };
  /** The rows that are a session a request could use now. */
  return { pool, sessions, usable: () => [...sessions.values()].filter((row) => live(row, Date.now())) };
}

test('B3 fake pool: unseal clears the unused mark with the seal', async () => {
  const pg = fakePg();
  const now = 1_900_000_000_000;
  const store = createPgSessionStore({ pool: pg.pool, now: () => now });
  const { id } = await store.createAnonymous({ pendingUntil: now + 1_000, sealed: true });
  assert.equal(await store.confirm(id), true);
  const [row] = pg.sessions.values();
  row.unused_until = now + 2_000;
  assert.equal(await store.unseal(id), true);
  assert.equal(row.sealed_until, null);
  assert.equal(row.unused_until, null);
});

/**
 * A store with a hook after its confirmation answered, and failures a test asks for; every call that matters is listed.
 * Ninth owner set (stage S1-A): watched with watchSessionStore, the one wrapper luxel-host admits (it admits a store by
 * the factory that made it, never by its kind): the watcher sees each call and may fail or delay it, never change it.
 */
function hookedStore(inner) {
  const hooks = { afterConfirm: null, resolveFails: 0, abandonFails: 0 };
  const calls = [];
  const store = watchSessionStore(inner, {
    before({ method, args: [id] }) {
      if (method === 'resolve' && hooks.resolveFails > 0) {
        hooks.resolveFails -= 1;
        calls.push(['resolve-failed', id, Date.now()]);
        throw new Error('the store is down');
      }
      if (method === 'abandon' && hooks.abandonFails > 0) {
        hooks.abandonFails -= 1;
        calls.push(['abandon-failed', id, Date.now()]);
        throw new Error('the store is down');
      }
    },
    async after({ method, args: [id] }, answer) {
      if (method === 'rotate') calls.push(['open', answer.id, Date.now()]);
      else if (method === 'abandon') calls.push(['abandoned', id, Date.now()]);
      else if (method === 'confirm') {
        calls.push([answer ? 'confirmed' : 'not-confirmed', id, Date.now()]);
        const hook = hooks.afterConfirm;
        hooks.afterConfirm = null;
        if (hook) await hook(id);
      }
    },
  });
  return { store, hooks, calls };
}

const labs = {};
const hosts = [];
const logs = [];
const env = {};
let jwks;
let backend;
const output = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
/** Every line luxel-host writes is kept (and not echoed). */
const capture = (stream) => (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  if (text.startsWith('{"ts":') || text.startsWith('{"access":')) {
    logs.push(text);
    return true;
  }
  return output[stream](chunk, ...rest);
};
/** A line of that message, matching `pattern`, written since `mark` (a value of `logs.length`). */
const logged = (mark, message, pattern) => logs.slice(mark).some((line) => line.includes(`"msg":"${message}"`) && pattern.test(line));
const ENDED_UNDELIVERED = /"level":"warn".*"reason":"closed-again-refused"/;

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `s1t:${Buffer.alloc(32, 11).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  delete process.env.LUXEL_ENV;
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  backend = await startSessionBackend(SECRET);
  mkdirSync(TMP, { recursive: true });
  const app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks' },`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const built = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  process.stdout.write = capture('out');
  process.stderr.write = capture('err');
  for (const kind of KINDS.filter((k) => !DEFERRED_KINDS[k])) {
    // One copy of the built app per host: each imports its own bindings module, which takes this host's store.
    const dir = join(TMP, `host-${kind}`);
    cpSync(app, dir, { recursive: true });
    const pg = kind === 'postgres' ? fakePg() : null;
    const inner = kind === 'memory' ? createMemorySessionStore() : kind === 'delegated' ? createDelegatedSessionStore(httpSessionDelegate({ url: backend.url, secret: SECRET })) : createPgSessionStore({ pool: pg.pool });
    const { store, hooks, calls } = hookedStore(inner);
    writeFileSync(join(dir, 'luxel.config.json'), JSON.stringify({ ...built, identity: { ...built.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1, jwksCacheSeconds } }));
    handedOver.push(store);
    const host = await timedHosts.start(join(dir, 'luxel.config.json'), 0);
    hosts.push(host);
    labs[kind] = { kind, origin: `http://127.0.0.1:${host.port}`, inner, hooks, calls, pg };
    assert.equal(inner.kind, kind, `the ${kind} host runs on the ${inner.kind} store`);
  }
  assert.equal(handedOver.length, 0, 'every host took its own store');
});
after(async () => {
  process.stdout.write = output.out;
  process.stderr.write = output.err;
  for (const host of hosts) await host.close();
  await jwks?.close();
  await backend?.close();
  delete globalThis[REGISTRY];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

/** What the store was asked about `id`, in order. */
const asked = (lab, id) => lab.calls.filter((entry) => entry[1] === id).map((entry) => entry[0]);
const at = (lab, id, what) => lab.calls.find((entry) => entry[1] === id && entry[0] === what)?.[2];
/** The cookie a client would send for a session id (the name is luxel-host's). */
const cookieFor = (id) => `__Host-luxel_session=${id}`;

/**
 * A first request with a valid token (no cookie): the gate opens a session for it, and the page is its delivery.
 * `fault` runs while the store's confirmation is in flight, after the store confirmed (S1u: nothing of the response
 * has left then). `id`: the session the store opened for the request (a refusal carries no cookie to read it from).
 */
async function firstPage(lab, sub, fault) {
  // The key set may be fetched again at most once per second (jwksMinRefreshSeconds: 1): a refresh is possible now.
  await sleep(1_100);
  lab.hooks.afterConfirm = fault ?? null;
  const mark = lab.calls.length;
  const answer = await call(lab.origin, '/dom/contacts', { headers: auth(token(sub)) });
  const cookie = sessionCookieOf(answer);
  const id = lab.calls.slice(mark).find((entry) => entry[0] === 'open')?.[1];
  return { answer, cookie, id };
}
/**
 * S1u: what every refused delivery has in common: the response IS the refusal. A whole answer with that status, the
 * page's Content Security Policy with Trusted Types, no cookie, and nothing of the page.
 */
function assertRefusal(name, { answer, cookie, id }, status) {
  assert.equal(answer.status, status, `${name}: the refusal (${answer.status}: ${answer.text.slice(0, 80)})`);
  assert.equal(answer.cut, false, `${name}: a whole answer, not a cut response`);
  assert.equal(cookie, undefined, `${name}: no session cookie`);
  assert.deepEqual(answer.cookies, [], `${name}: no cookie at all`);
  assert.ok(!/<html|<\/html>|<body/i.test(answer.text), `${name}: nothing of the page`);
  assert.ok(id && !JSON.stringify([answer.headers, answer.text]).includes(id), `${name}: the id of the session is nowhere in the answer`);
  assert.match(String(answer.headers['content-security-policy']), /require-trusted-types-for 'script'; trusted-types 'none'/, `${name}: the Content Security Policy with Trusted Types`);
}
/**
 * The session is ended in the store: asked after its confirmation, acknowledged before the refusal left, not live
 * for any reader, and (seen in the backend and in the fake table themselves) no usable session of that user is left.
 */
async function assertEnded(name, lab, { answer, id }, userId) {
  const order = asked(lab, id);
  assert.deepEqual(order.slice(0, 2), ['open', 'confirmed'], `${name}: control: the store had confirmed the session (${order})`);
  assert.equal(order.at(-1), 'abandoned', `${name}: the store acknowledged the end of the session (${order})`);
  assert.ok(at(lab, id, 'abandoned') <= answer.headersAt, `${name}: the session was ended before the refusal left`);
  assert.equal(await lab.inner.resolve(id), null, `${name}: the session is not live in the ${lab.kind} store`);
  assert.equal(await lab.inner.resolve(id, { provisional: true }), null, `${name}: nor for the request that opened it`);
  if (lab.kind === 'delegated') assert.equal(backend.signedIn().filter((session) => session.principal.userId === userId).length, 0, `${name}: the backend holds no session of the user`);
  if (lab.pg) assert.equal(lab.pg.usable().filter((row) => row.user_id === userId).length, 0, `${name}: the table holds no usable row of the user`);
}

for (const kind of KINDS) {
  test(`S1t blocker (${kind} store): a key set outage observed while the store confirms a session ends that session before the refusal (503, no cookie, no data) leaves; after the outage its id with a valid token is no session (a new one is opened); control: a delivered session is kept and reused`, { skip: DEFERRED_KINDS[kind] }, async () => {
    const lab = labs[kind];
    try {
      // Control: no fault. The session is confirmed and live, and the next request with its cookie reuses it.
      const control = await firstPage(lab, `${kind}-control`);
      assert.equal(control.answer.status, 200, control.answer.text.slice(0, 120));
      assert.equal(control.answer.cut, false, 'control: the whole page');
      assert.ok(control.answer.text.includes('</html>'), 'control: the page');
      assert.equal(control.cookie, cookieFor(control.id), 'control: the cookie is the session the store opened for the request');
      assert.deepEqual(asked(lab, control.id), ['open', 'confirmed'], 'control: opened, confirmed, never ended');
      assert.ok(at(lab, control.id, 'confirmed') <= control.answer.headersAt, 'control (S1u): confirmed before the head arrived');
      assert.ok(await lab.inner.resolve(control.id), 'control: the session is live');
      const again = await call(lab.origin, '/dom/contacts', { headers: { ...auth(token(`${kind}-control`)), Cookie: control.cookie } });
      assert.equal(again.status, 200);
      assert.equal(sessionCookieOf(again), undefined, 'control: the session is reused (no new cookie)');

      // The held keys expire while the store confirms, and a concurrent request observes the failed refresh.
      const sub = `${kind}-outage`;
      const mark = logs.length;
      let trigger;
      const first = await firstPage(lab, sub, async () => {
        jwks.state.fail = true;
        timedHosts.expire(Number(new URL(lab.origin).port));
        trigger = await call(lab.origin, '/dom/contacts', { headers: auth(token('someone-else', { kid: 'kid-not-in-the-set' })) });
      });
      assert.equal(trigger?.status, 503, 'the concurrent request observed the outage');
      assertRefusal('outage', first, 503);
      await assertEnded('outage', lab, first, `kc-${sub}`);
      assert.ok(logged(mark, 'luxel.session.check', ENDED_UNDELIVERED), 'logged: the session was ended and nothing of its response was sent');
      assert.ok(!logs.slice(mark).some((line) => line.includes(first.id)), 'no log line holds the session id');

      // After the outage: the id of the ended session, sent as a cookie with a token that is still valid, is no session.
      jwks.state.fail = false;
      await sleep(1_100);
      const next = await call(lab.origin, '/dom/contacts', { headers: { ...auth(token(sub)), Cookie: cookieFor(first.id) } });
      assert.equal(next.status, 200, next.text.slice(0, 120));
      assert.equal(next.cut, false);
      const cookie = sessionCookieOf(next);
      assert.ok(cookie && cookie !== cookieFor(first.id), 'a new session was opened for the request (the ended one is not reused)');
      assert.equal(await lab.inner.resolve(first.id), null, 'the ended session is still not live');
      assert.ok(await lab.inner.resolve(idOf(cookie)), 'control: the new session is live');
    } finally {
      jwks.state.fail = false;
      Object.assign(lab.hooks, { afterConfirm: null, resolveFails: 0, abandonFails: 0 });
    }
  });

  test(`S1t (${kind} store): a user revoked while the store confirms a session (401), and a store error in the check after the confirmation (503), end the session (the undo retried until acknowledged) before the refusal leaves`, { skip: DEFERRED_KINDS[kind] }, async () => {
    const lab = labs[kind];
    try {
      // The user is revoked right after the store confirmed the session.
      let mark = logs.length;
      const revoked = await firstPage(lab, `${kind}-revoked`, async () => void (await lab.inner.revokeUser(`kc-${kind}-revoked`)));
      assertRefusal('revoked', revoked, 401);
      await assertEnded('revoked', lab, revoked, `kc-${kind}-revoked`);
      assert.ok(logged(mark, 'luxel.session.check', ENDED_UNDELIVERED), 'revoked: logged');

      // The store fails when the gate reads the session after the confirmation, and refuses the undo twice.
      mark = logs.length;
      const failing = await firstPage(lab, `${kind}-store-error`, () => {
        lab.hooks.resolveFails = 1;
        lab.hooks.abandonFails = 2;
      });
      assertRefusal('store error', failing, 503);
      await assertEnded('store error', lab, failing, `kc-${kind}-store-error`);
      assert.deepEqual(asked(lab, failing.id), ['open', 'confirmed', 'resolve-failed', 'abandon-failed', 'abandon-failed', 'abandoned'], 'the check failed, and the undo was retried until the store acknowledged it');
      assert.ok(logged(mark, 'luxel.session.check', ENDED_UNDELIVERED), 'store error: logged');
      assert.ok(logged(mark, 'luxel.identity.session.undo', /"level":"error".*"reason":"undo-retried"/), 'the undo that the store refused is logged while it is retried');
      assert.ok(logged(mark, 'luxel.identity.session.undone', /./), 'and its acknowledgement');
      // The store works again: the id of the ended session with a valid token is not that session.
      const next = await call(lab.origin, '/dom/contacts', { headers: { ...auth(token(`${kind}-store-error`)), Cookie: cookieFor(failing.id) } });
      assert.equal(next.status, 200, next.text.slice(0, 120));
      const cookie = sessionCookieOf(next);
      assert.ok(cookie && cookie !== cookieFor(failing.id), 'a new session, not the ended one');
    } finally {
      Object.assign(lab.hooks, { afterConfirm: null, resolveFails: 0, abandonFails: 0 });
    }
  });
}

/* ════════════════════════════════════════════════════════════════════════════════════════════════════════════════
 * Part B: the gateway with stubbed session hooks: every exit of the gate
 * ════════════════════════════════════════════════════════════════════════════════════════════════════════════════ */

const LIFETIME = 600;
const MARGIN = 200;
const manifest = (viewId) => ({
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId,
  title: viewId,
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones: [{ zoneId: 'result', kind: 'status' }],
  events: [],
  addresses: ['result'],
});
const ALICE = { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' };
const fresh = () => ({
  live: true,
  liveThrows: false,
  frozen: false,
  /** 'holds' | 'invalid' | 'unavailable' | 'throws' (the hook itself fails). */
  credential: 'holds',
  starts: [],
  abandons: [],
  confirms: [],
  lines: [],
  /** How many of the next undo calls the store refuses. */
  abandonFails: 0,
  /** false, or 'lost': the store applies the confirmation and its answer is lost. */
  confirmFails: false,
  onConfirm: null,
  beforeWrite: null,
  /** The model of the store: id → { confirmed }. A row exists from the open until the store acknowledged an abandon. */
  rows: new Map(),
  /** What really leaves, in order (under the gate): head, end. */
  wire: [],
});
const g = fresh();
const reset = () => Object.assign(g, fresh());
const stub = createGateway({
  views: [{ viewId: 'pub', public: true, load: async () => ({ stateVersion: 1, zones: { result: { text: 'hello' } } }), handleEvent: async () => ({ ok: true, stateVersion: 2, ops: [], replayed: false }) }],
  manifests: () => manifest('pub'),
  resolveSession: (cookie) => (/sid=alice/.test(cookie ?? '') ? ALICE : null),
  startSession: async (options) => {
    g.starts.push({ id: options?.id, pendingUntil: options?.pendingUntil, at: Date.now() });
    g.rows.set(options.id, { confirmed: false });
    return { session: { id: options.id, userId: null, csrfToken: `csrf-${options.id.slice(0, 8)}` }, setCookie: `sid=v-${options.id.slice(0, 6)}; Path=/; HttpOnly` };
  },
  endSession: async () => 'sid=; Max-Age=0',
  abandonSession: async (session) => {
    const entry = { id: session.id, at: Date.now(), acknowledged: false };
    g.abandons.push(entry);
    if (g.abandonFails > 0) {
      g.abandonFails -= 1;
      throw new Error('the store is down');
    }
    g.rows.delete(session.id);
    entry.acknowledged = true;
  },
  confirmSession: async (session) => {
    g.confirms.push(session.id);
    const row = g.rows.get(session.id);
    if (row) row.confirmed = true;
    if (g.onConfirm) await g.onConfirm();
    // 'lost': the store applied the confirmation (above), and its answer never arrived.
    if (g.confirmFails === 'lost') throw new Error('the store is down');
    return Boolean(row);
  },
  openDelivery: { lifetimeMs: LIFETIME, marginMs: MARGIN },
  sessionLive: async () => {
    if (g.liveThrows) throw new Error('the store is down');
    return g.live;
  },
  sessionsFrozen: () => g.frozen,
  credentialNow: () => {
    if (g.credential === 'throws') throw new Error('the credential hook failed');
    return g.credential;
  },
  viewKeys: parseViewKeys(`u1:${Buffer.alloc(32, 9).toString('base64')}`),
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  sessionStartLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  publicRateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  replayGuard: createMemoryReplayGuard(),
  logger: (level, message, fields) => g.lines.push({ level, message, ...fields }),
});

/** A page's own headers: the framework's security headers (a Content Security Policy with Trusted Types), and app data. */
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; script-src 'sha256-c2hhLW9mLXRoZS1ydW50aW1l'; require-trusted-types-for 'script'; trusted-types 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Account': 'alice-account-7',
  'Set-Cookie': 'app-pref=alice-setting',
  ETag: '"alice-data"',
};
const pageHeader = (name) => Object.entries(PAGE_HEADERS).find(([key]) => key.toLowerCase() === name)?.[1];
let server;
let origin;
before(async () => {
  server = createServer((req, res) => {
    /** A route that fails shows in the test (a cut connection), never as an unhandled rejection. */
    const failed = (error) => {
      g.lines.push({ level: 'test', message: 'route failed', reason: String(error) });
      res.destroy();
    };
    const writeHead = res.writeHead;
    res.writeHead = (...args) => {
      g.wire.push('head');
      return writeHead.apply(res, args);
    };
    const end = res.end;
    res.end = (...args) => {
      g.wire.push('end');
      return end.apply(res, args);
    };
    /** A request for which a visitor session is opened, as luxel-host opens one for a page. */
    const opened = async () => {
      const access = await stub.pageSession(undefined, ['pub'], null, undefined, req);
      stub.holdOpen(req, res, { session: access.session, setCookie: access.setCookie, open: access.open });
      stub.carry(req, access.session);
      return access;
    };
    if (req.url === '/direct') {
      // A path that calls no check, acting with a session.
      stub.guard(req, res);
      stub.carry(req, ALICE);
      if (g.beforeWrite) g.beforeWrite();
      res.writeHead(200, PAGE_HEADERS);
      res.end('<p>alice private data</p>');
      return;
    }
    if (req.url === '/open-page') {
      // The page that delivers the session opened for its request.
      stub.guard(req, res);
      void opened().then((access) => {
        if (g.beforeWrite) g.beforeWrite();
        res.writeHead(200, { ...PAGE_HEADERS, 'X-Luxel-CSRF': access.session.csrfToken });
        res.end('<p>the page of the new session</p>');
      }, failed);
      return;
    }
    if (req.url === '/open-stream') {
      // A response that delivers the session and never ends by itself (its client leaves in the middle).
      stub.guard(req, res);
      void opened().then(() => {
        res.writeHead(200, { ...PAGE_HEADERS });
        res.write('<p>the first part</p>');
      }, failed);
      return;
    }
    if (!stub.handle(req, res)) res.writeHead(599).end('not mine');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const state = (options = {}) => call(origin, '/_luxel/view/pub', { headers: meta, ...options });
const ended = () => g.abandons.filter((entry) => entry.acknowledged);
const said = (message, pattern, level) => g.lines.some((line) => line.message === message && (level === undefined || line.level === level) && pattern.test(String(line.reason ?? '')));

test('S1t invariant: a refusal after the confirmation of a session ends the session, acknowledged by the store, before the refusal leaves, and the response is that refusal: no head of the success, no cookie, no data (revoked, credential, key set outage, store error, with the confirmation answered or failed); control: the delivery is kept', async () => {
  try {
    reset();
    const ok = await state();
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.cut, false);
    assert.ok(ok.text.includes('hello'), 'control: the whole answer');
    assert.equal(ok.cookies.length, 1, 'control: the cookie');
    assert.deepEqual(g.abandons, [], 'control: nothing is ended');
    assert.deepEqual([...g.rows.values()], [{ confirmed: true }], 'control: the session is live and confirmed');
    assert.deepEqual(g.wire, ['head', 'end'], 'control: the whole response left');

    for (const [name, fault, confirmFails, status] of [
      ['revoked while the store confirmed', () => (g.live = false), false, 401],
      ['the credential stopped holding', () => (g.credential = 'invalid'), false, 401],
      ['a key set outage was observed', () => (g.frozen = true), false, 503],
      ['the credential check became unavailable', () => (g.credential = 'unavailable'), false, 503],
      ['the store failed in the check after the confirmation', () => (g.liveThrows = true), false, 503],
      // The confirmation was applied and its answer lost, while the key set failed: not retried, and not trusted to
      // have failed either.
      ['a key set outage while the confirmation\'s answer was lost', () => (g.frozen = true), 'lost', 503],
    ]) {
      reset();
      g.onConfirm = fault;
      g.confirmFails = confirmFails;
      const refused = await state();
      assert.equal(refused.status, status, `${name}: the refusal (${refused.text})`);
      assert.equal(refused.cut, false, `${name}: a whole answer, not a cut response`);
      assert.deepEqual(refused.cookies, [], `${name}: no cookie`);
      assert.ok(!refused.text.includes('hello'), `${name}: no data`);
      assert.equal(refused.headers['x-luxel-csrf'], undefined, `${name}: no CSRF token of the session`);
      assert.deepEqual(g.wire, ['head', 'end'], `${name}: one head left: the refusal's`);
      assert.deepEqual(g.confirms, [g.starts[0].id], `${name}: control: the store was asked to confirm the session, once`);
      assert.equal(g.abandons.length, 1, `${name}: one undo call`);
      assert.deepEqual(ended().map((entry) => entry.id), [g.starts[0].id], `${name}: the session opened for the request was ended in the store`);
      assert.ok(ended()[0].at <= refused.headersAt, `${name}: before the refusal left`);
      assert.equal(g.rows.size, 0, `${name}: no session of the request is left in the store`);
      assert.ok(said('luxel.session.check', /^closed-again-refused$/, 'warn'), `${name}: logged`);
    }

  } finally {
    reset();
  }
});

test('S1t invariant (set 7: bounded): the undo of a session whose confirmation was asked is retried, and nothing (the refusal included) leaves before the store acknowledges it or the session\'s deadline plus the margin has passed; a close never acknowledged by then is reported as an orphan and the refusal is sent', async () => {
  try {
    // Acknowledged within the bound: the store refuses the undo three times.
    reset();
    g.onConfirm = () => (g.live = false);
    g.abandonFails = 3;
    const refused = await state();
    assert.equal(refused.status, 401, refused.text);
    assert.equal(refused.cut, false, 'a whole refusal');
    assert.deepEqual(refused.cookies, [], 'no cookie');
    assert.ok(!refused.text.includes('hello'), 'no data');
    assert.equal(g.abandons.length, 4, `four undo calls (${g.abandons.length})`);
    assert.deepEqual(ended().map((entry) => entry.id), [g.starts[0].id], 'acknowledged at last');
    assert.ok(refused.headersAt >= ended()[0].at, 'the refusal left only after the store acknowledged the end of the session');
    assert.deepEqual(g.wire, ['head', 'end'], 'and nothing left before it');
    assert.equal(g.rows.size, 0, 'no session left');
    assert.ok(said('luxel.session.undo', /^undo-retried$/, 'error'), 'the unacknowledged undo of such a session is logged while it is retried');
    assert.ok(!said('luxel.session.orphan', /./), 'control: an acknowledged close reports no orphan');

    // Never acknowledged: the wait ends at the deadline plus the margin (before set 7 it had no end).
    reset();
    g.onConfirm = () => (g.live = false);
    g.abandonFails = Number.POSITIVE_INFINITY;
    const late = await state();
    assert.equal(late.status, 401, late.text);
    assert.equal(late.cut, false, 'a whole refusal');
    assert.deepEqual(late.cookies, [], 'no cookie');
    assert.ok(!late.text.includes('hello'), 'no data');
    const { id, pendingUntil } = g.starts[0];
    assert.ok(late.headersAt >= pendingUntil + MARGIN - 20, `the refusal was held until the deadline plus the margin (${late.headersAt - pendingUntil - MARGIN} ms after it)`);
    assert.ok(late.headersAt < pendingUntil + MARGIN + 1_500, 'and not longer: the close is bounded');
    assert.ok(g.abandons.length >= 3 && ended().length === 0, `the undo was retried until then (${g.abandons.length} calls), never acknowledged`);
    assert.ok(g.abandons.every((entry) => entry.at <= late.headersAt), 'no undo call after the refusal left');
    assert.deepEqual(g.wire, ['head', 'end'], 'one head left: the refusal\'s');
    assert.deepEqual([...g.rows.values()], [{ confirmed: true }], 'the confirmed session is left in the store: the orphan (GAPS)');
    assert.ok(said('luxel.session.orphan', /./, 'error'), 'reported as an orphan');
    assert.ok(!JSON.stringify(g.lines).includes(id), 'without its id');
  } finally {
    reset();
  }
});

test('S1t major: a failure of the gate itself (a credential hook that throws) answers the fixed 500 with the replaced response\'s Content Security Policy and Trusted Types, and nothing else of it; a session opened for the request is ended first, before or after its confirmation (S1u: the 500, never a cut success)', async () => {
  const SECURITY = ['content-security-policy', 'x-content-type-options', 'cross-origin-opener-policy', 'referrer-policy'];
  try {
    // Control: the page as written.
    reset();
    const ok = await call(origin, '/direct', { headers: meta });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['content-security-policy'], PAGE_HEADERS['Content-Security-Policy'], 'control');

    // No session opened: the hook throws at the decision.
    reset();
    g.credential = 'throws';
    const failed = await call(origin, '/direct', { headers: meta });
    assert.equal(failed.status, 500, failed.text);
    assert.equal(failed.text, 'Internal Server Error', 'the fixed answer');
    for (const name of SECURITY) assert.equal(failed.headers[name], pageHeader(name), `the 500 keeps ${name} of the response it replaces`);
    assert.match(failed.headers['content-security-policy'], /require-trusted-types-for 'script'; trusted-types 'none'/, 'Trusted Types are kept');
    assert.equal(failed.headers['x-account'], undefined, 'no app header');
    assert.equal(failed.headers.etag, undefined, 'nothing that described the body');
    assert.deepEqual(failed.cookies, [], 'no cookie');
    assert.equal(failed.headers['cache-control'], 'no-store');
    assert.ok(said('luxel.failure', /^response-gate$/, 'error'), 'logged');

    // A session was opened for the request: it is ended before the 500, which carries nothing of it.
    reset();
    g.beforeWrite = () => (g.credential = 'throws');
    const opened = await call(origin, '/open-page', { headers: meta });
    assert.equal(opened.status, 500, opened.text);
    assert.ok(!opened.text.includes('new session'), 'no data');
    for (const name of SECURITY) assert.equal(opened.headers[name], pageHeader(name), `with a session opened: the 500 keeps ${name}`);
    assert.equal(opened.headers['x-luxel-csrf'], undefined, 'no CSRF token of the session');
    assert.deepEqual(opened.cookies, [], 'no cookie');
    assert.deepEqual(g.confirms, [], 'never confirmed');
    assert.deepEqual(ended().map((entry) => entry.id), [g.starts[0].id], 'the session was ended');
    assert.ok(ended()[0].at <= opened.headersAt, 'before the answer left');
    assert.equal(g.rows.size, 0, 'no session left');

    // The hook throws after the store confirmed the session (S1u: nothing had left): the session is ended, then the
    // same fixed 500, with no cookie and nothing of the session.
    reset();
    g.onConfirm = () => (g.credential = 'throws');
    const late = await call(origin, '/open-page', { headers: meta });
    assert.equal(late.status, 500, late.text);
    assert.equal(late.cut, false, 'a whole answer, not a cut response');
    assert.equal(late.text, 'Internal Server Error', 'the fixed answer');
    assert.ok(!late.text.includes('new session'), 'no data');
    for (const name of SECURITY) assert.equal(late.headers[name], pageHeader(name), `after the confirmation: the 500 keeps ${name}`);
    assert.equal(late.headers['x-luxel-csrf'], undefined, 'no CSRF token of the session');
    assert.deepEqual(late.cookies, [], 'no cookie');
    assert.deepEqual(g.confirms, [g.starts[0].id], 'control: the store had confirmed the session');
    assert.deepEqual(ended().map((entry) => entry.id), [g.starts[0].id], 'the confirmed session was ended');
    assert.ok(ended()[0].at <= late.headersAt, 'before the answer left');
    assert.equal(g.rows.size, 0, 'no session left');
    assert.ok(said('luxel.session.check', /^closed-again-gate-failed$/, 'warn'), 'logged');
  } finally {
    reset();
  }
});

test('S1t invariant (set 7: no store call after the head): a client that leaves while the store confirms (nothing was written) has its session closed; one that leaves in the middle of the body of the response that delivered the session keeps it; control: a complete one keeps it', async () => {
  try {
    // The client leaves while the store confirms (S1u: nothing had arrived; the head never leaves).
    reset();
    g.onConfirm = () => sleep(300);
    const left = await state({ leave: 100 });
    assert.equal(left.left, true, 'the client left before anything arrived');
    assert.ok(await until(() => ended().length === 1), 'the session is ended in the store');
    assert.equal(ended()[0].id, g.starts[0].id);
    assert.equal(g.rows.size, 0, 'no session left');
    assert.deepEqual(g.wire, [], 'nothing was written to the client that left');
    assert.ok(said('luxel.session.check', /^client-left$/, 'warn'), 'logged');

    // The client leaves in the middle of a response that had delivered and confirmed its session. Before set 7 the
    // session was ended then (a store call after the head); now the head, written after confirm and the last check,
    // is the delivery, and nothing is asked of the store after it.
    reset();
    const part = await call(origin, '/open-stream', { headers: meta, leave: 'data' });
    assert.equal(part.status, 200);
    assert.equal(part.cookies.filter((cookie) => cookie.startsWith('sid=v-')).length, 1, 'the cookie was delivered');
    assert.deepEqual(g.confirms, [g.starts[0].id], 'control: and the session confirmed');
    await sleep(300);
    assert.deepEqual(g.abandons, [], 'no store call after the head: the session is not ended');
    assert.deepEqual([...g.rows.values()], [{ confirmed: true }], 'the delivered session is kept');
    assert.ok(!said('luxel.session.check', /./), 'nothing is said about it');

    // Control: the same page, complete.
    reset();
    const whole = await call(origin, '/open-page', { headers: meta });
    assert.equal(whole.status, 200);
    assert.equal(whole.cut, false);
    assert.ok(whole.text.includes('new session'));
    await sleep(150);
    assert.deepEqual(g.abandons, [], 'control: a complete response keeps its session');
    assert.deepEqual([...g.rows.values()], [{ confirmed: true }]);
  } finally {
    reset();
  }
});

test('S1t invariant, every exit (set 7): after each way out of the gate, the store holds a session of the request only when the head of the response that delivers it was written; no exit but that one sends a success or a cookie', async () => {
  const exits = [
    ['sent whole (the delivery)', '/open-page', {}, () => {}, true],
    ['refused before the confirmation: the session is gone', '/open-page', {}, () => (g.beforeWrite = () => (g.live = false)), false],
    ['refused before the confirmation: a key set outage', '/open-page', {}, () => (g.beforeWrite = () => (g.frozen = true)), false],
    ['the gate failed before the confirmation', '/open-page', {}, () => (g.beforeWrite = () => (g.credential = 'throws')), false],
    ['refused after the confirmation', '/open-page', {}, () => (g.onConfirm = () => (g.live = false)), false],
    ['an outage after the confirmation', '/open-page', {}, () => (g.onConfirm = () => (g.frozen = true)), false],
    ['the gate failed after the confirmation', '/open-page', {}, () => (g.onConfirm = () => (g.credential = 'throws')), false],
    ['the client left during the confirmation', '/open-page', { leave: 40 }, () => (g.onConfirm = () => sleep(150)), false],
    // Set 7 (no store call after the head): the head, with the cookie, had left; the session is kept.
    ['the client left in the middle of the body, after the head that delivered the session', '/open-stream', { leave: 'data' }, () => {}, true],
  ];
  try {
    for (const [name, path, options, arrange, kept] of exits) {
      reset();
      arrange();
      const answer = await call(origin, path, { headers: meta, ...options });
      assert.equal(g.starts.length, 1, `${name}: control: a session was opened for the request`);
      if (kept) {
        if (!options.leave) assert.equal(answer.cut, false, name);
        assert.equal(answer.cookies.filter((cookie) => cookie.startsWith('sid=v-')).length, 1, `${name}: control: the head with the cookie was written`);
        await sleep(options.leave ? 300 : 100);
        assert.deepEqual([...g.rows.keys()], [g.starts[0].id], `${name}: the session is kept`);
        assert.deepEqual(g.abandons, [], `${name}: and nothing was asked of the store after the head`);
      } else {
        assert.ok(await until(() => g.rows.size === 0), `${name}: no session of the request is left in the store (${answer.status}${answer.cut ? ', cut' : ''})`);
        assert.ok(!answer.text.includes('new session'), `${name}: no data of the page`);
        if (!options.leave) {
          // S1u: the response is the refusal, whole, with no cookie, written after the session was ended.
          assert.ok(answer.status === 401 || answer.status === 503 || answer.status === 500, `${name}: a refusal (${answer.status})`);
          assert.equal(answer.cut, false, `${name}: a whole answer, not a cut response`);
          assert.deepEqual(answer.cookies.filter((cookie) => cookie.startsWith('sid=v-')), [], `${name}: no cookie of the session`);
          assert.ok(ended()[0].at <= answer.headersAt, `${name}: the session was ended before the answer left`);
        }
      }
    }
  } finally {
    reset();
  }
});
