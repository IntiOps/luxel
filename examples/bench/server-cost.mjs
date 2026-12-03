#!/usr/bin/env node
// Server cost per page view (Sprint 5, H-SLOT-COST; Sprint 6, Step 6, informative): the filled
// Luxel page (slot projection) against 02-react-astro's SSR page, same machine, same store, same
// compression rule.
//
//   node bench/server-cost.mjs [--requests 1000] [--warmup 100] [--out bench/results/sprint6]
//                              [--s5 <examples dir of a Sprint 5 checkout>] [--no-breakdown]
//
// Sprint 6 (ADR-021): after the measurement of record, a SECOND pass per target with
// LUXEL_SERVER_TIMING=1 gives the breakdown (session, query, token, projection | render, compress,
// send; the remainder of the baselines' handler is their render), and the compression of each
// page body is evaluated at every Brotli quality and gzip 6 (size and time), informative.
//
// Per target, strictly one at a time, nothing else running: a fresh server process and schema,
// an HTTP login, `warmup` discarded requests, then `requests` warm, sequential requests on one
// keep-alive connection, as a browser would send them (Cookie, Accept: text/html,
// Accept-Encoding: br, gzip). Measured:
//   - time per page view: from sending the request to the last byte of the body, on localhost
//     (the server's work plus a loopback round trip, the same for every target); p50, p95, mean;
//   - CPU per page view: the server process's user + system time over the measured requests,
//     divided by their number (Linux /proc/<pid>/stat; elsewhere `ps`, coarser);
//   - bytes on the wire per page.
// Targets:
//   02-react-astro            GET /secure-transfer (SSR: session, store, React render)
//   03-luxel-dom [slots]      GET /dom/secure-transfer (session, store, slot fill)
// Informative (no verdict):
//   03-luxel [sprint4 model]  GET /visual/secure-transfer (public boot page) + GET
//                             /_luxel/view/secure-transfer (state): the two requests a Sprint 4
//                             page view needs, measured on the same host.
//   03-luxel-dom device-panel [slots]  GET /dom/device-panel (a 30-item collection).
import { execSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, loadavg, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { request as httpRequest } from 'node:http';
import { loginLuxel } from './luxel-login.mjs';

/** Bytes of a response body as received (not decoded), one GET. */
function rawBodyBytes(url, headers) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { headers }, (res) => {
      let n = 0;
      res.on('data', (chunk) => (n += chunk.length));
      res.on('end', () => (res.statusCode === 200 ? resolve(n) : reject(new Error(`${url}: HTTP ${res.statusCode}`))));
    });
    req.on('error', reject);
    req.end();
  });
}

const EXAMPLES = join(import.meta.dirname, '..');
const ROOT = join(EXAMPLES, '..');
const { values } = parseArgs({
  options: {
    requests: { type: 'string', default: '1000' },
    warmup: { type: 'string', default: '100' },
    out: { type: 'string', default: join(EXAMPLES, 'bench', 'results', 'sprint8') },
    s5: { type: 'string' },
    'no-breakdown': { type: 'boolean', default: false },
  },
});
const REQUESTS = Number(values.requests);
const WARMUP = Number(values.warmup);
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const RUN = Date.now().toString(36);
const HOST = ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'];

const TARGETS = [
  { name: '02-react-astro', args: ['shared/server/server.mjs', '02-react-astro/dist'], login: 'api', paths: ['/secure-transfer'] },
  { name: '03-luxel-dom [slots]', args: HOST, login: 'vsa', paths: ['/dom/secure-transfer'] },
  ...(values.s5 ? [{ name: '03-luxel-dom [sprint5 model]', args: HOST, cwd: values.s5, login: 'vsa', paths: ['/dom/secure-transfer'], informative: true }] : []),
  { name: '03-luxel-dom device-panel [slots]', args: HOST, login: 'vsa', paths: ['/dom/device-panel'], informative: true },
  // Sprint 7 views (informative): server cost per page view, with the breakdown.
  { name: '03-luxel-dom guide', args: HOST, login: 'vsa', paths: ['/dom/guide'], informative: true },
  { name: '03-luxel-dom agencies', args: HOST, login: 'vsa', paths: ['/dom/agencies'], informative: true },
  { name: '03-luxel-dom cobranza', args: HOST, login: 'vsa', paths: ['/dom/cobranza'], informative: true },
  // Sprint 8: scenarios B and C, Astro (SSR with one ledger read) and Luxel DOM (early send).
  { name: '02-react-astro dashboard', args: ['shared/server/server.mjs', '02-react-astro/dist'], login: 'api', paths: ['/dashboard'], informative: true },
  { name: '02-react-astro transactions', args: ['shared/server/server.mjs', '02-react-astro/dist'], login: 'api', paths: ['/transactions'], informative: true },
  { name: '03-luxel-dom dashboard', args: HOST, login: 'vsa', paths: ['/dom/dashboard'], informative: true },
  { name: '03-luxel-dom transactions', args: HOST, login: 'vsa', paths: ['/dom/transactions'], informative: true },
];

