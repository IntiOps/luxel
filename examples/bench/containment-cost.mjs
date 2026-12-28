// ADR-075 criterion C-9: what graded containment adds to a request, and what a node's poll costs the store.
//   node examples/bench/containment-cost.mjs [--requests 4000] [--rounds 5] [--checks 2000000] [--out <file.json>]
// Needs built workspace packages. With DATABASE_URL it also counts the statements of one poll against PostgreSQL
// (in a schema of its own, dropped at the end); without it that part is skipped and said so.
//
// Three figures, each labelled in the output:
//   check    the check itself (containedBy on the snapshot in memory), ns per call, with 0, 1 and 256 entries.
//   request  a read event through the gateway over loopback HTTP, ms per request: the gateway without the
//            containment option, with an empty snapshot, with 1 entry and with 256 entries (none matching, so the
//            handler runs every time). Variants alternate inside each round; the median per variant is reported.
//   poll     statements per poll per node: reads and writes, counted at the pool.
// The figures of a development machine are exploratory. They do not enter docs/claims.md.
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { cpus, loadavg, totalmem } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = join(import.meta.dirname, '..', '..');
const load = (path) => import(pathToFileURL(join(ROOT, path)).href);
const { applyEntries, containedBy, createControlPoll, CONTAINMENT_MAX_ENTRIES } = await load('packages/gateway/dist/src/containment.js');
const { createGateway } = await load('packages/gateway/dist/src/gateway.js');
const { createMemoryReplayGuard, createRateLimiter } = await load('packages/gateway/dist/src/support.js');
const { mintViewToken, parseViewKeys, sessionBinding } = await load('packages/gateway/dist/src/view-token.js');
const { PROTOCOL_VERSION } = await load('packages/protocol/dist/src/index.js');

const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const REQUESTS = Number(arg('--requests', '4000'));
const ROUNDS = Number(arg('--rounds', '5'));
const CHECKS = Number(arg('--checks', '2000000'));
const OUT = arg('--out', null);
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const p95 = (a) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1];
const round = (n, d = 4) => Number(n.toFixed(d));

/* ── the snapshots ─────────────────────────────────────────────────── */
const ANY = { hasView: () => true, hasEvent: () => true };
const entry = (i) => ({ id: `c-${i.toString(16).padStart(12, '0')}`, level: i % 2 ? 'event' : 'view', view: `other-${i}`, ...(i % 2 ? { event: 'acct.look' } : {}), at: 0, expiresAt: null });
const snapshotOf = (n) => applyEntries({ change: n, entries: Array.from({ length: n }, (_, i) => entry(i)) }, ANY).snapshot;
const SNAPSHOTS = { empty: snapshotOf(0), one: snapshotOf(1), full: snapshotOf(CONTAINMENT_MAX_ENTRIES) };

/* ── 1. the check ──────────────────────────────────────────────────── */
function measureCheck(snapshot) {
  let hits = 0;
  for (let i = 0; i < 200_000; i += 1) if (containedBy(snapshot, 'acct', undefined, 'acct.look', false)) hits += 1; // warm-up
  const samples = [];
  for (let r = 0; r < 5; r += 1) {
    const t = process.hrtime.bigint();
    for (let i = 0; i < CHECKS; i += 1) if (containedBy(snapshot, 'acct', undefined, 'acct.look', i % 2 === 0)) hits += 1;
    samples.push(Number(process.hrtime.bigint() - t) / CHECKS);
  }
  if (hits) throw new Error('control: nothing in these snapshots matches');
  return { nsPerCall: round(median(samples), 2), samples: samples.map((s) => round(s, 2)) };
}

