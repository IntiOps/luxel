// ADR-075 (graded containment, first delivery): three luxel-host nodes of one build sharing one PostgreSQL list, as
// the build revocation proof does (tests/security/provenance.test.mjs), plus the operator's side: the tables created
// by the operator's role (`luxel contain --init`), the host's role that can read them and write only its
// confirmations, the audit, the command's report of how many nodes applied a change, the stale ceiling on one node
// cut off from the list, and an expiry judged by the store's clock while two nodes' own clocks are an hour off.
//
// The app is the classic fixture: its contacts live in each node's memory, so "no write reached a handler" is read
// from each node's own state (the row count it shows), not from a PostgreSQL table. Sessions are per node too.
// Needs the local PostgreSQL (`npm run db:up`); it creates one database and two roles and drops them at the end.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { run as child } from '../helpers/run-child.mjs';
import { CLI, ROOT, classicApp } from '../helpers/template-app.mjs';

const ADMIN_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const TAG = randomBytes(3).toString('hex');
const DB = `luxel_c75_${TAG}`;
const OPERATOR = `c75_operator_${TAG}`;
const HOST = `c75_host_${TAG}`;
const HOST_C = `c75_host_c_${TAG}`;
const PASSWORD = `pw_${randomBytes(8).toString('hex')}`;
const urlFor = (role) => {
  const url = new URL(ADMIN_URL);
  url.username = role;
  url.password = PASSWORD;
  url.pathname = `/${DB}`;
  return url.href;
};
const TEXT = 'Esta acción no está disponible temporalmente.';
const K1 = `k1:${Buffer.alloc(32, 23).toString('base64')}`;
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const POLL = 200;
const CEILING = 1_000;
const RESULTS = join(import.meta.dirname, '.results', 'containment.json');
const results = { node: process.version, platform: `${process.platform}-${process.arch}`, pollMs: POLL, ceilingMs: CEILING };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

