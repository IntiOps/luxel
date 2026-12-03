#!/usr/bin/env node
// Sprint 12, Block A: summary of the frozen criteria H-PAINT-REAL, H-TASK, H-NEXT-RSC and H-TOTAL-COST
// (docs/criteria-phase2d.md) and the informative items (old FVP beside FCP/LCP, Event Timing), from
// the outputs of lab-real.mjs and pilot/pilot-real.mjs. Verdicts are recomputed here from the
// statistics with bench/lib/sprint12-verdicts.mjs (the one place that implements the frozen texts).
// Anything missing is NOT MEASURED; a series with n < 20 is NOT VALID (rule 4), never a verdict.
//
//   node bench/sprint12-summary.mjs --lab bench/results/sprint12/lab/lab-real.json \
//        --pilot bench/results/sprint12/pilot/pilot-real.json --out bench/results/sprint12
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { MIN_RUNS, NM, nextRsc, paintLab, paintPilot, taskLab, taskPilot, totalCost } from './lib/sprint12-verdicts.mjs';

const EXAMPLES = join(import.meta.dirname, '..');
const { values } = parseArgs({
  options: {
    lab: { type: 'string', default: join(EXAMPLES, 'bench', 'results', 'sprint12', 'lab', 'lab-real.json') },
    pilot: { type: 'string', default: join(EXAMPLES, 'bench', 'results', 'sprint12', 'pilot', 'pilot-real.json') },
    out: { type: 'string', default: join(EXAMPLES, 'bench', 'results', 'sprint12') },
  },
});
const load = (p) => (p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);
const lab = load(values.lab);
const pilot = load(values.pilot);
const obj = (v) => (v && typeof v === 'object' ? v : null);

/* ---------------- combine halves ---------------- */
function combine(...parts) {
  const verdicts = parts.map((p) => p.verdict);
  if (verdicts.includes('REFUTED')) return 'REFUTED';
  if (verdicts.some((v) => v.startsWith('NOT VALID'))) return verdicts.find((v) => v.startsWith('NOT VALID'));
  if (verdicts.some((v) => v.startsWith(NM))) return verdicts.every((v) => v.startsWith(NM)) ? NM : `${NM} (in part)`;
  return verdicts.some((v) => v.includes('tie')) ? 'VERIFIED (tie, ±3 %)' : 'VERIFIED';
}

/* ---------------- lab ---------------- */
const controls = lab?.meta?.controls ?? ['02-react-astro-css', '04-vanilla-css', '05-htmx-css'];
const labTargets = lab ? Object.keys(lab.stats.loads) : [];
const labLoad = (t, screen, m) => obj(lab?.stats?.loads?.[t]?.[screen])?.[m] ?? null;
const labTask = (t, task, m = 'taskMs') => obj(lab?.stats?.tasks?.[t]?.[task])?.[m] ?? null;
const paintLabV = lab ? paintLab(Object.fromEntries(labTargets.map((t) => [t, labLoad(t, 'A', 'fcp')])), { controls }) : { verdict: `${NM}: no lab-real.json` };
const taskLabV = lab ? taskLab(Object.fromEntries(['transfer', 'search'].map((k) => [k, Object.fromEntries(labTargets.map((t) => [t, labTask(t, k)]))])), { controls }) : { verdict: `${NM}: no lab-real.json` };

/* ---------------- the pilot application ---------------- */
const inputs = pilot?.verdictInputs;
const paintPilotV = inputs ? paintPilot(inputs.paintPilot) : { verdict: `${NM}: no pilot-real.json` };
const taskPilotV = inputs ? taskPilot(inputs.taskPilot) : { verdict: `${NM}: no pilot-real.json` };
const nextRscV = inputs ? nextRsc(inputs.nextRsc) : { verdict: `${NM}: no pilot-real.json` };
const totalCostV = inputs ? totalCost(inputs.totalCost) : { verdict: `${NM}: no pilot-real.json` };

