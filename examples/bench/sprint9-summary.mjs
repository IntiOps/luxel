#!/usr/bin/env node
// Sprint 9: the measured numbers of each criterion of docs/criteria-phase2a.md from
// bench/results/sprint9/ (phase0-4g, phase0-bytes, h2-bytes, defaults, pilot/). Which number decides
// each criterion was fixed before measuring (ADR-045). Nothing is measured here; a missing input is
// NOT MEASURED. The regressions use the Sprint 8 definitions: sprint8-summary.mjs is run on this
// directory first and its output kept as regressions.md / regressions.json.
//   node bench/sprint9-summary.mjs [<results dir>]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.argv[2] ?? join(import.meta.dirname, 'results', 'sprint9');
const load = (file) => (existsSync(join(DIR, file)) ? JSON.parse(readFileSync(join(DIR, file), 'utf8')) : null);
const NM = 'NOT MEASURED';
const ratio = (a, b) => (typeof a === 'number' && typeof b === 'number' && b > 0 ? Number((a / b).toFixed(3)) : NM);

// Regressions (Sprint 8 definitions), when the inputs exist.
try {
  execFileSync(process.execPath, [join(import.meta.dirname, 'sprint8-summary.mjs'), DIR], { stdio: 'ignore' });
  if (existsSync(join(DIR, 'summary.md'))) renameSync(join(DIR, 'summary.md'), join(DIR, 'regressions.md'));
  if (existsSync(join(DIR, 'sprint8-summary.json'))) renameSync(join(DIR, 'sprint8-summary.json'), join(DIR, 'regressions.json'));
} catch {}

const out = { criteria: {} };
const md = ['# Sprint 9 — measured results (the benchmark machine)', '', 'Derived by `examples/bench/sprint9-summary.mjs`. p50 unless stated. Regressions (Sprint 8 definitions): `regressions.md`.', ''];

/* H-READ-H2: bytes on the wire behind Caddy (TLS, HTTP/2), second request of the page. */
const h2 = load('h2-bytes.json');
if (h2) {
  const impls = Object.keys(h2.implementations);
  const rows = {};
  for (const op of ['C2: change page', 'C2: search', 'C2: sort', 'C: change page', 'C: search', 'C: sort']) {
    for (const proto of ['h2', 'h1']) {
      const totals = Object.fromEntries(impls.map((i) => [i, h2.implementations[i][proto]?.[op]?.total]));
      const baselines = impls.filter((i) => i !== '03-aegis-dom' && typeof totals[i] === 'number');
      const best = baselines.reduce((b, i) => (b === null || totals[i] < totals[b] ? i : b), null);
      rows[`${op} ${proto}`] = { aegis: totals['03-aegis-dom'], best, bestBytes: best ? totals[best] : NM, ratio: ratio(totals['03-aegis-dom'], best ? totals[best] : null), all: totals };
    }
  }
  const aegisC2 = h2.implementations['03-aegis-dom']?.h2?.['C2: search']?.samples?.[0];
  out.criteria['H-READ-H2'] = { search: rows['C2: search h2'], sort: rows['C2: sort h2'], page: rows['C2: change page h2'], eventId: aegisC2 ? { requestBodyBytes: aegisC2.requestBodyBytes, eventIdBytes: aegisC2.eventIdBytes } : NM, table: rows };
  md.push('## H-READ-H2 (bytes per operation on the wire, Caddy, TLS)', '', '| Operation | Aegis | best alternative | ratio |', '|---|---:|---|---:|');
  for (const [k, v] of Object.entries(rows)) md.push(`| ${k} | ${v.aegis ?? NM} | ${v.best ?? NM} ${v.bestBytes} | ${v.ratio} |`);
  md.push('');
}