let admin;
let db;
let app;
let manifest;
const nodes = [];

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
const hostEnv = (role, extra = {}) => ({
  PATH: process.env.PATH, DATABASE_URL: urlFor(role), LUXEL_VIEW_KEYS: K1, LUXEL_GATEWAY_LOG: '0', LUXEL_NODES: '3', LUXEL_TRUST_PROXY: '127.0.0.1,::1',
  LUXEL_REVOCATION_POLL_MS: String(POLL), LUXEL_CONTROL_STALE_MAX_MS: String(CEILING), ...extra,
});
/** One node. `shiftMs` moves the node's own clock (Date) by that much: the node must compare no time for an expiry. */
async function startNode(role, { shiftMs = 0, env = {} } = {}) {
  const port = await freePort();
  const node = { port, origin: `http://127.0.0.1:${port}`, out: '', err: '', role };
  node.child = spawn(process.execPath, ['--import', pathToFileURL(join(app.dir, 'clock-shift.mjs')).href, join(ROOT, 'packages/gateway/dist/src/cli.js'), 'luxel.config.json'], {
    cwd: app.dir, env: { ...hostEnv(role, env), PORT: String(port), TEST_CLOCK_SHIFT_MS: String(shiftMs) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  node.child.stdout.on('data', (d) => {
    node.out += d;
  });
  node.child.stderr.on('data', (d) => {
    node.err += d;
  });
  node.exited = new Promise((done) => node.child.once('exit', (code) => done(code)));
  for (let i = 0; i < 150; i += 1) {
    if (node.child.exitCode !== null) break;
    try {
      if ((await fetch(`${node.origin}/healthz`)).ok) return node;
    } catch {}
    await sleep(100);
  }
  node.child.kill('SIGKILL');
  throw new Error(`a node did not start: ${node.err.slice(0, 400)}`);
}
const stopNode = async (node) => {
  node.child.kill('SIGTERM');
  await Promise.race([node.exited, sleep(3_000)]);
  if (node.child.exitCode === null) node.child.kill('SIGKILL');
};
const S067 = 'luxel-host: not starting: LUXEL-S067 (containment-tables-missing-run-luxel-contain-init); see docs/guide/reference/start-up-codes.md\n';
/** A sign-in sent as the classic fixture's static form (declared a read), with the form token given or a fresh one. */
async function signInAttempt(node, token) {
  const viewToken = token ?? (await (await fetch(`${node.origin}/_luxel/view/login`, { headers: meta })).json()).viewToken;
  const res = await fetch(`${node.origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...meta, Origin: node.origin, 'Content-Type': 'application/json', Avt: viewToken, 'X-Forwarded-For': `198.51.100.${1 + Math.floor(Math.random() * 250)}` },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'demo-password']]),
  });
  const text = await res.text();
  return { status: res.status, text, json: text.startsWith('{') ? JSON.parse(text) : null, cookies: res.headers.getSetCookie(), viewToken };
}
const counts = async () => (await db.query('SELECT (SELECT count(*)::int FROM luxel_containment) AS entries, (SELECT count(*)::int FROM luxel_containment_log) AS audit')).rows[0];
/** The host started and expected NOT to stay up: its exit code and what it printed. */
async function startRefused(role, env = {}) {
  const run = await child([join(ROOT, 'packages/gateway/dist/src/cli.js'), 'luxel.config.json'], { cwd: app.dir, timeout: 20_000, env: { ...hostEnv(role, env), PORT: '0' } });
  return { status: run.status, stderr: run.stderr, stdout: run.stdout };
}
const luxel = async (args, role = OPERATOR) => {
  const run = await child([CLI, ...args], { cwd: app.dir, timeout: 60_000, env: { PATH: process.env.PATH, DATABASE_URL: urlFor(role) } });
  let json = null;
  try {
    json = JSON.parse(run.stdout);
  } catch {}
  return { status: run.status, stdout: run.stdout, stderr: run.stderr, json, exitedAt: performance.now() };
};

async function signIn(node) {
  const form = await (await fetch(`${node.origin}/_luxel/view/login`, { headers: meta })).json();
  const res = await fetch(`${node.origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...meta, Origin: node.origin, 'Content-Type': 'application/json', Avt: form.viewToken, 'X-Forwarded-For': `198.51.100.${1 + Math.floor(Math.random() * 250)}` },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'demo-password']]),
  });
  assert.equal(res.status, 200, await res.text());
  node.cookie = res.headers.getSetCookie()[0].split(';')[0];
}
async function contacts(node) {
  const res = await fetch(`${node.origin}/_luxel/view/contacts`, { headers: { ...meta, Cookie: node.cookie } });
  const text = await res.text();
  return { status: res.status, text, state: res.status === 200 ? JSON.parse(text) : null, csrf: res.headers.get('x-luxel-csrf') };
}
const indexOf = (name) => manifest.events.findIndex((e) => e.event === name);
async function send(node, s, body) {
  const res = await fetch(`${node.origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...meta, Origin: node.origin, Cookie: node.cookie, 'Content-Type': 'application/json', Avt: s.state.viewToken, 'X-CSRF-Token': s.csrf },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: text.startsWith('{') ? JSON.parse(text) : null };
}
const add = async (node, name = `n${randomBytes(3).toString('hex')}`) => {
  const s = await contacts(node);
  assert.equal(s.status, 200, `state: ${s.text}`);
  return send(node, s, [PROTOCOL_VERSION, 'contacts', indexOf('contact.add'), randomBytes(16).toString('base64url'), s.state.stateVersion, [name, `${name}@example.com`]]);
};
const page = async (node) => {
  const s = await contacts(node);
  return send(node, s, [PROTOCOL_VERSION, 'contacts', indexOf('contacts.page'), s.state.stateVersion, [], 'p1']);
};
/** How many contacts the node itself shows: its own memory, the only place a write of this app lands. */
const rows = async (node) => JSON.stringify((await contacts(node)).state.zones).match(/@example\.com/g)?.length ?? 0;
const isContained = (r) => r.status === 403 && r.json?.e === 'CONTAINED' && r.json?.m === TEXT && r.json?.r === 'retry';
const health = async (node) => {
  const res = await fetch(`${node.origin}/healthz`);
  const body = await res.json();
  // `status` is the HTTP status; the body's own status word is `state`.
  return { ...body, state: body.status, status: res.status };
};
/** Polls every node until `done(node)` holds on it; returns the milliseconds from `since` for each. */
async function until(since, done, { timeoutMs = 10_000, list = nodes } = {}) {
  const at = list.map(() => null);
  while (at.some((t) => t === null) && performance.now() - since < timeoutMs) {
    await Promise.all(list.map(async (node, i) => {
      if (at[i] === null && (await done(node))) at[i] = Math.round(performance.now() - since);
    }));
    if (at.some((t) => t === null)) await sleep(10);
  }
  return at;
}

before(async () => {
  admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${DB}`);
  for (const role of [OPERATOR, HOST, HOST_C]) await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${PASSWORD}'`);
  // Node C's role is a member of the host's role: the same rights, and a membership the test can take away to cut
  // that one node off from the lists.
  await admin.query(`GRANT ${HOST} TO ${HOST_C}`);
  const adminUrl = new URL(ADMIN_URL);
  adminUrl.pathname = `/${DB}`;
  db = new pg.Client({ connectionString: adminUrl.href });
  await db.connect();
  // The operator's role owns the schema the lists live in; the host's role may use it and create its own tables
  // there (the build revocation list still creates its table from the host's connection: A2.5).
  await db.query(`GRANT CREATE, USAGE ON SCHEMA public TO ${OPERATOR}, ${HOST}`);

  app = classicApp({ build: false });
  appendFileSync(
    join(app.dir, 'server', 'bindings.mjs'),
    `
import pg from ${JSON.stringify(pathToFileURL(join(ROOT, 'examples/node_modules/pg/lib/index.js')).href)};
import { createPgContainmentList, createPgRevocationList } from '@luxel-framework/postgres';
const controlPool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
controlPool.on('error', () => {});
export const revocations = createPgRevocationList({ pool: controlPool });
export const containment = createPgContainmentList({ pool: controlPool });
// The tests poll each node many times a second to time a change: the request limits are not their subject.
import { createRateLimiter } from '@luxel-framework/gateway';
export const rateLimiter = createRateLimiter({ capacity: 1_000_000, refillPerSecond: 1_000_000 });
export const loadRateLimiter = createRateLimiter({ capacity: 1_000_000, refillPerSecond: 1_000_000 });
`,
  );
  writeFileSync(
    join(app.dir, 'clock-shift.mjs'),
    `const shift = Number(process.env.TEST_CLOCK_SHIFT_MS ?? 0);
if (shift) {
  const Real = Date;
  globalThis.Date = class extends Real {
    constructor(...args) {
      if (args.length) super(...args);
      else super(Real.now() + shift);
    }
    static now() {
      return Real.now() + shift;
    }
  };
}
`,
  );
  const built = await child([CLI, 'build'], { cwd: app.dir });
  assert.equal(built.status, 0, built.stderr);
  manifest = JSON.parse(readFileSync(join(app.dir, 'manifests', 'contacts.json'), 'utf8'));
});

after(async () => {
  for (const node of nodes) await stopNode(node).catch(() => {});
  app?.remove();
  await db?.end().catch(() => {});
  await admin?.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  for (const role of [HOST_C, HOST, OPERATOR]) await admin?.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  await admin?.end().catch(() => {});
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
});