const shell = (cmd) => {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};

/** CPU seconds (user + system) of a process. */
function cpuSeconds(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ticks = Number(shell('getconf CLK_TCK') ?? 100);
    return (Number(fields[11]) + Number(fields[12])) / ticks;
  } catch {
    const t = shell(`ps -o time= -p ${pid}`) ?? '0:0';
    const parts = t.split(':').map(Number);
    return parts.reduce((acc, v) => acc * 60 + v, 0);
  }
}

const cookiePair = (response) => (response.headers.getSetCookie()[0] ?? '').split(';')[0];

async function login(target, origin) {
  if (target.login === 'api') {
    const first = await fetch(`${origin}/api/session`);
    const anonymous = cookiePair(first);
    const { csrfToken } = await first.json();
    const r = await fetch(`${origin}/api/login`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: anonymous, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }),
    });
    if (r.status !== 200) throw new Error(`login ${origin}: ${r.status}`);
    return cookiePair(r);
  }
  return loginLuxel(origin);
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
const round = (v, d = 3) => Number(v.toFixed(d));

async function measure(target, index, { breakdown = false } = {}) {
  const port = 9801 + index + (breakdown ? 20 : 0);
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, target.args, {
    cwd: target.cwd ?? EXAMPLES,
    env: {
      ...process.env,
      ...(breakdown ? { LUXEL_SERVER_TIMING: '1' } : {}),
      PORT: String(port),
      DATABASE_URL,
      LUXEL_PG_SCHEMA: `cost_${RUN}_${port}`,
      LUXEL_PG_POOL: '4',
      LUXEL_VIEW_KEYS: `cost:${randomBytes(32).toString('base64')}`,
      LUXEL_GATEWAY_LOG: '0',
      LOGIN_LATENCY_MS: '0',
      TRANSFER_LATENCY_MS: '0',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  try {
    for (let i = 0; i < 200; i++) {
      try {
        const r = await fetch(`${origin}/healthz`).catch(() => fetch(`${origin}/api/session`));
        if (r.status < 500) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    const cookie = await login(target, origin);
    const headers = { Cookie: cookie, Accept: 'text/html,application/json', 'Accept-Encoding': 'br, gzip' };
    const view = async () => {
      let bytes = 0;
      for (const path of target.paths) {
        const r = await fetch(`${origin}${path}`, { headers, redirect: 'manual' });
        const body = Buffer.from(await r.arrayBuffer());
        if (r.status !== 200) throw new Error(`${target.name} ${path}: HTTP ${r.status}`);
        bytes += body.length;
      }
      return bytes;
    };
    for (let i = 0; i < WARMUP; i++) await view();
    if (breakdown) await (await fetch(`${origin}/__luxel_timing`)).json(); // drop the warm-up
    const times = [];
    let bytes = 0;
    const cpuBefore = cpuSeconds(child.pid);
    const started = performance.now();
    for (let i = 0; i < REQUESTS; i++) {
      const t0 = performance.now();
      bytes = await view();
      times.push(performance.now() - t0);
    }
    const wall = performance.now() - started;
    const cpu = cpuSeconds(child.pid) - cpuBefore;
    const sorted = [...times].sort((a, b) => a - b);
    const spans = breakdown ? await (await fetch(`${origin}/__luxel_timing`)).json() : undefined;
    // The page body as sent before compression, for the compression evaluation.
    const identity = breakdown ? Buffer.from(await (await fetch(`${origin}${target.paths[0]}`, { headers: { ...headers, 'Accept-Encoding': 'identity' } })).arrayBuffer()) : undefined;
    // fetch (undici) decodes Content-Encoding, so `bytes` above is the DECODED body. The encoded
    // body (what travels) is read once more with node:http, which does not decode (Sprint 6 fix:
    // the Sprint 5 field "encodedBytesPerView" held decoded bytes).
    let encoded = 0;
    for (const path of target.paths) encoded += await rawBodyBytes(`${origin}${path}`, headers);
    return {
      ...(spans ? { breakdown: spans } : {}),
      ...(identity ? { identityBody: identity } : {}),
      name: target.name,
      informative: target.informative === true,
      paths: target.paths,
      requests: REQUESTS,
      warmup: WARMUP,
      ms: { p50: round(pct(sorted, 50)), p95: round(pct(sorted, 95)), mean: round(times.reduce((a, b) => a + b, 0) / times.length), min: round(sorted[0]), max: round(sorted.at(-1)) },
      cpuMsPerView: round((cpu * 1000) / REQUESTS),
      wallSeconds: round(wall / 1000),
      decodedBytesPerView: bytes,
      encodedBytesPerView: encoded,
    };
  } finally {
    child.kill();
  }
}

const git = (cmd) => shell(`git -C "${ROOT}" ${cmd}`);
const results = [];
for (const [i, target] of TARGETS.entries()) {
  const r = await measure(target, i);
  results.push(r);
  console.log(`${r.name.padEnd(36)} p50 ${r.ms.p50} ms  p95 ${r.ms.p95} ms  CPU ${r.cpuMsPerView} ms/view  ${r.encodedBytesPerView} B encoded (${r.decodedBytesPerView} B decoded)`);
}

/* ── Sprint 6, informative: breakdown and compression (ADR-021) ── */
const breakdowns = [];
const compression = [];
const timeIt = (fn, runs = 60) => {
  const times = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  return round([...times].sort((a, b) => a - b)[Math.ceil(runs / 2) - 1], 4);
};
if (!values['no-breakdown']) {
  for (const [i, target] of TARGETS.entries()) {
    // A Sprint 5 checkout has no timing collector (no /__luxel_timing): no breakdown for it.
    if (target.cwd) continue;
    const r = await measure(target, i, { breakdown: true });
    const { identityBody, ...rest } = r;
    breakdowns.push({ name: r.name, informative: r.informative, instrumentedMs: r.ms, breakdown: rest.breakdown });
    const sizes = [];
    for (let q = 1; q <= 11; q++) sizes.push({ codec: `br q${q}`, bytes: brotliCompressSync(identityBody, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: q } }).length, msPerPage: timeIt(() => brotliCompressSync(identityBody, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: q } }), q >= 10 ? 15 : 60) });
    sizes.push({ codec: 'gzip 6', bytes: gzipSync(identityBody, { level: 6 }).length, msPerPage: timeIt(() => gzipSync(identityBody, { level: 6 })) });
    compression.push({ name: r.name, identityBytes: identityBody.length, codecs: sizes });
    const b = rest.breakdown;
    console.log(`${r.name.padEnd(36)} breakdown p50: ${Object.entries(b.spans).map(([k, v]) => `${k} ${round(v.p50, 3)}`).join(', ')}, remainder ${round(b.remainder.p50, 3)}, total ${round(b.total.p50, 3)} ms`);
  }
}
const astro = results.find((r) => r.name === '02-react-astro');
const slots = results.find((r) => r.name === '03-luxel-dom [slots]');
const ratio = round(slots.ms.p50 / astro.ms.p50);
console.log(`Luxel p50 / Astro p50 = ${ratio} (informative in Sprint 6)`);

