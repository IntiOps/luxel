#!/usr/bin/env node
// Sprint 12, Block A (docs/criteria-phase2d.md): the lab with browser metrics. H-PAINT-REAL (Scenario A)
// and H-TASK (lab), plus the informative old FVP and Event Timing.
//
//   node bench/lab-real.mjs [--runs 20] [--out bench/results/sprint12/lab] [--targets a,b] [--screens A,B,C]
//                           [--tasks transfer,search] [--controls 02-react-astro-css,04-vanilla-css,05-htmx-css]
//                           [--typing keys|fill] [--no-trace] [--disable-gpu] [--smoke]
//
// Same lab as phase0.mjs (one server process and PostgreSQL schema per implementation, login over
// HTTP so a cold load starts with an empty cache, the 4G + CPU ×4 profile through CDP, one discarded
// warm-up round, runs interleaved across targets). Per run and target:
//   loads   cold load (new context) of Scenario A (/secure-transfer), B (/dashboard) and C
//           (/transactions): FCP and LCP (PerformanceObserver and trace), filmstrip (first visual
//           change, visually complete, speed index), the old FVP, TTFB, bytes and JS bytes.
//   tasks   transfer: Scenario A, type the recipient and the amount, press "Autorizar Pago", the
//                     confirmation "… <recipient> … autorizado" visible;
//           search:   Scenario C, type "metro" in "Buscar", press "Aplicar", the filtered summary
//                     ("N movimientos · página 1 de M", N and M from the shared ledger for that query,
//                     an oracle independent of the app) visible.
//           Each from navigation start (signed in, cold), with Event Timing per interaction.
// A screen an implementation does not have is NOT MEASURED for it (Luxel Visual and Visual Pure have
// only Scenario A, loads only: they are informative).
// Definitions of every metric: bench/lib/real-metrics.mjs. Verdicts: bench/lib/sprint12-verdicts.mjs.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, loadavg, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { applyThrottle, attachNetwork, FILMSTRIP_DEFAULTS, gitCommit, measureLoad, rmInstrument, runTask, summarize, THROTTLE_4G, TRACE_CATEGORIES, toCsv } from './lib/real-metrics.mjs';
import { MIN_RUNS, paintLab, taskLab } from './lib/sprint12-verdicts.mjs';
import { loginLuxel } from './luxel-login.mjs';

const EXAMPLES = join(import.meta.dirname, '..');
const ROOT = join(EXAMPLES, '..');
const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: String(MIN_RUNS) },
    out: { type: 'string', default: join(EXAMPLES, 'bench', 'results', 'sprint12', 'lab') },
    targets: { type: 'string' },
    screens: { type: 'string', default: 'A,B,C' },
    tasks: { type: 'string', default: 'transfer,search' },
    controls: { type: 'string', default: '02-react-astro-css,04-vanilla-css,05-htmx-css' },
    typing: { type: 'string', default: 'keys' },
    'no-trace': { type: 'boolean', default: false },
    'disable-gpu': { type: 'boolean', default: false },
    smoke: { type: 'boolean', default: false },
  },
});
const RUNS = Number(values.runs);
if (!Number.isInteger(RUNS) || RUNS < (values.smoke ? 1 : MIN_RUNS)) throw new Error(`--runs must be an integer ≥ ${MIN_RUNS} (rule 4); --smoke allows fewer for a harness check`);
if (!['keys', 'fill'].includes(values.typing)) throw new Error('--typing must be keys or fill');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const RUN_ID = `s12_${Date.now().toString(36)}`;
const CONTROLS = values.controls.split(',').map((s) => s.trim());
const SCREENS_WANTED = values.screens.split(',').map((s) => s.trim());
const TASKS_WANTED = values.tasks.split(',').map((s) => s.trim()).filter(Boolean);
const TRACE = !values['no-trace'];

/* ------------------------------------------------------------------ */
/* Implementations and screens (the same servers as phase0.mjs)        */
/* ------------------------------------------------------------------ */