/* ── 2. the request ────────────────────────────────────────────────── */
const keys = parseViewKeys(`b1:${randomBytes(32).toString('base64')}`);
const SESSION = { id: 'a'.repeat(43), userId: 'u-bench', csrfToken: 'csrf-bench-0123456789' };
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
    { zoneId: 'rows', kind: 'text' },
  ],
  events: [{ event: 'acct.look', fields: [{ name: 'amount', type: 'text' }], read: true }],
  addresses: ['amount', 'rows'],
};
let handled = 0;
const adapter = {
  viewId: 'acct',
  load: async () => ({ stateVersion: 3, zones: { rows: { text: 'state' } } }),
  async handleEvent() {
    handled += 1;
    return { ok: true, stateVersion: 3, ops: [{ op: 'set', zoneId: 'rows', state: { text: 'done' } }], replayed: false };
  },
};
const NOW = 1_800_000_000_000;
const gatewayWith = (containment) =>
  createGateway({
    views: [adapter],
    manifests: () => MANIFEST,
    resolveSession: () => SESSION,
    startSession: () => ({ session: SESSION, setCookie: 'sid=a; Path=/' }),
    viewKeys: keys,
    viewTokenTtlMs: 900_000,
    buildId: (id) => `build-${id}`,
    rateLimiter: createRateLimiter({ capacity: 10_000_000, refillPerSecond: 10_000_000 }),
    replayGuard: createMemoryReplayGuard(),
    logger: () => {},
    now: () => NOW,
    ...(containment ? { containment } : {}),
  });
const VARIANTS = {
  'no containment option': gatewayWith(undefined),
  'empty list': gatewayWith(() => SNAPSHOTS.empty),
  '1 entry': gatewayWith(() => SNAPSHOTS.one),
  [`${CONTAINMENT_MAX_ENTRIES} entries`]: gatewayWith(() => SNAPSHOTS.full),
};
const token = mintViewToken(keys, { viewId: 'acct', buildId: 'build-acct', sessionBinding: sessionBinding(SESSION.id), issuedAt: NOW, expiresAt: NOW + 900_000 });
// The lean form of a read event: [vsa, view, event index, state version, fields].
const BODY = JSON.stringify([PROTOCOL_VERSION, 'acct', 0, 3, ['1']]);
const headersFor = (port) => ({
  'Content-Type': 'application/json',
  'Content-Length': Buffer.byteLength(BODY),
  Origin: `http://127.0.0.1:${port}`,
  Cookie: 'sid=a',
  'X-CSRF-Token': SESSION.csrfToken,
  Avt: token,
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Dest': 'empty',
});

async function serve(gateway) {
  const server = createServer((req, res) => void (gateway.handle(req, res) || res.writeHead(599).end()));
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  return server;
}
function post(port, agent) {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path: '/_luxel/event', method: 'POST', headers: headersFor(port), agent }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    r.on('error', reject);
    r.end(BODY);
  });
}

async function measureRequests() {
  const { Agent } = await import('node:http');
  const servers = {};
  const agents = {};
  for (const [name, gateway] of Object.entries(VARIANTS)) {
    servers[name] = await serve(gateway);
    agents[name] = new Agent({ keepAlive: true, maxSockets: 1 });
  }
  const perRound = Object.fromEntries(Object.keys(VARIANTS).map((n) => [n, []]));
  const statuses = {};
  try {
    for (const name of Object.keys(VARIANTS)) for (let i = 0; i < 300; i += 1) statuses[name] = await post(servers[name].address().port, agents[name]); // warm-up
    for (const name of Object.keys(VARIANTS)) if (statuses[name] !== 200) throw new Error(`control: ${name} answers ${statuses[name]}, not 200`);
    for (let r = 0; r < ROUNDS; r += 1) {
      // Alternate the variants in blocks of 100 so drift of the machine falls on all of them alike.
      const spent = Object.fromEntries(Object.keys(VARIANTS).map((n) => [n, 0]));
      for (let block = 0; block < REQUESTS / 100; block += 1) {
        for (const name of Object.keys(VARIANTS)) {
          const port = servers[name].address().port;
          const t = process.hrtime.bigint();
          for (let i = 0; i < 100; i += 1) await post(port, agents[name]);
          spent[name] += Number(process.hrtime.bigint() - t) / 1e6;
        }
      }
      for (const name of Object.keys(VARIANTS)) perRound[name].push(spent[name] / (Math.floor(REQUESTS / 100) * 100));
    }
  } finally {
    for (const name of Object.keys(VARIANTS)) {
      agents[name].destroy();
      servers[name].closeAllConnections();
      servers[name].close();
    }
  }
  const base = median(perRound['no containment option']);
  return Object.fromEntries(
    Object.entries(perRound).map(([name, rounds]) => [name, { msPerRequest: round(median(rounds)), addedMs: round(median(rounds) - base), rounds: rounds.map((x) => round(x)) }]),
  );
}

