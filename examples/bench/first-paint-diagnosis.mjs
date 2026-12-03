// Sprint 8, Step 1 (informative): why does the HTMX CSS control paint Scenario A before Luxel DOM?
//
// Replay ablation. The real documents of 05-htmx-css /secure-transfer and Luxel DOM
// /dom/secure-transfer are captured once from running servers (exact bytes and headers), with their
// subresources. A replay server then serves them, and variants that change ONE thing each, with the
// same compression (Brotli q4, the lab's rule) and a Content-Length, so the server's own time is out
// of the picture. Every variant is loaded cold (new browser context) under 4G + CPU ×4 and its FVP
// is taken the way phase0.mjs takes it: the start of the first frame that shows the balance.
//
//   node bench/first-paint-diagnosis.mjs --htmx http://localhost:9811 --luxel http://localhost:9812 \
//        [--runs 15] [--out bench/results/sprint8/first-paint-diagnosis.json]
//
// Both servers must be running (05-htmx-css and the Luxel host); the script logs in to each.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants as zlib } from 'node:zlib';
import { chromium } from '@playwright/test';
import { loginLuxel } from './luxel-login.mjs';

const { values } = parseArgs({
  options: {
    htmx: { type: 'string', default: 'http://localhost:9811' },
    luxel: { type: 'string', default: 'http://localhost:9812' },
    runs: { type: 'string', default: '15' },
    out: { type: 'string' },
    'disable-gpu': { type: 'boolean', default: false },
    port: { type: 'string', default: '9830' },
    // Start each cold load from a page of another site (127.0.0.1 vs localhost), as a link would.
    'from-cross-site': { type: 'boolean', default: false },
    only: { type: 'string' },
  },
});
const RUNS = Number(values.runs);
const THROTTLE = { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };

/* ── capture ── */
const cookiePair = (r) => (r.headers.getSetCookie()[0] ?? '').split(';')[0];
async function loginApi(origin) {
  const first = await fetch(`${origin}/api/session`);
  const { csrfToken } = await first.json();
  const r = await fetch(`${origin}/api/login`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookiePair(first), 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }),
  });
  return cookiePair(r) || cookiePair(first);
}
const DROP = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'date', 'etag', 'last-modified']);
async function capture(url, cookie) {
  const r = await fetch(url, { headers: cookie ? { Cookie: cookie } : {} });
  if (r.status !== 200) throw new Error(`${url}: HTTP ${r.status}`);
  const headers = Object.fromEntries([...r.headers].filter(([k]) => !DROP.has(k)));
  return { body: Buffer.from(await r.arrayBuffer()), headers };
}

const htmxDoc = await capture(`${values.htmx}/secure-transfer`, await loginApi(values.htmx));
const luxelDoc = await capture(`${values.luxel}/dom/secure-transfer`, await loginLuxel(values.luxel));
const files = new Map();
for (const [origin, doc] of [[values.htmx, htmxDoc], [values.luxel, luxelDoc]]) {
  for (const [, path] of doc.body.toString('utf8').matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    if (!files.has(path)) files.set(path, await capture(origin + path));
  }
}

/* ── variants: one change each ── */
const text = (doc) => doc.body.toString('utf8');
const without = (headers, ...names) => Object.fromEntries(Object.entries(headers).filter(([k]) => !names.includes(k)));
const luxelNoCoop = without(luxelDoc.headers, 'cross-origin-opener-policy');
const luxelContentOnly = text(luxelDoc)
  .replace(/<script type="application\/json" id="luxel-resume">[^<]*<\/script>/, '')
  .replace(/<link rel="preload"[^>]*>/, '')
  .replace(/<script type="module"[^>]*><\/script>/, '');
const VARIANTS = {
  'htmx-control': { body: text(htmxDoc), headers: htmxDoc.headers, note: '05-htmx-css as captured' },
  'htmx-control + COOP': { body: text(htmxDoc), headers: { ...htmxDoc.headers, 'cross-origin-opener-policy': 'same-origin' }, note: 'the HTMX page with Luxel\'s COOP header' },
  'luxel-dom': { body: text(luxelDoc), headers: luxelDoc.headers, note: 'Luxel DOM as captured' },
  'luxel-dom − COOP': { body: text(luxelDoc), headers: luxelNoCoop, note: 'without Cross-Origin-Opener-Policy' },
  'luxel-dom − COOP − resume/runtime': { body: luxelContentOnly, headers: luxelNoCoop, note: 'also without the resume block, the manifest preload and the module script' },
  'luxel-dom − COOP − resume block': { body: text(luxelDoc).replace(/<script type="application\/json" id="luxel-resume">[^<]*<\/script>/, ''), headers: luxelNoCoop, note: 'without COOP and the resume block only' },
  'luxel-dom − COOP − preload': { body: text(luxelDoc).replace(/<link rel="preload"[^>]*>/, ''), headers: luxelNoCoop, note: 'without COOP and the manifest preload only' },
  'luxel-dom − COOP − module script': { body: text(luxelDoc).replace(/<script type="module"[^>]*><\/script>/, ''), headers: luxelNoCoop, note: 'without COOP and the module script only' },
  'luxel-dom − COOP − resume block + padding': { body: text(luxelDoc).replace(/<script type="application\/json" id="luxel-resume">[^<]*<\/script>/, `<!--${randomBytes(90).toString('base64')}-->`), headers: luxelNoCoop, note: 'the resume block replaced by an incompressible HTML comment of about its encoded size (bytes, not a script element)' },
  'luxel-dom − COOP, resume block after the runtime': { body: text(luxelDoc).replace(/(<script type="application\/json" id="luxel-resume">[^<]*<\/script>)([\s\S]*?)(<\/body>)/, (_m, block, rest, end) => `${rest}${block}${end}`).replace(/(<script type="application\/json" id="luxel-resume">[^<]*<\/script>)<\/div>/, '</div>'), headers: luxelNoCoop, note: 'the resume block moved to the very end of the body' },
  'luxel-dom − COOP, minified': { body: text(luxelDoc).replace(/>\s+</g, '><'), headers: luxelNoCoop, note: 'also without the whitespace between tags' },
  'luxel-dom with HTMX headers': { body: text(luxelDoc), headers: { ...htmxDoc.headers, 'content-security-policy': luxelDoc.headers['content-security-policy'] }, note: 'every header from the HTMX page except its CSP' },
};

