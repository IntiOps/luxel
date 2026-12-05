// Sprint 13.5 (ADR-065): what the gateway-identity tests need around a real luxel-host:
//   - keys and tokens: RSA (RS256) and P-256 (ES256) keys made here, JWTs signed with them;
//   - a JWKS server (http, 127.0.0.1) whose key set can change or fail;
//   - a delegated session backend (the SessionDelegate HTTP contract of httpSessionDelegate) that
//     records every operation, so a test sees whether a session was opened, kept or ended. Stage S1-A (ninth
//     owner set, docs/guide/support-matrix.md) refuses a delegated store under gateway-jwt (LUXEL-M002): a
//     gateway-identity host takes the bundled memory store seen the same way (startMemorySessionBackend), or the
//     bundled PostgreSQL store (startPgSessionBackend), each instrumented by instrumentSessionStore;
//   - a token proxy, standing in for the gateway: it forwards every request to the host and puts a token
//     in the configured header (and the X-User-* / X-Actor headers the pilot's Envoy also sends).
// Nothing here prints a token.
import { constants, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { createMemorySessionStore, hashSessionId, isSessionId, watchSessionStore } from '@luxel-framework/gateway';

export const b64 = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

export function makeKeys() {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const rsaOther = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { rsa, ec, rsaOther };
}

export const jwk = (keyObject, kid) => ({ ...keyObject.export({ format: 'jwk' }), kid, use: 'sig' });

/** A compact JWS. `key` null gives an empty signature (alg "none"). */
export function signJwt(header, payload, key) {
  const input = `${b64(header)}.${b64(payload)}`;
  if (key === null) return `${input}.`;
  const alg = String(header.alg);
  const hash = `sha${alg.slice(2)}`;
  const signature = alg.startsWith('ES')
    ? sign(hash, Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' })
    : alg.startsWith('PS')
      ? sign(hash, Buffer.from(input), { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST })
      : sign(hash, Buffer.from(input), key);
  return `${input}.${signature.toString('base64url')}`;
}

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}`)));
const stop = (server) =>
  new Promise((done) => {
    server.closeAllConnections?.();
    server.close(() => done());
  });

/** A JWKS endpoint. `state.keys` is the set it serves; `state.fail` makes it answer 503. */
export async function startJwksServer(keys) {
  const state = { keys, fail: false, fetches: 0 };
  const server = createServer((req, res) => {
    state.fetches += 1;
    if (state.fail || req.url !== '/jwks') return res.writeHead(503).end();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: state.keys }));
  });
  const origin = await listen(server);
  return { state, url: `${origin}/jwks`, close: () => stop(server) };
}

/**
 * The backend of a delegated session store (ADR-039): POST /open, /validate, /revoke, /revoke-user,
 * /purge with `Authorization: Bearer <secret>`. Keeps sessions by key (the hash luxel-host sends, never
 * an id) and returns the principal exactly as it received it. `ops` lists what was asked, in order.
 */
export async function startSessionBackend(secret) {
  const sessions = new Map();
  const ops = [];
  /** S1k (ADR-065 §16): each user's revocation counter, raised before and after a revoke-user. */
  const epochs = new Map();
  /** S1m (ADR-065 §18): counter values from one sequence; tombstones of abandoned keys (key → until). */
  let sequence = 0;
  const tombstones = new Map();
  /**
   * ADR-065 §24: failures a test asks for: the next `abandon` answers 500 this many times; `confirm` 500s.
   * `confirmReply` (the owner's seventh set, item 3): `{ status?, body }`: the confirmation is APPLIED and answered
   * with that raw body (an empty one, `{}`, `null`…): an ambiguous answer.
   */
  const refuse = { abandon: 0, confirm: false, confirmReply: undefined };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${secret}`) return res.writeHead(401).end();
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const op = (req.url ?? '').replace(/^\//, '');
      ops.push({ op, key: body.key, userId: body.principal?.userId ?? body.userId ?? null });
      const json = (value) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      if (op === 'open') {
        // S1l (ADR-065 §17): a conditional open is refused (409) when the user's counter moved (one step: no await).
        if (body.revocationEpoch !== undefined && epochs.get(body.principal?.userId) !== body.revocationEpoch) return res.writeHead(409).end();
        if ((tombstones.get(body.key) ?? 0) > Date.now() || sessions.has(body.key)) return res.writeHead(409).end();
        // ADR-065 §24 (M-OPEN): a provisional open carries its deadline (pendingUntil), kept until `confirm`.
        sessions.set(body.key, { principal: body.principal, createdAt: body.createdAt, expiresAt: body.expiresAt, pendingUntil: typeof body.pendingUntil === 'number' ? body.pendingUntil : null });
        return json({});
      }
      if (op === 'validate') {
        const s = sessions.get(body.key);
        if (!s) return json(null);
        // A provisional session past its deadline is gone; before it, it is answered with its deadline.
        if (s.pendingUntil !== null && s.pendingUntil <= Date.now()) {
          sessions.delete(body.key);
          return json(null);
        }
        return json(s);
      }
      if (op === 'confirm') {
        if (refuse.confirm) return res.writeHead(500).end();
        const s = sessions.get(body.key);
        if (!s || (s.pendingUntil !== null && s.pendingUntil <= Date.now())) return json({ confirmed: false });
        s.pendingUntil = null;
        if (refuse.confirmReply !== undefined) return res.writeHead(refuse.confirmReply.status ?? 200, { 'Content-Type': 'application/json' }).end(refuse.confirmReply.body ?? '');
        return json({ confirmed: true });
      }
      if (op === 'revoke') {
        sessions.delete(body.key);
        return json({});
      }
      if (op === 'revocation-epoch') {
        if (!epochs.has(body.userId)) epochs.set(body.userId, ++sequence);
        return json({ epoch: epochs.get(body.userId) });
      }
      if (op === 'abandon') {
        if (refuse.abandon > 0) {
          refuse.abandon -= 1;
          return res.writeHead(500).end();
        }
        sessions.delete(body.key);
        tombstones.set(body.key, body.until);
        return json({});
      }
      if (op === 'revoke-user') {
        epochs.set(body.userId, ++sequence);
        let count = 0;
        for (const [key, s] of sessions) if (s.principal?.userId === body.userId) count += Number(sessions.delete(key));
        return json({ count });
      }
      if (op === 'purge') return json({ count: 0 });
      res.writeHead(404).end();
    });
  });
  const origin = await listen(server);
  return {
    url: origin,
    sessions,
    ops,
    refuse,
    /** ADR-065 §24: the sessions whose delivery was confirmed (no deadline left). */
    confirmed: () => [...sessions.values()].filter((s) => s.pendingUntil === null),
    /** Signed-in sessions the backend holds now. */
    signedIn: () => [...sessions.values()].filter((s) => s.principal),
    opened: () => ops.filter((o) => o.op === 'open' && o.userId !== null),
    /** Every open, a visitor's (anonymous) included (S1 review round 10). */
    openedAny: () => ops.filter((o) => o.op === 'open'),
    close: () => stop(server),
  };
}