test('A1.4 the tables are the operator\'s: a host that finds no list does not start; `luxel contain --init` creates them and prints the host\'s grants', async () => {
  const none = await startRefused(HOST);
  assert.equal(none.status, 1, 'never read: the host does not start');
  results.startWithoutTables = none.stderr.trim();
  // A3.2: a start code of its own, whose name gives the command; no value (not the table's name).
  assert.equal(none.stderr, S067);
  assert.equal(none.stderr.includes('luxel_containment'), false, 'no table name in the message');
  assert.equal((await startRefused(HOST, { LUXEL_ENV: 'production', LUXEL_HOSTS: 'localhost,127.0.0.1', LUXEL_PROVENANCE_LEVEL: 'off', LUXEL_PROVENANCE_FORCE_OFF: '1', LUXEL_NODES: '1' })).stderr, S067, 'the same in production');
  // The host's role cannot create the list for itself through the command either (it does not own the tables).
  const init = await luxel(['contain', '--init', '--host-role', HOST]);
  assert.equal(init.status, 0, init.stderr);
  const grants = init.stdout.split('\n').filter((line) => line.startsWith('GRANT '));
  assert.equal(grants.length, 2, init.stdout);
  const operator = new pg.Client({ connectionString: urlFor(OPERATOR) });
  await operator.connect();
  try {
    for (const grant of grants) await operator.query(grant);
  } finally {
    await operator.end();
  }
  assert.equal((await luxel(['contain', '--init', '--host-role', HOST])).status, 0, 'init twice is harmless');
  // The build revocation table was created by the host's role at that first start (A2.5: the host still owns it).
  // The operator's role is given what `luxel revoke` needs on it, and what a host started as the operator reads.
  await db.query(`GRANT SELECT, INSERT, UPDATE ON luxel_revoked_build TO ${OPERATOR}`);
  const owners = await db.query("SELECT tablename, tableowner FROM pg_tables WHERE tablename LIKE 'luxel_containment%' ORDER BY 1");
  assert.deepEqual(owners.rows.map((r) => [r.tablename, r.tableowner]), [['luxel_containment', OPERATOR], ['luxel_containment_ack', OPERATOR], ['luxel_containment_log', OPERATOR]]);
  // A3.2: one of the three tables missing is the same refusal (the confirmations table is the one a host writes).
  await db.query('ALTER TABLE luxel_containment_ack RENAME TO luxel_containment_ack_away');
  try {
    assert.equal((await startRefused(HOST)).stderr, S067);
  } finally {
    await db.query('ALTER TABLE luxel_containment_ack_away RENAME TO luxel_containment_ack');
  }
});

test('C-17 / C-18 the roles: in production a host whose role can write the list does not start (LUXEL-S066); with the guide\'s grants the host reads the list and can write only its confirmations', async () => {
  const production = { LUXEL_ENV: 'production', LUXEL_HOSTS: 'localhost,127.0.0.1', LUXEL_PROVENANCE_LEVEL: 'off', LUXEL_PROVENANCE_FORCE_OFF: '1', LUXEL_NODES: '1' };
  const asOperator = await startRefused(OPERATOR, production);
  assert.equal(asOperator.status, 1);
  assert.equal(asOperator.stderr, 'luxel-host: not starting: LUXEL-S066 (containment-writable); see docs/guide/reference/start-up-codes.md\n');
  // A role that only holds one write privilege on one of the two tables is refused as well.
  await db.query(`GRANT INSERT ON luxel_containment_log TO ${HOST}`);
  assert.match((await startRefused(HOST, production)).stderr, /LUXEL-S066 \(containment-writable\)/);
  await db.query(`REVOKE INSERT ON luxel_containment_log FROM ${HOST}`);
  const ok = await startNode(HOST, { env: production });
  assert.equal((await health(ok)).controls, 'ok');
  await stopNode(ok);
  // Development: the same writable role starts, and says so.
  const dev = await startNode(OPERATOR);
  await stopNode(dev);
  assert.match(dev.err, /"msg":"luxel\.control\.list".*"reason":"list-writable"/);
  // C-18: what PostgreSQL itself lets the host's connection do.
  const host = new pg.Client({ connectionString: urlFor(HOST) });
  await host.connect();
  try {
    assert.equal((await host.query('SELECT count(*)::int AS n FROM luxel_containment')).rows[0].n, 0);
    await host.query('SELECT count(*) FROM luxel_containment_log');
    const denied = async (sql) => assert.rejects(host.query(sql), /permission denied|must be owner/, sql);
    await denied("INSERT INTO luxel_containment (id, level, change, at) VALUES ('c-000000000000', 'read-only', 1, 1)");
    await denied('DELETE FROM luxel_containment');
    await denied('UPDATE luxel_containment SET ended_change = 1');
    await denied('TRUNCATE luxel_containment');
    await denied("INSERT INTO luxel_containment_log (change, entry, action, level, at) VALUES (1, 'c-000000000000', 'release', 'read-only', 1)");
    await denied('DELETE FROM luxel_containment_log');
    await denied('DELETE FROM luxel_containment_ack');
    await denied('ALTER TABLE luxel_containment ADD COLUMN x int');
    await host.query("INSERT INTO luxel_containment_ack (node, build, change, unknown, at) VALUES ('n-000000000000', '000000000000', 0, 0, 0) ON CONFLICT (node) DO UPDATE SET change = 0");
  } finally {
    await host.end();
  }
  await db.query("DELETE FROM luxel_containment_ack WHERE node = 'n-000000000000'");
});

