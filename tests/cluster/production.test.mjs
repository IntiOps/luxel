// Sprint 9: H-PROD-CONFIG (production does not start unsafe; logs carry no secret; the rate limit is
// global over 3 nodes) and H-RESTART (with a shared store and stable keys, restarting the nodes one
// by one during traffic, and rotating the key, closes no session and fails no valid event).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { loginLuxel } from '../../examples/bench/luxel-login.mjs';
import { freePorts } from '../helpers/free-port.mjs';
import { EXAMPLES, startCluster, waitHealthy } from './infra.mjs';
import { eventRequest } from './wire.mjs';
import { canonicalJson, parseSigningKey, signProvenance, snapshotTree } from '../../packages/gateway/dist/src/provenance.js';
import { CLI_PATH, HOST_PATH, SERVICE, SIGUSR1, cleanEnv, command, copyDependencies, installFixture, protect, serviceFixture, spawnService, startupMedians, success } from '../security/provenance-fixture.mjs';
import { SERVICE_HARNESS_SKIP } from '../helpers/service-harness.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `prod_${randomBytes(3).toString('hex')}`;
const RESULTS = join(import.meta.dirname, '.results', 'production.json');
const key = (kid) => `${kid}:${randomBytes(32).toString('base64')}`;
const K1 = key('k1');
const K2 = key('k2');
const ROOT = join(EXAMPLES, '..');
const LAB = join(EXAMPLES, '03-luxel');
const CLI = [...SIGUSR1, HOST_PATH, 'luxel.config.json'];
const toolPackages = ['@luxel-framework/cli', '@luxel-framework/ui'];
const scratch = [];
const results = {};
let db;
let tools;
let release;
let signingKey;
let baseEnv;
const deployment = () => ({ ...SERVICE, dir: release, args: CLI, env: cleanEnv });

async function assemble(dir, env, { memory = false } = {}) {
  const sourceOnly = (path) => !path.split('/').some((part) => part === 'node_modules' || part === '.git');
  cpSync(LAB, dir, { recursive: true, dereference: true, filter: sourceOnly });
  cpSync(join(EXAMPLES, 'shared'), join(dir, 'shared'), { recursive: true, dereference: true, filter: sourceOnly });
  const pkgPath = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.dependencies.pg = JSON.parse(readFileSync(join(EXAMPLES, 'package.json'))).dependencies.pg;
  writeFileSync(pkgPath, JSON.stringify(pkg));
  cpSync(join(EXAMPLES, 'package-lock.json'), join(dir, 'package-lock.json'));

  // Put the lab's shared modules inside the signed tree before compiling.
  for (const file of ['luxel.config.ts', 'server/lab.ts', 'server/contract.ts', 'server/events.ts']) {
    const path = join(dir, file);
    const from = file.startsWith('server/') ? '../../shared/' : '../shared/';
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll(from, file.startsWith('server/') ? '../shared/' : './shared/'));
  }
  if (memory) {
    const config = join(dir, 'luxel.config.ts');
    writeFileSync(config, readFileSync(config, 'utf8').replace('./shared/server/vsa/bindings.mjs', './f5-bindings.mjs'));
    writeFileSync(join(dir, 'f5-bindings.mjs'), `
export * from './shared/server/vsa/bindings.mjs';
import { createMemoryEventStore } from '@luxel-framework/server';
// 2026-12-09 P0.2: Fixture only. The three-node production case refuses a memory event store
// at startup, before any write.
export const eventStore = createMemoryEventStore({ snapshot: () => () => {} });
`);
  }

  // Build with the compiler available, then assemble the dereferenced production install.
  const sources = [join(LAB, 'node_modules'), join(EXAMPLES, 'node_modules'), join(ROOT, 'node_modules')];
  const dependencies = Object.keys(pkg.dependencies);
  const runtime = 'node_modules/@luxel-framework/runtime/dist';
  copyDependencies(dir, [...toolPackages, ...dependencies], sources);
  cpSync(join(tools, runtime), join(dir, runtime), { recursive: true });
  const cli = join(tools, CLI_PATH);
  success(command([cli, 'build'], dir, env));
  rmSync(join(dir, 'node_modules'), { recursive: true });
  copyDependencies(dir, dependencies, sources);
  cpSync(join(tools, runtime), join(dir, runtime), { recursive: true });
  success(command([cli, 'sign', '--prepare'], dir, env));
  success(command([cli, 'sign'], dir, { ...env, LUXEL_SIGNING_KEY: signingKey }));
  assert.match(success(command([cli, 'verify'], dir, env)), /luxel verify: ok \(level strict\)/);
  protect(dir);
}