/**
 * Ninth owner set (docs/guide/support-matrix.md): the reason a test is set aside for a later stage (`{ skip }`). Its
 * combination no longer starts in stage S1-A; the test is kept, unchanged, for the stage that brings it back.
 */
export const DEFERRED = Object.freeze({
  S1B: 'r7-deferred to stage S1-B (streaming under gateway identity): gateway-jwt with streamed pages is refused at startup in S1-A (LUXEL-M001, docs/guide/support-matrix.md)',
  S1C: 'r7-deferred to stage S1-C (delegated session backends): gateway-jwt with a delegated or third-party session store is refused at startup in S1-A (LUXEL-M002, docs/guide/support-matrix.md)',
});

/** Where startMemorySessionBackend keeps its stores; bindings take theirs with `kitSessionStore(url)`. */
const KIT_STORES = Symbol.for('luxel.test.kit.stores');
let kitStores = 0;
/** The bindings' side: the store startMemorySessionBackend registered under `url`. */
export const KIT_SESSION_STORE = "globalThis[Symbol.for('luxel.test.kit.stores')]?.get";

/**
 * A bundled session store seen the way the delegate contract names its calls (startMemorySessionBackend,
 * startPgSessionBackend): each call recorded in `ops` and passed to the test's hook, if any (see below). `deadlines`:
 * the deadlines the host gave provisional opens (key → deadline), removed when confirmed. `idOf(key)`: the session id
 * behind a key the store saw, so the oracle can ask the store (never printed).
 * Stage S1-A: a watchSessionStore of `inner` (the one wrapper luxel-host admits): a hook may delay a call, fail it
 * before the store runs, or lose the answer after it ran; it never changes an answer. A store's own rejection reaches
 * the host at once (a watcher cannot hold it).
 */
