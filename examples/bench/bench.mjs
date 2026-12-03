#!/usr/bin/env node
// Load-time benchmark, driven over the Chrome DevTools Protocol (bench/cdp.mjs).
//
//   node bench/bench.mjs --url v2-spa=http://localhost:9201 --url v2-astro=http://localhost:9202 \
//                        [--runs 10] [--throttle none|4g] [--pages /,/login] [--json results.json]
//
// For every target × page × scenario:
//   cold  a fresh browser context: empty cache, cookies set before the visit, new connection;
//   warm  a second load of the same page in that context (HTTP cache and connection reused).
// Runs are interleaved across targets (run 1 of every target, then run 2...) so drift
// on the machine affects all targets alike. One discarded warm-up per target × page.
//
// Sessions: v2 targets log in over HTTP (GET /api/session, POST /api/login with
// Origin + CSRF) and get the HttpOnly cookie set through CDP. v1 targets (no
// /api/session) get the v1 localStorage token injected before their scripts run.
//
// Measured in the page, from the browser's own timing entries:
//   TTFB (responseStart), FCP, LCP, TTI (window.__LUXEL_BENCH__, set by the app),
//   paint and TTI measured from TTFB, HTML/JS/CSS/API bytes (transfer + decoded), requests.
// A page that does not exist on a target (non-200, or redirected elsewhere) is NOT MEASURED.

import { writeFileSync } from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { parseArgs } from 'node:util';
import { launchChrome, loginOverHttp, openPage, sleep } from './cdp.mjs';

const { values } = parseArgs({
  options: {
    url: { type: 'string', multiple: true },
    runs: { type: 'string', default: '10' },
    throttle: { type: 'string', default: 'none' },
    pages: { type: 'string', default: '/login,/,/transactions-v1,/transactions-static,/transfer' },
    json: { type: 'string' },
    port: { type: 'string', default: '9333' },
  },
});

const targets = (values.url ?? []).map((spec, index) => {
  const at = spec.indexOf('=');
  const named = at > 0 && !spec.slice(0, at).includes('/');
  return { name: named ? spec.slice(0, at) : `target-${index + 1}`, origin: (named ? spec.slice(at + 1) : spec).replace(/\/$/, '') };
});
if (targets.length === 0) {
  console.error('usage: node bench/bench.mjs --url name=<origin> [--url name=<origin>] [--runs N] [--throttle none|4g]');
  process.exit(2);
}
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 5) throw new Error('--runs must be an integer ≥ 5');
const pages = values.pages.split(',').map((p) => p.trim()).filter(Boolean);

// Lighthouse "slow 4G" mobile preset: 150 ms RTT, 1.6 Mbps down, 750 kbps up, CPU ×4.
const THROTTLE = {
  none: null,
  '4g': { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, cpu: 4 },
};
const throttle = THROTTLE[/** @type {keyof typeof THROTTLE} */ (values.throttle)];
if (throttle === undefined) throw new Error(`unknown --throttle ${values.throttle}`);

// v1 stored a fake JWT in localStorage; its guards only checked for presence.
const V1_SESSION_SCRIPT = `
  localStorage.setItem('auth_token', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJiZW5jaCJ9.c2lnbmF0dXJl');
  localStorage.setItem('auth_user', JSON.stringify({ username: 'demo', displayName: 'Valeria Quispe' }));
`;

/* ------------------------------------------------------------------ */
/* In-page collection                                                  */
/* ------------------------------------------------------------------ */

// An element only that page has: a server that falls back to another page for an
// unknown path (v1 did) must not count as having it.
const PAGE_MARKERS = {
  '/login': '#username',
  '/': '[data-testid=dashboard]',
  '/transactions-v1': '[data-testid=transactions]',
  '/transactions-static': '[data-transactions-body]',
  '/transfer': '#amount',
};