// Every test here uses the provenance harness (Linux and root: tests/helpers/service-harness.mjs).
before(async () => {
  if (SERVICE_HARNESS_SKIP) return;
  const parent = serviceFixture({ after: (cleanup) => scratch.push(cleanup) });
  tools = join(parent, 'tools');
  release = join(parent, 'release');
  await installFixture(tools, toolPackages);
  const pair = success(command([join(tools, CLI_PATH), 'keygen', '--kid', 'prodtest'], parent));
  signingKey = /LUXEL_SIGNING_KEY=(\S+)/.exec(pair)[1];
  baseEnv = { ...cleanEnv, DATABASE_URL, LUXEL_HOSTS: 'localhost,127.0.0.1', LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '6', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0', LUXEL_PROVENANCE_KEYS: /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(pair)[1] };
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  await assemble(release, baseEnv);
});
after(async () => {
  if (SERVICE_HARNESS_SKIP) return;
  try {
    await db?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await db?.end();
    mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
    writeFileSync(RESULTS, JSON.stringify(results, null, 2));
  } finally {
    for (const cleanup of scratch) cleanup();
  }
});

test('A5/A6: the standalone copy starts with PostgreSQL and the workspace member is refused', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const env = { ...baseEnv, PORT: '0', LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_SESSION_STORE: 'postgres', LUXEL_RATE_STORE: 'postgres' };
  // The workspace refusal happens before touching the app or connecting to PostgreSQL.
  const member = command([...SIGUSR1, join(ROOT, 'packages/gateway/dist/src/cli.js'), 'luxel.config.json'], LAB, env);
  assert.equal(member.status, 1, member.stdout + member.stderr);
  assert.match(member.stderr, /LUXEL-S061 \(provenance-build-files\) reason=ancestor;/);
  const off = { ...env, LUXEL_ENV: 'development', LUXEL_PROVENANCE_KEYS: undefined };
  const medians = await startupMedians(release, env, off);
  results.startupMediansMs = medians;
  t.diagnostic(JSON.stringify(medians));
});

/** Runs luxel-host until exit or timeout, probing /healthz during startup when given a port. */
function run(env, { ms = 8000, dir = release, port } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnService(CLI, dir, { PORT: String(port ?? 0), ...env });
    child.on('error', reject);
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), ms);
    let answered = false;
    const probe = new AbortController();
    const poll = port === undefined ? undefined : setInterval(() => {
      fetch(`http://127.0.0.1:${port}/healthz`, { signal: probe.signal }).then((response) => {
        answered = true;
        return response.arrayBuffer();
      }).catch(() => {});
    }, 50);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      clearInterval(poll);
      probe.abort();
      resolve({ code, signal, out, answered });
    });
  });
}

const page = async (origin, cookie, view) => {
  const response = await fetch(`${origin}/dom/${view}`, { headers: { Cookie: cookie }, redirect: 'manual' });
  if (response.status !== 200) return { status: response.status };
  const resume = JSON.parse(/id="luxel-resume">(.*?)<\/script>/s.exec(await response.text())[1]);
  return { status: 200, version: resume.v, token: resume.t, csrf: resume.c };
};
const refresh = (origin, cookie, p) => {
  const { headers, body } = eventRequest(origin, cookie, p, 'dashboard', 0, randomBytes(16).toString('base64url'), []);
  return fetch(`${origin}/_luxel/event`, { method: 'POST', headers, body });
};