export function instrumentSessionStore(inner, { clock = () => 0 } = {}) {
  const ops = [];
  const deadlines = new Map();
  const refuse = { abandon: 0, confirm: false };
  const hooks = new Map();
  const ids = new Map();
  const keyOf = (id) => (isSessionId(id) ? (ids.set(hashSessionId(id), id), hashSessionId(id)) : undefined);
  const passes = (a) => a.status === 200 && a.raw === undefined && !a.destroy;
  const failure = (op, a) => a.error ?? new Error(`the session store failed the ${op}: ${a.destroy ? 'its answer was lost' : 'an error'} (asked by the test)`);
  const inFlight = new Map();
  /**
   * One call (`before`): recorded, its hook started; returns when the hook calls `apply()` (the store then runs).
   * `call` null: a step with no store call (rotate's revoke of the previous session). `pre`: a refusal the test asked for.
   */
  const gate = async (call, op, body, { recorded = true, pre } = {}) => {
    const entry = { op, key: body.key, userId: body.principal?.userId ?? body.userId ?? null, anonymous: op === 'open' && !body.principal, at: clock(), applied: null, status: null, answeredAt: null, answer: null };
    if (recorded) ops.push(entry);
    const state = { op, entry };
    const settle = (outcome) => {
      state.outcome = outcome;
      entry.applied = clock();
      entry.status = outcome.status;
      return outcome;
    };
    let release;
    const released = new Promise((resolve) => {
      release = resolve;
    });
    const applied = new Promise((resolve) => {
      state.settle = (outcome) => resolve(settle(outcome));
    });
    const apply = async () => {
      if (state.outcome) return state.outcome;
      try {
        pre?.();
      } catch (error) {
        return settle({ status: 409, error });
      }
      if (!call) return settle({ status: 200, json: undefined });
      release(true);
      return applied;
    };
    const hook = hooks.get(op);
    state.finished = (async () => {
      let answer;
      try {
        answer = hook ? await hook({ body, entry, apply }) : await apply();
      } catch (error) {
        answer = { status: 500, error };
      }
      entry.answeredAt = clock();
      entry.answer = answer ??= state.outcome ?? { status: 200 };
      return answer;
    })();
    state.finished.then(() => release(false));
    if (call) inFlight.set(call, state);
    if (await released) return;
    inFlight.delete(call);
    const answer = await state.finished;
    if (!call && passes(answer)) return;
    throw passes(answer) ? new Error(`the ${op} hook answered without the store (a watcher only delays or fails a call)`) : failure(op, answer);
  };
  const taken = (call) => {
    const state = inFlight.get(call);
    inFlight.delete(call);
    return state;
  };
  const opened = (options, record, entry) => {
    const key = isSessionId(record?.id) ? keyOf(record.id) : undefined;
    if (entry.key === undefined) entry.key = key;
    if (options?.pendingUntil !== undefined && key !== undefined) deadlines.set(key, options.pendingUntil);
  };
  const openBody = (options, principal) => ({ key: options?.id ? keyOf(options.id) : undefined, principal, pendingUntil: options?.pendingUntil, revocationEpoch: options?.revocationEpoch });
  const refusal = (what, asked) => () => {
    if (asked()) throw new Error(`the session store failed the ${what} (asked by the test)`);
  };
  const pre = { confirm: refusal('confirmation', () => refuse.confirm), abandon: refusal('abandon', () => refuse.abandon > 0 && refuse.abandon-- > 0) };
  const store = watchSessionStore(inner, {
    async before(call) {
      const [a, b, c] = call.args;
      const m = call.method;
      // S1p (ADR-065 §21): resolveLocked reads in the event's transaction (its first argument).
      if (m === 'resolve' || m === 'resolveLocked') {
        const id = m === 'resolve' ? a : b;
        return gate(call, 'validate', { key: keyOf(id), ...(m === 'resolveLocked' ? { locked: true } : {}) }, { recorded: isSessionId(id) });
      }
      // Every anonymous open is recorded, with or without an id (a store-chosen id is an open too).
      if (m === 'createAnonymous') return gate(call, 'open', openBody(a, null));
      if (m === 'rotate') {
        // As a delegated store does it: the previous session first (the store's own step drops it with the open).
        if (a && isSessionId(a)) await gate(null, 'revoke', { key: keyOf(a) });
        return gate(call, 'open', openBody(c, b));
      }
      if (m === 'logout') return gate(call, 'revoke', { key: keyOf(a) }, { recorded: isSessionId(a) });
      if (m === 'confirm' || m === 'abandon') return gate(call, m, { key: keyOf(a) }, { pre: pre[m] });
      const op = { revokeUser: 'revoke-user', revocationEpoch: 'revocation-epoch', purgeExpired: 'purge' }[m];
      if (op) return gate(call, op, op === 'purge' ? {} : { userId: a });
    },
    async after(call, answer) {
      const state = taken(call);
      if (!state) return;
      // What the store did, whatever the hook makes of its answer (it was applied).
      if (call.method === 'createAnonymous' || call.method === 'rotate') opened(call.args[call.method === 'rotate' ? 2 : 0], answer, state.entry);
      else if (call.method === 'confirm' && answer && isSessionId(call.args[0])) deadlines.delete(hashSessionId(call.args[0]));
      state.settle({ status: 200, json: answer });
      const final = await state.finished;
      if (!passes(final)) throw failure(state.op, final);
    },
    failed(call, error) {
      taken(call)?.settle({ status: 409, error });
    },
  });
  return { store, ops, refuse, hooks, deadlines, idOf: (key) => ids.get(key) };
}

