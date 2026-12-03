#!/usr/bin/env node
// Sprint 6: derived tables and the measured verdicts from bench/results/sprint6/ (phase0-bytes,
// phase0-local, phase0-4g, critical-path/, server-cost), all from one execution on the official
// machine (the benchmark machine). Which number decides each criterion was fixed before measuring
// (ADR-022 §6, docs/criteria-phase1c.md). Nothing is measured here; a missing input gives
// NOT MEASURED, never a guess.
//
//   node bench/sprint6-summary.mjs [<results dir>]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.argv[2] ?? join(import.meta.dirname, 'results', 'sprint6');
const load = (file) => (existsSync(join(DIR, file)) ? JSON.parse(readFileSync(join(DIR, file), 'utf8')) : null);
const runs = { bytes: load('phase0-bytes.json'), local: load('phase0-local.json'), '4g': load('phase0-4g.json') };
const cp = load('critical-path/critical-path.json');
const cost = load('server-cost.json');
const NM = 'NOT MEASURED';

const S5 = '03-aegis-dom [sprint5 model]';
const S5D = '03-aegis-dom device-panel [sprint5 model]';
const A = ['01-react-spa', '02-react-astro', '04-vanilla', '05-htmx', S5, '03-aegis-dom', '03-aegis-visual', '03-aegis-visual-pure'];
const D = ['05-htmx device-panel', S5D, '03-aegis-dom device-panel', '03-aegis-visual device-panel', '03-aegis-visual-pure device-panel'];
const LABEL = (t) =>
  t
    .replace(S5D, '03 DOM (S5 model)')
    .replace(S5, '03 DOM (S5 model)')
    .replace(/^03-aegis-dom( device-panel)?$/, '03 DOM (S6)')
    .replace(/^03-aegis-visual-pure( device-panel)?$/, '03 Pure')
    .replace(/^03-aegis-visual( device-panel)?$/, '03 Visual')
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

const md = ['# Sprint 6 — measured results (the benchmark machine)', '', 'Derived by `examples/bench/sprint6-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.', ''];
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

/* ── H-INFO-MIN ── */
md.push('## H-INFO-MIN — bytes per session after n updates (bytes-only series, informative)', '');
if (runs.bytes?.results.infoMin) {
  md.push('| Target | start | B(1) | B(5) | B(20) | B(100) |', '|---|---|---:|---:|---:|---:|');
  for (const t of [...A, ...D]) {
    const r = runs.bytes.results.infoMin[t];
    if (!r) continue;
    for (const k of ['cold', 'warm']) md.push(`| ${LABEL(t)}${t.includes('device-panel') ? ' (D-mini)' : ''} | ${k} | ${[1, 5, 20, 100].map((n) => r0(r[k][`B(${n})`]?.p50)).join(' | ')} |`);
  }
  out.tables.infoMin = runs.bytes.results.infoMin;
} else md.push(`${NM}.`);
md.push('');

/* ── Verdicts (ADR-022 §6) ── */
const g4 = runs['4g']?.results;
const loc = runs.local?.results;
const by = runs.bytes?.results;
const verdict = (id, v) => {
  out.criteria[id] = v;
};

