// Sprint 12.6, E7 (item 22): the latency `confirm` adds to the first request of a session. Measurement only.
//
//   node docs/perf/confirm-latency.mjs [--store memory|postgres|both] [--sessions 300] [--warmup 30] [--rows 50]
//                                      [--json] [--quick]
//
// `postgres` (and `both`) needs DATABASE_URL (the bundled PostgreSQL store, tables of its own, dropped at the end).
// Needs the built packages and examples/node_modules (pg). See docs/perf/README.md; a run is in
// docs/perf/results-2026-12-05.md.
//
// Under identity.mode "gateway-jwt" the first request of a session (a valid token, no cookie) opens a provisional
// session, and luxel-host confirms it in the store, then checks the request once more, BEFORE it writes the head
// (ADR-065 §24, M-OPEN and M-GATE; S1u). A later request of that session (the cookie and the token) does neither.
//
// The real luxel-host serves the fixture's contacts view (docs/perf/lab.mjs) in this process, one request at a time.
// Its session store is the bundled one, seen through watchSessionStore (the one wrapper luxel-host admits): the
// wrapper only reads the clock when each store call starts and when it is answered. For each new session:
//   1. first request: GET /dom/contacts with a token for a new subject and no cookie;
//   2. later request: the same, with the cookie the first one set.
// Reported, p50 and p95 over the sessions:
//   - confirm: the store's `confirm` call (start to answer);
//   - confirm step: from that call's start to the answer of the last store call before the head (the check after
//     confirm). This is what the head waits for because of the confirmation: the added latency;
//   - first and later: time to the response head (TTFB) as the client sees it, for context (the first request also
//     verifies a token for a new subject and opens the session; its other store calls are listed apart).
import { performance } from 'node:perf_hooks';
import { args, buildPerfApp, get, NAV, ROOT, round, sessionCookieOf, startIdentity, startPerfHost, summary } from './lab.mjs';

const opts = args();
const quick = opts.quick === true;
const sessions = Number(opts.sessions ?? (quick ? 10 : 300));
const warmup = Number(opts.warmup ?? (quick ? 3 : 30));
const rows = Number(opts.rows ?? 50);
const stores = opts.store === undefined || opts.store === 'both' ? ['memory', ...(process.env.DATABASE_URL || opts.store === 'both' ? ['postgres'] : [])] : [opts.store];

/** The bundled store, watched: each call's op, start and end on performance.now(). */
async function storeFor(kind) {
  const { createMemorySessionStore, watchSessionStore } = await import('@luxel-framework/gateway');
  const calls = [];
  const started = new WeakMap();
  const watch = {
    before(call) {
      if (call.method === 'purgeExpired' || call.method === 'close') return;
      const entry = { op: call.method, start: performance.now(), end: null };
      calls.push(entry);
      started.set(call, entry);
    },
    after(call) {
      const entry = started.get(call);
      if (entry) entry.end = performance.now();
    },
    failed(call) {
      const entry = started.get(call);
      if (entry) entry.end = Number.NaN;
    },
  };
  if (kind === 'memory') return { store: watchSessionStore(createMemorySessionStore(), watch), calls, close: async () => {} };
  if (!process.env.DATABASE_URL) throw new Error('--store postgres needs DATABASE_URL');
  const { createPgSessionStore } = await import('@luxel-framework/postgres');
  const { default: pg } = await import(`${ROOT}/examples/node_modules/pg/lib/index.js`);
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
  const table = `perf_session_${process.pid}_${Date.now().toString(36)}`;
  const inner = createPgSessionStore({ pool, table });
  return {
    store: watchSessionStore(inner, watch),
    calls,
    close: async () => {
      await pool.query(`DROP TABLE IF EXISTS ${table}; DROP TABLE IF EXISTS ${table}_revocation; DROP SEQUENCE IF EXISTS ${table}_rseq`);
      await pool.end();
    },
  };
}

