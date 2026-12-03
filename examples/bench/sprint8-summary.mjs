#!/usr/bin/env node
// Sprint 8: derived tables and the measured numbers of each criterion from bench/results/sprint8/
// (phase0-bytes, phase0-local, phase0-4g, critical-path/, server-cost, h2-bytes, cluster-cost,
// first-paint-diagnosis*), all from one execution on the official machine (the benchmark machine). Which
// number decides each criterion was fixed before measuring (ADR-036, docs/criteria-phase1e.md).
// Nothing is measured here; a missing input gives NOT MEASURED, never a guess. The Sprint 7 tables
// (Scenario A, D-mini, Sprint 7 views, regressions) are computed as sprint7-summary.mjs does.
//
//   node bench/sprint8-summary.mjs [<results dir>]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.argv[2] ?? join(import.meta.dirname, 'results', 'sprint8');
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
    .replace(' device-panel', '')
    .replace(/^03-aegis-dom /, '03 DOM ');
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

const md = ['# Sprint 8 — measured results (the benchmark machine)', '', 'Derived by `examples/bench/sprint8-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.', ''];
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

/* ══ Sprint 8 ══════════════════════════════════════════════════════ */
const IMPLS8 = ['01-react-spa', '02-react-astro', '02-react-astro-css', '04-vanilla', '04-vanilla-css', '05-htmx', '05-htmx-css', '03-aegis-dom'];
const BASELINES8 = IMPLS8.filter((i) => i !== '03-aegis-dom');
const at = (latency) => (latency ? ` @${latency}ms` : '');
const LOADS8 = [
  ['cold FCP (ms)', (d, t) => d.results.loads[t]?.cold.fcp, r0],
  ['cold FVP (ms)', (d, t) => d.results.loads[t]?.cold.fvp, r0],
  ['cold interactive from TTFB (ms)', (d, t) => d.results.loads[t]?.cold.interactiveFromTtfb, r0],
  ['cold CLS', (d, t) => d.results.loads[t]?.cold.cls, (v) => (num(v) === null ? NM : v.toFixed(4))],
  ['warm FVP (ms)', (d, t) => d.results.loads[t]?.warm.fvp, r0],
  ['cold load (KiB)', (d, t) => d.results.loads[t]?.cold.wire, kib],
];
for (const latency of [0, 30, 100]) {
  table(`Scenario A, data latency ${latency} ms — 4G + CPU ×4`, runs['4g'], IMPLS8.map((i) => (latency ? `${i}${at(latency)}` : i)), LOADS8);
  table(`Scenario B (dashboard), data latency ${latency} ms — 4G + CPU ×4`, runs['4g'], IMPLS8.map((i) => `${i} dashboard${at(latency)}`), LOADS8);
  table(`Scenario C (/transactions), data latency ${latency} ms — 4G + CPU ×4`, runs['4g'], IMPLS8.map((i) => `${i} transactions${at(latency)}`), LOADS8);
  table(`Sprint 7 views, data latency ${latency} ms — 4G + CPU ×4`, runs['4g'], ['guide', 'agencies', 'cobranza'].map((v) => `03-aegis-dom ${v}${at(latency)}`), LOADS8);
}

const opsOf = (data, target) => data?.results.ops?.[target] ?? null;
const opBytes = (target, op) => p50(opsOf(runs.bytes, target)?.[op]?.wire);
md.push('## Scenarios B and C — bytes per operation (request + response, wire; bytes-only series) and round trip (4G)', '');
for (const [app, ops] of [['dashboard', ['refresh without change', 'refresh with change']], ['transactions', ['change page', 'search', 'sort']]]) {
  md.push(`| ${app} | ${ops.map((o) => `${o} (B)`).join(' | ')} | ${ops.map((o) => `${o} 4G (ms)`).join(' | ')} |`, `|---|${ops.map(() => '---:').join('|')}|${ops.map(() => '---:').join('|')}|`);
  for (const i of IMPLS8) md.push(`| ${LABEL(i)} | ${ops.map((o) => r0(opBytes(`${i} ${app}`, o))).join(' | ')} | ${ops.map((o) => r0(p50(opsOf(runs['4g'], `${i} ${app}`)?.[o]?.ms))).join(' | ')} |`);
  md.push('');
}

