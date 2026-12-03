// Sprint 12, Block A: the verdicts of the frozen criteria (docs/criteria-phase2d.md), computed from
// the outputs of lab-real.mjs and pilot/pilot-real.mjs. Shared by those scripts and
// sprint12-summary.mjs, so the verdict is computed in exactly one place.
//
// Rules applied (Paso 0 of Sprint 12):
//   - Statistical rule (4): a time series with a verdict needs ≥ 20 runs per target; otherwise the
//     verdict is "NOT VALID (n < 20)" and nothing is claimed. The verdict uses the median (p50).
//   - Tie rule (3): in time criteria that compare two medians, ±3 % (of the reference median) is a tie;
//     "igual o mejor" counts it as met, "mejor" as not met. Absolute thresholds (0.5 ×, 0.8 ×, 1.0 ×)
//     and bytes have no margin.
// How each frozen text maps to a computation is written next to each function.
import { compareMedians } from './real-metrics.mjs';

export const MIN_RUNS = 20;
export const NM = 'NOT MEASURED';

const p50 = (s) => (s && typeof s === 'object' && typeof s.p50 === 'number' ? s.p50 : null);
const nOf = (s) => (s && typeof s === 'object' ? (s.n ?? 0) : 0);

/** NOT MEASURED / NOT VALID guard for a list of series; null when every series is usable. */
function guard(series, minRuns = MIN_RUNS) {
  if (series.some((s) => p50(s) === null)) return NM;
  const small = series.filter((s) => nOf(s) < minRuns);
  if (small.length) return `NOT VALID (n = ${Math.min(...series.map(nOf))} < ${minRuns}: rule 4)`;
  return null;
}

/**
 * A criterion's verdict from its parts: REFUTED if any part is; NOT VALID if any part is; NOT MEASURED
 * if every part is, "NOT MEASURED (in part)" if some are; otherwise VERIFIED (noting a tie).
 */
export function finalVerdict(parts) {
  if (parts.length === 0) return NM;
  if (parts.includes('REFUTED')) return 'REFUTED';
  const invalid = parts.find((v) => v.startsWith('NOT VALID'));
  if (invalid) return invalid;
  const missing = parts.filter((v) => v.startsWith(NM)).length;
  if (missing === parts.length) return NM;
  if (missing) return `${NM} (in part)`;
  return parts.some((v) => v.includes('tie')) ? 'VERIFIED (tie, ±3 %)' : 'VERIFIED';
}

/** The control variant with the lowest median of a metric. */
export function bestOf(statsByTarget, controls) {
  let best = null;
  for (const c of controls) {
    const v = p50(statsByTarget[c]);
    if (v !== null && (best === null || v < best.p50)) best = { target: c, p50: v, n: nOf(statsByTarget[c]) };
  }
  return best;
}

/**
 * H-PAINT-REAL, lab half. Frozen: "Escenario A: FCP > la mejor variante de control (con regla de
 * empate)" refutes. Computation: FCP p50 (PerformanceObserver) of Luxel DOM against the lowest FCP p50
 * among the CSS control variants (same configuration as Luxel); hypothesis "igual o antes" → a tie is
 * met.
 */
export function paintLab(fcpByTarget, { luxel = '03-luxel-dom', controls, minRuns = MIN_RUNS } = {}) {
  const best = bestOf(fcpByTarget, controls);
  const g = guard([fcpByTarget[luxel], best ? fcpByTarget[best.target] : null], minRuns);
  if (g) return { verdict: g, luxel: p50(fcpByTarget[luxel]), best };
  const c = compareMedians(p50(fcpByTarget[luxel]), best.p50, { requirement: 'equal-or-better' });
  return { verdict: c.met ? (c.outcome === 'tie' ? 'VERIFIED (tie, ±3 %)' : 'VERIFIED') : 'REFUTED', luxel: c.candidate, best, comparison: c };
}

/**
 * H-PAINT-REAL, the pilot application half. Frozen: "the pilot application: LCP > 0,5 × el the pilot application actual en alguna pantalla comparable"
 * refutes. Computation: per comparable screen, LCP p50 Luxel ÷ LCP p50 current Next.js; refuted if any
 * ratio > 0.5 (a threshold: no tie margin).
 */
export function paintPilot(lcpByScreen, { minRuns = MIN_RUNS } = {}) {
  const screens = {};
  for (const [screen, { luxel, next }] of Object.entries(lcpByScreen)) {
    const g = guard([luxel, next], minRuns);
    if (g) {
      screens[screen] = { verdict: g, luxel: p50(luxel), next: p50(next) };
      continue;
    }
    const ratio = p50(luxel) / p50(next);
    screens[screen] = { luxel: p50(luxel), next: p50(next), ratio: Number(ratio.toFixed(3)), limit: 0.5, verdict: ratio > 0.5 ? 'REFUTED' : 'VERIFIED' };
  }
  const verdict = finalVerdict(Object.values(screens).map((s) => s.verdict));
  return { verdict, screens };
}

/**
 * H-TASK. Frozen: "the pilot application: > 0,8 × el the pilot application actual en alguna tarea; laboratorio: > la mejor variante de
 * control (con regla de empate)" refutes. The pilot application: task p50 Luxel ÷ current Next.js > 0.8 (threshold, no
 * margin). Lab: task p50 Luxel against the lowest control p50, tie rule ("antes" is refuted only by
 * "> la mejor", so a tie is met).
 */