const criteria = {
  'H-PAINT-REAL': { verdict: combine(paintLabV, paintPilotV), lab: paintLabV, pilot: paintPilotV, frozen: 'Escenario A: FCP > la mejor variante de control (con regla de empate); the pilot application: LCP > 0,5 × el the pilot application actual en alguna pantalla comparable' },
  'H-TASK': { verdict: combine(taskLabV, taskPilotV), lab: taskLabV, pilot: taskPilotV, frozen: 'the pilot application: > 0,8 × el the pilot application actual en alguna tarea; laboratorio: > la mejor variante de control (con regla de empate)' },
  'H-NEXT-RSC': { verdict: nextRscV.verdict, ...nextRscV, frozen: 'JS > 0,25 ×, o tiempo de tarea, LCP o CPU total peor que Next.js RSC (con regla de empate en los tiempos)' },
  'H-TOTAL-COST': { verdict: totalCostV.verdict, ...totalCostV, frozen: '> 1,0 × en alguna pantalla comparable' },
};

/* ---------------- informative ---------------- */
const informative = { oldFvp: { lab: {}, pilot: {} }, eventTiming: { lab: {}, pilot: {} } };
for (const t of labTargets) {
  for (const screen of ['A', 'B', 'C']) {
    const s = obj(lab.stats.loads[t]?.[screen]);
    if (s) informative.oldFvp.lab[`${t} ${screen}`] = { fvp: s.fvp, fcp: s.fcp, lcp: s.lcp, firstVisualChange: s.firstVisualChange, visuallyComplete: s.visuallyComplete };
  }
  for (const k of ['transfer', 'search']) {
    const s = obj(lab.stats.tasks[t]?.[k]);
    if (s) informative.eventTiming.lab[`${t} ${k}`] = { maxInteraction: s.maxInteraction, interactionsPerRun: s.interactionsPerRun };
  }
}
for (const [impl, byScreen] of Object.entries(pilot?.stats?.loads ?? {})) {
  for (const [screen, s] of Object.entries(byScreen)) if (obj(s)) informative.oldFvp.pilot[`${impl} ${screen}`] = { fvp: s.fvp, fcp: s.fcp, lcp: s.lcp, firstVisualChange: s.firstVisualChange, visuallyComplete: s.visuallyComplete };
}
for (const [impl, byTask] of Object.entries(pilot?.stats?.tasks ?? {})) {
  for (const [k, s] of Object.entries(byTask)) if (obj(s)) informative.eventTiming.pilot[`${impl} ${k}`] = { maxInteraction: s.maxInteraction, interactionsPerRun: s.interactionsPerRun };
}

/* ---------------- markdown ---------------- */
const f = (s) => (obj(s) && s.p50 !== null && s.p50 !== undefined ? s.p50 : NM);
const full = (s) => (obj(s) && s.p50 !== null && s.p50 !== undefined ? `${s.p50} / ${s.p75} / ${s.p95} [${s.ci95?.low}–${s.ci95?.high}] n=${s.n}` : NM);
const md = [];
md.push('# Sprint 12, Block A: indisputable measurements (summary)', '');
md.push(`Written by \`examples/bench/sprint12-summary.mjs\` from \`${values.lab}\` and \`${values.pilot}\`. Do not edit by hand.`, '');
for (const [name, src] of [['lab-real', lab], ['pilot-real', pilot]]) {
  if (!src) md.push(`- **${name}**: ${NM} (no file)`);
  else md.push(`- **${name}**: ${src.meta.date}, commit \`${src.meta.commit}\`${src.meta.dirty ? ' (+ uncommitted changes)' : ''}, ${src.meta.runs} runs, ${src.meta.os}, Chromium ${src.meta.chromium}${src.meta.smoke ? `, **${src.meta.smoke}**` : ''}`);
}
md.push('', `Statistics: p50 / p75 / p95 [95 % bootstrap CI of the median] (nearest rank; ≥ ${MIN_RUNS} runs per target or the verdict is NOT VALID). Tie rule: ±3 % of the reference median. Times in ms from navigation start.`, '');
md.push('## Verdicts', '', '| Criterion | Verdict | Refuted if (frozen) |', '|---|---|---|');
for (const [k, v] of Object.entries(criteria)) md.push(`| ${k} | **${v.verdict}** | ${v.frozen} |`);