/* ── replay server ── */
const br = (buffer) => brotliCompressSync(buffer, { params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } });
const pages = new Map(Object.entries(VARIANTS).map(([name, v], i) => [`/v${i}`, { name, ...v, encoded: br(Buffer.from(v.body)) }]));
const compressed = new Map([...files].map(([path, f]) => [path, { ...f, encoded: br(f.body) }]));
const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  const page = pages.get(path);
  const file = page ?? compressed.get(path);
  if (path === '/start') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><title>start</title><p>start</p>');
  if (!file) return res.writeHead(404).end();
  res.writeHead(200, { ...file.headers, 'Content-Encoding': 'br', 'Content-Length': String(file.encoded.length) });
  res.end(file.encoded);
});
await new Promise((done) => server.listen(Number(values.port), done));
const origin = `http://localhost:${values.port}`;

/* ── measure ── */
function instrument() {
  const b = (window.__diag = { fvp: null });
  const raf = window.requestAnimationFrame.bind(window);
  const re = /\$\d{1,3}(,\d{3})*\.\d{2}/;
  new MutationObserver((list) => {
    if (b.fvp !== null) return;
    for (const m of list) for (const n of m.addedNodes) if (re.test(n.textContent ?? '')) raf((ts) => { if (b.fvp === null) b.fvp = ts; });
  }).observe(document, { subtree: true, childList: true });
}
const browser = await chromium.launch({ args: values['disable-gpu'] ? ['--disable-gpu'] : [] });
const samples = Object.fromEntries(Object.keys(VARIANTS).map((n) => [n, []]));
for (let run = 0; run < RUNS + 1; run += 1) {
  for (const [path, page] of [...pages].filter(([, p]) => !values.only || values.only.split(',').includes(p.name)).sort(() => (run % 2 ? 1 : -1))) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
    await context.addInitScript(instrument);
    const tab = await context.newPage();
    const cdp = await context.newCDPSession(tab);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, ...THROTTLE });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    if (values['from-cross-site']) await tab.goto(`http://127.0.0.1:${values.port}/start`);
    await tab.goto(origin + path);
    await tab.waitForFunction(() => window.__diag.fvp !== null, null, { timeout: 15_000 });
    const t = await tab.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
      return { ttfb: nav.responseStart, responseEnd: nav.responseEnd, fcp, fvp: window.__diag.fvp };
    });
    if (run > 0) samples[page.name].push(t); // run 0 is a warm-up
    await context.close();
  }
}
await browser.close();
server.close();

const p50 = (xs) => {
  const s = xs.filter((x) => x !== null).sort((a, b) => a - b);
  return s.length ? s[Math.ceil(s.length / 2) - 1] : null;
};
const rows = Object.entries(samples).filter(([, list]) => list.length).map(([name, list]) => ({
  name,
  note: VARIANTS[name].note,
  encodedBytes: [...pages.values()].find((p) => p.name === name).encoded.length,
  ttfb: p50(list.map((s) => s.ttfb)),
  responseEnd: p50(list.map((s) => s.responseEnd)),
  fcp: p50(list.map((s) => s.fcp)),
  fvp: p50(list.map((s) => s.fvp)),
  fvpFromResponseEnd: p50(list.map((s) => s.fvp - s.responseEnd)),
}));
console.log('| Variant | Encoded B | TTFB | response end | FCP | FVP | FVP − response end |');
console.log('|---|---:|---:|---:|---:|---:|---:|');
for (const r of rows) console.log(`| ${r.name} | ${r.encodedBytes} | ${r.ttfb.toFixed(1)} | ${r.responseEnd.toFixed(1)} | ${r.fcp?.toFixed(1)} | ${r.fvp.toFixed(1)} | ${r.fvpFromResponseEnd.toFixed(1)} |`);
if (values.out) {
  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, JSON.stringify({ meta: { runs: RUNS, throttle: { ...THROTTLE, cpu: 4 }, chromium: browser.version?.() ?? null, date: new Date().toISOString() }, rows, samples }, null, 1));
}
