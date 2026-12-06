// Sprint 9: H-PROD-CONFIG (production does not start unsafe; logs carry no secret; the rate limit is
// global over 3 nodes) and H-RESTART (with a shared store and stable keys, restarting the nodes one
// by one during traffic, and rotating the key, closes no session and fails no valid event).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { loginLuxel } from '../../examples/bench/luxel-login.mjs';
import { EXAMPLES, startCluster, waitHealthy } from './infra.mjs';
import { eventRequest } from './wire.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `prod_${randomBytes(3).toString('hex')}`;
const RESULTS = join(import.meta.dirname, '.results', 'production.json');
const key = (kid) => `${kid}:${randomBytes(32).toString('base64')}`;
const K1 = key('k1');
const K2 = key('k2');
// Sprint 11 (ADR-048): production serves only a signed build. The lab's build is signed here with
// a key made for this run (luxel keygen), and every host below verifies it.
const LUXEL = join(EXAMPLES, '..', 'packages', 'cli', 'dist', 'src', 'cli.js');
const PAIR = spawnSync(process.execPath, [LUXEL, 'keygen', '--kid', 'prodtest'], { encoding: 'utf8' }).stdout;
const SIGNED = spawnSync(process.execPath, [LUXEL, 'sign', '--root', join(EXAMPLES, '03-luxel')], { encoding: 'utf8', env: { ...process.env, DATABASE_URL, LUXEL_SIGNING_KEY: /LUXEL_SIGNING_KEY=(\S+)/.exec(PAIR)?.[1] } });
if (SIGNED.status !== 0) throw new Error(`luxel sign failed on the lab: ${SIGNED.stderr}`);
const BASE = { DATABASE_URL, LUXEL_HOSTS: 'localhost,127.0.0.1', LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '6', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0', LUXEL_PROVENANCE_KEYS: /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(PAIR)?.[1] };
const CLI = ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'];
const results = {};
let db;

before(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
});
after(async () => {
  await db?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db?.end();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
});

/** Runs luxel-host until it exits or `ms` pass; returns its exit code and everything it printed. */
function run(env, { ms = 8000, args = CLI } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: EXAMPLES, env: { PATH: process.env.PATH, PORT: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), ms);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, out });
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