md.push('', '## H-PAINT-REAL', '', `Lab half (Scenario A, FCP from PerformanceObserver): **${paintLabV.verdict}**. Luxel DOM ${paintLabV.luxel ?? NM} ms; best control variant ${paintLabV.best ? `${paintLabV.best.target} ${paintLabV.best.p50} ms` : NM}${paintLabV.comparison ? ` (ratio ×${paintLabV.comparison.ratio}, ${paintLabV.comparison.outcome})` : ''}.`, '');
md.push('| Target | FCP | FCP (trace) | LCP | LCP (trace) | first visual change | visually complete | old FVP |', '|---|---|---|---|---|---|---|---|');
for (const t of labTargets) {
  const s = obj(lab.stats.loads[t]?.A);
  if (!s) continue;
  md.push(`| ${t}${controls.includes(t) ? ' (control)' : ''} | ${full(s.fcp)} | ${f(s.traceFcp)} | ${full(s.lcp)} | ${f(s.traceLcp)} | ${f(s.firstVisualChange)} | ${f(s.visuallyComplete)} | ${f(s.fvp)} |`);
}
md.push('', `the pilot application half (LCP, Luxel ÷ current Next.js ≤ 0.5 on every comparable screen): **${paintPilotV.verdict}**.`, '', '| Screen | Luxel LCP | Next.js LCP | ratio | verdict |', '|---|---|---|---|---|');
for (const [screen, r] of Object.entries(paintPilotV.screens ?? {})) md.push(`| ${screen} | ${full(inputs.paintPilot[screen].luxel)} | ${full(inputs.paintPilot[screen].next)} | ${r.ratio ?? '-'} | ${r.verdict} |`);

md.push('', '## H-TASK', '', `Lab half (task time against the best control variant, tie rule): **${taskLabV.verdict}**.`, '', '| Task | Target | task time | method (runs) | text check | Event Timing max |', '|---|---|---|---|---|---|');
for (const k of ['transfer', 'search']) {
  for (const t of labTargets) {
    const s = obj(lab?.stats?.tasks?.[t]?.[k]);
    md.push(s ? `| ${k} | ${t}${controls.includes(t) ? ' (control)' : ''} | ${full(s.taskMs)} | ${Object.entries(s.methods).map(([m, n]) => `${m} ${n}`).join(', ')} | ${f(s.textCheckMs)} | ${f(s.maxInteraction)} |` : `| ${k} | ${t} | ${lab.stats.tasks[t]?.[k] ?? NM} | | | |`);
  }
}
for (const [k, r] of Object.entries(taskLabV.tasks ?? {})) md.push('', `- ${k}: ${r.verdict}${r.best ? ` (Luxel ${r.luxel}, best control ${r.best.target} ${r.best.p50}${r.comparison ? `, ×${r.comparison.ratio}` : ''})` : ''}`);
md.push('', `the pilot application half (task time Luxel ÷ current Next.js ≤ 0.8): **${taskPilotV.verdict}**.`, '', '| Task | Luxel | Next.js | ratio | verdict |', '|---|---|---|---|---|');
for (const [k, r] of Object.entries(taskPilotV.tasks ?? {})) md.push(`| ${k} | ${full(inputs.taskPilot[k].luxel)} | ${full(inputs.taskPilot[k].next)} | ${r.ratio ?? '-'} | ${r.verdict} |`);
if (pilot) md.push('', `First screen of task a: ${['luxel', 'next', 'rsc'].map((i) => `${i} ${obj(pilot.stats.tasks[i]?.a)?.firstScreen ?? NM}`).join(', ')}. Next.js a commit in the private pilot repository has no agency detail, so H-TASK compares task b up to the filtered list (b-search).`);

