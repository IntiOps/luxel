#!/usr/bin/env node
// Reads bench/results/phase0/phase0-{local,4g}.json and writes the derived tables
// the Phase 0 report quotes (phase0-summary.json + phase0-summary.md). Nothing is
// measured here: every number is computed from the measured JSON.
//
//   node bench/phase0-summary.mjs [--dir bench/results/phase0]

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const EXAMPLES = join(import.meta.dirname, '..');
const { values } = parseArgs({ options: { dir: { type: 'string', default: join(EXAMPLES, 'bench', 'results', 'phase0') } } });
const load = (series) => {
  const p = join(values.dir, `phase0-${series}.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
};
const local = load('local');
const fourG = load('4g');
if (!local) throw new Error('phase0-local.json not found');

const OFFICIAL_TRANSFER = ['01-react-spa', '02-react-astro', '04-vanilla', '05-htmx', '03-luxel-dom', '03-luxel-visual', '03-luxel-visual-pure'];
const DEVICE = ['03-luxel-dom device-panel', '03-luxel-visual device-panel', '03-luxel-visual-pure device-panel'];
const out = { commits: { local: local.meta.commit, '4g': fourG?.meta.commit ?? null }, dirty: { local: local.meta.dirty, '4g': fourG?.meta.dirty ?? null } };
const md = [];
const f = (v, d = 0) => (v === null || v === undefined ? 'NOT MEASURED' : Number(v).toFixed(d));
const kb = (v) => (v === null || v === undefined ? 'NOT MEASURED' : (v / 1024).toFixed(1));

/* ── load tables ──────────────────────────────────────────────────── */

function loadTable(data, series, targets) {
  md.push(`\n### Loads (${series}; p50 / p95 in ms; bytes p50 in KiB)\n`);
  md.push('| Target | scenario | TTFB | FCP | FVP | interactive | paint from TTFB | FVP from TTFB | interactive from TTFB | requests | wire KiB | app payload KiB (encoded) | HTTP overhead KiB |');
  md.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const t of targets) {
    const r = data.results.loads[t];
    if (!r) continue;
    for (const s of ['cold', 'warm']) {
      const m = r[s];
      const pp = (x) => `${f(x.p50)} / ${f(x.p95)}`;
      md.push(`| ${t} | ${s} | ${pp(m.ttfb)} | ${pp(m.fcp)} | ${pp(m.fvp)} | ${pp(m.interactive)} | ${pp(m.paintFromTtfb)} | ${pp(m.fvpFromTtfb)} | ${pp(m.interactiveFromTtfb)} | ${f(m.requests.p50)} | ${kb(m.wire.p50)} | ${kb(m.appPayloadEncoded.p50)} | ${kb(m.httpOverhead.p50)} |`);
    }
  }
}

function sessionTable(data, series, targets) {
  md.push(`\n### Typical session (${series}; p50 / p95)\n`);
  if (targets.some((t) => t.startsWith('03-luxel') && !t.includes('device-panel'))) {
    md.push(
      '> **Invalid values:** for 03-luxel on Scenario A, the `duplicate` latency (and every intensive-session update after the first) is NOT a valid latency. The runtime repaints the previous server-side confirmation while the new event is in flight (finding F6 in docs/phase0-report.md), and the harness detects that stale text as the result. The first valid transfer is not affected.\n',
    );
  }
  md.push('| Target | session wire KiB | requests | POST requests | INP ms | latency per action (input → result frame), ms p50 |');
  md.push('|---|---|---|---|---|---|');
  for (const t of targets) {
    const r = data.results.typical[t];
    if (!r) continue;
    const lat = Object.entries(r.latency).map(([k, v]) => `${k} ${f(v.p50)}`).join(', ');
    md.push(`| ${t} | ${kb(r.sessionWire.p50)} / ${kb(r.sessionWire.p95)} | ${f(r.sessionRequests.p50)} | ${f(r.postRequests.p50)} | ${f(r.inp.p50)} / ${f(r.inp.p95)} | ${lat} |`);
  }
}

/* ── H-AMORTIZATION ───────────────────────────────────────────────── */