/**
 * The oracle of a kit backend asks the STORE (`inner.resolve`, below every watcher: not recorded, no hook), never what
 * the host asked of it: `live` (resolves for the request that opened it: provisional, before its deadline, counts),
 * `usable` (resolves for any request). Promises, decided in the turn of the call. A row whose id the kit never saw
 * fails the test; no row is not live.
 */
function storeOracle(inner, idOf, hasRow) {
  const resolves = async (key, how) => {
    const id = idOf(key);
    if (id !== undefined) return (await inner.resolve(id, how)) !== null;
    if (await hasRow(key)) throw new Error(`identity-kit: a session row whose id the kit never saw (${String(key).slice(0, 8)}…)`);
    return false;
  };
  const live = (key) => resolves(key, { provisional: true });
  return { live, usable: (key) => resolves(key), liveOf: async (keys) => (await Promise.all(keys.map(async (k) => ((await live(k)) ? k : null)))).filter((k) => k !== null) };
}

/**
 * Stage S1-A (ninth owner set, docs/guide/support-matrix.md): gateway identity runs on the BUNDLED session stores
 * only. This is the bundled memory store (createMemorySessionStore), seen through the same view as
 * startSessionBackend, so a test of gateway identity keeps its observations: `ops` (named as the delegate contract
 * names them: open, validate, confirm, revoke, abandon, revoke-user, revocation-epoch, purge, recorded when the
 * call is made), `sessions` (the store's own rows by key, each with its `pendingUntil`, null once confirmed),
 * `refuse` (`abandon`: that many abandons fail; `confirm`: every confirmation fails, unapplied), `confirmed()`,
 * `signedIn()`, `opened()`, `openedAny()`. The wrapper is watchSessionStore's: it keeps the store (and its kind) and adds
 * nothing but the failures a test asks for. `url` is not a URL: it is the key the bindings take the store with
 * (`export const sessionStore = ${KIT_SESSION_STORE}(process.env.…);`). Every host that takes it shares it.
 *
 * For the adversarial set (tests/security/adv-s1-*): `options.clock` stamps each entry of `ops` (`at` when the call
 * is made, `applied` when the store's own step ran, `answeredAt` when it returned) with one clock shared with the
 * client; `hooks` (op → `async ({ body, entry, apply }) => answer`) lets a test hold, fail or lose any call, as it did
 * a delegated backend's: `apply()` runs the store's own step and gives `{ status: 200, json }` (or `{ status: 409,
 * error }` when the store refused); the answer `{ status: 200 }` gives the result, anything else (`{ status: 500 }`,
 * `{ destroy: true }`: a lost answer, `{ raw }`: an answer nobody can read) makes the call reject (a bundled store
 * that does not know its outcome rejects). `body` carries the call's arguments as the delegate contract names them
 * (key, principal, userId, pendingUntil, revocationEpoch). `rows` is the store's own map; `live(key)`, `usable(key)`,
 * `liveOf(userId)` and `liveAmong(keys)` ASK THE STORE (storeOracle: promises, decided in the turn of the call);
 * `pendingUntil(key)` is the deadline the host gave; `revokeUser(userId)` (an administrator's revocation, not
 * recorded), `mark()`/`since(mark)`, `reset()` (no hooks).
 */
