#!/usr/bin/env node
// Critical path of a cold first paint (Sprint 6, Step 1): what the browser downloads before the
// first paint, in what order, at what priority, and what blocks rendering. Same method for every
// target: 4G + CPU ×4 through CDP (as phase0.mjs), a fresh context per run, login over HTTP.
//
//   node bench/critical-path.mjs [--runs 5] [--out <dir>] [--targets a,b] [--s5 <examples dir>]
//                                [--disable-gpu] [--label <text>]
//
// Per run and target it records:
//   - every request: start, response start (TTFB), end, encoded and decoded bytes, resource
//     type, the priority Chromium gave it at start and its final priority, whether Chromium
//     marked it render-blocking (trace event ResourceSendRequest.renderBlocking), and
//     whether it came from a <link rel=preload>;
//   - the document: TTFB, end, its bytes, and the server's own time (Server-Timing "total" when
//     the server sends it; otherwise NOT MEASURED);
//   - CSS: requests, bytes, how long they blocked rendering (the latest end of a render-blocking
//     stylesheet minus the document's response start);
//   - FCP, FVP (the bench's own definition, see phase0.mjs), and the `mounted` mark.
// It writes the medians to <out>/critical-path.json, and for the first run of each target a
// HAR (<out>/har/<target>.har) and a Chrome trace (<out>/trace/<target>.json).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const EXAMPLES = join(import.meta.dirname, '..');
const ROOT = join(EXAMPLES, '..');
const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '5' },
    out: { type: 'string', default: join(EXAMPLES, 'bench', 'results', 'sprint6', 'critical-path') },
    targets: { type: 'string' },
    s5: { type: 'string' },
    'disable-gpu': { type: 'boolean', default: false },
    label: { type: 'string' },
  },
});
const RUNS = Number(values.runs);
const THROTTLE = { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, cpu: 4 };
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const HOST = ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'];
const FVP = String.raw`\$\d{1,3}(,\d{3})*\.\d{2}`;

const ALL = [
  { name: '02-react-astro', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '02-react-astro/dist'], path: '/secure-transfer' },
  { name: '05-htmx', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], path: '/secure-transfer' },
  { name: '04-vanilla', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '04-vanilla/dist', '04-vanilla/routes.mjs'], path: '/secure-transfer' },
  // Sprint 7 (ADR-023): the CSS control variants (per-page pruned CSS, inline when ≤ 4 096 B).
  { name: '02-react-astro-css', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '02-react-astro/dist-css'], path: '/secure-transfer' },
  { name: '04-vanilla-css', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '04-vanilla/dist-css', '04-vanilla/routes-css.mjs'], path: '/secure-transfer' },
  { name: '05-htmx-css', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '05-htmx/dist-css', '05-htmx/server/routes-css.mjs'], path: '/secure-transfer' },
  { name: '03-luxel-dom', login: 'vsa', interactive: 'luxel', args: HOST, path: '/dom/secure-transfer' },
  ...(values.s5 ? [{ name: '03-luxel-dom [sprint5 model]', login: 'vsa5', interactive: 'luxel', args: HOST, cwd: values.s5, path: '/dom/secure-transfer' }] : []),
];
const wanted = values.targets?.split(',').map((s) => s.trim());
const TARGETS = ALL.filter((t) => !wanted || wanted.includes(t.name));