function amortization(data, series) {
  const res = {};
  const htmx = data.results.intensive['05-htmx'];
  if (!htmx) return res;
  md.push(`\n### H-AMORTIZATION, Scenario A (${series}): B(n) = bytes on the wire per session after n transfers (p50, both directions)\n`);
  for (const scenario of ['warm', 'cold']) {
    const H = htmx[scenario].curve.map((p) => p.p50);
    md.push(`\n**${scenario}** — B(0), B(1), B(5), B(10), B(20) in bytes; bytes per update; where Luxel − HTMX changes sign\n`);
    md.push('| Target | B(0) | B(1) | B(5) | B(10) | B(20) | bytes / update | Luxel − HTMX at n = 0 / 20 | sign changes (n) |');
    md.push('|---|---|---|---|---|---|---|---|---|');
    for (const t of OFFICIAL_TRANSFER) {
      const r = data.results.intensive[t];
      if (!r) continue;
      const B = r[scenario].curve.map((p) => p.p50);
      const diff = B.map((b, n) => b - H[n]);
      const changes = [];
      for (let n = 1; n < diff.length; n += 1) if (Math.sign(diff[n]) !== Math.sign(diff[n - 1])) changes.push(n);
      res[`${t}|${scenario}`] = { B, diff, changes, bytesPerUpdate: r[scenario].bytesPerUpdate.p50 };
      md.push(
        `| ${t} | ${B[0]} | ${B[1]} | ${B[5]} | ${B[10]} | ${B[20]} | ${f(r[scenario].bytesPerUpdate.p50)} | ${t === '05-htmx' ? '—' : `${diff[0]} / ${diff[20]}`} | ${t === '05-htmx' ? '—' : changes.length ? changes.join(', ') : 'none'} |`,
      );
    }
  }
  md.push('\nD-mini (no HTMX device panel exists in Phase 0, so there is no comparison):\n');
  md.push('| Target | warm B(0) | warm B(20) | warm bytes / update | cold B(0) | cold B(20) |');
  md.push('|---|---|---|---|---|---|');
  for (const t of DEVICE) {
    const r = data.results.intensive[t];
    if (!r) continue;
    md.push(`| ${t} | ${r.warm.curve[0].p50} | ${r.warm.curve[20].p50} | ${f(r.warm.bytesPerUpdate.p50)} | ${r.cold.curve[0].p50} | ${r.cold.curve[20].p50} |`);
  }
  return res;
}

/* ── H-DELTA ──────────────────────────────────────────────────────── */

function delta(data) {
  const res = {};
  md.push('\n### H-DELTA-REL / H-DELTA-ABS: the response to one valid transfer (HAR, local series, p50 of 5 runs)\n');
  md.push('| Target | response on the wire, negotiated encoding (B) | encoding | headers / body (B, run 1) | response with Accept-Encoding: identity (B) | delta ops array (B) | balance op only (B) |');
  md.push('|---|---|---|---|---|---|---|');
  for (const t of OFFICIAL_TRANSFER) {
    const r = data.results.delta[t];
    if (!r) continue;
    const first = r.runs.find((x) => !x.identity);
    res[t] = { negotiated: r.negotiated.responseWire.p50, identity: r.identity.responseWire.p50, deltaOps: r.deltaOpsBytes.p50, balanceOp: r.balanceOpBytes.p50, encoding: r.negotiated.contentEncoding };
    md.push(
      `| ${t} | ${r.negotiated.responseWire.p50} | ${r.negotiated.contentEncoding.join(', ') || 'none'} | ${first.har.responseHeadersSize} / ${first.har.responseBodySize} | ${r.identity.responseWire.p50} | ${r.deltaOpsBytes.p50 ?? '—'} | ${r.balanceOpBytes.p50 ?? '—'} |`,
    );
  }
  const htmx = res['05-htmx'];
  if (htmx) {
    md.push('\nLuxel against HTMX (transferred size, the basis of the verdict): (Luxel − HTMX) / HTMX\n');
    for (const t of ['03-luxel-dom', '03-luxel-visual', '03-luxel-visual-pure']) {
      if (!res[t]) continue;
      res[t].vsHtmx = (res[t].negotiated - htmx.negotiated) / htmx.negotiated;
      res[t].vsHtmxIdentity = (res[t].identity - htmx.identity) / htmx.identity;
      md.push(`- ${t}: ${(res[t].vsHtmx * 100).toFixed(1)} % (identity: ${(res[t].vsHtmxIdentity * 100).toFixed(1)} %)`);
    }
  }
  return res;
}

/* ── ASEF / IEC ───────────────────────────────────────────────────── */