test('C-8 / C-20 three nodes: an entry and its release hold on every node within one poll; the command reports three nodes applied; no node is restarted', async () => {
  // Node A's clock is right; B's is an hour ahead and C's an hour behind, from the start (criterion C-23 uses it).
  nodes.push(await startNode(HOST), await startNode(HOST, { shiftMs: 3_600_000 }), await startNode(HOST_C, { shiftMs: -3_600_000 }));
  for (const node of nodes) {
    await signIn(node);
    assert.equal((await add(node, 'first')).status, 200);
  }
  const pids = nodes.map((n) => n.child.pid);
  // Without waiting: the time from the command's exit to the first refusal on each node.
  const written = await luxel(['contain', 'event', 'contacts', 'contact.add', '--actor', 'ana', '--ref', 'INC-75', '--json', '--wait', '0']);
  assert.ok(written.status === 4 || written.status === 0, `written; not waited for (exit ${written.status}): ${written.stderr}`);
  const refusedAt = await until(written.exitedAt, async (node) => isContained(await add(node)));
  results.eventContainedMs = refusedAt;
  for (const ms of refusedAt) assert.ok(ms !== null && ms <= POLL + 400, `refused on every node within a poll (${refusedAt.join(', ')} ms; poll ${POLL} ms)`);
  // From here every node applies the entry: what each node holds must not move while writes keep being sent.
  const before = await Promise.all(nodes.map(rows));
  for (const node of nodes) for (let i = 0; i < 3; i += 1) assert.ok(isContained(await add(node)), 'refused on every node');
  assert.deepEqual(await Promise.all(nodes.map(rows)), before, 'no write reached a handler on any node');
  for (const node of nodes) {
    assert.equal((await page(node)).status, 200, 'another event of the same view');
    assert.equal((await fetch(`${node.origin}/dom/contacts`, { headers: { Cookie: node.cookie } })).status, 200, 'the page');
    assert.equal((await health(node)).status, 200);
  }
  // The same entry again: nothing to change (exit 3). The list shows it, with three nodes applied.
  assert.equal((await luxel(['contain', 'event', 'contacts', 'contact.add', '--actor', 'ana'])).status, 3);
  const list = await luxel(['contain', '--list', '--json']);
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(list.json.entries.map((e) => [e.entry, e.level, e.target, e.leftMs]), [[written.json.entry, 'event', 'contacts contact.add', null]]);
  assert.deepEqual(list.json.nodes, { seen: 3, applied: 3, pending: 0, unknown: 0, missing: 0 });
  // Read-only, waited for: the command itself says when every node applied it.
  const started = performance.now();
  const readOnly = await luxel(['contain', 'read-only', '--actor', 'ana', '--json', '--nodes', '3']);
  assert.equal(readOnly.status, 0, readOnly.stderr);
  assert.deepEqual(readOnly.json.nodes, { seen: 3, applied: 3, pending: 0, unknown: 0, missing: 0 });
  results.readOnlyConfirmedMs = { commandMs: Math.round(readOnly.exitedAt - started), waitedForNodesMs: readOnly.json.waitedMs };
  for (const node of nodes) {
    const s = await contacts(node);
    const remove = await send(node, s, [PROTOCOL_VERSION, 'contacts', indexOf('contact.remove'), randomBytes(16).toString('base64url'), s.state.stateVersion, [], 'c000000000000']);
    assert.ok(isContained(remove), `a write that is not the contained event: ${remove.text}`);
    assert.equal((await page(node)).status, 200);
  }
  assert.deepEqual(await Promise.all(nodes.map(rows)), before);
  assert.equal((await luxel(['contain', 'read-only', '--actor', 'ana', '--nodes', '4', '--wait', '500'])).status, 3, 'nothing to change is said before anything else');
  // Release everything: every node accepts writes again within a poll, and no process was restarted.
  const released = await luxel(['release', '--all', '--actor', 'luis', '--json', '--wait', '0']);
  assert.equal(released.json.released.length, 2);
  const acceptedAt = await until(released.exitedAt, async (node) => (await add(node)).status === 200);
  results.releasedMs = acceptedAt;
  for (const ms of acceptedAt) assert.ok(ms !== null && ms <= POLL + 400, `released on every node within a poll (${acceptedAt.join(', ')} ms)`);
  assert.deepEqual(nodes.map((n) => n.child.pid), pids);
  assert.ok(nodes.every((n) => n.child.exitCode === null));
  assert.equal((await luxel(['release', '--all', '--actor', 'luis'])).status, 3, 'nothing left to release');
});

test('C-12 / C-19 the audit: one row per change with level, target, the store\'s time, the database role and the actor; `luxel revoke` records who', async () => {
  const log = (await db.query('SELECT change, entry, action, level, view_id, event, at, db_role, actor, ref FROM luxel_containment_log ORDER BY change')).rows;
  assert.deepEqual(log.map((r) => [r.action, r.level, r.view_id, r.event, r.db_role, r.actor, r.ref]), [
    ['contain', 'event', 'contacts', 'contact.add', OPERATOR, 'ana', 'INC-75'],
    ['contain', 'read-only', null, null, OPERATOR, 'ana', null],
    ['release', 'event', 'contacts', 'contact.add', OPERATOR, 'luis', null],
    ['release', 'read-only', null, null, OPERATOR, 'luis', null],
  ]);
  const storeNow = Number((await db.query('SELECT (extract(epoch from clock_timestamp()) * 1000)::bigint AS t')).rows[0].t);
  for (const r of log) assert.ok(Math.abs(storeNow - Number(r.at)) < 120_000, 'the store\'s time');
  assert.deepEqual(log.map((r) => Number(r.change)), [...log.map((r) => Number(r.change))].sort((a, b) => a - b));
  // The nodes' own lines: the entry id, never a target.
  const lines = nodes.map((n) => n.out + n.err).join('\n').split('\n').filter((l) => l.includes('"luxel.containment"'));
  assert.ok(lines.length >= 12, 'each node said each change');
  for (const line of lines) {
    assert.match(line, /"entry":"c-[0-9a-f]{12}"/);
    // A3.6: the severity is the line's `level`; the entry's level is the field `control`.
    assert.match(line, /"level":"warn","msg":"luxel\.containment"/);
    assert.match(line, /"control":"(read-only|event)"/);
    for (const value of ['contacts', 'contact.add', 'ana', 'luis', 'INC-75', OPERATOR]) assert.equal(line.includes(value), false, line);
  }
  // Rule 10, "the command cannot write": run with the host's credential (the guide's grants), the command fails with
  // exit 1 and nothing changes: no entry, no audit row.
  const before = await counts();
  const asHost = await luxel(['contain', 'read-only', '--actor', 'mallory', '--json'], HOST);
  assert.equal(asHost.status, 1, `the host's role cannot contain: ${asHost.stdout} ${asHost.stderr}`);
  assert.equal((await luxel(['contain', 'view', 'contacts', '--actor', 'mallory'], HOST)).status, 1);
  assert.deepEqual(await counts(), before, 'nothing was written');
  // No half-applied entry: a role that may write the entry but not its audit row writes neither.
  await db.query(`GRANT INSERT ON luxel_containment TO ${HOST}; GRANT DELETE ON luxel_containment_ack TO ${HOST}; GRANT USAGE ON SEQUENCE luxel_containment_change TO ${HOST}`);
  try {
    const half = await luxel(['contain', 'read-only', '--actor', 'mallory'], HOST);
    assert.equal(half.status, 1, `the audit row cannot be written, so neither is the entry: ${half.stdout} ${half.stderr}`);
    assert.match(half.stderr, /permission denied/);
    assert.deepEqual(await counts(), before, 'the entry and its audit row are one change');
  } finally {
    await db.query(`REVOKE INSERT ON luxel_containment FROM ${HOST}; REVOKE DELETE ON luxel_containment_ack FROM ${HOST}; REVOKE USAGE ON SEQUENCE luxel_containment_change FROM ${HOST}`);
  }
  // luxel revoke: the actor label and the database role, `unset` when no label was given; --json.
  const d1 = randomBytes(32).toString('hex');
  const d2 = randomBytes(32).toString('hex');
  const named = await luxel(['revoke', d1, '--actor', 'ana', '--json']);
  assert.equal(named.status, 0, named.stderr);
  assert.deepEqual(named.json, { digest: d1, store: 'postgres', actor: 'ana' });
  const unnamed = await luxel(['revoke', d2]);
  assert.equal(unnamed.status, 0, unnamed.stderr);
  assert.match(unnamed.stdout, /revoked in the postgres list/);
  assert.match(unnamed.stderr, /--actor/, 'the command says the label will be required');
  const revoked = (await db.query('SELECT digest, revoked_at_store, db_role, actor FROM luxel_revoked_build WHERE digest = ANY($1) ORDER BY actor', [[d1, d2]])).rows;
  assert.deepEqual(revoked.map((r) => [r.digest, r.db_role, r.actor]), [[d1, OPERATOR, 'ana'], [d2, OPERATOR, 'unset']]);
  for (const r of revoked) assert.ok(Math.abs(storeNow - Number(r.revoked_at_store)) < 120_000);
  // Another build's digest stops nobody.
  await sleep(POLL * 3);
  for (const node of nodes) assert.equal((await health(node)).status, 200);
});