export async function startMemorySessionBackend(options = {}) {
  const { clock, ...storeOptions } = options;
  const rows = new Map();
  const inner = createMemorySessionStore({ ...storeOptions, map: rows });
  const { store, ops, refuse, hooks, deadlines, idOf } = instrumentSessionStore(inner, { clock });
  const ask = storeOracle(inner, idOf, async (key) => rows.has(key));
  const view = (key) => ({ ...rows.get(key), pendingUntil: deadlines.get(key) ?? null });
  const sessions = {
    has: (key) => rows.has(key),
    get: (key) => (rows.has(key) ? view(key) : undefined),
    delete: (key) => rows.delete(key),
    keys: () => rows.keys(),
    *values() {
      for (const key of [...rows.keys()]) yield view(key);
    },
    *[Symbol.iterator]() {
      for (const key of [...rows.keys()]) yield [key, view(key)];
    },
    get size() {
      return rows.size;
    },
  };
  const url = `kit-memory-store-${++kitStores}`;
  globalThis[KIT_STORES] ??= new Map();
  globalThis[KIT_STORES].set(url, store);
  return {
    url,
    store,
    rows,
    sessions,
    ops,
    refuse,
    hooks,
    live: ask.live,
    usable: ask.usable,
    pendingUntil: (key) => deadlines.get(key) ?? null,
    liveOf: (userId) => ask.liveOf([...rows.entries()].filter(([, row]) => row.principal?.userId === userId).map(([key]) => key)),
    liveAmong: ask.liveOf,
    revokeUser: (userId) => inner.revokeUser(userId),
    mark: () => ops.length,
    since: (mark) => ops.slice(mark),
    reset: () => hooks.clear(),
    confirmed: () => [...sessions.values()].filter((s) => s.pendingUntil === null),
    signedIn: () => [...sessions.values()].filter((s) => s.principal),
    opened: () => ops.filter((o) => o.op === 'open' && o.userId !== null),
    openedAny: () => ops.filter((o) => o.op === 'open'),
    close: async () => {
      globalThis[KIT_STORES]?.delete(url);
      await inner.close();
    },
  };
}

/**
 * Stage S1-A, the SHARED bundled store: createPgSessionStore over a real PostgreSQL (DATABASE_URL; default the lab's,
 * 127.0.0.1:54329), instrumented like startMemorySessionBackend (`ops`, `hooks`, `refuse`, `mark`/`since`, the
 * registry `url`), on a table of its own that `close()` drops. `live`, `usable`, `liveOf` and `liveAmong` ask the
 * store (storeOracle; a test that looks "at the head" starts the query when the head arrives); `pendingUntil` reads
 * the row. `revokeUser` is an administrator's revocation from ANOTHER node: a second store over its own pool.
 */
