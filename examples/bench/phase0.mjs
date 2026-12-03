#!/usr/bin/env node
// Phase 0 benchmark (Sprint 3). Same metrics for every implementation:
//   01-react-spa, 02-react-astro, 04-vanilla, 05-htmx and 03-luxel (DOM, Visual
//   Accessible, Visual Pure) on /secure-transfer (Scenario A); 03-luxel on
//   /device-panel (D-mini). The universal runtime is the official build; the
//   DOM-only and Canvas-only builds were measured apart until Sprint 5 (removed in Sprint 6).
//
//   node bench/phase0.mjs --series local|4g [--runs 5] [--out bench/results/phase0]
//                         [--targets a,b] [--no-delta] [--bytes-only]
//                         [--s4 <examples dir of a Sprint 4 checkout>]
//                         [--s5 <examples dir of a Sprint 5 checkout>] [--disable-gpu]
//
// Sprint 5: --s4 adds Luxel DOM in the Sprint 4 model (boot page + preloads, runtime-rendered),
// served from another checkout, interleaved with everything else in the same run.
// --disable-gpu launches Chromium with the same GPU setting for every target (recorded in meta).
// Sprint 6 (ADR-022):
//   --s5 adds Luxel DOM in the Sprint 5 model (VSA 0.5, one runtime file) from a Sprint 5
//   checkout, interleaved in the same run as the Sprint 6 model.
//   The DOM-only / Canvas-only runtime builds are gone (runtime modules, decision 15): no
//   informative build targets any more.
//   --bytes-only measures bytes only (no timing is reported): loads, the typical session, the
//   intensive curve to n = 100 (H-INFO-MIN: B(1), B(5), B(20), B(100)) and the delta responses.
//   Bytes do not depend on CPU contention, so the servers run IN PARALLEL (scenarios stay
//   sequential within one server: they share its user). It runs before the timing series and
//   writes phase0-bytes.json / .csv.
// Sprint 7 (ADR-023): the CSS control variants 02-react-astro-css, 04-vanilla-css and 05-htmx-css
//   (Scenario A, and D-mini for 05) run in the same execution as everything else, so H-BOOT-ARCH
//   compares Luxel DOM with them in one run. Select them with --targets like any other target.
//
// Conditions (docs/criteria.md): local servers, no network, ≥ 5 runs per case,
// median and p95 (nearest rank). Series "4g": Lighthouse slow-4G network
// (150 ms RTT, 1.6 Mbps down, 750 kbps up) and CPU ×4, both through CDP.
// One discarded warm-up run per target. Runs are interleaved across targets.
//
// Every target runs in its own server process with its own PostgreSQL schema
// (fresh balance, fresh device panel), with the artificial latencies at 0.
// Login is done over HTTP, so "cold" really starts with an empty cache.
//
// Scenarios per run and target:
//   cold      fresh context, first load;           warm  second load, same context;
//   typical   cold load, 5 hovers, 2 fields, 1 valid, 1 invalid, 1 duplicate (double click);
//             D-mini: 2 selections instead of the 2 fields, restart as the valid action,
//             a second restart (refused) as the invalid one, a double-clicked selection;
//   intensive 20 updates (transfers / selections) after a cold load and after a warm
//             load: the bytes-per-session curve B(n), n = 0…20 (H-AMORTIZATION).
// Plus, for Scenario A (local series only): the response to a valid transfer
// recorded with Playwright's HAR (H-DELTA-REL), with the negotiated encoding and
// with Accept-Encoding: identity, and the delta array without envelope (H-DELTA-ABS);
// and the executable inventory of every page (ASEF).
//
// Definitions (the same for all):
//   bytes: CDP Network events. Per request: request headers (serialized from the
//     headers Chrome reports for the wire, HTTP/1.1 format) + request body; response
//     headers (headersText, exact) + encoded body (encodedDataLength − headers) and
//     decoded body. "Application payload" = bodies; "HTTP overhead" = headers.
//   FVP (First Visual Projection): start of the first frame whose rendering contains
//     the view's content (Scenario A: the balance; D-mini: a device), detected from DOM
//     mutations and canvas fillText calls; reported next to FCP.
//   interactive: the moment each architecture says it handles input: React (01, 02)
//     the app's own timeToInteractive; 04 and 05 domContentLoadedEventEnd (their
//     deferred scripts have run); Luxel the runtime's `luxel:<ctx>:mounted` mark.
//   INP: Chromium Event Timing, max interaction duration in the session (< 50 interactions).

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { loginLuxel } from './luxel-login.mjs';
import { startRelay } from './net-relay.mjs';
import { seedDevices } from '../shared/server/devices.mjs';

const EXAMPLES = join(import.meta.dirname, '..');
const ROOT = join(EXAMPLES, '..');

const { values } = parseArgs({
  options: {
    series: { type: 'string', default: 'local' },
    runs: { type: 'string', default: '5' },
    out: { type: 'string', default: join(EXAMPLES, 'bench', 'results', 'phase0') },
    targets: { type: 'string' },
    'no-delta': { type: 'boolean', default: false },
    'bytes-only': { type: 'boolean', default: false },
    s4: { type: 'string' },
    s5: { type: 'string' },
    'disable-gpu': { type: 'boolean', default: false },
    // Harness check only: allows --runs < 5 and marks the output; never an official series.
    smoke: { type: 'boolean', default: false },
  },
});
const SERIES = values.series;
const RUNS = Number(values.runs);
if (!['local', '4g'].includes(SERIES)) throw new Error('--series must be local or 4g');
if (!Number.isInteger(RUNS) || RUNS < (values.smoke ? 1 : 5)) throw new Error('--runs must be an integer ≥ 5');
const THROTTLE = SERIES === '4g' ? { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, cpu: 4 } : null;
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const BYTES_ONLY = values['bytes-only'];
if (BYTES_ONLY && SERIES !== 'local') throw new Error('--bytes-only runs with --series local (bytes do not depend on the network)');
const RUN_ID = `${BYTES_ONLY ? 'bytes' : SERIES}_${Date.now().toString(36)}`;
// H-AMORTIZATION: B(n) to 20 in the timing series; H-INFO-MIN: to 100 in the bytes-only series.
const UPDATES = BYTES_ONLY ? 100 : 20;
const INFO_MIN_POINTS = [1, 5, 20, 100];

/* ------------------------------------------------------------------ */
/* Targets                                                             */
/* ------------------------------------------------------------------ */

const HOST = ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'];
const DEVICE_LAYOUT = JSON.parse(readFileSync(join(EXAMPLES, '03-luxel', 'manifests', 'device-panel.json'), 'utf8')).extensions['render.canvas@1'];