/* ── 3. the poll ───────────────────────────────────────────────────── */
async function measurePoll() {
  if (!process.env.DATABASE_URL) return { skipped: 'DATABASE_URL is not set' };
  const { default: pg } = await import(pathToFileURL(join(ROOT, 'examples/node_modules/pg/lib/index.js')).href);
  const { createPgContainmentList, createPgRevocationList } = await load('packages/postgres/dist/src/index.js');
  const schema = `bench_c75_${randomBytes(4).toString('hex')}`;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4, options: `-c search_path=${schema}` });
  const counts = { statements: 0, writes: 0 };
  const count = (text) => {
    const sql = String(typeof text === 'string' ? text : text?.text).trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) return;
    counts.statements += 1;
    if (/^(INSERT|UPDATE|DELETE)/i.test(sql)) counts.writes += 1;
  };
  // Every statement goes through a client of the pool (pool.query takes one too): count there, once per client.
  pool.on('connect', (client) => {
    const query = client.query.bind(client);
    client.query = (text, ...rest) => (count(text), query(text, ...rest));
  });
  const counting = pool;
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);
    const revocations = createPgRevocationList({ pool: counting });
    const containment = createPgContainmentList({ pool: counting });
    await containment.init();
    await revocations.read?.().catch(() => {});
    const poll = createControlPoll({ revocations, containment, digest: 'f'.repeat(64), declared: ANY, staleMaxMs: 300_000, log: () => {} });
    await poll.first();
    poll.confirm();
    await new Promise((r) => setTimeout(r, 300));
    const perPoll = [];
    for (const entries of [0, 1, 16]) {
      for (let i = (await containment.read()).entries.length; i < entries; i += 1) await containment.contain({ level: 'view', view: `v-${i}` }, { actor: 'bench' });
      await poll.tick();
      await new Promise((r) => setTimeout(r, 300)); // the confirmation of the change just read
      counts.statements = 0;
      counts.writes = 0;
      const POLLS = 20;
      const t = process.hrtime.bigint();
      for (let i = 0; i < POLLS; i += 1) await poll.tick();
      const ms = Number(process.hrtime.bigint() - t) / 1e6 / POLLS;
      await new Promise((r) => setTimeout(r, 300));
      perPoll.push({ entries, statementsPerPoll: round(counts.statements / POLLS, 2), writesPerPoll: round(counts.writes / POLLS, 2), msPerPoll: round(ms, 3) });
    }
    await poll.leave();
    return { store: 'postgres', lists: 'revocations + containment', steadyState: perPoll };
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await pool.end();
  }
}

const result = {
  bench: 'containment-cost (ADR-075 C-9)',
  at: new Date().toISOString(),
  machine: { platform: `${process.platform}-${process.arch}`, node: process.version, cpus: cpus().length, cpu: cpus()[0]?.model, memGiB: round(totalmem() / 2 ** 30, 1), loadavg: loadavg().map((x) => round(x, 2)) },
  label: 'measured on this machine; exploratory unless this is the benchmark machine; not for docs/claims.md',
  check: { calls: CHECKS, empty: measureCheck(SNAPSHOTS.empty), one: measureCheck(SNAPSHOTS.one), full: measureCheck(SNAPSHOTS.full) },
  request: { requests: REQUESTS, rounds: ROUNDS, what: 'read event, loopback HTTP, keep-alive, one at a time', variants: await measureRequests(), handled },
  poll: await measurePoll(),
};
result.machine.loadavgAfter = loadavg().map((x) => round(x, 2));
const text = JSON.stringify(result, null, 2);
if (OUT) writeFileSync(OUT, text);
console.log(text);