/* H-DEFAULTS: originals as they ship against Aegis's defaults, 4G + CPU ×4, Scenario A. */
const g4 = load('phase0-4g.json');
const defaults = load('defaults.json');
if (g4 || defaults) {
  const loads = g4?.results?.loads ?? {};
  const aegis = loads['03-aegis-dom']?.cold;
  const rows = {};
  for (const t of ['01-react-spa', '02-react-astro', '04-vanilla', '05-htmx']) {
    const c = loads[t]?.cold;
    rows[t] = { fvp: c?.fvp?.p50 ?? NM, interactive: c?.interactiveFromTtfb?.p50 ?? NM, interactiveFromNav: c?.interactive?.p50 ?? NM, coldKiB: c?.wire?.p50 ? Number((c.wire.p50 / 1024).toFixed(1)) : NM, aegisFvpRatio: ratio(aegis?.fvp?.p50, c?.fvp?.p50), aegisInteractiveRatio: ratio(aegis?.interactiveFromTtfb?.p50, c?.interactiveFromTtfb?.p50) };
  }
  out.criteria['H-DEFAULTS'] = {
    aegis: { fvp: aegis?.fvp?.p50 ?? NM, interactive: aegis?.interactiveFromTtfb?.p50 ?? NM, interactiveFromNav: aegis?.interactive?.p50 ?? NM, coldKiB: aegis?.wire?.p50 ? Number((aegis.wire.p50 / 1024).toFixed(1)) : NM },
    originals: rows,
    headers: defaults ? Object.fromEntries(Object.entries(defaults.headers).map(([k, v]) => [k, v.checks])) : NM,
    headersBaselinesHaveAegisLacks: defaults?.missingAgainstAegis ?? NM,
    configChanges: defaults?.configChanges ?? NM,
  };
  md.push('## H-DEFAULTS (Scenario A, 4G + CPU ×4, cold; originals as they ship)', '', '| Implementation | cold FVP | cold interactive from TTFB | Aegis/it FVP | Aegis/it interactive |', '|---|---:|---:|---:|---:|');
  md.push(`| 03 Aegis DOM (defaults) | ${out.criteria['H-DEFAULTS'].aegis.fvp} | ${out.criteria['H-DEFAULTS'].aegis.interactive} | — | — |`);
  for (const [k, v] of Object.entries(rows)) md.push(`| ${k} | ${v.fvp} | ${v.interactive} | ${v.aegisFvpRatio} | ${v.aegisInteractiveRatio} |`);
  md.push('');
}

/* H-PILOT: per screen, Aegis / Next.js. */
const pilot = load('pilot/pilot.json');
if (pilot) {
  const screens = {};
  for (const [screen, by] of Object.entries(pilot.screens)) {
    const n = typeof by.next === 'object' ? by.next.cold : null;
    const a = typeof by.aegis === 'object' ? by.aegis.cold : null;
    const cpu = pilot.cpu?.[screen] ?? {};
    screens[screen] = {
      next: n ? { fvp: n.fvp.p50, interactive: n.interactive.p50, js: n.jsBytes.p50, bytes: n.bytes.p50, cpuMsPerView: cpu.next?.cpuMsPerView ?? NM } : by.next,
      aegis: a ? { fvp: a.fvp.p50, interactive: a.interactive.p50, js: a.jsBytes.p50, bytes: a.bytes.p50, cpuMsPerView: cpu.aegis?.cpuMsPerView ?? NM } : by.aegis,
      ratios: n && a ? { interactive: ratio(a.interactive.p50, n.interactive.p50), fvp: ratio(a.fvp.p50, n.fvp.p50), js: ratio(a.jsBytes.p50, n.jsBytes.p50), cpu: ratio(cpu.aegis?.cpuMsPerView, cpu.next?.cpuMsPerView) } : NM,
    };
  }
  out.criteria['H-PILOT'] = { screens, ops: pilot.ops, loc: load('pilot/loc.json'), seed: load('pilot/seed.json') };
  md.push('## H-PILOT (cold, 4G + CPU ×4; Aegis / Next.js)', '', '| Screen | Next FVP | Aegis FVP | Next interactive | Aegis interactive | Next JS (B) | Aegis JS (B) | Next CPU ms/view | Aegis CPU ms/view | ratios (int, FVP, JS, CPU) |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|---|');
  for (const [s, v] of Object.entries(screens)) {
    const f = (x, k) => (typeof x === 'object' ? x[k] : NM);
    md.push(`| ${s} | ${f(v.next, 'fvp')} | ${f(v.aegis, 'fvp')} | ${f(v.next, 'interactive')} | ${f(v.aegis, 'interactive')} | ${f(v.next, 'js')} | ${f(v.aegis, 'js')} | ${f(v.next, 'cpuMsPerView')} | ${f(v.aegis, 'cpuMsPerView')} | ${typeof v.ratios === 'object' ? `${v.ratios.interactive}, ${v.ratios.fvp}, ${v.ratios.js}, ${v.ratios.cpu}` : NM} |`);
  }
  md.push('');
}

writeFileSync(join(DIR, 'summary.md'), `${md.join('\n')}\n`);
writeFileSync(join(DIR, 'sprint9-summary.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out.criteria, null, 1).slice(0, 4000));