test('C-10 / C-15 / C-16 / C-20 one node cut off from the lists: the command reports two applied and one pending (exit 4); the node keeps serving, goes stale at 200, refuses writes past the ceiling, and applies the entry on its first good read', async () => {
  const [a, b, c] = nodes;
  await db.query(`REVOKE ${HOST} FROM ${HOST_C}`);
  const cutAt = performance.now();
  // Before the ceiling C keeps its last list and adds no refusal: a write no entry names is accepted.
  assert.equal((await add(c)).status, 200, 'before the ceiling');
  // Past the ceiling C refuses every write; its reads, state and pages continue. A and B are untouched by it.
  const refusedAt = await until(cutAt, async (node) => isContained(await add(node)), { list: [c], timeoutMs: CEILING + 3_000 });
  results.ceilingFirstRefusedWriteMs = refusedAt[0];
  assert.ok(refusedAt[0] !== null && refusedAt[0] >= CEILING && refusedAt[0] <= CEILING + 3 * POLL + 300, `a write is refused once the ceiling (${CEILING} ms) passed, counted from the first failed read: ${refusedAt[0]} ms after the cut`);
  // C never leaves the balancer and never answers 5xx; it says `stale`.
  const stale = await health(c);
  assert.deepEqual({ status: stale.status, controls: stale.controls }, { status: 200, controls: 'stale' });
  const report = await luxel(['contain', 'event', 'contacts', 'contact.remove', '--actor', 'ana', '--json', '--nodes', '3', '--wait', '1500']);
  assert.equal(report.status, 4, `not everywhere: ${report.stdout} ${report.stderr}`);
  assert.deepEqual(report.json.nodes, { seen: 3, applied: 2, pending: 1, unknown: 0, missing: 0 });
  assert.equal((await luxel(['contain', '--list', '--json', '--nodes', '4'])).json.nodes.missing, 1, 'a node that never confirmed is counted against --nodes');
  assert.equal((await page(c)).status, 200);
  assert.equal((await contacts(c)).status, 200);
  assert.equal((await fetch(`${c.origin}/dom/contacts`, { headers: { Cookie: c.cookie } })).status, 200);
  assert.deepEqual({ status: (await health(c)).status, controls: (await health(c)).controls }, { status: 200, controls: 'stale' });
  for (const node of [a, b]) {
    assert.equal((await add(node)).status, 200, 'a node that reads the list accepts the writes no entry names');
    assert.equal((await health(node)).controls, 'ok');
  }
  assert.match(c.err, /"msg":"luxel\.control\.list".*"reason":"list-unreadable"/);
  assert.match(c.err, /"level":"error","msg":"luxel\.control\.list".*"reason":"list-stale-ceiling"/);
  // The first good read: C applies the entry written while it was cut off, and accepts other writes again.
  await db.query(`GRANT ${HOST} TO ${HOST_C}`);
  const back = performance.now();
  const lifted = await until(back, async (node) => (await add(node)).status === 200, { list: [c] });
  results.ceilingLiftedMs = lifted[0];
  assert.ok(lifted[0] !== null);
  const s = await contacts(c);
  assert.ok(isContained(await send(c, s, [PROTOCOL_VERSION, 'contacts', indexOf('contact.remove'), randomBytes(16).toString('base64url'), s.state.stateVersion, [], 'c000000000000'])), 'the entry written during the outage holds on C now');
  assert.equal((await health(c)).controls, 'ok');
  const done = await luxel(['release', '--all', '--actor', 'ana', '--json', '--nodes', '3']);
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(done.json.nodes, { seen: 3, applied: 3, pending: 0, unknown: 0, missing: 0 });
  results.lastConfirmationMs = done.json.waitedMs;
});