// app: 'transfer' (Scenario A) or 'devices' (D-mini). kind: how a person acts on it.
const ALL = [
  { name: '01-react-spa', impl: '01-react-spa', app: 'transfer', kind: 'role', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '01-react-spa/dist'], path: '/secure-transfer' },
  { name: '02-react-astro', impl: '02-react-astro', app: 'transfer', kind: 'role', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '02-react-astro/dist'], path: '/secure-transfer' },
  { name: '04-vanilla', impl: '04-vanilla', app: 'transfer', kind: 'role', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '04-vanilla/dist', '04-vanilla/routes.mjs'], path: '/secure-transfer' },
  { name: '05-htmx', impl: '05-htmx', app: 'transfer', kind: 'role', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], path: '/secure-transfer' },
  // Sprint 4: the D-mini baseline in HTMX (same server and schema as 05's transfer).
  { name: '05-htmx device-panel', impl: '05-htmx', app: 'devices', kind: 'role', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], path: '/device-panel' },
  // Sprint 7 (ADR-023): the CSS control variants. The same apps, servers and kinds as their originals;
  // only the CSS differs: each page's CSS pruned to what it can show, inline when ≤ 4 096 B, with its
  // hash in style-src (built by `npm run build`, the `build:css-control` scripts).
  { name: '02-react-astro-css', impl: '02-react-astro-css', app: 'transfer', kind: 'role', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '02-react-astro/dist-css'], path: '/secure-transfer' },
  { name: '04-vanilla-css', impl: '04-vanilla-css', app: 'transfer', kind: 'role', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '04-vanilla/dist-css', '04-vanilla/routes-css.mjs'], path: '/secure-transfer' },
  { name: '05-htmx-css', impl: '05-htmx-css', app: 'transfer', kind: 'role', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '05-htmx/dist-css', '05-htmx/server/routes-css.mjs'], path: '/secure-transfer' },
  { name: '05-htmx-css device-panel', impl: '05-htmx-css', app: 'devices', kind: 'role', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '05-htmx/dist-css', '05-htmx/server/routes-css.mjs'], path: '/device-panel' },
  ...['dom', 'visual', 'visual-pure'].flatMap((variant) => [
    { name: `03-luxel-${variant}`, impl: `03-luxel-${variant}`, app: 'transfer', kind: variant === 'visual-pure' ? 'pure' : 'zone', login: 'vsa', interactive: 'luxel', args: HOST, path: `/${variant}/secure-transfer`, build: 'universal' },
    { name: `03-luxel-${variant} device-panel`, impl: `03-luxel-${variant}`, app: 'devices', kind: variant === 'visual-pure' ? 'pure' : 'zone', login: 'vsa', interactive: 'luxel', args: HOST, path: `/${variant}/device-panel`, build: 'universal' },
  ]),
];
// Sprint 5: Luxel DOM in the Sprint 4 model, from a checkout of that commit (its own packages,
// runtime and manifests). Same login, same scenarios; only the page model differs.
const S4 = values.s4
  ? [
      { name: '03-luxel-dom [sprint4 model]', impl: '03-luxel-dom-s4', app: 'transfer', kind: 'zone', login: 'vsa', interactive: 'luxel', args: HOST, cwd: values.s4, path: '/dom/secure-transfer', build: 'universal' },
      { name: '03-luxel-dom device-panel [sprint4 model]', impl: '03-luxel-dom-s4', app: 'devices', kind: 'zone', login: 'vsa', interactive: 'luxel', args: HOST, cwd: values.s4, path: '/dom/device-panel', build: 'universal' },
    ]
  : [];
// Sprint 6: Luxel DOM in the Sprint 5 model (VSA 0.5, one runtime file), from a Sprint 5 checkout.
const S5 = values.s5
  ? [
      { name: '03-luxel-dom [sprint5 model]', impl: '03-luxel-dom-s5', app: 'transfer', kind: 'zone', login: 'vsa', interactive: 'luxel', args: HOST, cwd: values.s5, path: '/dom/secure-transfer', build: 'universal' },
      { name: '03-luxel-dom device-panel [sprint5 model]', impl: '03-luxel-dom-s5', app: 'devices', kind: 'zone', login: 'vsa', interactive: 'luxel', args: HOST, cwd: values.s5, path: '/dom/device-panel', build: 'universal' },
    ]
  : [];
// Sprint 7: the new views, in Luxel DOM only (no baseline implements them): cold and warm loads.
const SPRINT7_VIEWS = ['guide', 'agencies', 'cobranza'].map((view) => ({ name: `03-luxel-dom ${view}`, impl: '03-luxel-dom', app: view, kind: 'zone', login: 'vsa', interactive: 'luxel', args: HOST, path: `/dom/${view}`, build: 'universal', loadsOnly: true }));
ALL.push(...SPRINT7_VIEWS);
// Sprint 8 (ADR-036): scenarios B (dashboard) and C (transactions) in every implementation and CSS
// control variant, and the injected data latency (LUXEL_DATA_LATENCY_MS, the same for all) at 0,
// 30 and 100 ms for Scenario A, guide, agencies, B and C. Latency 0 also measures each operation's
// bytes; 30 and 100 ms measure loads only (cold and warm).
const IMPLS8 = [
  { impl: '01-react-spa', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '01-react-spa/dist'], prefix: '' },
  { impl: '02-react-astro', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '02-react-astro/dist'], prefix: '' },
  { impl: '02-react-astro-css', login: 'api', interactive: 'app', args: ['shared/server/server.mjs', '02-react-astro/dist-css'], prefix: '' },
  { impl: '04-vanilla', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '04-vanilla/dist', '04-vanilla/routes.mjs'], prefix: '' },
  { impl: '04-vanilla-css', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '04-vanilla/dist-css', '04-vanilla/routes-css.mjs'], prefix: '' },
  { impl: '05-htmx', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], prefix: '' },
  { impl: '05-htmx-css', login: 'api', interactive: 'dcl', args: ['shared/server/server.mjs', '05-htmx/dist-css', '05-htmx/server/routes-css.mjs'], prefix: '' },
  { impl: '03-luxel-dom', login: 'vsa', interactive: 'luxel', args: HOST, prefix: '/dom', build: 'universal' },
];
const at = (latency) => (latency ? ` @${latency}ms` : '');
const SPRINT8 = [];
for (const latency of [0, 30, 100]) {
  for (const i of IMPLS8) {
    for (const app of ['dashboard', 'transactions']) {
      SPRINT8.push({ name: `${i.impl} ${app}${at(latency)}`, impl: i.impl, app, kind: i.login === 'vsa' ? 'zone' : 'role', login: i.login, interactive: i.interactive, args: i.args, path: `${i.prefix}/${app}`, build: i.build, latency, loadsOnly: true, noOps: latency > 0 });
    }
    if (latency > 0) SPRINT8.push({ name: `${i.impl}${at(latency)}`, impl: i.impl, app: 'transfer', kind: i.login === 'vsa' ? 'zone' : 'role', login: i.login, interactive: i.interactive, args: i.args, path: `${i.prefix}/secure-transfer`, build: i.build, latency, loadsOnly: true, noOps: true });
  }
  if (latency > 0) for (const view of ['guide', 'agencies']) SPRINT8.push({ ...SPRINT7_VIEWS.find((t) => t.app === view), name: `03-luxel-dom ${view}${at(latency)}`, latency, noOps: true });
}
ALL.push(...SPRINT8);
const wanted = values.targets?.split(',').map((s) => s.trim());
// The data-latency targets (Sprint 8) belong to the 4G timing series only: bytes do not depend on
// the latency, and the criteria read the 4G series.
const TARGETS = [...ALL, ...S4, ...S5].filter((t) => (!wanted || wanted.includes(t.name)) && !(t.latency > 0 && (BYTES_ONLY || SERIES === 'local')));

/* ------------------------------------------------------------------ */
/* Servers: one process + schema per (implementation, build)          */
/* ------------------------------------------------------------------ */

const servers = new Map();
const children = [];
let nextPort = 9701;