test('H-PROD-CONFIG: production refuses to start unsafe, with a clear reason and no secret', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const secretUrl = `postgres://luxel:${'S3cr3t'.repeat(4)}@127.0.0.1:54329/luxel`;
  const sharedEnv = { ...baseEnv, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_NODES: '3', LUXEL_SESSION_STORE: 'postgres', LUXEL_RATE_STORE: 'postgres' };
  // Build and sign a separate copy of the lab with just the event binding replaced.
  const memoryApp = serviceFixture(t);
  await assemble(memoryApp, sharedEnv, { memory: true });
  const [port] = await freePorts(1);
  const cases = {
    'no LUXEL_VIEW_KEYS': { env: { ...baseEnv, DATABASE_URL: secretUrl, LUXEL_ENV: 'production' }, reason: /LUXEL-S002 \(env-required-in-production\) var=LUXEL_VIEW_KEYS/ },
    '3 nodes, sessions in memory': { env: { ...baseEnv, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_NODES: '3' }, reason: /LUXEL-S004 \(nodes-need-shared-binding\) binding=sessionStore store=memory/ },
    '3 nodes, shared sessions, rate limit in memory': { env: { ...baseEnv, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_NODES: '3', LUXEL_SESSION_STORE: 'postgres' }, reason: /LUXEL-S004 \(nodes-need-shared-binding\) binding=rateLimiter/ },
    '3 nodes, shared sessions and limiters, memory event store': {
      env: sharedEnv,
      reason: /luxel-host: not starting: LUXEL-S004 \(nodes-need-shared-binding\) binding=eventStore; see /,
      dir: memoryApp,
      port,
    },
    'a view key too short': { env: { ...baseEnv, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: `k1:${Buffer.from('short-secret-value').toString('base64')}` }, reason: /LUXEL-S005 \(view-keys-invalid\)/ },
    'an invalid setting': { env: { ...baseEnv, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_STREAM: '2' }, reason: /LUXEL-S001 \(env-invalid\) var=LUXEL_STREAM/ },
    'a measurement override in production': { env: { ...baseEnv, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_STREAM: '1' }, reason: /LUXEL-S003 \(env-not-for-production\) var=LUXEL_STREAM/ },
  };
  // An invalid config file (an unknown field), with a secret in another field.
  const dir = serviceFixture(t);
  cpSync(release, dir, { recursive: true, dereference: true });
  const bad = join(dir, 'luxel.config.json');
  const config = JSON.parse(readFileSync(bad, 'utf8'));
  writeFileSync(bad, JSON.stringify({ ...config, secretToken: 'TOPSECRET-value-123' }));
  // Give the invalid config a valid signature so the config reader is the check under test.
  const path = join(dir, '.luxel/provenance.json');
  const bytes = Buffer.from(canonicalJson({ ...JSON.parse(readFileSync(path)), tree: snapshotTree(dir) }));
  writeFileSync(path, bytes);
  writeFileSync(join(dir, '.luxel/provenance.sig'), signProvenance(bytes, parseSigningKey(signingKey)));
  protect(dir);
  cases['an unknown config field'] = { env: { ...baseEnv, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1 }, reason: /LUXEL-S011 \(config-invalid\)/, dir };
  const secrets = [K1.split(':')[1], 'S3cr3t', 'TOPSECRET-value-123', 'secretToken', 'short-secret-value', Buffer.from('short-secret-value').toString('base64')];
  results.refusals = {};
  for (const [name, c] of Object.entries(cases)) {
    const r = await run(c.env, { dir: c.dir, port: c.port });
    assert.equal(r.code, 1, `${name}: exit code (output: ${r.out.slice(0, 300)})`);
    assert.match(r.out, /luxel-host: not starting: /, name);
    assert.match(r.out, c.reason, name);
    for (const s of secrets) assert.ok(!r.out.includes(s), `${name}: the output carries no secret`);
    assert.ok(!/serving/.test(r.out), `${name}: it never served`);
    if (c.port !== undefined) assert.equal(r.answered, false, `${name}: /healthz never answered`);
    results.refusals[name] = r.out.trim().split('\n').at(-1);
  }
  // The same 3-node settings with every store shared do start.
  const ok = await run(sharedEnv, { ms: 6000 });
  assert.match(ok.out, /luxel-host: serving/, ok.out.slice(0, 400));
  results.sharedStarts = true;
});