test('C-23 an expiry is the store\'s: with one node\'s clock an hour ahead and one an hour behind, the entry ends on every node at its first read after the store\'s clock passes it; the audit gains an `expire` row', async () => {
  const forever = await luxel(['contain', 'event', 'contacts', 'contact.remove', '--actor', 'ana', '--json', '--nodes', '3']);
  assert.equal(forever.status, 0, forever.stderr);
  assert.equal(forever.json.expiresAt, null, 'without --for an entry has no expiry');
  const timed = await luxel(['contain', 'read-only', '--actor', 'ana', '--for', '3s', '--json', '--nodes', '3']);
  assert.equal(timed.status, 0, timed.stderr);
  assert.equal(timed.json.expiresAt - timed.json.at, 3_000);
  const storeNow = async () => Number((await db.query('SELECT (extract(epoch from clock_timestamp()) * 1000)::bigint AS t')).rows[0].t);
  for (const node of nodes) assert.ok(isContained(await add(node)), 'applied on every node, whatever its own clock says');
  const shown = (await luxel(['contain', '--list', '--json'])).json.entries;
  const left = shown.find((e) => e.entry === timed.json.entry).leftMs;
  assert.ok(left > 0 && left <= 3_000, `the time left: ${left}`);
  assert.equal(shown.find((e) => e.entry === forever.json.entry).leftMs, null);
  // Wait for the store's clock, then time every node's release from the expiry.
  const wait = timed.json.expiresAt - (await storeNow());
  await sleep(Math.max(0, wait));
  const expiredAt = performance.now();
  const releasedAt = await until(expiredAt, async (node) => (await add(node)).status === 200);
  results.expiryToLastReleaseMs = Math.max(...releasedAt);
  for (const ms of releasedAt) assert.ok(ms !== null && ms <= POLL + 400, `ended on every node within a poll of the expiry (${releasedAt.join(', ')} ms)`);
  // The entry without --for is still applied on every node.
  for (const node of nodes) {
    const s = await contacts(node);
    assert.ok(isContained(await send(node, s, [PROTOCOL_VERSION, 'contacts', indexOf('contact.remove'), randomBytes(16).toString('base64url'), s.state.stateVersion, [], 'c000000000000'])));
  }
  // The host cannot write the audit: the `expire` row is written by the next command that reads the list.
  const beforeSweep = (await db.query("SELECT count(*)::int AS n FROM luxel_containment_log WHERE action = 'expire'")).rows[0].n;
  assert.equal(beforeSweep, 0);
  // (Its exit code may be 4: the expire row is a change the nodes confirm at their next read.)
  assert.notEqual((await luxel(['contain', '--list', '--json'])).status, 1);
  const expire = (await db.query("SELECT entry, at, expires_at, actor, db_role FROM luxel_containment_log WHERE action = 'expire'")).rows;
  assert.equal(expire.length, 1);
  assert.equal(expire[0].entry, timed.json.entry);
  assert.equal(Number(expire[0].at), timed.json.expiresAt, 'the expire row carries the expiry\'s own time');
  assert.equal(expire[0].actor, null);
  assert.ok(nodes.some((n) => /"reason":"containment-expired"/.test(n.out + n.err)));
  assert.equal((await luxel(['release', '--all', '--actor', 'ana', '--nodes', '3'])).status, 0);
});

test('A3.1 / C-22 three nodes: `luxel contain event login session.login` refuses the sign-in on every node, in the static form, and spends no token; the sessions that exist keep writing; after the release the same token signs in', async () => {
  const tokens = [];
  for (const node of nodes) tokens.push((await (await fetch(`${node.origin}/_luxel/view/login`, { headers: meta })).json()).viewToken);
  const off = await luxel(['contain', 'event', 'login', 'session.login', '--actor', 'ana', '--ref', 'INC-A31', '--json', '--nodes', '3']);
  assert.equal(off.status, 0, `the sign-in event can be turned off by the command: ${off.stdout} ${off.stderr}`);
  assert.deepEqual({ level: off.json.level, target: off.json.target }, { level: 'event', target: 'login session.login' });
  assert.deepEqual(off.json.nodes, { seen: 3, applied: 3, pending: 0, unknown: 0, missing: 0 });
  for (const [i, node] of nodes.entries()) {
    const first = await signInAttempt(node, tokens[i]);
    assert.ok(isContained(first), `the sign-in is refused on node ${i}: ${first.status} ${first.text}`);
    assert.deepEqual(first.cookies, [], 'no session is opened');
    assert.ok(isContained(await signInAttempt(node, tokens[i])), 'again with the same form token');
    assert.ok(isContained(await signInAttempt(node)), 'and with a fresh one');
    assert.equal((await fetch(`${node.origin}/dom/login`)).status, 200, 'the sign-in page is served');
    assert.equal((await add(node)).status, 200, 'a session that exists keeps writing');
    assert.equal((await page(node)).status, 200);
    assert.equal((await health(node)).status, 200);
  }
  const on = await luxel(['release', off.json.entry, '--actor', 'ana', '--json', '--nodes', '3']);
  assert.equal(on.status, 0, on.stderr);
  for (const [i, node] of nodes.entries()) {
    const again = await signInAttempt(node, tokens[i]);
    assert.equal(again.status, 200, `the SAME form token after the release, node ${i}: ${again.text}`);
    assert.equal(again.cookies.length > 0, true);
  }
});

test('A3.8 / C-2 the command refuses a reserved name, with or without --any-build, and writes nothing', async () => {
  const before = await counts();
  for (const extra of [[], ['--any-build']]) {
    const reserved = await luxel(['contain', 'event', 'contacts', 'luxel.load', '--actor', 'ana', '--json', '--wait', '0', ...extra]);
    assert.equal(reserved.status, 1, `${extra.join(' ')}: ${reserved.stdout} ${reserved.stderr}`);
    assert.match(reserved.stderr, /luxel\.load is a reserved name/);
  }
  assert.deepEqual(await counts(), before, 'no entry and no audit row');
});