const HOST = ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'];
const IMPLS = [
  { name: '01-react-spa', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '01-react-spa/dist'], prefix: '', kind: 'role' },
  { name: '02-react-astro', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '02-react-astro/dist'], prefix: '', kind: 'role' },
  { name: '02-react-astro-css', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '02-react-astro/dist-css'], prefix: '', kind: 'role' },
  { name: '04-vanilla', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '04-vanilla/dist', '04-vanilla/routes.mjs'], prefix: '', kind: 'role' },
  { name: '04-vanilla-css', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '04-vanilla/dist-css', '04-vanilla/routes-css.mjs'], prefix: '', kind: 'role' },
  { name: '05-htmx', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], prefix: '', kind: 'role' },
  { name: '05-htmx-css', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '05-htmx/dist-css', '05-htmx/server/routes-css.mjs'], prefix: '', kind: 'role' },
  { name: '03-luxel-dom', login: 'vsa', interactive: 'luxel', args: HOST, prefix: '/dom', kind: 'zone' },
  { name: '03-luxel-visual', login: 'vsa', interactive: 'luxel', args: HOST, prefix: '/visual', kind: 'zone', informative: true, screens: ['A'], noTasks: true },
  { name: '03-luxel-visual-pure', login: 'vsa', interactive: 'luxel', args: HOST, prefix: '/visual-pure', kind: 'pure', informative: true, screens: ['A'], noTasks: true },
];
const SCREENS = {
  A: { path: '/secure-transfer', marker: { regex: String.raw`\$\d{1,3}(,\d{3})*\.\d{2}` } },
  B: { path: '/dashboard', marker: { regex: String.raw`\d[\d,]* movimientos? en noviembre de 2026` } },
  C: { path: '/transactions', marker: { regex: String.raw`\d[\d,]* movimientos? · página \d+ de \d+` } },
};
const wanted = values.targets?.split(',').map((s) => s.trim());
const TARGETS = IMPLS.filter((i) => !wanted || wanted.includes(i.name));
const screensOf = (impl) => SCREENS_WANTED.filter((s) => (impl.screens ?? Object.keys(SCREENS)).includes(s));
const has = (impl, screen) => (impl.screens ?? Object.keys(SCREENS)).includes(screen);

/* ------------------------------------------------------------------ */
/* Servers (as phase0.mjs: one process + schema per implementation)    */
/* ------------------------------------------------------------------ */

