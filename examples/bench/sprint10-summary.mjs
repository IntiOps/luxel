#!/usr/bin/env node
// Sprint 10: the measured numbers of each criterion of docs/criteria-phase2b.md from
// bench/results/sprint10/ (phase0-4g, phase0-bytes, h2-bytes, defaults, pilot/, dev-reload-*.json,
// create-aegis-check.json, runtime-manifest.json). Which number decides each criterion was fixed
// before measuring (ADR-047). Nothing is measured here; a missing input is NOT MEASURED. The
// regressions use the Sprint 8 and 9 definitions: sprint9-summary.mjs runs on this directory first
// (it runs sprint8-summary.mjs → regressions.md / regressions.json); its tables are kept as
// sprint9-definitions.md.
//   node bench/sprint10-summary.mjs [<results dir>]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.argv[2] ?? join(import.meta.dirname, 'results', 'sprint10');
const load = (file) => (existsSync(join(DIR, file)) ? JSON.parse(readFileSync(join(DIR, file), 'utf8')) : null);
const NM = 'NOT MEASURED';
const ratio = (a, b) => (typeof a === 'number' && typeof b === 'number' && b > 0 ? Number((a / b).toFixed(3)) : NM);

try {
  execFileSync(process.execPath, [join(import.meta.dirname, 'sprint9-summary.mjs'), DIR], { stdio: 'ignore' });
  if (existsSync(join(DIR, 'summary.md'))) renameSync(join(DIR, 'summary.md'), join(DIR, 'sprint9-definitions.md'));
} catch {}

const out = { criteria: {} };
const md = ['# Sprint 10 — measured results (the benchmark machine)', '', 'Derived by `examples/bench/sprint10-summary.mjs` (ADR-047). p50 unless stated. Regressions: `regressions.md` (Sprint 8 definitions) and `sprint9-definitions.md`.', ''];

/* H-WIRE-A v2 */
const reg = load('regressions.json');
const h2 = load('h2-bytes.json');
const wire = reg?.criteria?.['H-WIRE-A'];
const bestJson = wire ? Math.min(...Object.values(wire.json)) : null;
const h2Row = (() => {
  if (!h2) return NM;
  const impls = Object.keys(h2.implementations);
  const totals = Object.fromEntries(impls.map((i) => [i, h2.implementations[i].h2?.['A2: a valid transfer']?.total]));
  const json = ['01-react-spa', '02-react-astro-css', '04-vanilla-css'].filter((i) => typeof totals[i] === 'number');
  const best = json.reduce((b, i) => (b === null || totals[i] < totals[b] ? i : b), null);
  return { aegis: totals['03-aegis-dom'] ?? NM, best, bestBytes: best ? totals[best] : NM, ratio: ratio(totals['03-aegis-dom'], best ? totals[best] : null), all: totals };
})();
out.criteria['H-WIRE-A v2'] = { http1: wire ? { aegis: wire.aegis, bestJson, ratio: ratio(wire.aegis, bestJson), json: wire.json, htmx: wire.htmx } : NM, http2Informative: h2Row };
md.push('## H-WIRE-A v2', '', `- HTTP/1.1 (bytes-only): Aegis ${wire?.aegis ?? NM} B vs best JSON ${bestJson ?? NM} B → ×${out.criteria['H-WIRE-A v2'].http1?.ratio ?? NM}`, `- HTTP/2 (A2, on the wire, informative): Aegis ${h2Row.aegis ?? NM} B vs ${h2Row.best ?? NM} ${h2Row.bestBytes ?? NM} B → ×${h2Row.ratio ?? NM}`, '');

