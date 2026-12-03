#!/usr/bin/env node
// Boot path of Luxel (Sprint 4, ADR-008): the cost of each step of a cold load, with and without
// preloads from the boot page. Series 4G + CPU ×4 (as docs/criteria.md's secondary series).
//
//   node bench/boot-path.mjs [--runs 5] [--out bench/results/sprint4/boot-path.json]
//
// Steps, from the browser's own timing entries (ms since navigation start, p50 of the runs):
//   document TTFB / end → runtime request start / end → manifest and state request start / end
//   → the runtime's `mounted` mark → first contentful paint. Plus how many state requests the
//   page made (a preload that is not consumed shows up as a second request).
import { spawn, execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const EXAMPLES = join(import.meta.dirname, '..');
const { values } = parseArgs({ options: { runs: { type: 'string', default: '5' }, out: { type: 'string', default: join(EXAMPLES, 'bench', 'results', 'sprint4', 'boot-path.json') } } });
const RUNS = Number(values.runs);
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const THROTTLE = { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };

function startHost(port, preload) {
  return spawn(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(port), DATABASE_URL, LUXEL_PG_SCHEMA: `boot_${port}_${Date.now().toString(36)}`, LUXEL_PG_POOL: '3', LUXEL_VIEW_KEYS: `b:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', LUXEL_BOOT_PRELOAD: preload ? '1' : '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

async function loginCookie(origin) {
  const first = await fetch(`${origin}/_luxel/view/login`);
  const anonymous = (first.headers.getSetCookie()[0] ?? '').split(';')[0];
  const state = await first.json();
  const r = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: anonymous, 'X-CSRF-Token': first.headers.get('x-luxel-csrf'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ vsa: state.vsa, type: 'EventRequest', viewId: 'login', eventId: randomBytes(16).toString('base64url'), event: 'session.login', stateVersion: state.stateVersion, viewToken: state.viewToken, payload: { username: 'demo', password: 'luxel-demo' } }),
  });
  return (r.headers.getSetCookie()[0] ?? '').split(';')[0];
}

const p50 = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return s.length ? s[Math.ceil(0.5 * s.length) - 1] : null;
};

const browser = await chromium.launch();
const results = {};
const hosts = [];
try {
  const configs = [
    { name: 'sequential (no preload)', port: 9871, preload: false },
    { name: 'preload runtime + manifest + state', port: 9872, preload: true },
  ];
  for (const c of configs) hosts.push(startHost(c.port, c.preload));
  await new Promise((r) => setTimeout(r, 2500));
  for (const variant of ['dom', 'visual']) {
    for (const c of configs) {
      const origin = `http://localhost:${c.port}`;
      const samples = [];
      for (let run = -1; run < RUNS; run += 1) {
        const [name, ...rest] = (await loginCookie(origin)).split('=');
        const context = await browser.newContext();
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setCookie', { name, value: rest.join('='), url: `${origin}/`, path: '/', secure: true, httpOnly: true, sameSite: 'Strict' });
        await cdp.send('Network.emulateNetworkConditions', { offline: false, ...THROTTLE });
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        const violations = [];
        page.on('console', (m) => m.type() === 'warning' && /preload/i.test(m.text()) && violations.push(m.text()));
        await page.goto(`${origin}/${variant}/secure-transfer`);
        await page.waitForFunction(() => performance.getEntriesByType('mark').some((m) => /mounted$/.test(m.name)), null, { timeout: 30_000 });
        await page.waitForTimeout(300);
        const t = await page.evaluate(() => {
          const nav = performance.getEntriesByType('navigation')[0];
          const res = performance.getEntriesByType('resource');
          const find = (re) => res.filter((r) => re.test(new URL(r.name).pathname));
          const one = (re) => find(re)[0] ?? null;
          const runtime = one(/\/_luxel\/r\//);
          const manifest = one(/\/_luxel\/m\//);
          const states = find(/\/_luxel\/view\//);
          return {
            ttfb: nav.responseStart,
            documentEnd: nav.responseEnd,
            runtimeStart: runtime?.startTime ?? null,
            runtimeEnd: runtime?.responseEnd ?? null,
            manifestStart: manifest?.startTime ?? null,
            manifestEnd: manifest?.responseEnd ?? null,
            stateStart: states[0]?.startTime ?? null,
            stateEnd: states[0]?.responseEnd ?? null,
            stateRequests: states.length,
            mounted: performance.getEntriesByType('mark').find((m) => /mounted$/.test(m.name))?.startTime ?? null,
            fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
          };
        });
        t.preloadWarnings = violations;
        await context.close();
        if (run >= 0) samples.push(t);
      }
      const keys = Object.keys(samples[0]).filter((k) => k !== 'preloadWarnings');
      results[`${variant} | ${c.name}`] = { p50: Object.fromEntries(keys.map((k) => [k, p50(samples.map((s) => s[k]))])), preloadWarnings: [...new Set(samples.flatMap((s) => s.preloadWarnings))], samples };
      console.log(variant, c.name, JSON.stringify(results[`${variant} | ${c.name}`].p50));
    }
  }
} finally {
  await browser.close();
  for (const h of hosts) h.kill();
}
const meta = { date: new Date().toISOString(), commit: execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim(), dirty: execSync('git status --porcelain', { encoding: 'utf8' }).trim().length > 0, runs: RUNS, throttle: { ...THROTTLE, cpu: 4 }, chromium: browser.version() };
mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, JSON.stringify({ meta, results }, null, 2));
console.log(`wrote ${values.out}`);