test('H-PROD-CONFIG: the logs of a session (login, page, events, logout) carry no token, cookie or body', { skip: SERVICE_HARNESS_SKIP }, async () => {
  const port = 12_811;
  const child = spawnService(CLI, release, { ...baseEnv, PORT: String(port), LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_SESSION_STORE: 'postgres', LUXEL_RATE_STORE: 'postgres', LUXEL_ACCESS_LOG: '1' });
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (out += c));
  try {
    const origin = `http://127.0.0.1:${port}`;
    await waitHealthy(origin);
    const cookie = await loginLuxel(origin);
    const p = await page(origin, cookie, 'dashboard');
    assert.equal(p.status, 200);
    assert.equal((await refresh(origin, cookie, p)).status, 200);
    const bad = await fetch(`${origin}/_luxel/event`, { method: 'POST', headers: { Origin: origin, Cookie: cookie, 'X-CSRF-Token': 'wrong', 'Content-Type': 'application/json' }, body: '["x"]' });
    assert.equal(bad.status, 403);
    const logout = await fetch(`${origin}/_luxel/logout`, { method: 'POST', headers: { Origin: origin, Cookie: cookie, 'X-CSRF-Token': p.csrf } });
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/);
    assert.equal((await page(origin, cookie, 'dashboard')).status, 302, 'logged out');
    await new Promise((r) => setTimeout(r, 300));
    const id = cookie.split('=')[1];
    const forbidden = { 'session id': id, 'CSRF token': p.csrf, 'view token': p.token, 'view token MAC': p.token.split('.').at(-1), password: 'luxel-demo', 'cookie name': '__Host-luxel_session', 'view key': K1.split(':')[1] };
    for (const [what, value] of Object.entries(forbidden)) assert.ok(!out.includes(value), `the logs carry the ${what}`);
    assert.match(out, /"msg":"luxel\.logout"/);
    results.logs = { lines: out.trim().split('\n').length, checked: Object.keys(forbidden) };
  } finally {
    child.kill('SIGKILL');
  }
});