const collect = (marker) => `new Promise((resolve) => {
  const nav = performance.getEntriesByType('navigation')[0];
  const status = nav && 'responseStatus' in nav ? nav.responseStatus : 200;
  if (status !== 200) return resolve({ status, path: location.pathname });
  let lcp = null;
  try {
    new PerformanceObserver((list) => {
      const entries = list.getEntries();
      lcp = entries[entries.length - 1].startTime;
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch {}
  const deadline = performance.now() + 15000;
  (function wait() {
    const app = window.__LUXEL_BENCH__;
    if (!app && performance.now() < deadline) return setTimeout(wait, 25);
    setTimeout(() => {
      const bytes = { html: { transfer: nav.transferSize, decoded: nav.decodedBodySize },
                      js: { transfer: 0, decoded: 0 }, css: { transfer: 0, decoded: 0 },
                      api: { transfer: 0, decoded: 0 }, other: { transfer: 0, decoded: 0 } };
      const resources = performance.getEntriesByType('resource');
      for (const r of resources) {
        const path = new URL(r.name).pathname;
        const kind = path.endsWith('.js') ? 'js' : path.endsWith('.css') ? 'css' : path.startsWith('/api/') ? 'api' : 'other';
        bytes[kind].transfer += r.transferSize;
        bytes[kind].decoded += r.decodedBodySize;
      }
      const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
      const found = ${JSON.stringify(marker)} === 'null' || !!document.querySelector(${JSON.stringify(marker)});
      resolve({ status, path: location.pathname, found, ttfb: nav.responseStart, fcp, lcp,
                tti: app ? app.timeToInteractiveMs : null, bytes, requests: resources.length + 1 });
    }, 250);
  })();
})`;

/** @param {Awaited<ReturnType<typeof openPage>>} page */
async function load(page, url, path) {
  await page.navigate(url);
  return page.evaluate(collect(PAGE_MARKERS[path] ?? 'null'));
}

const served = (sample, path) => sample.status === 200 && sample.path === path && sample.found !== false;

const authMode = new Map();

async function detectAuth(target) {
  if (!authMode.has(target.origin)) {
    // v1's SPA server answers any extension-less path with index.html (200), so
    // only a JSON answer means the v2 session API is there.
    const response = await fetch(`${target.origin}/api/session`).catch(() => null);
    const isJson = (response?.headers.get('content-type') ?? '').startsWith('application/json');
    authMode.set(target.origin, response?.status === 200 && isJson ? 'cookie' : 'localStorage');
  }
  return authMode.get(target.origin);
}

/** One cold + one warm load of target/page in a fresh context. */
async function measure(cdp, target, path) {
  const page = await openPage(cdp);
  try {
    if (throttle) {
      const { cpu, ...network } = throttle;
      await page.send('Network.emulateNetworkConditions', { offline: false, ...network });
      await page.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    }
    if (path !== '/login') {
      if ((await detectAuth(target)) === 'cookie') {
        const { name, value } = await loginOverHttp(target.origin);
        await page.setCookie({ name, value, url: target.origin, secure: true, httpOnly: true, sameSite: 'Strict' });
      } else {
        await page.send('Page.addScriptToEvaluateOnNewDocument', { source: V1_SESSION_SCRIPT });
      }
    }
    const url = target.origin + path;
    const cold = await load(page, url, path);
    const warm = served(cold, path) ? await load(page, url, path) : cold;
    return { cold, warm };
  } finally {
    await page.close();
  }
}

/* ------------------------------------------------------------------ */
/* Statistics + report                                                 */
/* ------------------------------------------------------------------ */