let nextPort = 9761;
const children = [];
const schemas = [];
function start(target) {
  const port = nextPort++;
  const schema = `cpath_${Date.now().toString(36)}_${port}`;
  schemas.push(schema);
  children.push(
    spawn(process.execPath, target.args, {
      cwd: target.cwd ?? EXAMPLES,
      env: {
        ...process.env,
        PORT: String(port),
        DATABASE_URL,
        LUXEL_PG_SCHEMA: schema,
        LUXEL_PG_POOL: '4',
        LUXEL_VIEW_KEYS: `cp:${randomBytes(32).toString('base64')}`,
        LUXEL_GATEWAY_LOG: '0',
        LOGIN_LATENCY_MS: '0',
        TRANSFER_LATENCY_MS: '0',
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    }),
  );
  return `http://localhost:${port}`;
}

async function waitUp(origin) {
  for (let i = 0; i < 200; i += 1) {
    try {
      const r = await fetch(`${origin}/healthz`);
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server ${origin} did not start`);
}

const cookiePair = (response) => (response.headers.getSetCookie()[0] ?? '').split(';')[0];

async function login(origin, kind) {
  if (kind === 'api') {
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
  // Luxel: the login page carries the resume block (Sprint 5+); its form posts to the gateway.
  const { loginLuxel } = await import('./luxel-login.mjs');
  return loginLuxel(origin);
}

function instrument(pattern) {
  const b = (window.__cp = { fvp: null });
  const visible = new RegExp(pattern);
  const raf = window.requestAnimationFrame.bind(window);
  new MutationObserver((list) => {
    if (b.fvp !== null) return;
    for (const m of list) {
      for (const n of m.addedNodes) {
        if (visible.test(n.textContent ?? '')) {
          raf((ts) => {
            if (b.fvp === null) b.fvp = ts;
          });
          return;
        }
      }
    }
  }).observe(document, { subtree: true, childList: true, characterData: true });
}

async function run(browser, target, origin, index, outDir) {
  const pair = await login(origin, target.login);
  const [name, ...rest] = pair.split('=');
  const first = index === 0;
  const harPath = join(outDir, 'har', `${target.name.replace(/[^a-z0-9-]+/gi, '_')}.har`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, ...(first ? { recordHar: { path: harPath, content: 'omit' } } : {}) });
  await context.addInitScript(instrument, FVP);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: THROTTLE.latency, downloadThroughput: THROTTLE.downloadThroughput, uploadThroughput: THROTTLE.uploadThroughput });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE.cpu });
  await cdp.send('Network.setCookie', { name, value: rest.join('='), url: `${origin}/`, path: '/', secure: true, httpOnly: true, sameSite: 'Strict' });

  const requests = new Map();
  cdp.on('Network.requestWillBeSent', (e) => {
    requests.set(e.requestId, {
      id: e.requestId,
      url: e.request.url,
      type: e.type,
      initialPriority: e.request.initialPriority,
      isLinkPreload: e.request.isLinkPreload === true,
      start: e.timestamp,
    });
  });
  cdp.on('Network.resourceChangedPriority', (e) => {
    const r = requests.get(e.requestId);
    if (r) r.finalPriority = e.newPriority;
  });
  cdp.on('Network.responseReceived', (e) => {
    const r = requests.get(e.requestId);
    if (!r) return;
    r.responseStart = e.timestamp;
    r.status = e.response.status;
    r.timing = e.response.timing;
    r.serverTiming = e.response.headers['server-timing'] ?? e.response.headers['Server-Timing'] ?? null;
    r.encoding = e.response.headers['content-encoding'] ?? null;
  });
  cdp.on('Network.dataReceived', (e) => {
    const r = requests.get(e.requestId);
    if (r) r.decoded = (r.decoded ?? 0) + e.dataLength;
  });
  cdp.on('Network.loadingFinished', (e) => {
    const r = requests.get(e.requestId);
    if (!r) return;
    r.end = e.timestamp;
    r.encoded = e.encodedDataLength;
  });

  // Chrome trace: ResourceSendRequest carries renderBlocking for each request.
  if (first) await browser.startTracing(page, { path: join(outDir, 'trace', `${target.name.replace(/[^a-z0-9-]+/gi, '_')}.json`), categories: ['devtools.timeline', 'blink.user_timing', 'loading', 'disabled-by-default-devtools.timeline'] });
  const traceCdp = first ? null : await context.newCDPSession(page);
  const blocking = new Map();
  if (traceCdp) {
    traceCdp.on('Tracing.dataCollected', (e) => {
      for (const ev of e.value) if (ev.name === 'ResourceSendRequest' && ev.args?.data) blocking.set(ev.args.data.requestId, ev.args.data.renderBlocking ?? null);
    });
    await traceCdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' });
  }
  const navStart = await cdp.send('Runtime.evaluate', { expression: 'performance.timeOrigin', returnByValue: true });
  void navStart;
  await page.goto(origin + target.path);
  await page.waitForFunction(
    (interactive) => {
      if (window.__cp?.fvp === null) return false;
      if (interactive === 'luxel') return performance.getEntriesByType('mark').some((m) => /^luxel:.*:mounted$/.test(m.name));
      if (interactive === 'app') return Boolean(window.__LUXEL_BENCH__);
      return document.readyState !== 'loading';
    },
    target.interactive,
    { timeout: 30_000, polling: 25 },
  );
  await page.waitForTimeout(500);
  const timings = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
    const mark = performance.getEntriesByType('mark').find((m) => /^luxel:.*:mounted$/.test(m.name));
    const resources = performance.getEntriesByType('resource').map((r) => ({ name: new URL(r.name).pathname, renderBlockingStatus: r.renderBlockingStatus ?? null, start: r.startTime, end: r.responseEnd }));
    return {
      timeOrigin: performance.timeOrigin,
      ttfb: nav.responseStart,
      documentEnd: nav.responseEnd,
      dcl: nav.domContentLoadedEventEnd,
      fcp,
      fvp: window.__cp.fvp,
      mounted: mark?.startTime ?? null,
      app: window.__LUXEL_BENCH__?.timeToInteractiveMs ?? null,
      resources,
    };
  });
  if (first) await browser.stopTracing();
  if (traceCdp) {
    const done = new Promise((resolve) => traceCdp.once('Tracing.tracingComplete', resolve));
    await traceCdp.send('Tracing.end');
    await done;
  }
  await context.close();

  // CDP timestamps are monotonic seconds; the document request's start is navigation time 0
  // (close enough for ordering; the navigation entry gives the exact TTFB).
  const list = [...requests.values()].filter((r) => !new URL(r.url).pathname.startsWith('/favicon'));
  const doc = list.find((r) => r.type === 'Document');
  const t0 = doc?.start ?? 0;
  const ms = (t) => (t === undefined ? null : Math.round((t - t0) * 10000) / 10);
  const rbs = new Map(timings.resources.map((r) => [r.name, r.renderBlockingStatus]));
  const rows = list.map((r) => ({
    path: new URL(r.url).pathname,
    type: r.type,
    status: r.status ?? null,
    initialPriority: r.initialPriority,
    finalPriority: r.finalPriority ?? r.initialPriority,
    preload: r.isLinkPreload,
    renderBlocking: blocking.get(r.id) ?? rbs.get(new URL(r.url).pathname) ?? null,
    start: ms(r.start),
    responseStart: ms(r.responseStart),
    end: ms(r.end),
    encoded: r.encoded ?? null,
    decoded: r.decoded ?? null,
    encoding: r.encoding ?? null,
    serverTiming: r.serverTiming ?? null,
  }));
  const css = rows.filter((r) => r.type === 'Stylesheet');
  const docRow = rows.find((r) => r.type === 'Document');
  const blockingCss = css.filter((r) => r.renderBlocking === 'blocking' || r.renderBlocking === 'in_body_parser_blocking' || r.renderBlocking === true);
  const serverTotal = /(?:^|,)\s*total;dur=([\d.]+)/.exec(docRow?.serverTiming ?? '')?.[1];
  return {
    ttfb: timings.ttfb,
    documentEnd: timings.documentEnd,
    documentBytes: docRow?.encoded ?? null,
    documentDecoded: docRow?.decoded ?? null,
    serverMs: serverTotal === undefined ? null : Number(serverTotal),
    cssRequests: css.length,
    cssBytes: css.reduce((n, r) => n + (r.encoded ?? 0), 0),
    cssBlockingMs: blockingCss.length ? Math.max(...blockingCss.map((r) => r.end ?? 0)) - (docRow?.responseStart ?? 0) : 0,
    preloads: rows.filter((r) => r.preload).map((r) => ({ path: r.path, priority: r.initialPriority, start: r.start, end: r.end })),
    beforeFcp: rows.filter((r) => r.start !== null && r.start < (timings.fcp ?? 0)).map((r) => r.path),
    fcp: timings.fcp,
    fvp: timings.fvp,
    interactive: target.interactive === 'luxel' ? timings.mounted : target.interactive === 'app' ? timings.app : timings.dcl,
    requests: rows,
  };
}

const median = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return s.length ? s[Math.ceil(0.5 * s.length) - 1] : null;
};

mkdirSync(join(values.out, 'har'), { recursive: true });
mkdirSync(join(values.out, 'trace'), { recursive: true });
const browser = await chromium.launch({ args: values['disable-gpu'] ? ['--disable-gpu'] : [] });
const out = {};
try {
  const origins = TARGETS.map((t) => start(t));
  await Promise.all(origins.map(waitUp));
  // One warm-up per target (discarded), then interleaved runs.
  const raw = Object.fromEntries(TARGETS.map((t) => [t.name, []]));
  for (let i = -1; i < RUNS; i += 1) {
    for (const [k, t] of TARGETS.entries()) {
      const r = await run(browser, t, origins[k], i, values.out);
      if (i >= 0) raw[t.name].push(r);
      process.stdout.write(`  ${i < 0 ? 'warm-up' : `run ${i + 1}/${RUNS}`} ${t.name}: TTFB ${r.ttfb.toFixed(0)} FCP ${r.fcp?.toFixed(0)} FVP ${r.fvp?.toFixed(0)} interactive ${r.interactive?.toFixed(0)}\n`);
    }
  }
  for (const t of TARGETS) {
    const runs = raw[t.name];
    const pick = (f) => median(runs.map(f));
    out[t.name] = {
      p50: {
        ttfb: pick((r) => r.ttfb),
        documentEnd: pick((r) => r.documentEnd),
        documentBytes: pick((r) => r.documentBytes),
        documentDecoded: pick((r) => r.documentDecoded),
        serverMs: pick((r) => r.serverMs),
        cssRequests: pick((r) => r.cssRequests),
        cssBytes: pick((r) => r.cssBytes),
        cssBlockingMs: pick((r) => r.cssBlockingMs),
        fcp: pick((r) => r.fcp),
        fvp: pick((r) => r.fvp),
        interactive: pick((r) => r.interactive),
        interactiveFromTtfb: pick((r) => (r.interactive === null ? null : r.interactive - r.ttfb)),
      },
      waterfall: runs[0].requests,
      preloads: runs[0].preloads,
      beforeFcp: runs[0].beforeFcp,
      runs: runs.map(({ requests, ...r }) => r),
    };
  }
} finally {
  await browser.close();
  for (const c of children) c.kill();
  try {
    const { default: pg } = await import('pg');
    const db = new pg.Client({ connectionString: DATABASE_URL });
    await db.connect();
    for (const s of schemas) await db.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`);
    await db.end();
  } catch (error) {
    console.error('could not drop schemas:', error.message);
  }
}
const git = (cmd, cwd = ROOT) => {
  try {
    return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};
const meta = {
  label: values.label ?? null,
  date: new Date().toISOString(),
  commit: git('git rev-parse HEAD'),
  dirty: (git('git status --porcelain') ?? '').length > 0,
  s5: values.s5 ? { examples: values.s5, commit: git('git rev-parse HEAD', values.s5) } : undefined,
  chromium: browser.version(),
  runs: RUNS,
  throttle: THROTTLE,
  node: process.version,
};
writeFileSync(join(values.out, 'critical-path.json'), `${JSON.stringify({ meta, targets: out }, null, 2)}\n`);
console.log(`wrote ${join(values.out, 'critical-path.json')}`);
for (const [name, r] of Object.entries(out)) console.log(name.padEnd(30), JSON.stringify(r.p50));