test('A3.9 / C-11 a malformed target cannot be saved (the command, then the table\'s constraint); a node that reads a malformed row keeps the list it had, goes stale, refuses writes past the ceiling, and recovers at the first read without the row; a new node does not start on it', async () => {
  const before = await counts();
  // The command.
  for (const target of [['view', 'Bad_View'], ['event', 'contacts', 'Contact.Add']]) {
    const bad = await luxel(['contain', ...target, '--actor', 'ana', '--any-build', '--json', '--wait', '0']);
    assert.equal(bad.status, 1, `${target.join(' ')}: ${bad.stdout} ${bad.stderr}`);
  }
  assert.deepEqual(await counts(), before);
  // The table: the operator's own connection (the owner of the tables) cannot insert a malformed row.
  const operator = new pg.Client({ connectionString: urlFor(OPERATOR) });
  await operator.connect();
  const insert = (id, level, view, event) => operator.query('INSERT INTO luxel_containment (id, level, view_id, event, change, at) VALUES ($1, $2, $3, $4, 100000, 1)', [id, level, view, event]);
  try {
    const malformed = [
      ['c-00000000a001', 'read-only', 'contacts', null],
      ['c-00000000a002', 'read-only', null, 'contact.add'],
      ['c-00000000a003', 'view', null, null],
      ['c-00000000a004', 'view', 'contacts', 'contact.add'],
      ['c-00000000a005', 'view', 'Bad View', null],
      ['c-00000000a006', 'view', 'CONTACTS', null],
      ['c-00000000a007', 'event', 'contacts', null],
      ['c-00000000a008', 'event', null, 'contact.add'],
      ['c-00000000a009', 'event', 'contacts', 'Contact.Add'],
      ['c-00000000a00a', 'event', 'contacts', 'contact add'],
      ['not-an-id', 'read-only', null, null],
      ['C-00000000A00B', 'read-only', null, null],
    ];
    for (const row of malformed) await assert.rejects(insert(...row), /violates check constraint "luxel_containment_(target|id)"/, row.join(' | '));
    assert.deepEqual(await counts(), before, 'none was saved');
    // A level this version does not know is not judged by the constraint (a newer command's row): it is saved, and
    // a node of this version counts it as unknown and applies the rest (rule 9, unchanged).
    await insert('c-00000000a0ff', 'user', null, null);
    await sleep(POLL * 3);
    for (const node of nodes) assert.deepEqual({ status: (await health(node)).status, controls: (await health(node)).controls }, { status: 200, controls: 'ok' });
    assert.ok(nodes.every((n) => /"reason":"unknown-level"/.test(n.out + n.err)));
    await operator.query("DELETE FROM luxel_containment WHERE id = 'c-00000000a0ff'");
    // An entry the nodes hold before the malformed row arrives.
    const held = await luxel(['contain', 'event', 'contacts', 'contact.remove', '--actor', 'ana', '--json', '--nodes', '3']);
    assert.equal(held.status, 0, held.stderr);
    const removeOn = async (node) => {
      const s = await contacts(node);
      return send(node, s, [PROTOCOL_VERSION, 'contacts', indexOf('contact.remove'), randomBytes(16).toString('base64url'), s.state.stateVersion, [], 'c000000000000']);
    };
    // The row gets in only once the constraint is taken away (a table from before it, or a hand that removed it).
    await operator.query('ALTER TABLE luxel_containment DROP CONSTRAINT luxel_containment_target');
    await insert('c-00000000b001', 'view', 'contacts', 'contact.add');
    const brokenAt = performance.now();
    // An entry written while the row is there reaches no node: the command says so.
    const during = await luxel(['contain', 'read-only', '--actor', 'ana', '--json', '--nodes', '3', '--wait', '600']);
    assert.equal(during.status, 4, `written, applied nowhere: ${during.stdout} ${during.stderr}`);
    assert.deepEqual(during.json.nodes, { seen: 3, applied: 0, pending: 3, unknown: 0, missing: 0 });
    for (const node of nodes) {
      const h = await health(node);
      assert.deepEqual({ status: h.status, controls: h.controls }, { status: 200, controls: 'stale' }, 'stale, at 200');
      assert.ok(isContained(await removeOn(node)), 'the entry the node held is still applied');
      assert.equal((await contacts(node)).status, 200, 'the malformed row is not applied as a view entry');
      assert.equal((await page(node)).status, 200);
    }
    // Before the ceiling nothing is added; past it every write is refused (the stale-list rule), reads continue.
    const refusedAt = await until(brokenAt, async (node) => isContained(await add(node)), { timeoutMs: CEILING + 3_000 });
    results.malformedRowFirstRefusedWriteMs = refusedAt;
    for (const ms of refusedAt) assert.ok(ms !== null && ms >= CEILING - POLL, `writes are refused once the ceiling passed (${refusedAt.join(', ')} ms after the row)`);
    for (const node of nodes) {
      assert.equal((await page(node)).status, 200);
      assert.equal((await health(node)).status, 200);
      assert.match(node.err, /"msg":"luxel\.control\.list".*"reason":"list-unreadable"/);
    }
    // A node that has never read the list does not start on it.
    const fresh = await startRefused(HOST);
    assert.equal(fresh.status, 1);
    assert.match(fresh.stderr, /^luxel-host: not starting: LUXEL-S099 \(start-failed\)/);
    // The row is taken out and the constraint put back by `luxel contain --init`: the first read without the row
    // applies what was written meanwhile and accepts the writes no entry names... which read-only now refuses.
    await operator.query("DELETE FROM luxel_containment WHERE id = 'c-00000000b001'");
    assert.equal((await luxel(['contain', '--init', '--host-role', HOST])).status, 0, 'init puts the constraint back');
    await assert.rejects(insert('c-00000000b002', 'view', 'contacts', 'contact.add'), /violates check constraint "luxel_containment_target"/);
    const okAt = await until(performance.now(), async (node) => (await health(node)).controls === 'ok');
    assert.ok(okAt.every((ms) => ms !== null), 'readable again on every node');
    for (const node of nodes) assert.ok(isContained(await add(node)), 'read-only, written during the outage, holds now');
    const done = await luxel(['release', '--all', '--actor', 'ana', '--json', '--nodes', '3']);
    assert.equal(done.status, 0, done.stderr);
    for (const node of nodes) assert.equal((await add(node)).status, 200);
  } finally {
    await operator.end();
  }
});

