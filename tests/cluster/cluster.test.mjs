// H-MULTI (docs/criteria-phase1e.md), Sprint 8 Step 7: luxel-host on 3 nodes behind Caddy
// (round-robin, no affinity), one shared PostgreSQL, sessions in PostgreSQL. Nothing in one node's
// memory decides whether a session, its CSRF token, a view token or an event id is valid:
//   - 20 parallel submits with the same eventId, spread over the 3 nodes → 1 charge;
//   - a node killed in the middle of a submit, the same event retried → 1 charge;
//   - a node that committed a submit and died before its answer arrived, the event retried on
//     another node → the stored answer (replayed), 1 charge;
//   - view-key rotation (current + previous key) node by node: valid sessions are not cut; a key
//     withdrawn from every node rejects its tokens on every node, the session still works;
//   - a revoked session is refused by every node.
// The E2E suite across the 3 nodes is tests/e2e with LUXEL_E2E_CLUSTER=1 (tests/e2e/luxel-host.mjs).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { loginLuxel } from '../../examples/bench/luxel-login.mjs';
import { startCluster } from './infra.mjs';
import { hashSessionId } from '@luxel-framework/gateway';
import { eventRequest } from './wire.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `cluster_${randomBytes(3).toString('hex')}`;
const LISTEN = Number(process.env.CLUSTER_PORT ?? 11_861);
const RESULTS = join(import.meta.dirname, '.results', 'cluster.json');
const key = (kid) => `${kid}:${randomBytes(32).toString('base64')}`;
const K1 = key('k1');
const K2 = key('k2');
const ENV = { DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '6', LUXEL_VIEW_KEYS: K1, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' };
const results = {};
let cluster;
let db;

before(async () => {
  cluster = await startCluster({ listen: LISTEN, env: ENV });
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
});

after(async () => {
  await cluster?.stop();
  await db?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db?.end();
  results.requestsPerNode = cluster?.nodes.map((n) => n.requests);
  results.caddy = cluster?.caddy;
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
});

const nodeOrigin = (i) => `http://127.0.0.1:${cluster.nodes[i].port}`;
const sessionId = (cookie) => cookie.split('=')[1];

/** A page through `origin`: its resume block (version, view token, CSRF) and the manifest's vsa. */
async function page(origin, cookie, view) {
  const response = await fetch(`${origin}/dom/${view}`, { headers: { Cookie: cookie }, redirect: 'manual' });
  if (response.status !== 200) return { status: response.status };
  const html = await response.text();
  const resume = JSON.parse(/id="luxel-resume">(.*?)<\/script>/s.exec(html)[1]);
  return { status: 200, version: resume.v, token: resume.t, csrf: resume.c, html };
}

/**
 * POST /_luxel/event to `origin` (Origin must name the host the request goes to). Sprint 9: the
 * request is encoded by tests/cluster/wire.mjs for the protocol under test (0.8: context in headers).
 */
function send(origin, cookie, csrf, event) {
  const { headers, body } = eventRequest(origin, cookie, { ...event.page, csrf }, event.viewId, event.index, event.eventId, event.inputs);
  return fetch(`${origin}/_luxel/event`, { method: 'POST', headers, body });
}
const transfer = (p, eventId, amount = '1.00') => ({ page: p, viewId: 'secure-transfer', index: 0, eventId, inputs: ['Proveedor Uno', amount] });
const refresh = (p, eventId = randomBytes(16).toString('base64url')) => ({ page: p, viewId: 'dashboard', index: 0, eventId, inputs: [] });
const charges = async (userId) => Number((await db.query(`SELECT count(*) FROM ${SCHEMA}.luxel_movements WHERE user_id = $1`, [userId])).rows[0].count);

test('20 parallel submits with one eventId, spread over the 3 nodes → 1 charge', async () => {
  const health = await Promise.all(cluster.nodes.map((node) => fetch(`http://127.0.0.1:${node.port}/healthz`).then((r) => r.status)));
  assert.deepEqual(health, [200, 200, 200]);
  const cookie = await loginLuxel(cluster.origin);
  const p = await page(cluster.origin, cookie, 'secure-transfer');
  const before = await charges('usr-1001');
  const eventId = randomBytes(16).toString('base64url');
  const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => send(nodeOrigin(i % 3), cookie, p.csrf, transfer(p, eventId)).then(async (r) => ({ status: r.status, body: await r.json() }))));
  const ok = answers.filter((a) => a.status === 200);
  assert.equal(ok.length, 20, `every request answered 200: ${JSON.stringify(answers.filter((a) => a.status !== 200))}`);
  const replayed = ok.filter((a) => a.body[2]?.r === 1 || a.body[2]?.replayed === true).length;
  assert.equal(replayed, 19, 'every duplicate received the stored answer');
  assert.equal(await charges('usr-1001'), before + 1, 'exactly one charge');
  results.parallel = { requests: 20, nodes: 3, charges: 1, answered200: ok.length, replayed };
});