async function measure(kind, app, identity) {
  const { store, calls, close } = await storeFor(kind);
  const host = await startPerfHost({ app, store, jwksUrl: identity.jwksUrl });
  const samples = { confirm: [], confirmStep: [], first: [], later: [], otherStoreFirst: [] };
  let opsOfFirst = null;
  try {
    for (let i = 0; i < warmup + sessions; i += 1) {
      const auth = { Authorization: `Bearer ${identity.token(`perf-${kind}-${i}`)}` };
      calls.length = 0;
      const first = await get(host.origin, '/dom/contacts', { ...NAV, ...auth });
      const cookie = sessionCookieOf(first);
      if (first.status !== 200 || !cookie) throw new Error(`${kind}: the first request of session ${i} was not served with a session (${first.status})`);
      const ops = calls.splice(0);
      const at = ops.findIndex((entry) => entry.op === 'confirm');
      if (at < 0 || ops.some((entry) => !Number.isFinite(entry.end))) throw new Error(`${kind}: session ${i}: no confirm, or a store call failed`);
      const later = await get(host.origin, '/dom/contacts', { ...NAV, ...auth, Cookie: cookie });
      calls.length = 0;
      if (later.status !== 200) throw new Error(`${kind}: the later request of session ${i} answered ${later.status}`);
      if (i < warmup) continue;
      opsOfFirst ??= ops.map((entry) => entry.op);
      const confirm = ops[at];
      samples.confirm.push(confirm.end - confirm.start);
      samples.confirmStep.push(Math.max(...ops.slice(at).map((entry) => entry.end)) - confirm.start);
      samples.otherStoreFirst.push(ops.slice(0, at).reduce((sum, entry) => sum + (entry.end - entry.start), 0));
      samples.first.push(first.ttfbMs);
      samples.later.push(later.ttfbMs);
    }
  } finally {
    await host.close();
    await close();
  }
  return {
    store: kind,
    storeCallsOfFirstRequest: opsOfFirst,
    confirmMs: summary(samples.confirm),
    confirmStepMs: summary(samples.confirmStep),
    otherStoreCallsBeforeConfirmMs: summary(samples.otherStoreFirst),
    firstTtfbMs: summary(samples.first),
    laterTtfbMs: summary(samples.later),
  };
}

const app = buildPerfApp({ rows });
const identity = await startIdentity();
const copies = [];
const result = { node: process.version, rows, sessions, warmup, stores: [] };
try {
  for (const kind of stores) {
    const copy = app.copy();
    copies.push(copy);
    result.stores.push(await measure(kind, copy, identity));
  }
} finally {
  await identity.close();
  for (const copy of copies) copy.remove();
  app.remove();
}

if (opts.json) process.stdout.write(`${JSON.stringify(result)}\n`);
else {
  const line = (label, s) => `  ${label.padEnd(36)} ${String(s.p50).padStart(8)} ${String(s.p95).padStart(8)} ${String(s.max).padStart(8)}`;
  const out = [`node ${result.node}; contacts view with ${rows} rows; ${sessions} sessions after ${warmup} warm-up, one request at a time`];
  for (const s of result.stores) {
    out.push('', `${s.store} store; store calls of a first request: ${s.storeCallsOfFirstRequest.join(', ')}`, `  ${'ms'.padEnd(36)} ${'p50'.padStart(8)} ${'p95'.padStart(8)} ${'max'.padStart(8)}`);
    out.push(line('confirm (the store call)', s.confirmMs), line('confirm step (added before the head)', s.confirmStepMs), line('store calls before confirm', s.otherStoreCallsBeforeConfirmMs), line('first request, TTFB', s.firstTtfbMs), line('later request, TTFB', s.laterTtfbMs));
    out.push(`  confirm step / first-request TTFB at p50: ${round((s.confirmStepMs.p50 / s.firstTtfbMs.p50) * 100, 1)} %`);
  }
  process.stdout.write(`${out.join('\n')}\n`);
}
