// Sprint 8, Step 7 (informative; ADR-036): server cost per page view with 50 concurrent clients
// against the luxel-host cluster (3 nodes, each on its own vCPU set on Linux, sessions in PostgreSQL,
// Caddy round-robin) and, for reference, against ONE node behind the same Caddy. Filled pages of
// Scenario A, the dashboard and /transactions; 50 sessions (demo), keep-alive connections.
//   node bench/cluster-cost.mjs [--requests 3000] [--warmup 300] [--out bench/results/sprint8/cluster-cost.json]
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { startCluster } from '../../tests/cluster/infra.mjs';
import { loginLuxel } from './luxel-login.mjs';

const { values } = parseArgs({ options: { requests: { type: 'string', default: '3000' }, warmup: { type: 'string', default: '300' }, concurrency: { type: 'string', default: '50' }, out: { type: 'string' } } });
const REQUESTS = Number(values.requests);
const WARMUP = Number(values.warmup);
const CONCURRENCY = Number(values.concurrency);
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const PAGES = ['/dom/secure-transfer', '/dom/dashboard', '/dom/transactions'];

const agent = new http.Agent({ keepAlive: true, maxSockets: CONCURRENCY });
function get(origin, path, cookie) {
  const url = new URL(path, origin);
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    http
      .get({ host: url.hostname, port: url.port, path: url.pathname, agent, headers: { Cookie: cookie } }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          body += c;
        });
        // A streamed page has its status before its data: it counts only if it was completed.
        res.on('end', () => resolve({ status: res.statusCode === 200 && body.includes('id="luxel-resume"') ? 200 : `failed ${res.statusCode}`, ms: performance.now() - t0 }));
      })
      .on('error', reject);
  });
}
const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)].toFixed(2));
};

async function load(origin, cookies, path, count) {
  const times = [];
  let next = 0;
  let errors = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async (_, worker) => {
      while (next < count) {
        next += 1;
        const r = await get(origin, path, cookies[worker % cookies.length]);
        if (r.status === 200) times.push(r.ms);
        else errors += 1;
      }
    }),
  );
  const seconds = (performance.now() - started) / 1000;
  return { requests: count, errors, perSecond: Number((times.length / seconds).toFixed(1)), p50: pct(times, 50), p95: pct(times, 95), p99: pct(times, 99) };
}

const results = { meta: { requests: REQUESTS, warmup: WARMUP, concurrency: CONCURRENCY, date: new Date().toISOString(), platform: process.platform }, runs: {} };
for (const nodes of [3, 1]) {
  const schema = `ccost_${nodes}_${randomBytes(3).toString('hex')}`;
  const cluster = await startCluster({
    listen: 12_900 + nodes,
    nodes,
    env: { DATABASE_URL, LUXEL_PG_SCHEMA: schema, LUXEL_PG_POOL: '10', LUXEL_VIEW_KEYS: `cc:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LUXEL_ACCESS_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
  });
  const cookies = [];
  for (let i = 0; i < CONCURRENCY; i += 1) cookies.push(await loginLuxel(cluster.origin));
  const label = nodes === 3 ? 'cluster (3 nodes)' : 'one node';
  results.runs[label] = { caddy: cluster.caddy, pages: {} };
  for (const path of PAGES) {
    await load(cluster.origin, cookies, path, WARMUP);
    results.runs[label].pages[path] = await load(cluster.origin, cookies, path, REQUESTS);
    console.log(label, path, JSON.stringify(results.runs[label].pages[path]));
  }
  await cluster.stop();
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
}
agent.destroy();
if (values.out) {
  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, JSON.stringify(results, null, 2));
}