function serverFor(target) {
  const key = `${target.impl}|${target.build ?? ''}|${target.latency ?? 0}`;
  if (servers.has(key)) return servers.get(key);
  const port = nextPort++;
  const schema = `bench_${RUN_ID}_${port}`;
  const child = spawn(process.execPath, target.args, {
    cwd: target.cwd ?? EXAMPLES,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL,
      LUXEL_PG_SCHEMA: schema,
      LUXEL_PG_POOL: '4',
      LUXEL_VIEW_KEYS: `bench:${randomBytes(32).toString('base64')}`,
      LUXEL_GATEWAY_LOG: '0',
      LOGIN_LATENCY_MS: '0',
      TRANSFER_LATENCY_MS: '0',
      // Sprint 8 (ADR-031): the injected latency of every read statement, the same for all.
      LUXEL_DATA_LATENCY_MS: String(target.latency ?? 0),
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  children.push(child);
  // D-mini: devices that a restart can still fix in this server (offline or degraded in the seed).
  // Sprint 8 (ADR-036, amended): in the 4G series, a data-latency target is reached through a relay
  // that emulates the 4G link on the wire (net-relay.mjs), so the server's time adds to the round trip.
  const relayed = SERIES === '4g' && (target.latency ?? 0) > 0;
  const relayPort = port + 400;
  const server = { origin: `http://localhost:${relayed ? relayPort : port}`, port, schema, latency: target.latency ?? 0, relay: relayed ? startRelay(relayPort, port) : null, restartable: [...RESTARTABLE] };
  servers.set(key, server);
  return server;
}

async function waitUp(origin) {
  for (let i = 0; i < 200; i += 1) {
    try {
      const r = await fetch(`${origin}/healthz`).catch(() => fetch(`${origin}/api/session`));
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server ${origin} did not start`);
}

/* ------------------------------------------------------------------ */
/* Login over HTTP (no browser: the cache stays empty)                */
/* ------------------------------------------------------------------ */

const cookiePair = (response) => (response.headers.getSetCookie()[0] ?? '').split(';')[0];

async function loginApi(origin) {
  const first = await fetch(`${origin}/api/session`);
  const anonymous = cookiePair(first);
  const { csrfToken } = await first.json();
  const response = await fetch(`${origin}/api/login`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: anonymous, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }),
  });
  if (response.status !== 200) throw new Error(`login ${origin}: HTTP ${response.status}`);
  return cookiePair(response);
}

// Luxel login (VSA 0.5 or 0.6, whichever the host speaks): bench/luxel-login.mjs.
const loginVsa = (origin) => loginLuxel(origin);

/* ------------------------------------------------------------------ */
/* In-page instrumentation (same for every implementation)            */
/* ------------------------------------------------------------------ */

const PATTERNS = {
  transfer: { fvp: String.raw`\$\d{1,3}(,\d{3})*\.\d{2}`, results: ['autorizado', 'válido|supera tu saldo'] },
  devices: { fvp: String.raw`DEV-\d\d`, results: ['reiniciado', 'necesita reinicio|Selecciona un', 'Seleccionado: DEV-'] },
  // Sprint 7 views (Luxel DOM only; loads only): the first server value each shows.
  guide: { fvp: String.raw`\d+ líneas?$`, results: [] },
  agencies: { fvp: String.raw`\d+ agencias · página`, results: [] },
  cobranza: { fvp: String.raw`agencias? con cobranza en \d{4}`, results: [] },
  // Sprint 8: scenarios B and C (examples/shared/ledger/SPEC.md: the same texts everywhere).
  dashboard: { fvp: String.raw`\d[\d,]* movimientos? en noviembre de 2026`, results: [] },
  transactions: { fvp: String.raw`\d[\d,]* movimientos? · página \d+ de \d+`, results: [] },
};

function instrument(cfg) {
  const b = (window.__bench = { fvp: null, fvpSource: null, hits: [], events: [], inputs: [], lcp: null });
  // The input's own timestamp starts each latency (not the moment the harness asked for it).
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, (e) => b.inputs.push(e.timeStamp), { capture: true });
  const visible = new RegExp(cfg.fvp);
  const results = cfg.results.map((r) => new RegExp(r));
  const raf = window.requestAnimationFrame.bind(window);
  let frameTs = null;
  // Know whether text is drawn inside a frame callback (Canvas paints there).
  window.requestAnimationFrame = (cb) =>
    raf((ts) => {
      const previous = frameTs;
      frameTs = ts;
      try {
        return cb(ts);
      } finally {
        frameTs = previous;
      }
    });
  const atFrame = (fn) => (frameTs !== null ? fn(frameTs) : raf(fn));
  // Text in the DOM counts only if a person can see it when the frame is drawn
  // (the semantic bridge of Luxel Visual Accessible is transparent by design).
  const shown = (node) => {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!el || !el.isConnected) return false;
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
    }
    const color = getComputedStyle(el).color;
    return !/rgba\([^)]*,\s*0\)$/.test(color) && color !== 'transparent';
  };
  // For DOM text, the element that holds the matching text must be visible (an inserted
  // wrapper can be visible while the text inside it is transparent).
  const visibleMatch = (node, regex) => {
    if (!node) return false;
    if (node.nodeType === 3) return regex.test(node.data) && shown(node);
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) if (regex.test(t.data) && shown(t)) return true;
    return regex.test(node.textContent ?? '') && node.nodeType === 1 && node.childNodes.length === 0 && shown(node);
  };
  const seen = (text, source, node = null) => {
    if (!text) return;
    if (b.fvp === null && visible.test(text)) {
      atFrame((ts) => {
        if (source === 'dom' && !visibleMatch(node, visible)) return;
        if (b.fvp === null) {
          b.fvp = ts;
          b.fvpSource = source;
        }
      });
    }
    results.forEach((r, kind) => {
      if (r.test(text)) {
        const at = performance.now();
        atFrame((ts) => {
          if (source === 'dom' && !visibleMatch(node, r)) return;
          b.hits.push({ kind, at, ts, source, text: text.slice(0, 100) });
        });
      }
    });
  };
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'characterData') seen(m.target.data, 'dom', m.target);
      for (const n of m.addedNodes) seen(n.textContent, 'dom', n);
    }
  }).observe(document, { subtree: true, childList: true, characterData: true });
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function patched(text, ...rest) {
    seen(String(text), 'canvas');
    return fillText.call(this, text, ...rest);
  };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.interactionId) b.events.push({ id: e.interactionId, name: e.name, start: e.startTime, duration: e.duration });
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      const entries = list.getEntries();
      b.lcp = entries[entries.length - 1].startTime;
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch {}
  // Sprint 8: layout shifts during the load (CLS), the same for every implementation.
  b.cls = 0;
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) b.cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {}
}

/* ------------------------------------------------------------------ */
/* Network accounting over CDP                                         */
/* ------------------------------------------------------------------ */

function requestHeaderBytes(method, url, headers) {
  const u = new URL(url);
  let text = `${method} ${u.pathname}${u.search} HTTP/1.1\r\n`;
  for (const [k, v] of Object.entries(headers ?? {})) text += `${k}: ${v}\r\n`;
  return Buffer.byteLength(`${text}\r\n`);
}

async function attachNetwork(context, page, onWire = false) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  if (THROTTLE) {
    const { cpu, ...network } = THROTTLE;
    // onWire: the link is emulated by the relay (latency adds to server time); the browser only
    // throttles the CPU.
    if (!onWire) await cdp.send('Network.emulateNetworkConditions', { offline: false, ...network });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  }
  /** @type {Map<string, any>} */
  let live = new Map();
  let done = [];
  const entry = (id) => {
    if (!live.has(id)) live.set(id, { id, reqHeaders: 0, reqBody: 0, resHeaders: 0, encoded: 0, decoded: 0, finished: false });
    return live.get(id);
  };
  cdp.on('Network.requestWillBeSent', (e) => {
    if (e.redirectResponse && live.has(e.requestId)) {
      const hop = live.get(e.requestId);
      hop.finished = true;
      hop.status = e.redirectResponse.status;
      hop.encoded = Math.max(hop.encoded, e.redirectResponse.encodedDataLength ?? 0);
      done.push(hop);
      live.delete(e.requestId);
    }
    const r = entry(e.requestId);
    Object.assign(r, { url: e.request.url, method: e.request.method, type: e.type, t: e.timestamp });
    r.reqBody = e.request.postData ? Buffer.byteLength(e.request.postData) : 0;
    r.postData = e.request.postData ?? null;
  });
  cdp.on('Network.requestWillBeSentExtraInfo', (e) => {
    const r = entry(e.requestId);
    r.reqHeadersObj = e.headers;
  });
  cdp.on('Network.requestServedFromCache', (e) => {
    entry(e.requestId).fromCache = 'memory';
  });
  cdp.on('Network.responseReceived', (e) => {
    const r = entry(e.requestId);
    Object.assign(r, {
      status: e.response.status,
      mime: e.response.mimeType,
      type: e.type,
      fromCache: r.fromCache ?? (e.response.fromDiskCache ? 'disk' : null),
      encoding: e.response.headers['content-encoding'] ?? e.response.headers['Content-Encoding'] ?? null,
    });
  });
  cdp.on('Network.responseReceivedExtraInfo', (e) => {
    const r = entry(e.requestId);
    if (e.headersText) r.resHeaders = Buffer.byteLength(e.headersText);
  });
  cdp.on('Network.dataReceived', (e) => {
    entry(e.requestId).decoded += e.dataLength;
  });
  cdp.on('Network.loadingFinished', (e) => {
    const r = entry(e.requestId);
    r.encoded = e.encodedDataLength;
    r.finished = true;
  });
  cdp.on('Network.loadingFailed', (e) => {
    const r = entry(e.requestId);
    r.failed = e.errorText;
    r.finished = true;
  });

  const finalize = (r) => {
    const cached = Boolean(r.fromCache);
    const reqHeaders = cached ? 0 : r.reqHeadersObj ? requestHeaderBytes(r.method, r.url, r.reqHeadersObj) : 0;
    const resHeaders = cached ? 0 : r.resHeaders;
    const resBody = cached ? 0 : Math.max(0, r.encoded - resHeaders);
    return {
      path: new URL(r.url).pathname,
      method: r.method,
      type: r.type,
      status: r.status ?? null,
      cached: r.fromCache ?? null,
      encoding: r.encoding ?? null,
      reqHeaders,
      reqBody: cached ? 0 : r.reqBody,
      resHeaders,
      resBody,
      decoded: r.decoded,
      wire: reqHeaders + (cached ? 0 : r.reqBody) + resHeaders + resBody,
      id: r.id,
    };
  };

  return {
    cdp,
    /** Requests completed (or failed) since the last reset. */
    snapshot() {
      const all = [...done, ...[...live.values()].filter((r) => r.finished && r.url)].map(finalize);
      return all.filter((r) => !r.path.startsWith('/favicon'));
    },
    pending() {
      return [...live.values()].filter((r) => !r.finished && r.url && !new URL(r.url).pathname.startsWith('/favicon')).length;
    },
    reset() {
      live = new Map([...live].filter(([, r]) => !r.finished));
      done = [];
    },
    raw(id) {
      return [...done, ...live.values()].find((r) => r.id === id);
    },
  };
}

function totals(requests) {
  const sum = (pick) => requests.reduce((n, r) => n + pick(r), 0);
  const byType = {};
  for (const r of requests) {
    const k = (r.type ?? 'Other').toLowerCase();
    byType[k] ??= { requests: 0, wire: 0, decoded: 0 };
    byType[k].requests += 1;
    byType[k].wire += r.wire;
    byType[k].decoded += r.decoded;
  }
  return {
    requests: requests.length,
    networkRequests: requests.filter((r) => !r.cached).length,
    wire: sum((r) => r.wire),
    responseWire: sum((r) => r.resHeaders + r.resBody),
    appPayloadEncoded: sum((r) => r.resBody + r.reqBody),
    appPayloadDecoded: sum((r) => r.decoded + r.reqBody),
    httpOverhead: sum((r) => r.reqHeaders + r.resHeaders),
    byType,
  };
}

async function quiet(net, ms = 300, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let calmSince = Date.now();
  while (Date.now() < deadline) {
    if (net.pending() > 0) calmSince = Date.now();
    else if (Date.now() - calmSince >= ms) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/* ------------------------------------------------------------------ */
/* Acting like a person, per implementation                            */
/* ------------------------------------------------------------------ */

async function waitLoaded(page, target) {
  await page.waitForFunction(
    (interactive) => {
      const b = window.__bench;
      if (!b || b.fvp === null) return false;
      if (interactive === 'app') return Boolean(window.__LUXEL_BENCH__);
      if (interactive === 'luxel') return performance.getEntriesByType('mark').some((m) => /^luxel:.*:mounted$/.test(m.name));
      return document.readyState !== 'loading' && performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd > 0;
    },
    target.interactive,
    { timeout: 30_000, polling: 25 },
  );
}

async function readTimings(page, target) {
  return page.evaluate((interactive) => {
    const nav = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
    const mark = performance.getEntriesByType('mark').find((m) => /^luxel:.*:mounted$/.test(m.name));
    const value =
      interactive === 'app' ? (window.__LUXEL_BENCH__?.timeToInteractiveMs ?? null) : interactive === 'luxel' ? (mark?.startTime ?? null) : nav.domContentLoadedEventEnd;
    return { ttfb: nav.responseStart, fcp, fvp: window.__bench.fvp, fvpSource: window.__bench.fvpSource, lcp: window.__bench.lcp, interactive: value, cls: window.__bench.cls };
  }, target.interactive);
}

async function hover5(page) {
  const surface = page.locator('[data-luxel-surface], section.card, main').first();
  const box = await surface.boundingBox();
  for (const f of [0.2, 0.35, 0.5, 0.65, 0.8]) await page.mouse.move(box.x + box.width * f, box.y + box.height * (1 - f), { steps: 3 });
}

async function clickPure(page, target, zoneId) {
  const canvas = page.locator('[data-luxel-surface] canvas').nth(1);
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (target.app === 'transfer') {
    const scale = box.width / 448;
    return { x: box.x + 224 * scale, y: box.y + 369 * scale };
  }
  // VSA 0.4: "dNN" is item NN of the "devices" collection, on its grid; restart is a zone.
  const devices = DEVICE_LAYOUT.slots.devices;
  const slot = /^d\d\d$/.test(zoneId)
    ? (() => {
        const g = devices.grid;
        const i = Number(zoneId.slice(1)) - 1;
        return { x: devices.box.x + (i % g.columns) * (g.itemW + g.gapX), y: devices.box.y + Math.floor(i / g.columns) * (g.itemH + g.gapY), w: g.itemW, h: g.itemH };
      })()
    : DEVICE_LAYOUT.slots[zoneId].box;
  const scale = box.width / DEVICE_LAYOUT.width;
  return { x: box.x + (slot.x + slot.w / 2) * scale, y: box.y + (slot.y + slot.h / 2) * scale };
}

/** Clicks a control (the transfer's submit, or a device-panel zone); `double` = double click. */
async function act(page, target, zoneId, { double = false } = {}) {
  if (target.kind === 'pure') {
    const { x, y } = await clickPure(page, target, zoneId);
    await page.mouse.click(x, y);
    if (double) await page.mouse.click(x, y);
    return;
  }
  const item = /^d\d\d$/.test(zoneId ?? '');
  const locator =
    target.app === 'transfer'
      ? target.kind === 'role'
        ? page.getByRole('button', { name: 'Autorizar Pago' })
        : page.locator('button[data-zone=authorize]')
      : target.kind === 'role'
        ? page.locator(item ? `[data-key=${zoneId}]` : '[data-action=restart]').first() // 05-htmx device panel
        : page.locator(item ? `[data-zone=devices][data-key=${zoneId}]` : `[data-zone=${zoneId}]`).first();
  if (double) await locator.dblclick();
  else await locator.click();
}

/**
 * Performs one action and waits for its result to be painted. Returns the latency in ms:
 * from the first input event of the action (its event.timeStamp) to the start of the first
 * frame that shows the result.
 */
async function step(page, target, kind, run) {
  const t0 = await page.evaluate(() => performance.now());
  await run();
  const hit = await page.waitForFunction(
    ([k, since]) => {
      const b = window.__bench;
      const input = b.inputs.find((t) => t >= since);
      const h = b.hits.find((x) => x.kind === k && x.at >= since);
      return input !== undefined && h ? { ts: h.ts, input } : null;
    },
    [kind, t0],
    { timeout: 30_000, polling: 10 },
  );
  const { ts, input } = await hit.jsonValue();
  return ts - input;
}

async function fill(page, recipient, amount) {
  await page.locator('input[name=recipient]').fill(recipient);
  await page.locator('input[name=amount]').fill(amount);
}

/* ------------------------------------------------------------------ */
/* Scenarios                                                           */
/* ------------------------------------------------------------------ */

/** The session cookie is `__Host-` (Secure, Path=/, no Domain): set through CDP, like bench/cdp.mjs. */
async function setSessionCookie(net, origin, name, value) {
  const { success } = await net.cdp.send('Network.setCookie', { name, value, url: `${origin}/`, path: '/', secure: true, httpOnly: true, sameSite: 'Strict' });
  if (success === false) throw new Error(`could not set the session cookie for ${origin}`);
}

async function newSession(browser, target) {
  const server = serverFor(target);
  const pair = target.login === 'api' ? await loginApi(server.origin) : await loginVsa(server.origin);
  const [name, ...rest] = pair.split('=');
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  await context.addInitScript(instrument, PATTERNS[target.app]);
  const page = await context.newPage();
  const net = await attachNetwork(context, page, Boolean(server.relay));
  await setSessionCookie(net, server.origin, name, rest.join('='));
  return { server, context, page, net, url: server.origin + target.path };
}

async function load(page, net, target, url) {
  net.reset();
  const response = await page.goto(url);
  if (!response || response.status() >= 400 || new URL(page.url()).pathname !== target.path) {
    throw new Error(`${target.name}: ${url} answered ${response?.status()} at ${page.url()}`);
  }
  await waitLoaded(page, target);
  await quiet(net);
  const timings = await readTimings(page, target);
  const requests = net.snapshot();
  return { ...timings, ...totals(requests), requestsDetail: requests.map(({ id, ...r }) => r) };
}

async function scenarioLoads(browser, target, inventory) {
  const s = await newSession(browser, target);
  try {
    const cold = await load(s.page, s.net, target, s.url);
    if (inventory) cold.inventory = await executableInventory(s, target);
    const warm = await load(s.page, s.net, target, s.url);
    return { cold, warm };
  } finally {
    await s.context.close();
  }
}

/**
 * Sprint 7 (informative): bytes (request + response, on the wire) and latency of each operation of
 * the new views, one at a time, each after the previous one settled. Same accounting as H-WIRE.
 */
const OPS = {
  guide: [
    ['add a line', (p) => p.locator('button[data-zone="add"]').click()],
    ['recalculate a line', async (p) => {
      const qty = p.locator('tbody tr').nth(1).locator('input');
      await qty.fill('7');
      await qty.blur();
    }],
    ['remove a line', (p) => p.locator('tbody tr').nth(1).locator('button[data-a="0"]').click()],
    ['search agencies', async (p) => {
      await p.locator('input[name="agencyq"]').fill('Lima');
      await p.locator('button[data-zone="search"]').click();
    }],
  ],
  agencies: [
    ['paginate', (p) => p.locator('.pager button').nth(1).click()],
    ['search', async (p) => {
      await p.locator('input[name="q"]').fill('Cusco');
      await p.locator('button[data-zone="search"]').click();
    }],
    ['row action (toggle)', (p) => p.locator('tbody tr').first().locator('button[data-a="0"]').click()],
  ],
  cobranza: [
    ['update the chart (2025)', (p) => p.locator('.pager button').first().click()],
    ['update the chart (2026)', (p) => p.locator('.pager button').nth(1).click()],
  ],
};

// Sprint 8, Scenario C: the same person's actions in every implementation (labels and roles are
// the same everywhere, examples/shared/ledger/SPEC.md).
OPS.transactions = [
  ['change page', (p) => p.getByRole('button', { name: 'Siguiente' }).click()],
  ['search', async (p) => {
    await p.getByLabel('Buscar').fill('metro');
    await p.getByRole('button', { name: 'Aplicar' }).click();
  }],
  ['sort', async (p) => {
    await p.getByLabel('Orden').selectOption('amount-desc');
    await p.getByRole('button', { name: 'Aplicar' }).click();
  }],
];
// Scenario B: no action of the person; the page's own refresh, with nothing changed and after a
// change on the server (a movement booked through the shared ledger, the same for every target).
OPS.dashboard = [
  ['refresh without change', () => Promise.resolve()],
  ['refresh with change', async (_p, s) => {
    const { ledgerOps } = await import('../shared/server/ledger.mjs');
    const { default: pg } = await import('pg');
    const db = new pg.Client({ connectionString: DATABASE_URL, options: `-c search_path=${s.server.schema}` });
    await db.connect();
    try {
      await ledgerOps.record(db, 'usr-1001', { description: `Bench ${Date.now().toString(36)}`, category: 'Ocio', amountCents: -1_234 });
    } finally {
      await db.end();
    }
  }],
];
/** The request an operation of this target waits for (its answer ends the operation). */
const opRequest = (target) => {
  const path = (p) => (r) => new URL(r.url()).pathname === p;
  if (target.login === 'vsa') return path('/_luxel/event');
  const htmx = target.impl.startsWith('05');
  if (target.app === 'dashboard') return path(htmx ? '/htmx/dashboard' : '/api/ledger/dashboard');
  if (target.app === 'transactions') return path(htmx ? '/htmx/transactions' : '/api/ledger/transactions');
  return path('/_luxel/event');
};

async function scenarioOps(browser, target) {
  if (target.noOps) return {};
  const s = await newSession(browser, target);
  try {
    await load(s.page, s.net, target, s.url);
    // Scenario B: let two refreshes pass first (02 and 05 render the first dashboard on the server;
    // their first refresh fills the browser's cache, the next ones may be answered 304).
    if (target.app === 'dashboard') for (let i = 0; i < 2; i += 1) await s.page.waitForResponse(opRequest(target), { timeout: 15_000 });
    const ops = {};
    for (const [name, run] of OPS[target.app] ?? []) {
      await quiet(s.net);
      s.net.reset();
      const answer = s.page.waitForResponse(opRequest(target), { timeout: 15_000 });
      await run(s.page, s);
      // The round trip of the event as the browser timed it (request start to response end).
      const timing = (await answer).request().timing();
      await quiet(s.net);
      const after = totals(s.net.snapshot());
      ops[name] = { wire: after.wire, requests: after.requests, ms: Number((timing.responseEnd - timing.requestStart).toFixed(1)) };
    }
    return ops;
  } finally {
    await s.context.close();
  }
}

const RESTARTABLE = ['d07', 'd14', 'd21', 'd28', 'd05', 'd10', 'd15', 'd20', 'd25', 'd30'];
/**
 * Sprint 12 (rule 4: 20 runs plus the warm-up): the seed has 10 devices a restart can fix, one per typical
 * session. When a server has used them all, its devices go back to their seed state (connectivity and
 * alerts, every user of its schema; the panel version bumped as a write would) before the next session
 * opens its page, outside every timed step, the same for every implementation. Recorded in
 * results.deviceResets.
 */
async function ensureRestartable(server, target, run) {
  if (server.restartable.length > 0) return;
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const q = (name) => `"${server.schema}".${name}`;
    for (const d of seedDevices().filter((x) => RESTARTABLE.includes(x.deviceId))) {
      await client.query(`UPDATE ${q('luxel_devices')} SET connectivity = $1, alerts = $2 WHERE device_id = $3`, [d.connectivity, d.alerts, d.deviceId]);
    }
    await client.query(`UPDATE ${q('luxel_device_panels')} SET version = version + 1`);
  } finally {
    await client.end();
  }
  server.restartable = [...RESTARTABLE];
  results.deviceResets.push({ target: target.name, run });
}

async function scenarioTypical(browser, target, run) {
  if (target.app !== 'transfer') await ensureRestartable(serverFor(target), target, run);
  const s = await newSession(browser, target);
  try {
    const loaded = await load(s.page, s.net, target, s.url);
    s.net.reset();
    const latency = {};
    await hover5(s.page);
    if (target.app === 'transfer') {
      await fill(s.page, 'Bench típica', '1.00');
      latency.valid = await step(s.page, target, 0, () => act(s.page, target));
      await fill(s.page, 'Bench típica', 'abc');
      latency.invalid = await step(s.page, target, 1, () => act(s.page, target));
      await fill(s.page, 'Bench doble', '1.00');
      latency.duplicate = await step(s.page, target, 0, () => act(s.page, target, null, { double: true }));
    } else {
      const device = s.server.restartable.shift();
      latency.select1 = await step(s.page, target, 2, () => act(s.page, target, 'd01'));
      latency.select2 = await step(s.page, target, 2, () => act(s.page, target, device));
      latency.valid = await step(s.page, target, 0, () => act(s.page, target, 'restart'));
      latency.invalid = await step(s.page, target, 1, () => act(s.page, target, 'restart'));
      latency.duplicate = await step(s.page, target, 2, () => act(s.page, target, 'd02', { double: true }));
    }
    await s.page.waitForTimeout(400); // a second (duplicate) request would show up here
    await quiet(s.net);
    const interactions = await s.page.evaluate(() => {
      const byId = new Map();
      for (const e of window.__bench.events) byId.set(e.id, Math.max(byId.get(e.id) ?? 0, e.duration));
      return [...byId.values()];
    });
    const after = totals(s.net.snapshot());
    const eventRequests = s.net.snapshot().filter((r) => r.method === 'POST').length;
    return {
      load: { wire: loaded.wire, requests: loaded.requests },
      interactions: after,
      sessionWire: loaded.wire + after.wire,
      sessionRequests: loaded.requests + after.requests,
      postRequests: eventRequests,
      latency,
      inp: interactions.length ? Math.max(...interactions) : null,
      interactionCount: interactions.length,
    };
  } finally {
    await s.context.close();
  }
}

async function scenarioIntensive(browser, target, warm) {
  const s = await newSession(browser, target);
  try {
    if (warm) await load(s.page, s.net, target, s.url); // primes the cache
    const loaded = await load(s.page, s.net, target, s.url);
    const curve = [loaded.wire];
    const latencies = [];
    let cumulative = loaded.wire;
    for (let n = 1; n <= UPDATES; n += 1) {
      s.net.reset();
      if (target.app === 'transfer') {
        await fill(s.page, `Bench ${n}`, '0.01');
        latencies.push(await step(s.page, target, 0, () => act(s.page, target)));
      } else {
        const device = `d${String(((n - 1) % 30) + 1).padStart(2, '0')}`;
        latencies.push(await step(s.page, target, 2, () => act(s.page, target, device)));
      }
      await quiet(s.net, 150);
      cumulative += totals(s.net.snapshot()).wire;
      curve.push(cumulative);
    }
    return { curve, latencies };
  } finally {
    await s.context.close();
  }
}

/** Every executable the page received: external scripts (hashed) and inline scripts. */
async function executableInventory(s, target) {
  const items = [];
  for (const r of s.net.snapshot()) {
    if (r.cached) continue;
    const isScript = r.type === 'Script' || /\.m?js$/.test(r.path) || /wasm/.test(r.type ?? '');
    if (!isScript && r.type !== 'Document') continue;
    const { body, base64Encoded } = await s.net.cdp.send('Network.getResponseBody', { requestId: r.id }).catch(() => ({ body: null }));
    if (body === null) continue;
    const bytes = Buffer.from(body, base64Encoded ? 'base64' : 'utf8');
    if (isScript) {
      items.push({ kind: 'external', path: r.path, sha256: createHash('sha256').update(bytes).digest('hex'), decoded: bytes.length, wire: r.resBody });
    } else {
      for (const m of bytes.toString('utf8').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        const attrs = m[1];
        if (/\bsrc=/.test(attrs) || /type=["']?(application\/(ld\+)?json|importmap)/i.test(attrs) || !m[2].trim()) continue;
        const code = Buffer.from(m[2]);
        items.push({ kind: 'inline', path: `${r.path} (inline)`, sha256: createHash('sha256').update(code).digest('hex'), decoded: code.length, wire: null });
      }
    }
  }
  return items;
}

/* ------------------------------------------------------------------ */
/* H-DELTA-REL / H-DELTA-ABS: one valid transfer, recorded with HAR    */
/* ------------------------------------------------------------------ */

const TRANSFER_ENDPOINT = /\/(api\/transfer|htmx\/transfer|_luxel\/event)$/;

/** The slot index of a zone in a compiled 0.6 manifest of the target's checkout. */
function addressOf(target, viewId, zoneId) {
  const manifest = JSON.parse(readFileSync(join(target.cwd ?? EXAMPLES, '03-luxel', 'manifests', `${viewId}.json`), 'utf8'));
  return (manifest.addresses ?? []).indexOf(zoneId);
}

async function deltaRun(browser, target, identity, harPath) {
  const server = serverFor(target);
  const pair = target.login === 'api' ? await loginApi(server.origin) : await loginVsa(server.origin);
  const [name, ...rest] = pair.split('=');
  const context = await browser.newContext({ recordHar: { path: harPath, content: 'embed', urlFilter: TRANSFER_ENDPOINT } });
  await context.addInitScript(instrument, PATTERNS.transfer);
  const page = await context.newPage();
  const net = await attachNetwork(context, page);
  await setSessionCookie(net, server.origin, name, rest.join('='));
  if (identity) await net.cdp.send('Network.setExtraHTTPHeaders', { headers: { 'Accept-Encoding': 'identity' } });
  try {
    await page.goto(server.origin + target.path);
    await waitLoaded(page, target);
    await fill(page, 'Delta', '1.00');
    net.reset();
    await step(page, target, 0, () => act(page, target));
    await quiet(net);
    const cdpEntry = net.snapshot().find((r) => TRANSFER_ENDPOINT.test(r.path) && r.method === 'POST');
    await context.close(); // writes the HAR
    const har = JSON.parse(readFileSync(harPath, 'utf8'));
    const entry = har.log.entries.find((e) => e.request.method === 'POST' && TRANSFER_ENDPOINT.test(new URL(e.request.url).pathname));
    const text = entry.response.content.encoding === 'base64' ? Buffer.from(entry.response.content.text, 'base64').toString('utf8') : (entry.response.content.text ?? '');
    let deltaOpsBytes = null;
    let balanceOpBytes = null;
    if (target.login === 'vsa') {
      const message = JSON.parse(text);
      if (Array.isArray(message)) {
        // VSA 0.6: [stateVersion, ops, extras?]; ops are [address, state] by the manifest's slot
        // index (ADR-016).
        const ops = message[1];
        deltaOpsBytes = Buffer.byteLength(JSON.stringify(ops));
        const balanceOp = ops.find((op) => op[0] === addressOf(target, 'secure-transfer', 'balance'));
        balanceOpBytes = balanceOp ? Buffer.byteLength(JSON.stringify(balanceOp)) : null;
      } else {
        // VSA 0.5 (Sprint 5 model): { delta: { ops: [{ op, zoneId, state }] } }.
        deltaOpsBytes = Buffer.byteLength(JSON.stringify(message.delta.ops));
        const balanceOp = message.delta.ops.find((op) => op.zoneId === 'balance');
        balanceOpBytes = balanceOp ? Buffer.byteLength(JSON.stringify(balanceOp)) : null;
      }
    }
    return {
      identity,
      status: entry.response.status,
      contentEncoding: entry.response.headers.find((h) => h.name.toLowerCase() === 'content-encoding')?.value ?? null,
      har: {
        responseHeadersSize: entry.response.headersSize,
        responseBodySize: entry.response.bodySize,
        responseTransferSize: entry.response._transferSize ?? null,
        responseContentSize: entry.response.content.size,
        requestHeadersSize: entry.request.headersSize,
        requestBodySize: entry.request.bodySize,
      },
      cdp: cdpEntry ? { resHeaders: cdpEntry.resHeaders, resBody: cdpEntry.resBody, decoded: cdpEntry.decoded, reqHeaders: cdpEntry.reqHeaders, reqBody: cdpEntry.reqBody } : null,
      responseWire: entry.response.headersSize + entry.response.bodySize,
      deltaOpsBytes,
      balanceOpBytes,
      bodyExcerpt: text.slice(0, 240),
    };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Statistics                                                          */
/* ------------------------------------------------------------------ */

function percentile(series, q) {
  const sorted = series.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}
const stat = (series) => ({ p50: percentile(series, 0.5), p95: percentile(series, 0.95), n: series.filter((v) => typeof v === 'number').length });

function summarizeLoads(samples) {
  const pick = (f) => stat(samples.map(f));
  return {
    ttfb: pick((s) => s.ttfb),
    fcp: pick((s) => s.fcp),
    fvp: pick((s) => s.fvp),
    lcp: pick((s) => s.lcp),
    interactive: pick((s) => s.interactive),
    cls: pick((s) => s.cls ?? null),
    paintFromTtfb: pick((s) => (s.fcp === null ? null : s.fcp - s.ttfb)),
    fvpFromTtfb: pick((s) => (s.fvp === null ? null : s.fvp - s.ttfb)),
    interactiveFromTtfb: pick((s) => (s.interactive === null ? null : s.interactive - s.ttfb)),
    requests: pick((s) => s.requests),
    networkRequests: pick((s) => s.networkRequests),
    wire: pick((s) => s.wire),
    responseWire: pick((s) => s.responseWire),
    appPayloadEncoded: pick((s) => s.appPayloadEncoded),
    appPayloadDecoded: pick((s) => s.appPayloadDecoded),
    httpOverhead: pick((s) => s.httpOverhead),
  };
}

/* ------------------------------------------------------------------ */
/* Run                                                                 */
/* ------------------------------------------------------------------ */

const git = (cmd) => {
  try {
    return execSync(cmd, { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
};

const CHROMIUM_ARGS = values['disable-gpu'] ? ['--disable-gpu'] : [];
const browser = await chromium.launch({ args: CHROMIUM_ARGS });
const results = { loads: {}, typical: {}, intensive: {}, delta: {}, inventory: {}, retries: [], deviceResets: [] };
const raw = { loads: {}, typical: {}, intensiveCold: {}, intensiveWarm: {} };
const started = Date.now();
try {
  for (const t of TARGETS) serverFor(t);
  await Promise.all([...servers.values()].map((s) => s.relay));
  await Promise.all([...servers.values()].map((s) => waitUp(s.origin)));
  console.log(`phase0 bench: series=${SERIES} runs=${RUNS} chromium=${browser.version()} targets=${TARGETS.length}`);

  const record = (t, run, { loads, typical, cold, warm, ops }) => {
    if (t.loadsOnly) {
      raw.loads[t.name] ??= [];
      raw.loads[t.name].push(loads);
      raw.ops ??= {};
      raw.ops[t.name] ??= [];
      raw.ops[t.name].push(ops);
      if (run === 0) results.inventory[t.name] = loads.cold.inventory;
      return;
    }
    for (const [bucket, value] of [
      ['loads', loads],
      ['typical', typical],
      ['intensiveCold', cold],
      ['intensiveWarm', warm],
    ]) {
      raw[bucket][t.name] ??= [];
      raw[bucket][t.name].push(value);
    }
    if (run === 0) results.inventory[t.name] = loads.cold.inventory;
  };
  // A failure names its target and run (the warm-up round prints nothing otherwise).
  const runTarget = (t, run) =>
    runTargetUnnamed(t, run).catch((error) => {
      throw new Error(`target "${t.name}", run ${run}: ${error.message}`);
    });
  const runTargetUnnamed = async (t, run) => (t.loadsOnly ? { loads: await scenarioLoads(browser, t, run === 0), ops: await scenarioOps(browser, t) } : {
    loads: await scenarioLoads(browser, t, run === 0),
    typical: await scenarioTypical(browser, t, run),
    cold: await scenarioIntensive(browser, t, false),
    warm: await scenarioIntensive(browser, t, true),
  });

  // Sprint 12 (rule 4: 20 runs per target): a run that throws (a page that never reached its ready
  // signal, a browser timeout) is tried again, at most twice; every discarded attempt is recorded in
  // results.retries with its error, never dropped silently. A third failure still stops the series.
  const runTargetRetrying = async (t, run) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await runTarget(t, run);
      } catch (error) {
        if (attempt >= 3) throw error;
        results.retries.push({ target: t.name, run, attempt, error: String(error.message).slice(0, 300) });
        process.stdout.write(`  retry ${t.name} run ${run + 1} (attempt ${attempt} failed: ${String(error.message).slice(0, 120)})\n`);
      }
    }
  };

  if (BYTES_ONLY) {
    // Servers in parallel; within one server (one user, one schema) everything is sequential.
    const groups = new Map();
    for (const t of TARGETS) {
      const key = `${t.impl}|${t.build ?? ''}`;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    await Promise.all(
      [...groups.values()].map(async (group) => {
        for (let run = 0; run < RUNS; run += 1) {
          for (const t of group) {
            record(t, run, await runTarget(t, run));
            process.stdout.write(`  bytes run ${run + 1}/${RUNS} ${t.name}\n`);
          }
        }
      }),
    );
  } else {
    // Warm-up (discarded), then interleaved runs.
    for (let run = -1; run < RUNS; run += 1) {
      for (const t of TARGETS) {
        const value = await runTargetRetrying(t, run);
        if (run < 0) continue;
        record(t, run, value);
        process.stdout.write(`  run ${run + 1}/${RUNS} ${t.name}: cold FVP ${value.loads.cold.fvp?.toFixed(0)} ms, ${value.loads.cold.wire} B; warm ${value.loads.warm.wire} B\n`);
      }
    }
  }

  for (const t of TARGETS) {
    const L = raw.loads[t.name];
    results.loads[t.name] = { cold: summarizeLoads(L.map((x) => x.cold)), warm: summarizeLoads(L.map((x) => x.warm)) };
    if (t.loadsOnly) {
      results.ops ??= {};
      const names = Object.keys(raw.ops[t.name][0] ?? {});
      results.ops[t.name] = Object.fromEntries(names.map((n) => [n, { wire: stat(raw.ops[t.name].map((r) => r[n].wire)), requests: stat(raw.ops[t.name].map((r) => r[n].requests)), ms: stat(raw.ops[t.name].map((r) => r[n].ms)) }]));
      continue;
    }
    const T = raw.typical[t.name];
    const latencyKeys = Object.keys(T[0].latency);
    results.typical[t.name] = {
      sessionWire: stat(T.map((x) => x.sessionWire)),
      sessionRequests: stat(T.map((x) => x.sessionRequests)),
      interactionWire: stat(T.map((x) => x.interactions.wire)),
      postRequests: stat(T.map((x) => x.postRequests)),
      inp: stat(T.map((x) => x.inp)),
      latency: Object.fromEntries(latencyKeys.map((k) => [k, stat(T.map((x) => x.latency[k]))])),
    };
    for (const [key, bucket] of [
      ['cold', raw.intensiveCold],
      ['warm', raw.intensiveWarm],
    ]) {
      const runs = bucket[t.name];
      results.intensive[t.name] ??= {};
      results.intensive[t.name][key] = {
        curve: Array.from({ length: UPDATES + 1 }, (_, n) => ({ n, ...stat(runs.map((r) => r.curve[n])) })),
        updateLatency: stat(runs.flatMap((r) => r.latencies)),
        bytesPerUpdate: stat(runs.map((r) => (r.curve[UPDATES] - r.curve[0]) / UPDATES)),
      };
    }
  }

  // H-DELTA-REL / H-DELTA-ABS (bytes do not depend on the network: local series only).
  if (SERIES === 'local' && !values['no-delta']) {
    const harDir = join(values.out, 'har');
    mkdirSync(harDir, { recursive: true });
    const deltaFor = async (t) => {
      const runs = [];
      for (const identity of [false, true]) {
        for (let i = 0; i < RUNS; i += 1) {
          const harPath = join(harDir, `${t.name.replace(/[^a-z0-9-]+/gi, '_')}${identity ? '-identity' : ''}-${i + 1}.har`);
          runs.push(await deltaRun(browser, t, identity, harPath));
        }
      }
      const of = (identity) => runs.filter((r) => r.identity === identity);
      results.delta[t.name] = {
        negotiated: { responseWire: stat(of(false).map((r) => r.responseWire)), contentEncoding: [...new Set(of(false).map((r) => r.contentEncoding))] },
        identity: { responseWire: stat(of(true).map((r) => r.responseWire)), contentEncoding: [...new Set(of(true).map((r) => r.contentEncoding))] },
        deltaOpsBytes: stat(runs.map((r) => r.deltaOpsBytes)),
        balanceOpBytes: stat(runs.map((r) => r.balanceOpBytes)),
        runs,
      };
      console.log(`  delta ${t.name}: response ${results.delta[t.name].negotiated.responseWire.p50} B (identity ${results.delta[t.name].identity.responseWire.p50} B)`);
    };
    const transferTargets = TARGETS.filter((x) => x.app === 'transfer' && !x.latency);
    // One transfer target per server, so the bytes-only series can run them in parallel.
    if (BYTES_ONLY) await Promise.all(transferTargets.map(deltaFor));
    else for (const t of transferTargets) await deltaFor(t);
  }
} finally {
  await browser.close();
  for (const child of children) child.kill();
  // The relays (data-latency targets) keep the event loop alive: close them.
  for (const s of servers.values()) if (s.relay) (await s.relay).close();
  // Drop the bench schemas.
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

const runtimeManifest = JSON.parse(readFileSync(join(ROOT, 'packages', 'runtime', 'dist', 'runtime-manifest.json'), 'utf8'));
const shell = (cmd) => {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};
let postgres = null;
try {
  const { default: pg } = await import('pg');
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  postgres = (await db.query('SELECT version()')).rows[0].version;
  await db.end();
} catch {}
const meta = {
  series: BYTES_ONLY ? 'bytes' : SERIES,
  bytesOnly: BYTES_ONLY ? 'bytes only: servers in parallel, timings in this file are NOT a measurement (contention)' : undefined,
  smoke: values.smoke ? 'HARNESS CHECK ONLY — not a measurement series' : undefined,
  date: new Date().toISOString(),
  durationMinutes: Number(((Date.now() - started) / 60_000).toFixed(1)),
  commit: git('git rev-parse HEAD'),
  dirty: (git('git status --porcelain') ?? '').length > 0,
  chromium: browser.version(),
  chromiumArgs: CHROMIUM_ARGS,
  postgres,
  s4Checkout: values.s4 ? { examples: values.s4, commit: shell(`git -C "${values.s4}" rev-parse HEAD`) } : undefined,
  s5Checkout: values.s5 ? { examples: values.s5, commit: shell(`git -C "${values.s5}" rev-parse HEAD`) } : undefined,
  // What else used the machine around the run (the official machine is shared).
  loadAverageAtEnd: (await import('node:os')).loadavg(),
  gpu: shell('nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader'),
  gpuProcesses: shell('nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader'),
  node: process.version,
  os: `${platform()} ${release()} ${arch()}`,
  cpu: `${cpus()[0]?.model ?? 'unknown'} ×${cpus().length}`,
  ramGiB: Math.round(totalmem() / 1024 ** 3),
  runs: RUNS,
  warmupRuns: 1,
  throttle: THROTTLE,
  updates: UPDATES,
  serverLatencies: { LOGIN_LATENCY_MS: 0, TRANSFER_LATENCY_MS: 0 },
  runtime: { modules: Object.fromEntries(Object.entries(runtimeManifest.modules ?? {}).map(([k, v]) => [k, v.file])) },
  percentiles: 'p50 and p95, nearest rank (with n = 5, p95 is the maximum)',
  targets: TARGETS.map(({ args, ...t }) => t),
};
mkdirSync(values.out, { recursive: true });
const SERIES_FILE = BYTES_ONLY ? 'bytes' : SERIES;
const jsonPath = join(values.out, `phase0-${SERIES_FILE}.json`);
if (BYTES_ONLY) {
  // H-INFO-MIN: bytes per session after 1, 5, 20 and 100 updates (cold and warm start).
  results.infoMin = Object.fromEntries(
    Object.entries(results.intensive).map(([name, r]) => [name, Object.fromEntries(['cold', 'warm'].map((k) => [k, Object.fromEntries(INFO_MIN_POINTS.map((n) => [`B(${n})`, r[k].curve[n]]))]))]),
  );
  // Timings measured under contention are not results: drop them from the summary.
  for (const r of Object.values(results.loads)) for (const k of ['cold', 'warm']) for (const m of ['ttfb', 'fcp', 'fvp', 'lcp', 'interactive', 'cls', 'paintFromTtfb', 'fvpFromTtfb', 'interactiveFromTtfb']) delete r[k][m];
  for (const r of Object.values(results.typical)) {
    delete r.inp;
    delete r.latency;
  }
  for (const r of Object.values(results.intensive)) for (const k of ['cold', 'warm']) delete r[k].updateLatency;
}
writeFileSync(jsonPath, JSON.stringify({ meta, results, raw: BYTES_ONLY ? undefined : raw }, null, 2));

// CSV: one row per (target, scenario, metric).
const rows = [['series', 'commit', 'target', 'app', 'build', 'informative', 'scenario', 'metric', 'p50', 'p95', 'n']];
const present = (s) => s && typeof s === 'object' && 'p50' in s;
const info = Object.fromEntries(TARGETS.map((t) => [t.name, t]));
const push = (target, scenario, metric, s) => {
  const t = info[target];
  if (!present(s)) return;
  rows.push([SERIES_FILE, meta.commit, target, t.app, t.build ?? '', t.informative ? 'yes' : 'no', scenario, metric, s.p50 ?? 'NOT MEASURED', s.p95 ?? 'NOT MEASURED', s.n]);
};
for (const [target, r] of Object.entries(results.loads)) for (const scenario of ['cold', 'warm']) for (const [m, s] of Object.entries(r[scenario])) push(target, scenario, m, s);
for (const [target, r] of Object.entries(results.typical)) {
  for (const m of ['sessionWire', 'sessionRequests', 'interactionWire', 'postRequests', 'inp']) push(target, 'typical', m, r[m]);
  for (const [k, s] of Object.entries(r.latency ?? {})) push(target, 'typical', `latency.${k}`, s);
}
for (const [target, r] of Object.entries(results.intensive)) {
  for (const scenario of ['cold', 'warm']) {
    for (const point of r[scenario].curve) push(target, `intensive-${scenario}`, `B(${point.n})`, point);
    push(target, `intensive-${scenario}`, 'bytesPerUpdate', r[scenario].bytesPerUpdate);
    push(target, `intensive-${scenario}`, 'updateLatency', r[scenario].updateLatency);
  }
}
for (const [target, r] of Object.entries(results.infoMin ?? {})) {
  for (const k of ['cold', 'warm']) for (const [m, point] of Object.entries(r[k])) push(target, `info-min-${k}`, m, point);
}
for (const [target, r] of Object.entries(results.delta)) {
  push(target, 'delta', 'responseWire.negotiated', r.negotiated.responseWire);
  push(target, 'delta', 'responseWire.identity', r.identity.responseWire);
  push(target, 'delta', 'deltaOpsBytes', r.deltaOpsBytes);
  push(target, 'delta', 'balanceOpBytes', r.balanceOpBytes);
}
const csv = rows.map((row) => row.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : v)).join(',')).join('\n');
writeFileSync(join(values.out, `phase0-${SERIES_FILE}.csv`), `${csv}\n`);
console.log(`wrote ${jsonPath} and phase0-${SERIES_FILE}.csv (${meta.durationMinutes} min, commit ${meta.commit}${meta.dirty ? ' + uncommitted changes' : ''})`);
if (!existsSync(join(values.out, 'README.md'))) {
  writeFileSync(
    join(values.out, 'README.md'),
    '# Phase 0 results\n\nWritten by `examples/bench/phase0.mjs` (`npm run bench:phase0`). Do not edit by hand.\nEach JSON carries its environment and the commit it was measured on (`meta`).\n',
  );
}