export async function startPgSessionBackend({ clock, now, table = `kit_session_${randomBytes(4).toString('hex')}` } = {}) {
  const { default: pg } = await import('../../../examples/node_modules/pg/lib/index.js');
  const { createPgSessionStore } = await import('@luxel-framework/postgres');
  const connectionString = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
  const pool = new pg.Pool({ connectionString, max: 8 });
  const adminPool = new pg.Pool({ connectionString, max: 2 });
  // `now`: the store's own clock (a test may give it one that ignores time: the oracle's negative control).
  const inner = createPgSessionStore({ pool, table, ...(now ? { now } : {}) });
  /** The other node's revokeUser may be held between its own statements: after the counter's raise, before the DELETE. */
  let between = null;
  const heldPool = {
    query: (...args) => adminPool.query(...args),
    async connect() {
      const client = await adminPool.connect();
      const held = between;
      return {
        async query(text, values) {
          const result = await client.query(text, values);
          if (held && /^\s*INSERT INTO \w+_revocation[\s\S]*DO UPDATE/.test(String(text))) await held();
          return result;
        },
        release: (...args) => client.release(...args),
      };
    },
  };
  const otherNode = createPgSessionStore({ pool: heldPool, table });
  const { store, ops, refuse, hooks, idOf } = instrumentSessionStore(inner, { clock });
  await inner.purgeExpired();
  const rowOf = async (key) => (await pool.query(`SELECT * FROM ${table} WHERE id_hash = $1`, [key])).rows[0];
  const ask = storeOracle(inner, idOf, async (key) => (await rowOf(key)) !== undefined);
  const url = `kit-pg-store-${++kitStores}`;
  globalThis[KIT_STORES] ??= new Map();
  globalThis[KIT_STORES].set(url, store);
  return {
    url,
    store,
    table,
    pool,
    ops,
    refuse,
    hooks,
    live: ask.live,
    usable: ask.usable,
    pendingUntil: async (key) => {
      const row = await rowOf(key);
      return row?.pending_until == null ? null : Number(row.pending_until);
    },
    liveOf: async (userId) => ask.liveOf((await pool.query(`SELECT id_hash FROM ${table} WHERE user_id = $1`, [userId])).rows.map((row) => row.id_hash)),
    liveAmong: ask.liveOf,
    /** `options.between`: awaited inside the revocation's transaction, after the counter's raise, before the DELETE. */
    async revokeUser(userId, options = {}) {
      between = options.between ?? null;
      try {
        return await otherNode.revokeUser(userId);
      } finally {
        between = null;
      }
    },
    mark: () => ops.length,
    since: (mark) => ops.slice(mark),
    reset: () => hooks.clear(),
    close: async () => {
      globalThis[KIT_STORES]?.delete(url);
      await pool.query(`DROP TABLE IF EXISTS ${table}; DROP TABLE IF EXISTS ${table}_revocation; DROP SEQUENCE IF EXISTS ${table}_rseq`).catch(() => {});
      await pool.end();
      await adminPool.end();
    },
  };
}

/**
 * The gateway stand-in: forwards to `target`, replacing whatever the client sent in `header` with the
 * token `tokenFor(req)` gives (none when it gives null), and adding `X-User-Id` / `X-Actor` (the pilot's
 * Envoy sends them; luxel-host must not read them). The client's own copies of these headers are dropped.
 */
export async function startTokenProxy({ target, header, tokenFor, userHeaders = () => ({}) }) {
  const t = new URL(target);
  const server = createServer((req, res) => {
    const headers = { ...req.headers };
    for (const name of [header, 'x-user-id', 'x-actor', 'x-test-as']) delete headers[name];
    const token = tokenFor(req);
    if (token) headers[header] = header === 'authorization' ? `Bearer ${token}` : token;
    Object.assign(headers, userHeaders(req));
    headers.host = t.host;
    const upstream = httpRequest({ host: t.hostname, port: t.port, path: req.url, method: req.method, headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502).end();
    });
    req.pipe(upstream);
  });
  const origin = await listen(server);
  return { origin, close: () => stop(server) };
}

/** A request with exactly these headers; no redirect is followed. */
export function send(origin, path, { method = 'GET', headers = {}, body = '' } = {}) {
  const url = new URL(`${origin}${path}`);
  return new Promise((resolve, reject) => {
    const r = httpRequest({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method, headers: { ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    r.end(body || undefined);
  });
}

/** The session cookie a response sets ("name=value"), or undefined. */
export const sessionCookieOf = (response, name = '__Host-luxel_session') => {
  const all = [response.headers['set-cookie'] ?? []].flat();
  const line = all.find((c) => c.startsWith(`${name}=`));
  return line ? line.split(';')[0] : undefined;
};
export const clearsSession = (response, name = '__Host-luxel_session') => [response.headers['set-cookie'] ?? []].flat().some((c) => c.startsWith(`${name}=;`) && /Max-Age=0/.test(c));