{
  const aegis = p50(g4?.loads['03-aegis-dom']?.cold.fvp);
  const astro = p50(g4?.loads['02-react-astro']?.cold.fvp);
  const ratio = aegis !== null && astro ? aegis / astro : null;
  verdict('H-BOOT v3', { aegisColdFvp: aegis, astroColdFvp: astro, ratio, verdict: ratio === null ? NM : ratio > 1.1 ? 'REFUTED' : ratio > 1.0 ? 'PARTIALLY VERIFIED' : 'VERIFIED' });
}
{
  const aegis = p50(g4?.loads['03-aegis-dom']?.cold.interactiveFromTtfb);
  const astro = p50(g4?.loads['02-react-astro']?.cold.interactiveFromTtfb);
  verdict('H-INTERACTIVE v2', { aegis, astro, verdict: aegis === null || astro === null ? NM : aegis >= astro ? 'REFUTED' : 'VERIFIED' });
}
{
  const inventory = loc ? runs.local.results.inventory?.['03-aegis-dom'] : null;
  const external = inventory?.filter((i) => i.kind === 'external') ?? null;
  const inline = inventory?.filter((i) => i.kind === 'inline') ?? null;
  const wire = external ? external.reduce((a, i) => a + (i.wire ?? 0), 0) : null;
  verdict('H-RUNTIME-MODULES', {
    executablesWireBytes: wire,
    executables: external?.map((i) => ({ path: i.path, wire: i.wire, decoded: i.decoded })) ?? null,
    inlineScripts: inline?.length ?? null,
    budgetBytes: 8192,
    verdict: wire === null ? NM : wire > 8192 || (inline?.length ?? 0) > 0 ? 'REFUTED (bytes)' : 'bytes within budget — hashes across apps and app strings: see the E2E and conformance results',
  });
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
{
  const check = (series) => {
    const s6 = p50(series?.loads['03-aegis-dom']?.warm.fvp);
    const s5 = p50(series?.loads[S5]?.warm.fvp);
    return { s6, s5, ratio: s6 !== null && s5 ? s6 / s5 : null };
  };
  const local = check(loc);
  const four = check(g4);
  const ok = [local, four].every((c) => c.ratio !== null && c.ratio <= 1.05);
  verdict('Regression: warm FVP', { local, '4g': four, verdict: local.ratio === null || four.ratio === null ? NM : ok ? 'HOLDS' : 'FAILS' });
}

md.push('## Measured criteria (ADR-022 §6)', '');
md.push('| Criterion | Numbers | Verdict |', '|---|---|---|');
const c = out.criteria;
md.push(`| H-BOOT v3 | cold FVP 4G: Aegis ${r0(c['H-BOOT v3'].aegisColdFvp)} ms, Astro ${r0(c['H-BOOT v3'].astroColdFvp)} ms, ratio ${r2(c['H-BOOT v3'].ratio)} | ${c['H-BOOT v3'].verdict} |`);
md.push(`| H-INTERACTIVE v2 | cold interactive from TTFB 4G: Aegis ${r0(c['H-INTERACTIVE v2'].aegis)} ms, Astro ${r0(c['H-INTERACTIVE v2'].astro)} ms | ${c['H-INTERACTIVE v2'].verdict} |`);
md.push(`| H-RUNTIME-MODULES | executables of /dom/secure-transfer: ${r0(c['H-RUNTIME-MODULES'].executablesWireBytes)} B on the wire (budget 8 192 B), inline scripts: ${c['H-RUNTIME-MODULES'].inlineScripts ?? NM} | ${c['H-RUNTIME-MODULES'].verdict} |`);
md.push(`| H-WIRE-A | warm bytes per update: Aegis ${r0(c['H-WIRE-A'].aegis)} B; 01 ${r0(c['H-WIRE-A'].json['01-react-spa'])}, 02 ${r0(c['H-WIRE-A'].json['02-react-astro'])}, 04 ${r0(c['H-WIRE-A'].json['04-vanilla'])}; HTMX ${r0(c['H-WIRE-A'].htmx)} B | ${c['H-WIRE-A'].verdict} |`);
md.push(`| H-WIRE-D | warm bytes per update: d̄ ${r0(c['H-WIRE-D'].dBar)} B, f̄ ${r0(c['H-WIRE-D'].fBar)} B | ${c['H-WIRE-D'].verdict} |`);
const reg = c['Regression: warm FVP'];
md.push(`| Regression: warm FVP | local S6 ${r0(reg.local.s6)} / S5 ${r0(reg.local.s5)} ms (×${r2(reg.local.ratio)}); 4G S6 ${r0(reg['4g'].s6)} / S5 ${r0(reg['4g'].s5)} ms (×${r2(reg['4g'].ratio)}) | ${reg.verdict} |`);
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
writeFileSync(join(DIR, 'sprint6-summary.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(md.join('\n'));