/** Nearest-rank percentile. */
function percentile(series, q) {
  const sorted = series.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

const METRICS = {
  ttfb: (s) => s.ttfb,
  fcp: (s) => s.fcp,
  lcp: (s) => s.lcp,
  tti: (s) => s.tti,
  paintFromTtfb: (s) => (s.fcp === null ? null : s.fcp - s.ttfb),
  ttiFromTtfb: (s) => (s.tti === null ? null : s.tti - s.ttfb),
  requests: (s) => s.requests,
};
for (const kind of ['html', 'js', 'css', 'api']) {
  for (const field of ['transfer', 'decoded']) {
    METRICS[`${kind}${field === 'transfer' ? 'Transfer' : 'Decoded'}Kb`] = (s) => s.bytes[kind][field] / 1024;
  }
}

function summarize(samples) {
  const summary = {};
  for (const [key, pick] of Object.entries(METRICS)) {
    const series = samples.map(pick);
    summary[key] = { p50: percentile(series, 0.5), p95: percentile(series, 0.95) };
  }
  return summary;
}

const fmt = (v, digits = 0) => (v === null || v === undefined ? 'n/a' : v.toFixed(digits));

/* ------------------------------------------------------------------ */
/* Run                                                                 */
/* ------------------------------------------------------------------ */

const cdp = await launchChrome({ port: Number(values.port) });
const results = [];
try {
  console.log(`runs=${runs} throttle=${values.throttle} chrome=${cdp.version}\n`);
  for (const path of pages) {
    const collected = new Map(targets.map((t) => [t.name, { cold: [], warm: [], skipped: null }]));
    for (const target of targets) {
      const warmup = await measure(cdp, target, path);
      if (!served(warmup.cold, path)) {
        collected.get(target.name).skipped =
          warmup.cold.found === false
            ? `page not served: ${warmup.cold.path} answered with another page`
            : `HTTP ${warmup.cold.status}, ended on ${warmup.cold.path}`;
      }
    }
    for (let run = 0; run < runs; run += 1) {
      for (const target of targets) {
        const bucket = collected.get(target.name);
        if (bucket.skipped) continue;
        const { cold, warm } = await measure(cdp, target, path);
        bucket.cold.push(cold);
        bucket.warm.push(warm);
      }
    }
    for (const target of targets) {
      const bucket = collected.get(target.name);
      for (const scenario of ['cold', 'warm']) {
        const base = { target: target.name, url: target.origin, path, scenario, throttle: values.throttle, auth: authMode.get(target.origin) ?? null };
        if (bucket.skipped) {
          results.push({ ...base, status: 'NOT MEASURED', reason: bucket.skipped });
          continue;
        }
        const samples = bucket[scenario];
        const missing = samples.filter((s) => s.tti === null).length;
        results.push({
          ...base,
          status: 'measured',
          n: samples.length,
          ...(missing ? { note: `${missing}/${samples.length} samples without TTI (app did not report)` } : {}),
          metrics: summarize(samples),
          samples,
        });
      }
    }
    for (const r of results.filter((x) => x.path === path)) {
      const label = `${r.target.padEnd(10)} ${path.padEnd(21)} ${r.scenario}`;
      if (r.status !== 'measured') {
        console.log(`${label}  NOT MEASURED (${r.reason})`);
        continue;
      }
      const m = r.metrics;
      console.log(
        `${label}  TTFB ${fmt(m.ttfb.p50)}/${fmt(m.ttfb.p95)} | FCP ${fmt(m.fcp.p50)}/${fmt(m.fcp.p95)} | ` +
          `TTI ${fmt(m.tti.p50)}/${fmt(m.tti.p95)} | from TTFB: paint ${fmt(m.paintFromTtfb.p50)}, TTI ${fmt(m.ttiFromTtfb.p50)} ms | ` +
          `JS ${fmt(m.jsTransferKb.p50, 1)}/${fmt(m.jsDecodedKb.p50, 1)} kB, HTML ${fmt(m.htmlTransferKb.p50, 1)}/${fmt(m.htmlDecodedKb.p50, 1)} kB, ` +
          `${fmt(m.requests.p50)} req${r.note ? `  [${r.note}]` : ''}`,
      );
    }
    console.log('');
  }
} finally {
  await cdp.close();
}

if (values.json) {
  const meta = {
    date: new Date().toISOString(),
    runs,
    throttle: values.throttle,
    pages,
    chrome: cdp.version,
    node: process.version,
    machine: `${platform()} ${release()} ${arch()}, ${cpus()[0]?.model ?? 'unknown CPU'} ×${cpus().length}`,
    targets,
    percentiles: 'p50 and p95, nearest rank',
  };
  writeFileSync(values.json, JSON.stringify({ meta, results }, null, 2));
  console.log(`wrote ${values.json}`);
}
