// Sprint 12.6, E7 (item 5): heap per request, with and without the second copy of a load answer. Measurement only.
//
//   node --expose-gc docs/perf/heap-second-copy.mjs [--rows 50] [--requests 400] [--loads 3000] [--json] [--quick]
//
// Needs the built packages (npm run build, or tsc -b and the runtime bundle). See docs/perf/README.md for what each
// number means and docs/perf/results-2026-12-05.md for a run.
//
// Part A, the copy alone, on the real answer. The fixture's contacts view is built (docs/perf/lab.mjs) and its view
// adapter is the one luxel-host makes (loadViews: the framework adapter of @luxel-framework/server over the screen's
// load). Its answer is what the gateway receives. Measured per call:
//   - the load itself (the framework adapter: the screen's values flattened to state paths, then zones: the FIRST copy);
//   - the second copy of that answer as A4 takes it (docs/perf/a4-plain-copy.mjs, `secondCopy`);
//   - the bytes each one keeps alive while the request holds it (retained, after a full GC).
// Part B, the whole request. The real luxel-host serves the view in this process (identity.mode "gateway-jwt", memory
// session store); a child process sends the requests, so that the bytes counted are the host's. Measured: the bytes
// the host allocates per page request (GET /dom/contacts) and per state request (GET /_luxel/view/contacts) of a
// signed-in session, without the second copy (this branch has none). "With" adds Part A's copy, once per request:
// each of these requests calls the load once.
//
// Allocation is V8's own counter (v8.getHeapStatistics().total_allocated_bytes): every byte allocated on the JS heap,
// collected or not. Retained is process.memoryUsage().heapUsed after global.gc().
import { spawn } from 'node:child_process';
import { getHeapStatistics } from 'node:v8';
import { secondCopy } from './a4-plain-copy.mjs';
import { api, args, buildPerfApp, get, NAV, round, sessionCookieOf, startIdentity, startPerfHost } from './lab.mjs';

const opts = args();

/* ── the child: sends the requests and exits ── */
if (opts.client) {
  const { origin, path, cookie, token, requests } = opts;
  const headers = { ...(path.startsWith('/_luxel/') ? api(origin) : NAV), Authorization: `Bearer ${token}`, Cookie: cookie };
  for (let i = 0; i < Number(requests); i += 1) {
    const answer = await get(origin, path, headers);
    if (answer.status !== 200) {
      process.stderr.write(`request ${i}: status ${answer.status}\n`);
      process.exit(1);
    }
  }
  process.exit(0);
}

if (typeof globalThis.gc !== 'function') {
  process.stderr.write('run with node --expose-gc\n');
  process.exit(2);
}
const gc = () => {
  globalThis.gc();
  globalThis.gc();
};
const allocated = () => getHeapStatistics().total_allocated_bytes;
const quick = opts.quick === true;
const rows = Number(opts.rows ?? 50);
const requests = Number(opts.requests ?? (quick ? 20 : 400));
const loads = Number(opts.loads ?? (quick ? 50 : 3000));

/** Bytes allocated per call of `fn` (async), over `n` calls after `warm` calls. */
async function allocatedPer(fn, n, warm = Math.min(200, n)) {
  for (let i = 0; i < warm; i += 1) await fn();
  gc();
  const before = allocated();
  for (let i = 0; i < n; i += 1) await fn();
  return (allocated() - before) / n;
}

/** Bytes kept alive per value `make()` gives, holding `n` of them (after a full GC). */
async function retainedPer(make, n) {
  const held = [];
  gc();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < n; i += 1) held.push(await make(i));
  gc();
  const after = process.memoryUsage().heapUsed;
  if (held.length !== n) throw new Error('unreachable');
  return (after - before) / n;
}

/** Runs the child client against the host; the host's allocated bytes per request. */
async function hostAllocatedPer(origin, path, cookie, token, n) {
  const run = (count) =>
    new Promise((resolve, reject) => {
      gc();
      const before = allocated();
      const child = spawn(process.execPath, [import.meta.filename, '--client', '--origin', origin, '--path', path, '--cookie', cookie, '--token', token, '--requests', String(count)], { stdio: ['ignore', 'ignore', 'inherit'] });
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve(allocated() - before) : reject(new Error(`client exited with ${code}`))));
    });
  await run(Math.min(50, n)); // warm-up: the JIT, the caches
  const idle = await run(0); // what a client run costs the host without any request (spawn, pipes, timers)
  const total = await run(n);
  return (total - idle) / n;
}

