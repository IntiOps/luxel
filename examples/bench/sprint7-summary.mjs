#!/usr/bin/env node
// Sprint 7: derived tables and the measured verdicts from bench/results/sprint7/ (phase0-bytes,
// phase0-local, phase0-4g, critical-path/, server-cost), all from one execution on the official
// machine (the benchmark machine). Which number decides each criterion was fixed before measuring
// (ADR-029 §4, docs/criteria-phase1d.md). Nothing is measured here; a missing input gives
// NOT MEASURED, never a guess.
//
//   node bench/sprint7-summary.mjs [<results dir>]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.argv[2] ?? join(import.meta.dirname, 'results', 'sprint7');
const load = (file) => (existsSync(join(DIR, file)) ? JSON.parse(readFileSync(join(DIR, file), 'utf8')) : null);
const runs = { bytes: load('phase0-bytes.json'), local: load('phase0-local.json'), '4g': load('phase0-4g.json') };
const cp = load('critical-path/critical-path.json');
const cost = load('server-cost.json');
const NM = 'NOT MEASURED';

// Step 1: the CSS control variants (CSS pruned per page, inlined when ≤ 4 096 B, ADR-023).
const CONTROLS = ['02-react-astro-css', '05-htmx-css', '04-vanilla-css'];
const A = ['01-react-spa', '02-react-astro', '02-react-astro-css', '04-vanilla', '04-vanilla-css', '05-htmx', '05-htmx-css', '03-aegis-dom', '03-aegis-visual', '03-aegis-visual-pure'];
const D = ['05-htmx device-panel', '05-htmx-css device-panel', '03-aegis-dom device-panel', '03-aegis-visual device-panel', '03-aegis-visual-pure device-panel'];
const VIEWS = ['03-aegis-dom guide', '03-aegis-dom agencies', '03-aegis-dom cobranza'];
const LABEL = (t) =>
  t
    .replace(/^03-aegis-dom (guide|agencies|cobranza)$/, '03 DOM $1')
    .replace(/^03-aegis-dom( device-panel)?$/, '03 DOM')
    .replace(/^03-aegis-visual-pure( device-panel)?$/, '03 Pure')
    .replace(/^03-aegis-visual( device-panel)?$/, '03 Visual')
    .replace(/-css( device-panel)?$/, ' (CSS control)')
    .replace(' device-panel', '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const r0 = (v) => (num(v) === null ? NM : String(Math.round(v)));
const r2 = (v) => (num(v) === null ? NM : v.toFixed(2));
const kib = (v) => (num(v) === null ? NM : (v / 1024).toFixed(1));
const p50 = (s) => num(s?.p50);

const TIMING = [
  ['cold FCP (ms)', (d, t) => d.results.loads[t]?.cold.fcp, r0],
  ['cold FVP (ms)', (d, t) => d.results.loads[t]?.cold.fvp, r0],
  ['cold interactive from TTFB (ms)', (d, t) => d.results.loads[t]?.cold.interactiveFromTtfb, r0],
  ['warm FVP (ms)', (d, t) => d.results.loads[t]?.warm.fvp, r0],
  ['cold load (KiB)', (d, t) => d.results.loads[t]?.cold.wire, kib],
  ['valid action latency (ms)', (d, t) => d.results.typical[t]?.latency?.valid, r0],
  ['update latency, intensive warm (ms)', (d, t) => d.results.intensive[t]?.warm.updateLatency, r0],
  ['INP (ms)', (d, t) => d.results.typical[t]?.inp, r0],
];
const BYTES = [
  ['cold load (KiB)', (d, t) => d.results.loads[t]?.cold.wire, kib],
  ['warm load (KiB)', (d, t) => d.results.loads[t]?.warm.wire, kib],
  ['typical session (KiB)', (d, t) => d.results.typical[t]?.sessionWire, kib],
  ['bytes per update, warm (B)', (d, t) => d.results.intensive[t]?.warm.bytesPerUpdate, r0],
  ['bytes per update, cold (B)', (d, t) => d.results.intensive[t]?.cold.bytesPerUpdate, r0],
  ['transfer response on the wire (B, HAR)', (d, t) => d.results.delta?.[t]?.negotiated.responseWire, r0],
];

const md = ['# Sprint 7 — measured results (the benchmark machine)', '', 'Derived by `examples/bench/sprint7-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.', ''];
const out = { criteria: {}, tables: {} };

function table(title, data, targets, metrics) {
  md.push(`## ${title}`, '');
  if (!data) {
    md.push(`${NM}.`, '');
    return;
  }
  const present = targets.filter((t) => data.results.loads[t]);
  md.push(`| Metric | ${present.map(LABEL).join(' | ')} |`, `|---|${present.map(() => '---:').join('|')}|`);
  for (const [name, get, fmt] of metrics) {
    md.push(`| ${name} | ${present.map((t) => { const s = get(data, t); return s ? `${fmt(s.p50)}${num(s.p95) !== null && num(s.p50) !== null && Math.round(s.p95) !== Math.round(s.p50) ? ` (${fmt(s.p95)})` : ''}` : NM; }).join(' | ')} |`);
  }
  md.push('');
}

table('Scenario A — 4G + CPU ×4 (timing series)', runs['4g'], A, TIMING);
table('Scenario A — local (timing series)', runs.local, A, TIMING);
table('Scenario A — bytes (bytes-only series)', runs.bytes, A, BYTES);
table('D-mini — 4G + CPU ×4 (timing series)', runs['4g'], D, TIMING);
table('D-mini — local (timing series)', runs.local, D, TIMING);
table('D-mini — bytes (bytes-only series)', runs.bytes, D, BYTES);
const VIEW_LOADS = TIMING.filter(([name]) => /cold FCP|cold FVP|interactive|warm FVP|cold load/.test(name)).concat([['warm load (KiB)', (d, t) => d.results.loads[t]?.warm.wire, kib]]);
table('Sprint 7 views (Aegis DOM) — 4G + CPU ×4 (timing series)', runs['4g'], VIEWS, VIEW_LOADS);
table('Sprint 7 views (Aegis DOM) — local (timing series)', runs.local, VIEWS, VIEW_LOADS);

/* ── bytes and latency per operation of the new views (informative) ── */
md.push('## Sprint 7 views — bytes per operation (request + response, wire) and event round trip', '');
for (const [series, data] of [['bytes-only (bytes)', runs.bytes], ['4G + CPU ×4 (round trip)', runs['4g']]]) {
  const ops = data?.results.ops;
  md.push(`### ${series}`, '');
  if (!ops) {
    md.push(`${NM}.`, '');
    continue;
  }
  md.push('| View | Operation | Bytes (B) | Requests | Round trip (ms) |', '|---|---|---:|---:|---:|');
  for (const [view, list] of Object.entries(ops)) for (const [op, m] of Object.entries(list)) md.push(`| ${LABEL(view)} | ${op} | ${r0(m.wire.p50)} | ${r0(m.requests.p50)} | ${r0(m.ms.p50)} |`);
  md.push('');
  out.tables[`ops ${series}`] = ops;
}

/* ── H-INFO-MIN ── */
md.push('## H-INFO-MIN — bytes per session after n updates (bytes-only series, informative)', '');
if (runs.bytes?.results.infoMin) {
  md.push('| Target | start | B(1) | B(5) | B(20) | B(100) |', '|---|---|---:|---:|---:|---:|');
  for (const t of [...A, ...D]) {
    const r = runs.bytes.results.infoMin?.[t];
    if (!r) continue;
    for (const k of ['cold', 'warm']) md.push(`| ${LABEL(t)}${t.includes('device-panel') ? ' (D-mini)' : ''} | ${k} | ${[1, 5, 20, 100].map((n) => r0(r[k][`B(${n})`]?.p50)).join(' | ')} |`);
  }
  out.tables.infoMin = runs.bytes.results.infoMin;
} else md.push(`${NM}.`);
md.push('');

/* ── Verdicts (ADR-029 §4) ── */
const g4 = runs['4g']?.results;
const loc = runs.local?.results;
const by = runs.bytes?.results;
const verdict = (id, v) => {
  out.criteria[id] = v;
};

{
  // H-BOOT-ARCH: Aegis DOM against the BEST (lowest cold FVP p50) of the three control variants.
  const aegis = p50(g4?.loads['03-aegis-dom']?.cold.fvp);
  const controls = Object.fromEntries(CONTROLS.map((t) => [t, p50(g4?.loads[t]?.cold.fvp)]));
  const known = Object.entries(controls).filter(([, v]) => v !== null);
  const best = known.length === CONTROLS.length ? known.reduce((a, b) => (b[1] < a[1] ? b : a)) : null;
  const ratio = aegis !== null && best ? aegis / best[1] : null;
  // How much of the Sprint 6 gap was CSS: each baseline's original against its control variant.
  const originals = Object.fromEntries(['02-react-astro', '05-htmx', '04-vanilla'].map((t) => [t, p50(g4?.loads[t]?.cold.fvp)]));
  verdict('H-BOOT-ARCH', { aegisColdFvp: aegis, controls, originals, best: best?.[0] ?? null, ratio, verdict: ratio === null ? NM : ratio > 1.1 ? 'REFUTED' : ratio > 1.0 ? 'PARTIALLY VERIFIED' : 'VERIFIED' });
}
{
  const aegis = p50(g4?.loads['03-aegis-dom']?.cold.fvp);
  const astro = p50(g4?.loads['02-react-astro']?.cold.fvp);
  const ratio = aegis !== null && astro ? aegis / astro : null;
  // Regression (Sprint 7 table): H-BOOT v3 holds when ≤ 1.0 × Astro.
  verdict('H-BOOT v3', { aegisColdFvp: aegis, astroColdFvp: astro, ratio, verdict: ratio === null ? NM : ratio <= 1.0 ? 'HOLDS' : 'FAILS' });
}
{
  const aegis = p50(g4?.loads['03-aegis-dom']?.cold.interactiveFromTtfb);
  const astro = p50(g4?.loads['02-react-astro']?.cold.interactiveFromTtfb);
  verdict('H-INTERACTIVE v2', { aegis, astro, verdict: aegis === null || astro === null ? NM : aegis >= astro ? 'REFUTED' : 'VERIFIED' });
}
{
  // H-MODULE-BUDGETS (measured part): what /dom/secure-transfer downloads in the bench inventory.
  const inventory = loc ? runs.local.results.inventory?.['03-aegis-dom'] : null;
  const external = inventory?.filter((i) => i.kind === 'external') ?? null;
  const inline = inventory?.filter((i) => i.kind === 'inline') ?? null;
  verdict('Scenario A downloads', { executables: external?.map((i) => ({ path: i.path, wire: i.wire })) ?? null, inlineScripts: inline?.length ?? null, coreOnly: external ? external.length === 1 && /aegis-core\./.test(external[0].path) : null });
}
{
  const per = (t) => p50(by?.intensive[t]?.warm.bytesPerUpdate);
  const aegis = per('03-aegis-dom');
  const json = { '01-react-spa': per('01-react-spa'), '02-react-astro': per('02-react-astro'), '04-vanilla': per('04-vanilla') };
  const htmx = per('05-htmx');
  const known = Object.values(json).filter((v) => v !== null);
  // "≤ JSON" read strictly: at or below EVERY JSON baseline (01, 02, 04). The report also shows each.
  let v = NM;
  if (aegis !== null && htmx !== null && known.length === 3) v = aegis > htmx ? 'REFUTED' : known.every((j) => aegis <= j) ? 'VERIFIED' : 'PARTIALLY VERIFIED';
  verdict('H-WIRE-A', { aegis, json, htmx, verdict: v });
}
{
  const d = p50(by?.intensive['03-aegis-dom device-panel']?.warm.bytesPerUpdate);
  const f = p50(by?.intensive['05-htmx device-panel']?.warm.bytesPerUpdate);
  verdict('H-WIRE-D', { dBar: d, fBar: f, verdict: d === null || f === null ? NM : d >= f ? 'REFUTED' : 'VERIFIED' });
}
md.push('## Measured criteria (ADR-029 §4)', '');
md.push('| Criterion | Numbers | Verdict |', '|---|---|---|');
const c = out.criteria;
const arch = c['H-BOOT-ARCH'];
md.push(`| H-BOOT-ARCH | cold FVP 4G: Aegis DOM ${r0(arch.aegisColdFvp)} ms; controls ${CONTROLS.map((t) => `${LABEL(t)} ${r0(arch.controls[t])}`).join(', ')} ms; best ${arch.best ? LABEL(arch.best) : NM}; ratio ${r2(arch.ratio)} | ${arch.verdict} |`);
md.push(`| (CSS share) | originals: ${Object.entries(arch.originals).map(([t, v]) => `${LABEL(t)} ${r0(v)} → control ${r0(arch.controls[`${t}-css`])} ms`).join('; ')} | informative |`);
md.push(`| Regression H-BOOT v3 | cold FVP 4G: Aegis ${r0(c['H-BOOT v3'].aegisColdFvp)} ms, Astro ${r0(c['H-BOOT v3'].astroColdFvp)} ms, ratio ${r2(c['H-BOOT v3'].ratio)} | ${c['H-BOOT v3'].verdict} |`);
md.push(`| Regression H-INTERACTIVE v2 | cold interactive from TTFB 4G: Aegis ${r0(c['H-INTERACTIVE v2'].aegis)} ms, Astro ${r0(c['H-INTERACTIVE v2'].astro)} ms | ${c['H-INTERACTIVE v2'].verdict} |`);
md.push(`| Regression H-WIRE-A | warm bytes per update: Aegis ${r0(c['H-WIRE-A'].aegis)} B; 01 ${r0(c['H-WIRE-A'].json['01-react-spa'])}, 02 ${r0(c['H-WIRE-A'].json['02-react-astro'])}, 04 ${r0(c['H-WIRE-A'].json['04-vanilla'])}; HTMX ${r0(c['H-WIRE-A'].htmx)} B | ${c['H-WIRE-A'].verdict} |`);
md.push(`| Regression H-WIRE-D | warm bytes per update: d̄ ${r0(c['H-WIRE-D'].dBar)} B, f̄ ${r0(c['H-WIRE-D'].fBar)} B | ${c['H-WIRE-D'].verdict} |`);
const dl = c['Scenario A downloads'];
md.push(`| H-MODULE-BUDGETS (Scenario A downloads) | ${dl.executables ? dl.executables.map((e) => `${e.path} ${r0(e.wire)} B`).join(', ') : NM}; inline scripts ${dl.inlineScripts ?? NM} | ${dl.coreOnly === null ? NM : dl.coreOnly ? 'core only' : 'MORE THAN THE CORE'} |`);
md.push('');

/* ── Critical path ── */
md.push('## Critical path of a cold first paint (4G + CPU ×4)', '');
if (cp) {
  md.push('| Target | TTFB | document end | CSS requests | CSS bytes | CSS blocking | FCP | FVP | interactive from TTFB |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [name, t] of Object.entries(cp.targets)) {
    const p = t.p50;
    md.push(`| ${LABEL(name)} | ${r0(p.ttfb)} | ${r0(p.documentEnd)} | ${p.cssRequests ?? NM} | ${r0(p.cssBytes)} | ${r0(p.cssBlockingMs)} | ${r0(p.fcp)} | ${r0(p.fvp)} | ${r0(p.interactiveFromTtfb)} |`);
  }
  md.push('');
  for (const [name, t] of Object.entries(cp.targets)) {
    md.push(`### ${LABEL(name)} — requests until interactive (first run)`, '', '| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |', '|---|---|---|---|---:|---:|---:|---:|');
    for (const w of t.waterfall ?? []) md.push(`| \`${w.path}\` | ${w.type} | ${w.initialPriority} → ${w.finalPriority}${w.preload ? ' (preload)' : ''} | ${w.renderBlocking ?? '—'} | ${r0(w.start)} | ${r0(w.responseStart)} | ${r0(w.end)} | ${r0(w.encoded)} |`);
    md.push('');
  }
} else md.push(`${NM}.`, '');

/* ── Server cost ── */
md.push('## Server cost per page view (informative)', '');
if (cost) {
  md.push('| Target | p50 ms | p95 ms | CPU ms/view | encoded B | decoded B |', '|---|---:|---:|---:|---:|---:|');
  for (const r of cost.results) md.push(`| ${r.name} | ${r.ms.p50} | ${r.ms.p95} | ${r.cpuMsPerView} | ${r.encodedBytesPerView ?? NM} | ${r.decodedBytesPerView ?? NM} |`);
  md.push('');
  if (cost.breakdowns) {
    md.push('| Target (breakdown pass) | session | query | token | projection | compress | send | remainder | total |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const b of cost.breakdowns) {
      const s = b.breakdown?.spans ?? {};
      const v = (k) => (s[k] ? s[k].p50.toFixed(3) : '—');
      md.push(`| ${b.name} | ${v('session')} | ${v('query')} | ${v('token')} | ${v('projection')} | ${v('compress')} | ${v('send')} | ${b.breakdown?.remainder?.p50?.toFixed(3) ?? NM} | ${b.breakdown?.total?.p50?.toFixed(3) ?? NM} |`);
    }
    md.push('');
  }
} else md.push(`${NM}.`, '');

writeFileSync(join(DIR, 'summary.md'), `${md.join('\n')}\n`);
writeFileSync(join(DIR, 'sprint7-summary.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(md.join('\n'));