export function taskPilot(taskByName, { minRuns = MIN_RUNS } = {}) {
  const tasks = {};
  for (const [task, { luxel, next }] of Object.entries(taskByName)) {
    const g = guard([luxel, next], minRuns);
    if (g) {
      tasks[task] = { verdict: g, luxel: p50(luxel), next: p50(next) };
      continue;
    }
    const ratio = p50(luxel) / p50(next);
    tasks[task] = { luxel: p50(luxel), next: p50(next), ratio: Number(ratio.toFixed(3)), limit: 0.8, verdict: ratio > 0.8 ? 'REFUTED' : 'VERIFIED' };
  }
  return { verdict: finalVerdict(Object.values(tasks).map((t) => t.verdict)), tasks };
}

export function taskLab(taskStatsByName, { luxel = '03-luxel-dom', controls, minRuns = MIN_RUNS } = {}) {
  const tasks = {};
  for (const [task, byTarget] of Object.entries(taskStatsByName)) {
    const best = bestOf(byTarget, controls);
    const g = guard([byTarget[luxel], best ? byTarget[best.target] : null], minRuns);
    if (g) {
      tasks[task] = { verdict: g, luxel: p50(byTarget[luxel]), best };
      continue;
    }
    const c = compareMedians(p50(byTarget[luxel]), best.p50, { requirement: 'equal-or-better' });
    tasks[task] = { luxel: c.candidate, best, comparison: c, verdict: c.met ? (c.outcome === 'tie' ? 'VERIFIED (tie, ±3 %)' : 'VERIFIED') : 'REFUTED' };
  }
  return { verdict: finalVerdict(Object.values(tasks).map((t) => t.verdict)), tasks };
}

/**
 * H-NEXT-RSC. Frozen: "JS > 0,25 ×, o tiempo de tarea, LCP o CPU total peor que Next.js RSC (con regla
 * de empate en los tiempos)" refutes. On the 3 screens (login, agencies, agency detail) and the two
 * tasks: JS bytes per screen Luxel ÷ RSC > 0.25 (bytes: no margin); task time, LCP and total CPU per
 * view: "peor" with the tie rule (a tie is not worse). CPU per view is CPU time, so the tie rule of
 * "los tiempos" is applied to it as well (as Sprint 11 did for H-PILOT v2 CPU); the strict ratio is
 * reported beside it.
 */
export function nextRsc({ jsByScreen, lcpByScreen, taskByName, cpuByScreen }, { minRuns = MIN_RUNS } = {}) {
  const parts = {};
  for (const [screen, { luxel, rsc }] of Object.entries(jsByScreen ?? {})) {
    if (typeof luxel !== 'number' || typeof rsc !== 'number') {
      parts[`JS ${screen}`] = { verdict: NM };
      continue;
    }
    const ratio = luxel / rsc;
    parts[`JS ${screen}`] = { luxel, rsc, ratio: Number(ratio.toFixed(3)), limit: 0.25, verdict: ratio > 0.25 ? 'REFUTED' : 'VERIFIED' };
  }
  const timed = (label, pairs, minimum) => {
    for (const [k, { luxel, rsc }] of Object.entries(pairs ?? {})) {
      const g = guard([luxel, rsc], minimum);
      if (g) {
        parts[`${label} ${k}`] = { verdict: g, luxel: p50(luxel), rsc: p50(rsc) };
        continue;
      }
      const c = compareMedians(p50(luxel), p50(rsc), { requirement: 'equal-or-better' });
      parts[`${label} ${k}`] = { luxel: c.candidate, rsc: c.reference, ratio: c.ratio, outcome: c.outcome, verdict: c.met ? (c.outcome === 'tie' ? 'VERIFIED (tie, ±3 %)' : 'VERIFIED') : 'REFUTED' };
    }
  };
  timed('LCP', lcpByScreen, minRuns);
  timed('task', taskByName, minRuns);
  timed('CPU/view', cpuByScreen, minRuns);
  const verdict = finalVerdict(Object.values(parts).map((p) => p.verdict));
  return { verdict, parts };
}

/**
 * H-TOTAL-COST. Frozen: "> 1,0 × en alguna pantalla comparable" refutes. Total CPU per view
 * (frontend + backend + database containers) p50 Luxel ÷ current Next.js, per screen; a threshold, no
 * margin (ties within ±3 % are flagged, not counted as met or refuted differently).
 */
export function totalCost(cpuByScreen, { minRuns = MIN_RUNS } = {}) {
  const screens = {};
  for (const [screen, { luxel, next }] of Object.entries(cpuByScreen)) {
    const g = guard([luxel, next], minRuns);
    if (g) {
      screens[screen] = { verdict: g };
      continue;
    }
    const ratio = p50(luxel) / p50(next);
    screens[screen] = { luxel: p50(luxel), next: p50(next), ratio: Number(ratio.toFixed(3)), limit: 1.0, withinTie: Math.abs(ratio - 1) <= 0.03, verdict: ratio > 1.0 ? 'REFUTED' : 'VERIFIED' };
  }
  const verdict = finalVerdict(Object.values(screens).map((s) => s.verdict));
  return { verdict, screens };
}