const ratioVerdict = (ratio, limit) => (ratio === null ? NM : ratio > limit ? 'REFUTED' : 'VERIFIED');
const bestOf = (entries) => {
  const known = entries.filter(([, v]) => v !== null);
  return known.length === entries.length && known.length ? known.reduce((a, b) => (b[1] < a[1] ? b : a)) : null;
};
{
  // H-STREAM: Scenario A, cold FVP p50 4G, data latency 30 and 100 ms, Aegis DOM against the best
  // control variant (with its streaming or early flush).
  const at30 = {};
  for (const latency of [30, 100]) {
    const aegis = p50(g4?.loads[`03-aegis-dom${at(latency)}`]?.cold.fvp);
    const controls = CONTROLS.map((t) => [t, p50(g4?.loads[`${t}${at(latency)}`]?.cold.fvp)]);
    const best = bestOf(controls);
    at30[latency] = { aegis, controls: Object.fromEntries(controls), best: best?.[0] ?? null, ratio: aegis !== null && best ? aegis / best[1] : null };
  }
  const r30 = at30[30].ratio;
  const r100 = at30[100].ratio;
  const v = r30 === null || r100 === null ? NM : r100 > 1.0 ? 'REFUTED' : r30 > 1.0 ? 'PARTIALLY VERIFIED' : 'VERIFIED';
  verdict('H-STREAM', { ...at30, verdict: v });
}
{
  // H-CSS-CRITICAL: guide and agencies against cobranza, cold FVP p50 4G (latency 0); CLS.
  const fvp = (v) => p50(g4?.loads[`03-aegis-dom ${v}`]?.cold.fvp);
  const cls = (v) => num(g4?.loads[`03-aegis-dom ${v}`]?.cold.cls?.p95);
  const cobranza = fvp('cobranza');
  const ratios = Object.fromEntries(['guide', 'agencies'].map((v) => [v, fvp(v) !== null && cobranza ? fvp(v) / cobranza : null]));
  const clsMax = Math.max(...['guide', 'agencies', 'cobranza'].map((v) => cls(v) ?? Number.NaN));
  const known = Object.values(ratios).every((r) => r !== null) && Number.isFinite(clsMax);
  verdict('H-CSS-CRITICAL', { cobranza, guide: fvp('guide'), agencies: fvp('agencies'), ratios, clsP95Max: Number.isFinite(clsMax) ? clsMax : null, verdict: !known ? NM : Object.values(ratios).some((r) => r > 1.1) || clsMax > 0.02 ? 'REFUTED' : 'VERIFIED' });
}
{
  // H-DASH (bytes part): bytes per refresh WITH a change, Aegis against the best baseline (all
  // implementations and control variants); without a change, informative.
  const withChange = BASELINES8.map((b) => [b, opBytes(`${b} dashboard`, 'refresh with change')]);
  const best = bestOf(withChange);
  const aegis = opBytes('03-aegis-dom dashboard', 'refresh with change');
  const ratio = aegis !== null && best ? aegis / best[1] : null;
  const without = Object.fromEntries(IMPLS8.map((i) => [i, opBytes(`${i} dashboard`, 'refresh without change')]));
  verdict('H-DASH (bytes)', { aegis, baselines: Object.fromEntries(withChange), best: best?.[0] ?? null, ratio, withoutChange: without, verdict: ratioVerdict(ratio, 1.0), note: 'the "no value changes without the server" half is the E2E (tests/e2e/sprint8.spec.mjs)' });
}
{
  // H-TRANSACTIONS: bytes per page change, search and sort against the best baseline; cold FVP of
  // /transactions at 30 ms against the best control variant.
  const ops = {};
  let refuted = false;
  let known = true;
  for (const op of ['change page', 'search', 'sort']) {
    const base = BASELINES8.map((b) => [b, opBytes(`${b} transactions`, op)]);
    const best = bestOf(base);
    const aegis = opBytes('03-aegis-dom transactions', op);
    const ratio = aegis !== null && best ? aegis / best[1] : null;
    ops[op] = { aegis, best: best?.[0] ?? null, bestBytes: best?.[1] ?? null, ratio };
    if (ratio === null) known = false;
    else if (ratio > 1.0) refuted = true;
  }
  const aegisFvp = p50(g4?.loads['03-aegis-dom transactions @30ms']?.cold.fvp);
  const controls = CONTROLS.map((t) => [t, p50(g4?.loads[`${t} transactions @30ms`]?.cold.fvp)]);
  const best = bestOf(controls);
  const fvpRatio = aegisFvp !== null && best ? aegisFvp / best[1] : null;
  if (fvpRatio === null) known = false;
  else if (fvpRatio > 1.1) refuted = true;
  verdict('H-TRANSACTIONS', { ops, coldFvp30: { aegis: aegisFvp, controls: Object.fromEntries(controls), best: best?.[0] ?? null, ratio: fvpRatio }, verdict: !known ? NM : refuted ? 'REFUTED' : 'VERIFIED', note: 'equivalence E2E: tests/e2e/scenarios-bc.spec.mjs' });
}
{
  // H-INTERACTIVE-B-C: cold interactive from TTFB (4G, latency 0) against the Astro control variant.
  const r = {};
  let v = 'VERIFIED';
  for (const app of ['dashboard', 'transactions']) {
    const aegis = p50(g4?.loads[`03-aegis-dom ${app}`]?.cold.interactiveFromTtfb);
    const astro = p50(g4?.loads[`02-react-astro-css ${app}`]?.cold.interactiveFromTtfb);
    const ratio = aegis !== null && astro ? aegis / astro : null;
    r[app] = { aegis, astroControl: astro, ratio };
    if (ratio === null) v = NM;
    else if (ratio > 0.8 && v !== NM) v = 'REFUTED';
  }
  verdict('H-INTERACTIVE-B-C', { ...r, verdict: v });
}
md.push('## Sprint 8 criteria — measured numbers (ADR-036)', '', '| Criterion | Numbers | Verdict from these numbers |', '|---|---|---|');
const s8 = out.criteria;
const st = s8['H-STREAM'];
md.push(`| H-STREAM | 30 ms: Aegis ${r0(st[30].aegis)} ms vs best control ${st[30].best ? LABEL(st[30].best) : NM} (${CONTROLS.map((t) => `${LABEL(t)} ${r0(st[30].controls[t])}`).join(', ')}), ratio ${r2(st[30].ratio)}; 100 ms: Aegis ${r0(st[100].aegis)} ms vs best ${st[100].best ? LABEL(st[100].best) : NM} (${CONTROLS.map((t) => `${LABEL(t)} ${r0(st[100].controls[t])}`).join(', ')}), ratio ${r2(st[100].ratio)} | ${st.verdict} |`);
const cc = s8['H-CSS-CRITICAL'];
md.push(`| H-CSS-CRITICAL | cold FVP: guide ${r0(cc.guide)}, agencies ${r0(cc.agencies)}, cobranza ${r0(cc.cobranza)} ms; ratios ${r2(cc.ratios.guide)} / ${r2(cc.ratios.agencies)}; CLS p95 max ${cc.clsP95Max === null ? NM : cc.clsP95Max.toFixed(4)} | ${cc.verdict} |`);
const dh = s8['H-DASH (bytes)'];
md.push(`| H-DASH (bytes) | with a change: Aegis ${r0(dh.aegis)} B vs best ${dh.best ? LABEL(dh.best) : NM} ${r0(dh.best ? dh.baselines[dh.best] : null)} B, ratio ${r2(dh.ratio)}; without a change: ${IMPLS8.map((i) => `${LABEL(i)} ${r0(dh.withoutChange[i])}`).join(', ')} B | ${dh.verdict} |`);
const tx = s8['H-TRANSACTIONS'];
md.push(`| H-TRANSACTIONS | ${Object.entries(tx.ops).map(([op, o]) => `${op}: Aegis ${r0(o.aegis)} B vs ${o.best ? LABEL(o.best) : NM} ${r0(o.bestBytes)} B (${r2(o.ratio)})`).join('; ')}; cold FVP @30 ms: Aegis ${r0(tx.coldFvp30.aegis)} ms vs ${tx.coldFvp30.best ? LABEL(tx.coldFvp30.best) : NM} (${r2(tx.coldFvp30.ratio)}) | ${tx.verdict} |`);
const ib = s8['H-INTERACTIVE-B-C'];
md.push(`| H-INTERACTIVE-B-C | dashboard: Aegis ${r0(ib.dashboard.aegis)} ms vs Astro control ${r0(ib.dashboard.astroControl)} ms (${r2(ib.dashboard.ratio)}); transactions: ${r0(ib.transactions.aegis)} vs ${r0(ib.transactions.astroControl)} ms (${r2(ib.transactions.ratio)}) | ${ib.verdict} |`);
md.push('');