const app = buildPerfApp({ rows });
const identity = await startIdentity();
const cleanup = [app.remove];
const result = { node: process.version, rows, requests, loads, partA: {}, partB: {} };
try {
  /* ── Part A ── */
  const { buildApp, loadViews, readHostConfig } = await import('@luxel-framework/gateway');
  const { join } = await import('node:path');
  const loaded = app.copy();
  cleanup.push(loaded.remove);
  const { config, dir } = readHostConfig(join(loaded.dir, 'luxel.config.json'));
  const { views } = await loadViews(config, dir, buildApp(config, dir));
  const adapter = views.find((view) => view.viewId === 'contacts');
  if (!adapter) throw new Error('the contacts view has no adapter');
  const session = { id: 'perf-session', userId: 'kc-perf', csrfToken: 'perf-csrf', roles: ['user'] };
  const answer = await adapter.load(session);
  const items = answer.zones.rows?.items?.length;
  if (items !== rows) throw new Error(`the load gave ${items} rows, not ${rows}`);
  const json = Buffer.byteLength(JSON.stringify({ zones: answer.zones, ...(answer.fill ? { fill: answer.fill } : {}) }));
  result.partA = {
    answerJsonBytes: json,
    loadAllocatedBytes: round(await allocatedPer(() => adapter.load(session), loads), 0),
    secondCopyAllocatedBytes: round(await allocatedPer(() => secondCopy(answer), loads), 0),
    answerRetainedBytes: round(await retainedPer(() => adapter.load(session), Math.min(loads, 2000)), 0),
    secondCopyRetainedBytes: round(await retainedPer(() => secondCopy(answer), Math.min(loads, 2000)), 0),
  };

  /* ── Part B ── */
  const { createMemorySessionStore } = await import('@luxel-framework/gateway');
  const host = await startPerfHost({ app, store: createMemorySessionStore(), jwksUrl: identity.jwksUrl });
  try {
    const token = identity.token('perf-heap');
    const opened = await get(host.origin, '/dom/contacts', { ...NAV, Authorization: `Bearer ${token}` });
    const cookie = sessionCookieOf(opened);
    if (opened.status !== 200 || !cookie) throw new Error(`the first request was not served with a session (${opened.status})`);
    const page = await hostAllocatedPer(host.origin, '/dom/contacts', cookie, token, requests);
    const state = await hostAllocatedPer(host.origin, '/_luxel/view/contacts', cookie, token, requests);
    const copy = result.partA.secondCopyAllocatedBytes;
    result.partB = {
      pageBytes: opened.body.length,
      page: { withoutSecondCopy: round(page, 0), withSecondCopy: round(page + copy, 0), addedPercent: round((copy / page) * 100, 1) },
      state: { withoutSecondCopy: round(state, 0), withSecondCopy: round(state + copy, 0), addedPercent: round((copy / state) * 100, 1) },
    };
  } finally {
    await host.close();
  }
} finally {
  await identity.close();
  for (const remove of cleanup) remove();
}

if (opts.json) process.stdout.write(`${JSON.stringify(result)}\n`);
else {
  const kib = (bytes) => `${round(bytes / 1024, 1)} KiB`;
  const { partA: a, partB: b } = result;
  process.stdout.write(
    [
      `node ${result.node}; contacts view with ${rows} rows (answer: ${kib(a.answerJsonBytes)} of JSON; page: ${kib(b.pageBytes)})`,
      '',
      'Part A, per load answer          allocated     retained',
      `  the load (framework adapter)   ${kib(a.loadAllocatedBytes).padStart(10)}   ${kib(a.answerRetainedBytes).padStart(10)}`,
      `  the second copy (A4)           ${kib(a.secondCopyAllocatedBytes).padStart(10)}   ${kib(a.secondCopyRetainedBytes).padStart(10)}`,
      '',
      `Part B, host allocation per request (${requests} requests each)   without     with second copy   added`,
      `  page   GET /dom/contacts           ${kib(b.page.withoutSecondCopy).padStart(10)}   ${kib(b.page.withSecondCopy).padStart(10)}   ${String(b.page.addedPercent).padStart(5)} %`,
      `  state  GET /_luxel/view/contacts   ${kib(b.state.withoutSecondCopy).padStart(10)}   ${kib(b.state.withSecondCopy).padStart(10)}   ${String(b.state.addedPercent).padStart(5)} %`,
      '',
    ].join('\n'),
  );
}