test('C-8 at the default poll (5 000 ms): the same convergence, measured', async () => {
  for (const node of nodes.splice(0)) await stopNode(node);
  nodes.push(...(await Promise.all([0, 1, 2].map(() => startNode(HOST, { env: { LUXEL_REVOCATION_POLL_MS: '5000', LUXEL_CONTROL_STALE_MAX_MS: '300000' } })))));
  for (const node of nodes) await signIn(node);
  const written = await luxel(['contain', 'view', 'contacts', '--actor', 'ana', '--json', '--wait', '0']);
  const refusedAt = await until(written.exitedAt, async (node) => (await contacts(node)).status === 403, { timeoutMs: 8_000 });
  results.viewContainedAtDefaultPollMs = refusedAt;
  for (const ms of refusedAt) assert.ok(ms !== null && ms <= 5_000 + 500, `within one poll of 5 000 ms: ${refusedAt.join(', ')}`);
  for (const node of nodes) {
    const res = await fetch(`${node.origin}/dom/contacts`, { headers: { Cookie: node.cookie } });
    assert.equal(res.status, 403);
    assert.equal(await res.text(), TEXT);
    assert.equal((await fetch(`${node.origin}/dom/login`)).status, 200);
  }
  const released = await luxel(['release', '--all', '--actor', 'ana', '--json', '--nodes', '3']);
  assert.equal(released.status, 0, released.stderr);
  results.releaseConfirmedAtDefaultPollMs = released.json.waitedMs;
  for (const node of nodes) assert.equal((await contacts(node)).status, 200);
});

test('A3.4 / A3.7 / C-20 no node seen: written, not confirmed (exit 5), with or without --nodes; a node stopped in order is not seen by the next command; a node killed is, for up to a minute', async () => {
  for (const node of nodes.splice(0)) await stopNode(node);
  // Every node stopped in order: each marked its confirmation, so none is seen, at once.
  const marks = (await db.query('SELECT at FROM luxel_containment_ack')).rows.map((r) => Number(r.at));
  assert.ok(marks.length >= 3 && marks.every((at) => at === 0), `every confirmation is marked stopped: ${marks.join(', ')}`);
  const active = async () => (await db.query('SELECT count(*)::int AS n FROM luxel_containment WHERE ended_change IS NULL')).rows[0].n;
  const alone = await luxel(['contain', 'read-only', '--actor', 'ana', '--json', '--wait', '300']);
  assert.equal(alone.status, 5, `no node seen: ${alone.stdout} ${alone.stderr}`);
  assert.match(alone.stderr, /written, not confirmed/);
  assert.deepEqual(alone.json.nodes, { seen: 0, applied: 0, pending: 0, unknown: 0, missing: 0 });
  assert.equal(await active(), 1, 'the row is written all the same');
  const expected = await luxel(['contain', 'view', 'contacts', '--actor', 'ana', '--json', '--wait', '300', '--nodes', '3']);
  assert.equal(expected.status, 5, 'with --nodes too: no node seen is 5, not 4');
  assert.equal(expected.json.nodes.missing, 3);
  assert.equal(await active(), 2);
  assert.equal((await luxel(['contain', 'read-only', '--actor', 'ana', '--wait', '300'])).status, 3, 'nothing to change is still said first');
  const listed = await luxel(['contain', '--list', '--json']);
  assert.equal(listed.status, 5, 'the list, with no node to confirm it');
  assert.equal(listed.json.entries.length, 2);
  const gone = await luxel(['release', '--all', '--actor', 'ana', '--json', '--wait', '300']);
  assert.equal(gone.status, 5, gone.stderr);
  assert.equal(gone.json.released.length, 2);
  assert.equal(await active(), 0);
  // Three nodes again: exit 0 is "at least one node seen and every node seen applied it".
  nodes.push(...(await Promise.all([0, 1, 2].map(() => startNode(HOST)))));
  for (const node of nodes) await signIn(node);
  const three = await luxel(['contain', 'read-only', '--actor', 'ana', '--json', '--nodes', '3']);
  assert.equal(three.status, 0, three.stderr);
  assert.deepEqual(three.json.nodes, { seen: 3, applied: 3, pending: 0, unknown: 0, missing: 0 });
  // One node stops in order: the next command neither counts it nor waits for it.
  await stopNode(nodes.pop());
  const started = performance.now();
  const two = await luxel(['release', '--all', '--actor', 'ana', '--json']);
  assert.equal(two.status, 0, `${two.stdout} ${two.stderr}`);
  assert.deepEqual(two.json.nodes, { seen: 2, applied: 2, pending: 0, unknown: 0, missing: 0 });
  results.afterOrderlyStopCommandMs = Math.round(two.exitedAt - started);
  assert.ok(two.json.waitedMs < 5_000, 'it did not wait the whole --wait for the node that left');
  assert.equal((await luxel(['contain', '--list', '--json', '--nodes', '3'])).status, 4, 'against --nodes 3 the node that left is missing');
  // One node is killed: it cannot mark its row, so it reads as pending until the row is a minute old (GAPS.md).
  const killed = nodes.pop();
  killed.child.kill('SIGKILL');
  await killed.exited;
  const after = await luxel(['contain', 'read-only', '--actor', 'ana', '--json', '--wait', '800']);
  assert.equal(after.status, 4, `${after.stdout} ${after.stderr}`);
  assert.deepEqual(after.json.nodes, { seen: 2, applied: 1, pending: 1, unknown: 0, missing: 0 });
  assert.ok(isContained(await add(nodes[0])), 'the node that runs applied it');
  assert.equal((await luxel(['release', '--all', '--actor', 'ana', '--wait', '800'])).status, 4);
});