/* ── Step 9: HTTP/2 ── */
const h2 = load('h2-bytes.json');
md.push('## Bytes per operation on the wire behind Caddy (TLS), HTTP/2 vs HTTP/1.1 (informative)', '');
if (h2) {
  const names = [...new Set(Object.values(h2.implementations).flatMap((p) => Object.keys(p.h2 ?? {})))];
  md.push(`| Operation | ${Object.keys(h2.implementations).map((i) => `${LABEL(i)} h2 | ${LABEL(i)} h1`).join(' | ')} |`, `|---|${Object.keys(h2.implementations).map(() => '---:|---:').join('|')}|`);
  for (const n of names) md.push(`| ${n} | ${Object.values(h2.implementations).map((p) => `${r0(p.h2?.[n]?.total)} | ${r0(p.h1?.[n]?.total)}`).join(' | ')} |`);
  md.push('');
} else md.push(`${NM}.`, '');

/* ── Step 7: cluster cost ── */
const cl = load('cluster-cost.json');
md.push('## Server cost with 50 concurrent clients: cluster (3 nodes) and one node, behind Caddy (informative)', '');
if (cl) {
  md.push('| Run | Page | requests/s | p50 ms | p95 ms | p99 ms | failed |', '|---|---|---:|---:|---:|---:|---:|');
  for (const [run, r] of Object.entries(cl.runs)) for (const [page, m] of Object.entries(r.pages)) md.push(`| ${run} | ${page} | ${m.perSecond} | ${m.p50} | ${m.p95} | ${m.p99} | ${m.errors} |`);
  md.push('');
} else md.push(`${NM}.`, '');

/* ── Step 1: first-paint diagnosis ── */
for (const [file, title] of [['first-paint-diagnosis.json', 'from a fresh tab (the bench’s cold load)'], ['first-paint-diagnosis-cross-site.json', 'from another site’s page']]) {
  const d = load(file);
  md.push(`## First-paint diagnosis, replay ablation ${title} (informative)`, '');
  if (!d) {
    md.push(`${NM}.`, '');
    continue;
  }
  md.push('| Variant | Encoded B | TTFB | response end | FCP | FVP | FVP − response end |', '|---|---:|---:|---:|---:|---:|---:|');
  for (const r of d.rows) md.push(`| ${r.name} | ${r.encodedBytes} | ${r2(r.ttfb)} | ${r2(r.responseEnd)} | ${r2(r.fcp)} | ${r2(r.fvp)} | ${r2(r.fvpFromResponseEnd)} |`);
  md.push('');
}

writeFileSync(join(DIR, 'summary.md'), `${md.join('\n')}\n`);
writeFileSync(join(DIR, 'sprint8-summary.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(md.join('\n'));