test('H-PROD-CONFIG: the rate limit is global over 3 nodes (and per node with the in-memory limiter)', { skip: SERVICE_HARNESS_SKIP }, async () => {
  const measure = async (store, listen) => {
    const cluster = await startCluster({ deployment: deployment(), listen, env: { ...baseEnv, LUXEL_PG_SCHEMA: `${SCHEMA}_${store}`, LUXEL_VIEW_KEYS: K1, LUXEL_GATEWAY_LOG: '0', LUXEL_RATE_STORE: store, LUXEL_RATE_CAPACITY: '6', LUXEL_RATE_REFILL: '0.01', ...(store === 'memory' ? { LUXEL_ENV: 'development', LUXEL_PROVENANCE_KEYS: undefined } : { LUXEL_ENV: 'production' }) } });
    try {
      const cookie = await loginLuxel(cluster.origin);
      const p = await page(cluster.origin, cookie, 'dashboard');
      const statuses = [];
      for (let i = 0; i < 18; i += 1) {
        const origin = `http://127.0.0.1:${cluster.nodes[i % 3].port}`;
        statuses.push((await refresh(origin, cookie, p)).status);
      }
      return { accepted: statuses.filter((s) => s === 200).length, limited: statuses.filter((s) => s === 429).length, other: statuses.filter((s) => s !== 200 && s !== 429) };
    } finally {
      await cluster.stop();
      await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA}_${store} CASCADE`);
    }
  };
  const shared = await measure('postgres', 12_861);
  assert.deepEqual(shared, { accepted: 6, limited: 12, other: [] }, 'a burst of 6 for the whole cluster');
  const perNode = await measure('memory', 12_871);
  results.rateLimit = { capacity: 6, requests: 18, nodes: 3, shared, inMemoryInformative: perNode };
});

test('SEC-S12 (RT-6): page and state loads are limited, globally over 3 nodes with the shared limiter', { skip: SERVICE_HARNESS_SKIP }, async () => {
  const measure = async (store, listen) => {
    const cluster = await startCluster({ deployment: deployment(), listen, env: { ...baseEnv, LUXEL_PG_SCHEMA: `${SCHEMA}_load_${store}`, LUXEL_VIEW_KEYS: K1, LUXEL_GATEWAY_LOG: '0', LUXEL_RATE_STORE: store, LUXEL_RATE_CAPACITY: '6', LUXEL_RATE_REFILL: '0.01', ...(store === 'memory' ? { LUXEL_ENV: 'development', LUXEL_PROVENANCE_KEYS: undefined } : { LUXEL_ENV: 'production' }) } });
    try {
      const cookie = await loginLuxel(cluster.origin);
      const statuses = { state: [], page: [] };
      for (let i = 0; i < 18; i += 1) {
        const origin = `http://127.0.0.1:${cluster.nodes[i % 3].port}`;
        const kind = i % 2 === 0 ? 'state' : 'page';
        const url = kind === 'state' ? `${origin}/_luxel/view/dashboard` : `${origin}/dom/dashboard`;
        const headers = { Cookie: cookie, ...(kind === 'state' ? { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } : {}) };
        const r = await fetch(url, { headers, redirect: 'manual' });
        statuses[kind].push(r.status);
        await r.arrayBuffer();
      }
      const all = [...statuses.state, ...statuses.page];
      return { accepted: all.filter((s) => s === 200).length, limited: all.filter((s) => s === 429).length, other: all.filter((s) => s !== 200 && s !== 429) };
    } finally {
      await cluster.stop();
      await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA}_load_${store} CASCADE`);
    }
  };
  // The login page took one token of the address's bucket; the session's bucket holds 6 for the cluster.
  const shared = await measure('postgres', 12_881);
  assert.deepEqual(shared, { accepted: 6, limited: 12, other: [] }, 'a burst of 6 loads for the whole cluster');
  const perNode = await measure('memory', 12_885);
  results.loadLimit = { capacity: 6, requests: 18, nodes: 3, shared, inMemoryInformative: perNode };
});

test('H-RESTART: restarting every node one by one during traffic, then rotating the key, loses no session and fails no valid event', { skip: SERVICE_HARNESS_SKIP }, async () => {
  const env = { ...baseEnv, LUXEL_VIEW_KEYS: K1, LUXEL_GATEWAY_LOG: '0', LUXEL_ENV: 'production' };
  const cluster = await startCluster({ deployment: deployment(), listen: 12_891, env });
  const failures = [];
  let sent = 0;
  let running = true;
  try {
    const users = await Promise.all([0, 1, 2].map(() => loginLuxel(cluster.origin)));
    const pages = await Promise.all(users.map((cookie) => page(cluster.origin, cookie, 'dashboard')));
    // Traffic: every user refreshes through Caddy, one event after another, during every restart.
    const loops = users.map(async (cookie, u) => {
      while (running) {
        const r = await refresh(cluster.origin, cookie, pages[u]).catch((e) => ({ status: `network: ${e.message}` }));
        sent += 1;
        if (r.status !== 200) failures.push({ user: u, status: r.status, body: r.text ? await r.text() : '' });
        // Below the rate limit (10 per second per session): a 429 here would be the limiter, not a restart.
        await new Promise((d) => setTimeout(d, 150));
      }
    });
    const steps = [];
    // 1. A deploy: each node stopped gracefully (SIGTERM) and started again, same keys.
    for (const i of [0, 1, 2]) {
      await cluster.restart(i, {}, { graceful: true });
      steps.push(`node ${i} restarted`);
      await new Promise((d) => setTimeout(d, 300));
    }
    // 2. Key rotation, node by node: [k2, k1] (k2 signs, both verify).
    for (const i of [0, 1, 2]) {
      await cluster.restart(i, { LUXEL_VIEW_KEYS: `${K2},${K1}` }, { graceful: true });
      steps.push(`node ${i} rotated`);
      await new Promise((d) => setTimeout(d, 300));
    }
    running = false;
    await Promise.all(loops);
    // Every session is still valid, and a page loaded now carries a token signed with the new key.
    for (const cookie of users) {
      const fresh = await page(cluster.origin, cookie, 'dashboard');
      assert.equal(fresh.status, 200, 'the session survived every restart');
      assert.match(fresh.token, /^v2\.k2\./);
      assert.equal((await refresh(cluster.origin, cookie, fresh)).status, 200);
    }
    results.restart = { steps, eventsSent: sent, failed: failures.length, failures: failures.slice(0, 10) };
    assert.equal(failures.length, 0, `failed events: ${JSON.stringify(failures.slice(0, 5))}`);
    assert.ok(sent > 30, `enough traffic during the restarts (${sent})`);
  } finally {
    running = false;
    await cluster.stop();
  }
});