function asef(data) {
  // Portfolio = the apps of the lab. The three Luxel variants are renderer choices of one
  // app, not three apps; the device panel is a second app.
  const apps = {
    '01-react-spa · transfer': ['01-react-spa'],
    '02-react-astro · transfer': ['02-react-astro'],
    '04-vanilla · transfer': ['04-vanilla'],
    '05-htmx · transfer': ['05-htmx'],
    '03-luxel · secure-transfer': ['03-luxel-dom', '03-luxel-visual', '03-luxel-visual-pure'],
    '03-luxel · device-panel': DEVICE,
  };
  const execs = {};
  for (const [app, targets] of Object.entries(apps)) {
    if (!targets.some((t) => data.results.inventory[t])) continue; // not measured in this file
    const map = new Map();
    for (const t of targets) for (const item of data.results.inventory[t] ?? []) map.set(item.sha256, item);
    execs[app] = [...map.values()];
  }
  const htmxPackage = join(EXAMPLES, 'node_modules', 'htmx.org', 'dist', 'htmx.min.js');
  const htmxHash = existsSync(htmxPackage) ? createHash('sha256').update(readFileSync(htmxPackage)).digest('hex') : null;
  const res = {};
  md.push('\n### ASEF and executable inventory (cold load of each page; decoded bytes)\n');
  md.push('Portfolio P = the six apps of the lab. ASEF(a) = executables of app a whose hash no other app of P loads.\n');
  md.push('| App | executables (external + inline) | total bytes | ASEF (bytes) | shared with another app | unmodified published library |');
  md.push('|---|---|---|---|---|---|');
  for (const [app, items] of Object.entries(execs)) {
    const others = new Set(Object.entries(execs).filter(([a]) => a !== app).flatMap(([, list]) => list.map((i) => i.sha256)));
    const total = items.reduce((n, i) => n + i.decoded, 0);
    const specific = items.filter((i) => !others.has(i.sha256));
    const value = specific.reduce((n, i) => n + i.decoded, 0);
    const library = items.filter((i) => i.sha256 === htmxHash).map((i) => `${i.path} (${i.decoded} B, = htmx.org npm file)`);
    res[app] = { executables: items.map((i) => ({ kind: i.kind, path: i.path, bytes: i.decoded, sha256: i.sha256 })), total, asef: value, publishedLibrary: library };
    md.push(
      `| ${app} | ${items.length} (${items.filter((i) => i.kind === 'inline').length} inline) | ${total} | **${value}** | ${items.filter((i) => others.has(i.sha256)).map((i) => i.path).join(', ') || '—'} | ${library.join(', ') || '—'} |`,
    );
  }
  const all = new Map();
  for (const items of Object.values(execs)) for (const i of items) all.set(i.sha256, i);
  const iec = { artifacts: all.size, bytes: [...all.values()].reduce((n, i) => n + i.decoded, 0) };
  md.push(`\nIEC (distinct executables in P): ${iec.artifacts} artifacts, ${iec.bytes} bytes.`);
  return { apps: res, iec };
}

md.push(`# Phase 0 — derived tables\n\nSource: phase0-local.json (commit ${local.meta.commit}${local.meta.dirty ? ', dirty' : ''}, ${local.meta.date})${fourG ? ` and phase0-4g.json (commit ${fourG.meta.commit}${fourG.meta.dirty ? ', dirty' : ''}, ${fourG.meta.date})` : ''}. Chromium ${local.meta.chromium}, Node ${local.meta.node}, ${local.meta.os}, ${local.meta.cpu}, ${local.meta.ramGiB} GiB. ${local.meta.runs} runs per case (+${local.meta.warmupRuns} discarded warm-up), ${local.meta.percentiles}.`);
for (const [series, data] of [
  ['local', local],
  ['4g', fourG],
]) {
  if (!data) continue;
  md.push(`\n## Series ${series}\n`);
  md.push('\n#### Scenario A (/secure-transfer)');
  loadTable(data, series, OFFICIAL_TRANSFER);
  sessionTable(data, series, OFFICIAL_TRANSFER);
  md.push('\n#### D-mini (/device-panel)');
  loadTable(data, series, DEVICE);
  sessionTable(data, series, DEVICE);
  const informative = Object.keys(data.results.loads).filter((t) => t.includes(' build]'));
  if (informative.length) {
    md.push('\n#### Informative: DOM-only and Canvas-only runtime builds (not used for verdicts)');
    loadTable(data, series, informative);
    sessionTable(data, series, informative);
  }
  out[`amortization_${series}`] = amortization(data, series);
}
out.delta = delta(local);
out.asef = asef(local);
writeFileSync(join(values.dir, 'phase0-summary.json'), JSON.stringify(out, null, 2));
writeFileSync(join(values.dir, 'phase0-summary.md'), `${md.join('\n')}\n`);
console.log(`wrote ${join(values.dir, 'phase0-summary.md')}`);