const servers = new Map();
const children = [];
let nextPort = 9801;
function serverFor(impl) {
  if (servers.has(impl.name)) return servers.get(impl.name);
  const port = nextPort++;
  const schema = `bench_${RUN_ID}_${port}`;
  const child = spawn(process.execPath, impl.args, {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(port), DATABASE_URL, LUXEL_PG_SCHEMA: schema, LUXEL_PG_POOL: '4', LUXEL_VIEW_KEYS: `bench:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0', LUXEL_DATA_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  children.push(child);
  const server = { origin: `http://localhost:${port}`, port, schema };
  servers.set(impl.name, server);
  return server;
}
async function waitUp(origin) {
  for (let i = 0; i < 300; i += 1) {
    try {
      const r = await fetch(`${origin}/healthz`).catch(() => fetch(`${origin}/api/session`));
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server ${origin} did not start`);
}

const cookiePair = (response) => (response.headers.getSetCookie()[0] ?? '').split(';')[0];
async function loginApi(origin) {
  const first = await fetch(`${origin}/api/session`);
  const anonymous = cookiePair(first);
  const { csrfToken } = await first.json();
  const response = await fetch(`${origin}/api/login`, { method: 'POST', headers: { Origin: origin, Cookie: anonymous, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }) });
  if (response.status !== 200) throw new Error(`login ${origin}: HTTP ${response.status}`);
  return cookiePair(response);
}

/* ------------------------------------------------------------------ */
/* Sessions, readiness, tasks                                          */
/* ------------------------------------------------------------------ */

/** The implementation's own "interactive" signal (phase0.mjs waitLoaded, without the FVP part). */
const readyFor = (impl) => (page) =>
  page.waitForFunction(
    (interactive) => {
      if (interactive === 'app') return Boolean(window.__LUXEL_BENCH__);
      if (interactive === 'luxel') return performance.getEntriesByType('mark').some((m) => /^luxel:.*:mounted$/.test(m.name));
      const nav = performance.getEntriesByType('navigation')[0];
      return document.readyState !== 'loading' && nav && nav.domContentLoadedEventEnd > 0;
    },
    impl.interactive,
    { timeout: 60_000, polling: 25 },
  );

async function newSession(browser, impl, cfg) {
  const server = serverFor(impl);
  const pair = impl.login === 'api' ? await loginApi(server.origin) : await loginLuxel(server.origin);
  const [name, ...rest] = pair.split('=');
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  await context.addInitScript(rmInstrument, cfg);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const net = attachNetwork(cdp);
  await applyThrottle(cdp, THROTTLE_4G);
  const { success } = await cdp.send('Network.setCookie', { name, value: rest.join('='), url: `${server.origin}/`, path: '/', secure: true, httpOnly: true, sameSite: 'Strict' });
  if (success === false) throw new Error(`could not set the session cookie for ${server.origin}`);
  return { server, context, page, cdp, net };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const type = async (locator, text) => {
  if (values.typing === 'fill') return locator.fill(text);
  await locator.click();
  await locator.pressSequentially(text);
};

/** The summary the shared ledger gives for a search (the oracle of the search task). */
async function expectedSearchSummary(server, q) {
  const { ledgerOps } = await import('../shared/server/ledger.mjs');
  const { default: pg } = await import('pg');
  const db = new pg.Client({ connectionString: DATABASE_URL, options: `-c search_path=${server.schema}` });
  await db.connect();
  try {
    const r = await ledgerOps.transactions(db, 'usr-1001', { q });
    return `${r.total.toLocaleString('en-US')} movimiento${r.total === 1 ? '' : 's'} · página 1 de ${r.pages}`;
  } finally {
    await db.end();
  }
}

const TASKS = {
  transfer: {
    screen: 'A',
    async define(impl, server, label) {
      const recipient = `Bench tarea ${label}`;
      return {
        result: { all: [escapeRe(recipient), 'autorizado'], none: [] },
        steps: [
          { name: 'type the recipient', run: (p) => type(p.locator('input[name=recipient]'), recipient) },
          { name: 'type the amount', run: (p) => type(p.locator('input[name=amount]'), '1.00') },
          { name: 'press Autorizar Pago', run: (p) => (impl.kind === 'role' ? p.getByRole('button', { name: 'Autorizar Pago' }) : p.locator('button[data-zone=authorize]')).click() },
        ],
      };
    },
  },
  search: {
    screen: 'C',
    async define(impl, server) {
      const expected = await expectedSearchSummary(server, 'metro');
      return {
        expected,
        result: { all: [escapeRe(expected)], none: [] },
        steps: [
          { name: 'type "metro" in Buscar', run: (p) => type(p.getByLabel('Buscar'), 'metro') },
          { name: 'press Aplicar', run: (p) => p.getByRole('button', { name: 'Aplicar' }).click() },
        ],
      };
    },
  },
};

async function coldLoad(browser, impl, screen) {
  const s = await newSession(browser, impl, { marker: SCREENS[screen].marker, result: null, storageKey: '__luxel_bench_rm' });
  try {
    const path = impl.prefix + SCREENS[screen].path;
    return await measureLoad(s.page, s.cdp, s.net, s.server.origin + path, { ready: readyFor(impl), trace: TRACE, expectPath: path });
  } finally {
    await s.context.close();
  }
}

const SHOTS = join(values.out, 'screens');
async function task(browser, impl, name, run) {
  const def = TASKS[name];
  const server = serverFor(impl);
  const spec = await def.define(impl, server, `r${run}`);
  const s = await newSession(browser, impl, { marker: SCREENS[def.screen].marker, result: spec.result, storageKey: '__luxel_bench_rm' });
  try {
    const out = await runTask(s.page, s.cdp, { url: server.origin + impl.prefix + SCREENS[def.screen].path, ready: readyFor(impl), steps: spec.steps, screenshot: run >= 0 ? join(SHOTS, `${impl.name}-${name}-${run + 1}.png`) : null }, { trace: TRACE });
    if (spec.expected) out.expected = spec.expected;
    return out;
  } finally {
    await s.context.close();
  }
}

/* ------------------------------------------------------------------ */
/* Run                                                                 */
/* ------------------------------------------------------------------ */

const CHROMIUM_ARGS = values['disable-gpu'] ? ['--disable-gpu'] : [];
mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ args: CHROMIUM_ARGS });
const raw = { loads: {}, tasks: {} };
const started = Date.now();
try {
  for (const t of TARGETS) serverFor(t);
  await Promise.all([...servers.values()].map((s) => waitUp(s.origin)));
  console.log(`lab-real: runs=${RUNS} targets=${TARGETS.length} chromium=${browser.version()} trace=${TRACE}`);
  for (let run = -1; run < RUNS; run += 1) {
    for (const impl of TARGETS) {
      const where = `target "${impl.name}", run ${run}`;
      for (const screen of screensOf(impl)) {
        const value = await coldLoad(browser, impl, screen).catch((e) => {
          throw new Error(`${where}, load ${screen}: ${e.message}`);
        });
        if (run < 0) continue;
        ((raw.loads[impl.name] ??= {})[screen] ??= []).push(value);
      }
      for (const name of impl.noTasks ? [] : TASKS_WANTED) {
        if (!has(impl, TASKS[name].screen) || !SCREENS_WANTED.includes(TASKS[name].screen)) continue;
        const value = await task(browser, impl, name, run).catch((e) => {
          throw new Error(`${where}, task ${name}: ${e.message}`);
        });
        if (run < 0) continue;
        ((raw.tasks[impl.name] ??= {})[name] ??= []).push(value);
      }
      if (run >= 0) {
        const a = raw.loads[impl.name]?.A?.at(-1);
        const t = raw.tasks[impl.name];
        process.stdout.write(`  run ${run + 1}/${RUNS} ${impl.name}: A fcp ${a?.fcp ?? '-'} lcp ${a?.lcp ?? '-'} vc ${a?.visuallyComplete ?? '-'}; transfer ${t?.transfer?.at(-1)?.taskMs ?? '-'} ms; search ${t?.search?.at(-1)?.taskMs ?? '-'} ms\n`);
      }
    }
  }
} finally {
  await browser.close();
  for (const child of children) child.kill();
  try {
    const { default: pg } = await import('pg');
    const db = new pg.Client({ connectionString: DATABASE_URL });
    await db.connect();
    for (const s of servers.values()) await db.query(`DROP SCHEMA IF EXISTS ${s.schema} CASCADE`);
    await db.end();
  } catch (error) {
    console.error('could not drop bench schemas:', error.message);
  }
}

/* ------------------------------------------------------------------ */
/* Statistics, verdicts, output                                        */
/* ------------------------------------------------------------------ */

const LOAD_METRICS = ['fcp', 'lcp', 'traceFcp', 'traceLcp', 'firstVisualChange', 'visuallyComplete', 'speedIndex', 'fvp', 'ttfb', 'bytes', 'jsBytes'];
const TASK_METRICS = ['taskMs', 'textCheckMs', 'domMs', 'maxInteraction'];
const stats = { loads: {}, tasks: {} };
for (const impl of TARGETS) {
  for (const screen of SCREENS_WANTED) {
    const runs = raw.loads[impl.name]?.[screen];
    (stats.loads[impl.name] ??= {})[screen] = runs ? Object.fromEntries(LOAD_METRICS.map((m) => [m, summarize(runs.map((r) => r[m]), { label: `lab ${screen} ${m} ${impl.name}` })])) : 'NOT MEASURED: the implementation has no such screen (or it was not selected)';
  }
  for (const name of Object.keys(TASKS)) {
    const runs = raw.tasks[impl.name]?.[name];
    (stats.tasks[impl.name] ??= {})[name] = runs
      ? {
          ...Object.fromEntries(TASK_METRICS.map((m) => [m, summarize(runs.map((r) => r[m]), { label: `lab task ${name} ${m} ${impl.name}` })])),
          methods: Object.fromEntries([...new Set(runs.map((r) => r.method))].map((k) => [k, runs.filter((r) => r.method === k).length])),
          interactionsPerRun: summarize(runs.map((r) => r.interactions.length), { label: `lab task ${name} interactions ${impl.name}` }),
        }
      : impl.noTasks
        ? 'NOT MEASURED: informative variant (loads only)'
        : 'NOT MEASURED: the implementation has no such screen (or it was not selected)';
  }
}
const pick = (bucket, key, metric) => Object.fromEntries(TARGETS.map((i) => [i.name, stats[bucket][i.name]?.[key]?.[metric] ?? null]));
const verdicts = {
  'H-PAINT-REAL (lab, Scenario A)': paintLab(pick('loads', 'A', 'fcp'), { controls: CONTROLS }),
  'H-TASK (lab)': taskLab(Object.fromEntries(Object.keys(TASKS).map((name) => [name, pick('tasks', name, 'taskMs')])), { controls: CONTROLS }),
};
const meta = {
  bench: 'lab-real.mjs (Sprint 12, Block A)',
  smoke: values.smoke ? 'HARNESS CHECK ONLY: not a measurement series (no verdict is valid with n < 20)' : undefined,
  date: new Date().toISOString(),
  durationMinutes: Number(((Date.now() - started) / 60_000).toFixed(1)),
  ...gitCommit(ROOT),
  chromium: browser.version(),
  chromiumArgs: CHROMIUM_ARGS,
  node: process.version,
  os: `${platform()} ${release()} ${arch()}`,
  cpu: `${cpus()[0]?.model ?? 'unknown'} ×${cpus().length}`,
  ramGiB: Math.round(totalmem() / 1024 ** 3),
  loadAverageAtEnd: loadavg(),
  runs: RUNS,
  warmupRuns: 1,
  throttle: THROTTLE_4G,
  trace: TRACE ? { categories: TRACE_CATEGORIES } : 'off (--no-trace): no trace FCP/LCP, no filmstrip',
  filmstrip: FILMSTRIP_DEFAULTS,
  typing: values.typing,
  controls: CONTROLS,
  luxel: '03-luxel-dom',
  primaryMetrics: { paint: 'fcp = PerformanceObserver first-contentful-paint (traceFcp beside it)', task: 'taskMs (method per run: filmstrip or text-check)' },
  percentiles: 'nearest rank; ci95 = bootstrap of the median (2 000 resamples, seeded by the series label)',
  targets: TARGETS.map(({ args, ...t }) => t),
};
mkdirSync(values.out, { recursive: true });
writeFileSync(join(values.out, 'lab-real.json'), `${JSON.stringify({ meta, stats, verdicts, raw }, null, 2)}\n`);
const rows = [['kind', 'target', 'screen_or_task', 'metric', 'n', 'p50', 'p75', 'p95', 'ci95_low', 'ci95_high']];
for (const [bucket, kind] of [['loads', 'load'], ['tasks', 'task']]) {
  for (const [target, byKey] of Object.entries(stats[bucket])) {
    for (const [key, metrics] of Object.entries(byKey)) {
      if (typeof metrics === 'string') {
        rows.push([kind, target, key, '', 0, metrics, '', '', '', '']);
        continue;
      }
      for (const [m, s] of Object.entries(metrics)) if (s && 'p50' in s) rows.push([kind, target, key, m, s.n, s.p50, s.p75, s.p95, s.ci95?.low, s.ci95?.high]);
    }
  }
}
writeFileSync(join(values.out, 'lab-real.csv'), toCsv(rows));
// Raw runs, one row per run (for anyone re-analysing).
const rawRows = [['kind', 'target', 'screen_or_task', 'run', ...new Set([...LOAD_METRICS, ...TASK_METRICS, 'method'])]];
const cols = rawRows[0].slice(4);
for (const [bucket, kind] of [['loads', 'load'], ['tasks', 'task']]) for (const [target, byKey] of Object.entries(raw[bucket])) for (const [key, runs] of Object.entries(byKey)) runs.forEach((r, i) => rawRows.push([kind, target, key, i + 1, ...cols.map((c) => r[c] ?? '')]));
writeFileSync(join(values.out, 'lab-real-runs.csv'), toCsv(rawRows));
console.log(`wrote ${join(values.out, 'lab-real.json')} (+ lab-real.csv, lab-real-runs.csv; ${meta.durationMinutes} min)`);
for (const [k, v] of Object.entries(verdicts)) console.log(`  ${k}: ${v.verdict}`);