test('a node killed in the middle of a submit; the event retried through Caddy → 1 charge', async () => {
  await cluster.restart(0, { TRANSFER_LATENCY_MS: '1500' });
  const cookie = await loginLuxel(cluster.origin);
  const p = await page(nodeOrigin(0), cookie, 'secure-transfer');
  const before = await charges('usr-1001');
  const eventId = randomBytes(16).toString('base64url');
  const inFlight = send(nodeOrigin(0), cookie, p.csrf, transfer(p, eventId)).then(
    (r) => r.status,
    () => 'connection lost',
  );
  await new Promise((r) => setTimeout(r, 400));
  await cluster.kill(0);
  const lost = await inFlight;
  // The client retries the same event; Caddy sends it to a live node.
  const retry = await send(cluster.origin, cookie, p.csrf, transfer(p, eventId));
  assert.equal(retry.status, 200, await retry.clone().text());
  assert.equal(await charges('usr-1001'), before + 1, 'one charge after the retry');
  await cluster.restart(0, { TRANSFER_LATENCY_MS: '0' });
  results.killedMidSubmit = { firstAttempt: lost, retry: retry.status, charges: 1 };
});

test('a node commits, dies before its answer is read; the retry on another node gets the stored answer', async () => {
  const cookie = await loginLuxel(cluster.origin);
  const p = await page(nodeOrigin(1), cookie, 'secure-transfer');
  const before = await charges('usr-1001');
  const eventId = randomBytes(16).toString('base64url');
  const first = await (await send(nodeOrigin(1), cookie, p.csrf, transfer(p, eventId))).text(); // the answer the client never saw
  await cluster.kill(1);
  const retry = await send(cluster.origin, cookie, p.csrf, transfer(p, eventId));
  const body = await retry.text();
  assert.equal(retry.status, 200);
  assert.equal(await charges('usr-1001'), before + 1, 'still one charge');
  // Same business answer (the transaction reference in the confirmation message).
  const reference = (text) => /TX-\d{8}/.exec(text)?.[0];
  assert.ok(reference(first), first);
  assert.equal(reference(body), reference(first), 'the stored answer');
  await cluster.restart(1);
  results.diedAfterCommit = { retry: retry.status, sameReference: true, charges: 1 };
});

test('view-key rotation node by node does not cut valid sessions; a withdrawn key is refused by every node', async () => {
  const cookie = await loginLuxel(cluster.origin);
  const old = await page(cluster.origin, cookie, 'dashboard');
  assert.match(old.token, /^v2\.k1\./);
  const everyNode = async (p) => Promise.all([0, 1, 2].map(async (i) => (await send(nodeOrigin(i), cookie, p.csrf, refresh(p))).status));
  const steps = [];
  // Rolling restart: [k2, k1] (k2 signs, both verify), one node at a time; the old token keeps working.
  for (const i of [0, 1, 2]) {
    await cluster.restart(i, { LUXEL_VIEW_KEYS: `${K2},${K1}` });
    const statuses = await everyNode(old);
    steps.push({ restarted: i, oldToken: statuses });
    assert.deepEqual(statuses, [200, 200, 200], `old token after restarting node ${i}`);
  }
  const fresh = await page(cluster.origin, cookie, 'dashboard');
  assert.match(fresh.token, /^v2\.k2\./, 'new tokens are signed with the new key');
  assert.deepEqual(await everyNode(fresh), [200, 200, 200]);
  // Withdraw k1 everywhere: its tokens are refused on every node; the session is not cut.
  for (const i of [0, 1, 2]) await cluster.restart(i, { LUXEL_VIEW_KEYS: K2 });
  const refused = await Promise.all([0, 1, 2].map(async (i) => {
    const r = await send(nodeOrigin(i), cookie, old.csrf, refresh(old));
    return { status: r.status, code: (await r.json()).e };
  }));
  assert.deepEqual(refused.map((r) => r.status), [403, 403, 403]);
  assert.ok(refused.every((r) => r.code === 'TOKEN_INVALID'), JSON.stringify(refused));
  const again = await page(cluster.origin, cookie, 'dashboard');
  assert.equal(again.status, 200, 'the session survives the key change');
  assert.deepEqual(await everyNode(again), [200, 200, 200]);
  results.keyRotation = { rolling: steps, newTokenKid: 'k2', withdrawnKeyRefused: refused, sessionKept: true };
});

test('a revoked session is refused by every node (pages, state and events)', async () => {
  const cookie = await loginLuxel(cluster.origin);
  const p = await page(cluster.origin, cookie, 'dashboard');
  // Sprint 9: the session store (@luxel-framework/postgres) keeps the hash of the id, never the id (ADR-039).
  await db.query(`DELETE FROM ${SCHEMA}.luxel_session WHERE id_hash = $1`, [hashSessionId(sessionId(cookie))]);
  const outcome = await Promise.all([0, 1, 2].map(async (i) => {
    const pageStatus = (await fetch(`${nodeOrigin(i)}/dom/dashboard`, { headers: { Cookie: cookie }, redirect: 'manual' })).status;
    const event = await send(nodeOrigin(i), cookie, p.csrf, refresh(p));
    return { node: i, page: pageStatus, event: event.status };
  }));
  for (const o of outcome) {
    assert.equal(o.page, 302, `node ${o.node} redirects to the login`);
    assert.equal(o.event, 401, `node ${o.node} refuses the event`);
  }
  results.revokedSession = outcome;
});