md.push('', '## H-NEXT-RSC', '', `**${nextRscV.verdict}** (JS: bytes, no margin, limit 0.25 ×; LCP, task time, CPU per view: tie rule).`, '', '| Part | Luxel | RSC | ratio | verdict |', '|---|---|---|---|---|');
for (const [k, r] of Object.entries(nextRscV.parts ?? {})) md.push(`| ${k} | ${r.luxel ?? '-'} | ${r.rsc ?? '-'} | ${r.ratio ?? '-'} | ${r.verdict} |`);

md.push('', '## H-TOTAL-COST', '', `**${totalCostV.verdict}** (total CPU per view, frontend + backend + database containers, median of the batch samples; Luxel ÷ current Next.js ≤ 1.0, no margin).`, '');
if (pilot) for (const [impl, c] of Object.entries(pilot.meta.cgroups ?? {})) md.push(`- cgroups ${impl}: ${c.available ? `readable under ${c.root} (${Object.entries(c.roles).map(([r, x]) => `${r} v${x.version}`).join(', ')})` : `${NM}: ${c.reason}`}`);
md.push('', '| Screen | Luxel ms/view | Next.js ms/view | ratio | verdict |', '|---|---|---|---|---|');
for (const [screen, r] of Object.entries(totalCostV.screens ?? {})) md.push(`| ${screen} | ${full(inputs.totalCost[screen].luxel)} | ${full(inputs.totalCost[screen].next)} | ${r.ratio ?? '-'} | ${r.verdict}${r.withinTie ? ' (within ±3 %)' : ''} |`);

md.push('', '## Informative (no verdict)', '', '### Old FVP beside FCP and LCP (p50)', '', '| Where | old FVP | FCP | LCP | first visual change | visually complete |', '|---|---|---|---|---|---|');
for (const [k, v] of [...Object.entries(informative.oldFvp.lab).map(([a, b]) => [`lab ${a}`, b]), ...Object.entries(informative.oldFvp.pilot).map(([a, b]) => [`the pilot application ${a}`, b])]) md.push(`| ${k} | ${f(v.fvp)} | ${f(v.fcp)} | ${f(v.lcp)} | ${f(v.firstVisualChange)} | ${f(v.visuallyComplete)} |`);
md.push('', '### Interaction latency (Event Timing, largest interaction per task run; durationThreshold 16 ms)', '', '| Where | max interaction p50 / p75 / p95 [CI] | interactions per run (p50) |', '|---|---|---|');
for (const [k, v] of [...Object.entries(informative.eventTiming.lab).map(([a, b]) => [`lab ${a}`, b]), ...Object.entries(informative.eventTiming.pilot).map(([a, b]) => [`the pilot application ${a}`, b])]) md.push(`| ${k} | ${full(v.maxInteraction)} | ${f(v.interactionsPerRun)} |`);
md.push('', 'Definitions: `examples/bench/lib/real-metrics.mjs` (header). Verdict code: `examples/bench/lib/sprint12-verdicts.mjs`.', '');

mkdirSync(values.out, { recursive: true });
writeFileSync(join(values.out, 'summary.md'), md.join('\n'));
writeFileSync(join(values.out, 'sprint12-blockA.json'), `${JSON.stringify({ sources: { lab: lab ? { path: values.lab, meta: lab.meta } : NM, pilot: pilot ? { path: values.pilot, meta: { ...pilot.meta, pilotPatch: undefined } } : NM }, criteria, informative }, null, 2)}\n`);
console.log(`wrote ${join(values.out, 'summary.md')} and sprint12-blockA.json`);
for (const [k, v] of Object.entries(criteria)) console.log(`  ${k}: ${v.verdict}`);