test('H-PROD-CONFIG: production refuses to start unsafe, with a clear reason and no secret', async () => {
  const secretUrl = `postgres://luxel:${'S3cr3t'.repeat(4)}@127.0.0.1:54329/luxel`;
  const cases = {
    'no LUXEL_VIEW_KEYS': { env: { ...BASE, DATABASE_URL: secretUrl, LUXEL_ENV: 'production' }, reason: /LUXEL-S002 \(env-required-in-production\) var=LUXEL_VIEW_KEYS/ },
    '3 nodes, sessions in memory': { env: { ...BASE, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_NODES: '3' }, reason: /LUXEL-S004 \(nodes-need-shared-binding\) binding=sessionStore store=memory/ },
    '3 nodes, shared sessions, rate limit in memory': { env: { ...BASE, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_NODES: '3', LUXEL_SESSION_STORE: 'postgres' }, reason: /LUXEL-S004 \(nodes-need-shared-binding\) binding=rateLimiter/ },
    'a view key too short': { env: { ...BASE, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: `k1:${Buffer.from('short-secret-value').toString('base64')}` }, reason: /LUXEL-S005 \(view-keys-invalid\)/ },
    'an invalid setting': { env: { ...BASE, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_STREAM: '2' }, reason: /LUXEL-S001 \(env-invalid\) var=LUXEL_STREAM/ },
    'a measurement override in production': { env: { ...BASE, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_STREAM: '1' }, reason: /LUXEL-S003 \(env-not-for-production\) var=LUXEL_STREAM/ },
  };
  // An invalid config file (an unknown field), with a secret in another field.
  const dir = mkdtempSync(join(tmpdir(), 'luxel-badconfig-'));
  const config = JSON.parse(readFileSync(join(EXAMPLES, '03-luxel', 'luxel.config.json'), 'utf8'));
  const bad = join(dir, 'luxel.config.json');
  writeFileSync(bad, JSON.stringify({ ...config, secretToken: 'TOPSECRET-value-123', bindings: join(EXAMPLES, '03-luxel', config.bindings) }));
  cases['an unknown config field'] = { env: { ...BASE, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1 }, reason: /LUXEL-S011 \(config-invalid\)/, args: [CLI[0], bad] };
  const secrets = [K1.split(':')[1], 'S3cr3t', 'TOPSECRET-value-123', 'secretToken', 'short-secret-value', Buffer.from('short-secret-value').toString('base64')];
  results.refusals = {};
  for (const [name, c] of Object.entries(cases)) {
    const r = await run(c.env, c.args ? { args: c.args } : {});
    assert.equal(r.code, 1, `${name}: exit code (output: ${r.out.slice(0, 300)})`);
    assert.match(r.out, /luxel-host: not starting: /, name);
    assert.match(r.out, c.reason, name);
    for (const s of secrets) assert.ok(!r.out.includes(s), `${name}: the output carries no secret`);
    assert.ok(!/serving/.test(r.out), `${name}: it never served`);
    results.refusals[name] = r.out.trim().split('\n').at(-1);
  }
  // The same 3-node settings with every store shared do start.
  const ok = await run({ ...BASE, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_NODES: '3', LUXEL_SESSION_STORE: 'postgres', LUXEL_RATE_STORE: 'postgres' }, { ms: 6000 });
  assert.match(ok.out, /luxel-host: serving/, ok.out.slice(0, 400));
  results.sharedStarts = true;
});

test('H-PROD-CONFIG: the logs of a session (login, page, events, logout) carry no token, cookie or body', async () => {
  const port = 12_811;
  const child = spawn(process.execPath, CLI, { cwd: EXAMPLES, env: { ...process.env, ...BASE, PORT: String(port), LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, LUXEL_SESSION_STORE: 'postgres', LUXEL_RATE_STORE: 'postgres', LUXEL_ACCESS_LOG: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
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

test('H-PROD-CONFIG: the rate limit is global over 3 nodes (and per node with the in-memory limiter)', async () => {
  const measure = async (store, listen) => {
    const cluster = await startCluster({ listen, env: { ...BASE, LUXEL_PG_SCHEMA: `${SCHEMA}_${store}`, LUXEL_VIEW_KEYS: K1, LUXEL_GATEWAY_LOG: '0', LUXEL_RATE_STORE: store, LUXEL_RATE_CAPACITY: '6', LUXEL_RATE_REFILL: '0.01', ...(store === 'memory' ? { LUXEL_ENV: 'development' } : { LUXEL_ENV: 'production' }) } });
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

test('SEC-S12 (RT-6): page and state loads are limited, globally over 3 nodes with the shared limiter', async () => {
  const measure = async (store, listen) => {
    const cluster = await startCluster({ listen, env: { ...BASE, LUXEL_PG_SCHEMA: `${SCHEMA}_load_${store}`, LUXEL_VIEW_KEYS: K1, LUXEL_GATEWAY_LOG: '0', LUXEL_RATE_STORE: store, LUXEL_RATE_CAPACITY: '6', LUXEL_RATE_REFILL: '0.01', ...(store === 'memory' ? { LUXEL_ENV: 'development' } : { LUXEL_ENV: 'production' }) } });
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

test('H-RESTART: restarting every node one by one during traffic, then rotating the key, loses no session and fails no valid event', async () => {
  const env = { ...BASE, LUXEL_VIEW_KEYS: K1, LUXEL_GATEWAY_LOG: '0', LUXEL_ENV: 'production' };
  const cluster = await startCluster({ listen: 12_891, env });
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