let postgres = null;
try {
  const { default: pg } = await import('pg');
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  postgres = (await db.query('SELECT version()')).rows[0].version;
  for (const [i] of TARGETS.entries()) for (const port of [9801 + i, 9821 + i]) await db.query(`DROP SCHEMA IF EXISTS cost_${RUN}_${port} CASCADE`);
  await db.end();
} catch {}

const meta = {
  date: new Date().toISOString(),
  commit: git('rev-parse HEAD'),
  dirty: (git('status --porcelain') ?? '').length > 0,
  node: process.version,
  postgres,
  os: `${platform()} ${release()} ${arch()}`,
  cpu: `${cpus()[0]?.model ?? 'unknown'} ×${cpus().length}`,
  ramGiB: Math.round(totalmem() / 1024 ** 3),
  loadAverageAtEnd: loadavg(),
  gpu: shell('nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader'),
  method: 'sequential requests on one keep-alive connection; time = request sent → last body byte on localhost; CPU = server process user+system over the measured requests',
  breakdown: 'second pass per target with LUXEL_SERVER_TIMING=1 (spans inside the server: session, query, token, projection, compress, send; remainder = the rest of the handler: the render of the baselines, routing and headers for Luxel); instrumented times are slightly higher than the pass of record',
  dynamicCompressionRule: 'the same for every implementation (ADR-005): 200 responses of at least 1 KiB, Brotli quality 4 if accepted, else gzip 6; static files are precompressed at quality 11',
  s5Checkout: values.s5 ? { examples: values.s5, commit: shell(`git -C "${values.s5}" rev-parse HEAD`) } : undefined,
  percentiles: 'nearest rank',
};
mkdirSync(values.out, { recursive: true });
writeFileSync(join(values.out, 'server-cost.json'), JSON.stringify({ meta, informative: 'Sprint 6: no cost criterion (H-SLOT-COST of Sprint 5 stays REFUTED)', ratio: { metric: 'p50 time per page view', luxelOverAstro: ratio }, results, breakdowns, compression }, null, 2));
console.log(`wrote ${join(values.out, 'server-cost.json')}`);