/* H-PILOT v2 and H-PUBLIC-STATIC */
const pilot = load('pilot/pilot.json');
const COMPARABLE = ['login', 'home', 'agencies', 'collections', 'products', 'guides', 'guide-form', 'liquidations', 'inventory', 'users'];
if (pilot) {
  const screens = {};
  const failures = [];
  for (const screen of Object.keys(pilot.screens)) {
    const by = pilot.screens[screen];
    const n = typeof by.next === 'object' ? by.next.cold : null;
    const a = typeof by.aegis === 'object' ? by.aegis.cold : null;
    const cpu = pilot.cpu?.[screen] ?? {};
    const r = n && a ? { interactive: ratio(a.interactive.p50, n.interactive.p50), fvp: ratio(a.fvp.p50, n.fvp.p50), js: ratio(a.jsBytes.p50, n.jsBytes.p50), cpu: ratio(cpu.aegis?.cpuMsPerView, cpu.next?.cpuMsPerView) } : NM;
    if (COMPARABLE.includes(screen) && typeof r === 'object') {
      for (const [k, limit] of [['interactive', 0.8], ['fvp', 1.0], ['js', 0.25], ['cpu', 1.0]]) if (typeof r[k] !== 'number' || r[k] > limit) failures.push(`${screen} ${k} ${r[k]}`);
    }
    screens[screen] = {
      comparable: COMPARABLE.includes(screen),
      next: n ? { fvp: n.fvp.p50, interactive: n.interactive.p50, js: n.jsBytes.p50, bytes: n.bytes.p50, cpuMsPerView: cpu.next?.cpuMsPerView ?? NM } : by.next,
      aegis: a ? { fvp: a.fvp.p50, interactive: a.interactive.p50, js: a.jsBytes.p50, bytes: a.bytes.p50, cpuMsPerView: cpu.aegis?.cpuMsPerView ?? NM } : by.aegis,
      ratios: r,
    };
  }
  out.criteria['H-PILOT v2'] = { screens, failures, verdict: failures.length ? 'REFUTED' : 'VERIFIED', ops: pilot.ops, patch: load('pilot/pilot-patch.json'), seed: load('pilot/seed.json') };
  out.criteria['H-PUBLIC-STATIC (CPU part)'] = { aegisMsPerView: pilot.cpu?.login?.aegis?.cpuMsPerView ?? NM, nextMsPerView: pilot.cpu?.login?.next?.cpuMsPerView ?? NM, ratio: ratio(pilot.cpu?.login?.aegis?.cpuMsPerView, pilot.cpu?.login?.next?.cpuMsPerView) };
  md.push('## H-PILOT v2 (cold, 4G + CPU ×4, from navigation start; Aegis / Next.js)', '', '| Screen | Next FVP | Aegis FVP | Next int. | Aegis int. | Next JS | Aegis JS | Next CPU | Aegis CPU | int | FVP | JS | CPU |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [s, v] of Object.entries(screens)) {
    const f = (x, k) => (typeof x === 'object' ? x[k] : NM);
    const r = typeof v.ratios === 'object' ? v.ratios : {};
    md.push(`| ${s}${v.comparable ? '' : ' (informative)'} | ${f(v.next, 'fvp')} | ${f(v.aegis, 'fvp')} | ${f(v.next, 'interactive')} | ${f(v.aegis, 'interactive')} | ${f(v.next, 'js')} | ${f(v.aegis, 'js')} | ${f(v.next, 'cpuMsPerView')} | ${f(v.aegis, 'cpuMsPerView')} | ${r.interactive ?? NM} | ${r.fvp ?? NM} | ${r.js ?? NM} | ${r.cpu ?? NM} |`);
  }
  md.push('', `Over a limit: ${failures.length ? failures.join('; ') : 'none'}`, '');
}

/* H-DEV-RELOAD */
const dev = { lab: load('dev-reload-lab.json'), pilot: load('dev-reload-pilot.json') };
out.criteria['H-DEV-RELOAD'] = Object.fromEntries(Object.entries(dev).map(([k, v]) => [k, v ? { coldBuildMaxMs: v.coldBuild.maxMs, coldBuildP50Ms: v.coldBuild.p50Ms, views: v.coldBuild.views, reloadP95Ms: Object.fromEntries(Object.entries(v.reload).map(([kind, r]) => [kind, typeof r === 'object' ? r.p95Ms : r])), reloadP50Ms: Object.fromEntries(Object.entries(v.reload).map(([kind, r]) => [kind, typeof r === 'object' ? r.p50Ms : r])) } : NM]));
md.push('## H-DEV-RELOAD', '', '| Project | cold build p50 / max (ms) | view p50 / p95 | handler p50 / p95 | CSS p50 / p95 |', '|---|---:|---:|---:|---:|');
for (const [k, v] of Object.entries(out.criteria['H-DEV-RELOAD'])) {
  if (typeof v !== 'object') md.push(`| ${k} | ${NM} | | | |`);
  else md.push(`| ${k} (${v.views} views) | ${v.coldBuildP50Ms} / ${v.coldBuildMaxMs} | ${v.reloadP50Ms.view} / ${v.reloadP95Ms.view} | ${v.reloadP50Ms.handler} / ${v.reloadP95Ms.handler} | ${v.reloadP50Ms.css} / ${v.reloadP95Ms.css} |`);
}
md.push('');

/* H-CREATE */
const create = load('create-aegis-check.json');
out.criteria['H-CREATE'] = create ? { ok: create.ok, steps: create.steps.map((s) => ({ name: s.name, exit: s.exit, seconds: s.seconds })), check: create.check, asef: create.asef?.verdict, headers: create.headers?.checks, headerCount: create.headers?.count, edits: create.edits } : NM;
md.push('## H-CREATE', '', create ? `ok: ${create.ok}; steps: ${create.steps.map((s) => `${s.name} → ${s.exit}`).join(', ')}; aegis check: ${create.check?.join(' ')}; ASEF: ${create.asef?.verdict}; headers ${create.headers?.count}/10; files edited: ${create.edits?.changedFiles?.length}` : NM, '');

/* H-MODULE-BUDGETS v4 */
const manifest = load('runtime-manifest.json');
out.criteria['H-MODULE-BUDGETS v4'] = manifest ? { core: manifest.modules.core.brotli, budget: 8144, modules: Object.fromEntries(Object.entries(manifest.modules).map(([k, m]) => [k, m.brotli])) } : NM;
md.push('## H-MODULE-BUDGETS v4', '', manifest ? `core ${manifest.modules.core.brotli} B (≤ 8 144); modules: ${Object.entries(manifest.modules).map(([k, m]) => `${k} ${m.brotli}`).join(', ')}` : NM, '');

writeFileSync(join(DIR, 'summary.md'), `${md.join('\n')}\n`);
writeFileSync(join(DIR, 'sprint10-summary.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(md.join('\n'));
