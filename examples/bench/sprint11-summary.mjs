#!/usr/bin/env node
// Sprint 11: the measured numbers of each criterion of docs/criteria-phase2c.md from
// bench/results/sprint11/ (phase0-4g, phase0-bytes, h2-bytes, defaults, provenance-cost, pilot/,
// dev-reload-*.json, create-luxel-check.json, runtime-manifest.json, react-mistakes.json, fuzz/,
// mutation/). Nothing is measured here; a missing input is NOT MEASURED.
//
// The regressions use the definitions of the sprints that verified them. sprint8/9/10-summary.mjs
// are historical files (they name the project's old name and its result files); they are copied,
// renamed with scripts/rename-to-luxel.mjs, into <results>/.definitions/ and run there, in their
// chain (10 runs 9, which runs 8): regressions.md / regressions.json (Sprint 8 definitions),
// sprint9-definitions.md, sprint10-definitions.md.
//
// Tie rule (Sprint 11 only, never retroactive): in TIME criteria a difference of up to ±3 % between
// medians is a TIE. Where a criterion says "equal or better" / "not more than", a tie counts as met;
// where it says "better" / "beats", a tie counts as not met. Bytes have no margin.
//   node bench/sprint11-summary.mjs [<results dir>]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renameText } from '../../scripts/rename-to-luxel.mjs';

const DIR = process.argv[2] ?? join(import.meta.dirname, 'results', 'sprint11');
const load = (file) => (existsSync(join(DIR, file)) ? JSON.parse(readFileSync(join(DIR, file), 'utf8')) : null);
const NM = 'NOT MEASURED';
const num = (x) => typeof x === 'number' && Number.isFinite(x);
const ratio = (a, b) => (num(a) && num(b) && b > 0 ? Number((a / b).toFixed(3)) : NM);
/** "Not more than" for a time ratio: up to 3 % over the limit is a tie, and a tie is met. */
const timeAtMost = (r, limit) => (!num(r) ? NM : r <= limit ? 'VERIFIED' : r <= limit * 1.03 ? 'VERIFIED (tie)' : 'REFUTED');
const bytesAtMost = (r, limit) => (!num(r) ? NM : r <= limit ? 'VERIFIED' : 'REFUTED');

/* The earlier definitions, renamed and run on this directory. */
const defs = join(DIR, '.definitions');
mkdirSync(defs, { recursive: true });
for (const n of [8, 9, 10]) writeFileSync(join(defs, `sprint${n}-summary.mjs`), renameText(readFileSync(join(import.meta.dirname, `sprint${n}-summary.mjs`), 'utf8')));
try {
  execFileSync(process.execPath, [join(defs, 'sprint10-summary.mjs'), DIR], { stdio: 'ignore' });
} catch {}
if (existsSync(join(DIR, 'summary.md'))) renameSync(join(DIR, 'summary.md'), join(DIR, 'sprint10-definitions.md'));

const reg = load('regressions.json');
const s9 = load('sprint9-summary.json');
const s10 = load('sprint10-summary.json');
const out = { criteria: {}, regressions: {} };
const md = ['# Sprint 11 — measured results (the benchmark machine)', '', 'Derived by `examples/bench/sprint11-summary.mjs`. p50 unless stated. Earlier definitions: `regressions.md` (Sprint 8), `sprint9-definitions.md`, `sprint10-definitions.md`. Tie rule: ±3 % between medians in time criteria.', ''];

/* H-READ-H2 v2: bytes on the wire behind Caddy (TLS, HTTP/2), second request of the page. Bytes: no margin. */
const h2 = load('h2-bytes.json');
if (h2) {
  const impls = Object.keys(h2.implementations);
  const rows = {};
  for (const op of ['C2: search', 'C2: sort', 'C2: change page']) {
    const totals = Object.fromEntries(impls.map((i) => [i, h2.implementations[i].h2?.[op]?.total]));
    const alternatives = impls.filter((i) => i !== '03-luxel-dom' && num(totals[i]));
    const best = alternatives.reduce((b, i) => (b === null || totals[i] < totals[b] ? i : b), null);
    const r = ratio(totals['03-luxel-dom'], best ? totals[best] : null);
    rows[op] = { luxel: totals['03-luxel-dom'] ?? NM, best: best ?? NM, bestBytes: best ? totals[best] : NM, ratio: r, verdict: bytesAtMost(r, 1.0), all: totals };
  }
  const sample = h2.implementations['03-luxel-dom']?.h2?.['C2: search']?.samples?.[0];
  const a2 = Object.fromEntries(impls.map((i) => [i, h2.implementations[i].h2?.['A2: a valid transfer']?.total]));
  const verdicts = Object.values(rows).map((r) => r.verdict);
  out.criteria['H-READ-H2 v2'] = {
    rows,
    eventId: sample ? { requestBodyBytes: sample.requestBodyBytes, eventIdBytes: sample.eventIdBytes } : NM,
    a2Informative: a2,
    verdict: verdicts.includes(NM) ? NM : verdicts.includes('REFUTED') ? 'REFUTED' : 'VERIFIED',
  };
  md.push('## H-READ-H2 v2 (bytes per operation on the wire, Caddy, TLS, HTTP/2; second request)', '', '| Operation | Luxel | best alternative | ratio | verdict |', '|---|---:|---|---:|---|');
  for (const [k, v] of Object.entries(rows)) md.push(`| ${k} | ${v.luxel} | ${v.best} ${v.bestBytes} | ${v.ratio} | ${v.verdict} |`);
  md.push('', `Event id bytes in a read's body: ${sample?.eventIdBytes ?? NM} (body ${sample?.requestBodyBytes ?? NM} B). Verdict: **${out.criteria['H-READ-H2 v2'].verdict}**`, '');
} else out.criteria['H-READ-H2 v2'] = NM;

/* H-MODULE-BUDGETS v5 */
const manifest = load('runtime-manifest.json');
if (manifest) {
  // v5 says "modules ≤ 2 KiB"; v2–v4 applied that limit to new or enlarged modules. Both readings
  // are reported (the Sprint 11 report discusses it under "Criterios cuestionados").
  const previous = existsSync(join(DIR, '..', 'sprint10', 'runtime-manifest.json')) ? JSON.parse(readFileSync(join(DIR, '..', 'sprint10', 'runtime-manifest.json'), 'utf8')).modules : null;
  const core = manifest.modules.core.brotli;
  const modules = Object.entries(manifest.modules).filter(([k]) => k !== 'core');
  const overLiteral = modules.filter(([, m]) => m.brotli > 2048).map(([k, m]) => `${k} ${m.brotli}`);
  const enlarged = previous ? modules.filter(([k, m]) => !previous[k] || m.brotli > previous[k].brotli).map(([k, m]) => ({ module: k, before: previous[k]?.brotli ?? null, now: m.brotli, overBudget: m.brotli > 2048 })) : NM;
  const v4Over = Array.isArray(enlarged) ? enlarged.filter((e) => e.overBudget).map((e) => `${e.module} ${e.before} → ${e.now}`) : NM;
  out.criteria['H-MODULE-BUDGETS v5'] = {
    core,
    coreVerdict: core <= 8144 ? 'VERIFIED' : 'REFUTED',
    modules: Object.fromEntries(modules.map(([k, m]) => [k, m.brotli])),
    literal: { over: overLiteral, verdict: core <= 8144 && overLiteral.length === 0 ? 'VERIFIED' : 'REFUTED' },
    newOrEnlarged: { enlarged, over: v4Over, verdict: !Array.isArray(enlarged) ? NM : core <= 8144 && v4Over.length === 0 ? 'VERIFIED' : 'REFUTED' },
  };
  const c = out.criteria['H-MODULE-BUDGETS v5'];
  md.push('## H-MODULE-BUDGETS v5', '', `core ${core} B (≤ 8 144): ${c.coreVerdict}`, `modules: ${modules.map(([k, m]) => `${k} ${m.brotli}`).join(', ')}`, `- literal ("modules ≤ 2 KiB"): over ${overLiteral.join(', ') || 'none'} → **${c.literal.verdict}**`, `- v2–v4 reading (new or enlarged modules ≤ 2 KiB): enlarged ${Array.isArray(enlarged) ? enlarged.map((e) => `${e.module} ${e.before} → ${e.now}`).join(', ') || 'none' : NM} → **${c.newOrEnlarged.verdict}**`, '');
} else out.criteria['H-MODULE-BUDGETS v5'] = NM;

/* SEC-FUZZ-DIFF */
const diff = load('fuzz/diff.json');
const guided = load('fuzz/guided.json');
out.criteria['SEC-FUZZ-DIFF'] = {
  differential: diff ? { inputs: diff.inputs, discrepancies: diff.discrepancies, seconds: diff.seconds, workers: diff.workers } : NM,
  guided: guided ?? NM,
};
md.push('## SEC-FUZZ-DIFF', '', diff ? `- Differential: ${diff.inputs} inputs, ${diff.discrepancies} discrepancies (${diff.seconds} s, ${diff.workers} workers)` : `- Differential: ${NM}`);
if (guided) {
  // Criterion: ≥ 8 h of guided fuzzing in total (the targets in parallel, several processes each).
  md.push(`- Guided, final code: ${guided.processesPerTarget} processes per target, ${guided.secondsEach / 3600} h of wall clock (${guided.started} → ${guided.ended}), **${guided.totalCpuHours} CPU-hours in total**`);
  for (const [t, g] of Object.entries(guided.targets ?? {})) md.push(`  - ${t}: ${g.wallHours} h wall clock, ${g.cpuHours} CPU-hours, ${g.executions} executions, ${g.crashes} crashes (exits ${[...new Set(g.exits)].join(', ')})`);
} else md.push(`- Guided: ${NM}`);
md.push('');

/* H-MUTATION */
const mutation = load('mutation/summary.json');
if (mutation) {
  out.criteria['H-MUTATION'] = { total: mutation.total, groups: Object.fromEntries(Object.entries(mutation.groups).map(([k, g]) => [k, { killed: g.killed, total: g.total, score: g.score, survivors: g.survivors.length }])) };
  md.push('## H-MUTATION (Stryker 10.1.1)', '', '| Group | killed / total | score | survivors |', '|---|---:|---:|---:|');
  for (const [k, g] of Object.entries(out.criteria['H-MUTATION'].groups)) md.push(`| ${k} | ${g.killed} / ${g.total} | ${g.score} % | ${g.survivors} |`);
  md.push(`| **all** | ${mutation.total?.killed} / ${mutation.total?.total} | ${mutation.total?.score} % | |`, '', 'Survivors are analysed one by one in the Sprint 11 report.', '');
} else out.criteria['H-MUTATION'] = NM;

/* Informative: the cost of verifying provenance at start-up. */
const prov = load('provenance-cost.json');
out.criteria['Provenance cost (informative)'] = prov ? { startMs: prov.startMs, inProcessMs: prov.inProcessMs, build: prov.build, runs: prov.runs } : NM;
md.push('## Provenance verification cost (informative)', '', prov ? `Host start, median of ${prov.runs}: ${prov.startMs.withProvenance.median.toFixed(1)} ms with provenance vs ${prov.startMs.without.median.toFixed(1)} ms without (difference ${prov.startMs.differenceMedian.toFixed(1)} ms). In process: build files ${prov.inProcessMs.buildFiles.median.toFixed(2)} ms, served bytes ${prov.inProcessMs.servedBytes.median.toFixed(2)} ms (${prov.build.files} files, ${prov.build.served} served).` : NM, '');

/* Reproducible build (H-PROVENANCE part): two clean builds in two identical environments (two fresh
   containers from one image) decide; the Mac is reported beside them with the files that differ. */
const repro = { container: load('reproducible-build-container.json'), container2: load('reproducible-build-container-2.json'), mac: load('reproducible-build-mac.json') };
const digestOf = (r) => r?.digest ?? null;
const differing = (x, y) => (x && y ? Object.keys({ ...x.files, ...y.files }).filter((k) => x.files[k] !== y.files[k]) : null);
const sameEnv = repro.container && repro.container2 ? differing(repro.container, repro.container2) : null;
const macDiff = differing(repro.container, repro.mac);
out.criteria['H-PROVENANCE (reproducible build)'] = {
  commit: repro.container?.commit ?? NM,
  containers: repro.container && repro.container2 ? { digests: [digestOf(repro.container), digestOf(repro.container2)], files: repro.container.count, differing: sameEnv } : NM,
  verdict: sameEnv ? (sameEnv.length === 0 && repro.container.commit === repro.container2.commit ? 'VERIFIED' : 'REFUTED') : NM,
  mac: repro.mac ? { digest: digestOf(repro.mac), differingFromContainer: macDiff } : NM,
};
const rb = out.criteria['H-PROVENANCE (reproducible build)'];
md.push('## Reproducible build', '', repro.container && repro.container2
  ? `Commit ${rb.commit.slice(0, 7)}, ${repro.container.count} files. Two fresh containers: ${digestOf(repro.container).slice(0, 12)}… and ${digestOf(repro.container2).slice(0, 12)}…, ${sameEnv.length} files differ → **${rb.verdict}**. Mac (${repro.mac?.environment?.platform ?? NM}): ${repro.mac ? `${digestOf(repro.mac).slice(0, 12)}…, differs in ${macDiff.length} file(s): ${macDiff.join(', ') || 'none'}` : NM}.`
  : `NOT MEASURED`, '');

/* Regressions: every criterion verified in Sprints 5–10, with its own definition. */
const R = out.regressions;
const v8 = reg?.criteria ?? {};
for (const id of ['H-INTERACTIVE v2', 'H-WIRE-D', 'H-CSS-CRITICAL', 'H-DASH (bytes)', 'H-INTERACTIVE-B-C', 'H-BOOT-ARCH']) R[id] = v8[id] ? { verdict: v8[id].verdict, definition: 'Sprint 8 (regressions.json)' } : NM;
// H-BOOT-ARCH is a time criterion between medians ("al menos tan rápido como la mejor baseline", that is
// "igual o mejor"): with this sprint's tie rule, a ratio up to 1.03 is a tie and counts as met (ADR-053).
if (v8['H-BOOT-ARCH']?.ratio !== undefined) {
  const ratio = v8['H-BOOT-ARCH'].ratio;
  const sprint8 = v8['H-BOOT-ARCH'].verdict;
  R['H-BOOT-ARCH'] = { verdict: ratio <= 1.0 ? 'VERIFIED' : ratio <= 1.03 ? 'VERIFIED (tie, ±3 %)' : sprint8, ratio: Number(ratio.toFixed(3)), sprint8Verdict: sprint8, definition: `Sprint 8 definition, ratio ×${ratio.toFixed(3)} (Sprint 8 thresholds alone: ${sprint8}); tie rule applied` };
}
// Refuted when they were measured (Sprint 8 report), so not regressions; shown for completeness.
for (const id of ['H-TRANSACTIONS', 'H-STREAM']) R[`${id} (refuted in Sprint 8; informative)`] = v8[id] ? { verdict: v8[id].verdict, definition: 'Sprint 8 (regressions.json)' } : NM;

// H-DEFAULTS (Sprint 9): no original as it ships beats Luxel as it ships in FVP or interactivity. "Equal or better" → a tie is met.
const def = s9?.criteria?.['H-DEFAULTS'];
if (def && typeof def.originals === 'object') {
  const checks = Object.entries(def.originals).flatMap(([t, v]) => [[`${t} FVP`, v.luxelFvpRatio], [`${t} interactive`, v.luxelInteractiveRatio]]);
  const each = Object.fromEntries(checks.map(([k, r]) => [k, { ratio: r, verdict: timeAtMost(r, 1.0) }]));
  const vs = Object.values(each).map((e) => e.verdict);
  R['H-DEFAULTS'] = { each, verdict: vs.includes(NM) ? NM : vs.includes('REFUTED') ? 'REFUTED' : 'VERIFIED' };
} else R['H-DEFAULTS'] = NM;

// H-WIRE-A v2 (Sprint 10): HTTP/1.1 bytes ≤ 1.0 × best JSON baseline.
const wire = s10?.criteria?.['H-WIRE-A v2']?.http1;
R['H-WIRE-A v2'] = typeof wire === 'object' ? { ratio: wire.ratio, verdict: bytesAtMost(wire.ratio, 1.0) } : NM;

// H-PILOT v2 (Sprint 10): interactive ≤ 0.8 ×, FVP ≤ 1.0 ×, JS ≤ 0.25 ×, CPU ≤ 1.0 × on every comparable screen.
// The tie applies only where two medians are compared directly (FVP, CPU at 1.0); interactivity is
// against 0.8 × Next.js, a threshold, not a comparison of medians; JS is bytes.
const pilot = s10?.criteria?.['H-PILOT v2'];
if (pilot && typeof pilot.screens === 'object') {
  const failures = [];
  const ties = [];
  for (const [screen, v] of Object.entries(pilot.screens)) {
    if (!v.comparable) continue;
    const r = typeof v.ratios === 'object' ? v.ratios : {};
    for (const [k, limit, rule] of [['interactive', 0.8, 'strict'], ['fvp', 1.0, 'time'], ['js', 0.25, 'strict'], ['cpu', 1.0, 'time']]) {
      const x = r[k];
      if (!num(x)) failures.push(`${screen} ${k} ${NM}`);
      else if (x > limit) (rule === 'time' && x <= limit * 1.03 ? ties : failures).push(`${screen} ${k} ${x}`);
    }
  }
  R['H-PILOT v2'] = { failures, ties, verdict: failures.length ? 'REFUTED' : ties.length ? 'VERIFIED (tie)' : 'VERIFIED' };
} else R['H-PILOT v2'] = NM;

// H-PUBLIC-STATIC (Sprint 10), CPU part: login CPU per view ≤ 1.0 × Next.js ("not more than": a tie is met).
const pub = s10?.criteria?.['H-PUBLIC-STATIC (CPU part)'];
R['H-PUBLIC-STATIC (CPU part)'] = typeof pub === 'object' ? { ...pub, verdict: timeAtMost(pub.ratio, 1.0), note: 'the no-session and SEC-S10 halves are the security suite' } : NM;

// H-CREATE (Sprint 10).
const create = s10?.criteria?.['H-CREATE'];
R['H-CREATE'] = typeof create === 'object' ? { ok: create.ok, check: create.check, asef: create.asef, headerCount: create.headerCount, edits: create.edits?.changedFiles?.length ?? null, verdict: create.ok && create.headerCount === 10 && /^(pass|verified)$/i.test(String(create.asef)) && (create.edits?.changedFiles?.length ?? 1) === 0 ? 'VERIFIED' : 'REFUTED' } : NM;

// H-DEV-RELOAD (Sprint 10): reload p95 ≤ 500 ms and cold build ≤ 30 s (absolute limits).
const dev = s10?.criteria?.['H-DEV-RELOAD'];
if (dev && typeof dev === 'object') {
  const each = Object.fromEntries(Object.entries(dev).map(([k, v]) => [k, typeof v === 'object' ? { coldBuildMaxMs: v.coldBuildMaxMs, reloadP95Ms: v.reloadP95Ms, verdict: v.coldBuildMaxMs <= 30_000 && Object.values(v.reloadP95Ms).every((x) => num(x) && x <= 500) ? 'VERIFIED' : 'REFUTED' } : NM]));
  R['H-DEV-RELOAD'] = each;
} else R['H-DEV-RELOAD'] = NM;

// H-ERRORS (Sprint 10): at least 20 cases, each with code, file:line:column, explanation and alternative.
const errors = load('react-mistakes.json');
if (Array.isArray(errors)) {
  const useful = errors.filter((e) => /^LUXEL-[EW]\d{3}$/.test(e.code ?? '') && /:\d+:\d+$/.test(e.at ?? '') && e.message && e.suggestion);
  R['H-ERRORS'] = { cases: errors.length, useful: useful.length, verdict: errors.length >= 20 && useful.length === errors.length ? 'VERIFIED' : 'REFUTED' };
} else R['H-ERRORS'] = NM;

md.push('## Regressions (each with the definition of the sprint that verified it)', '', '| Criterion | Verdict | Detail |', '|---|---|---|');
for (const [k, v] of Object.entries(R)) {
  if (typeof v !== 'object') md.push(`| ${k} | ${NM} | |`);
  else if (k === 'H-DEV-RELOAD') for (const [p, e] of Object.entries(v)) md.push(`| ${k} (${p}) | ${typeof e === 'object' ? e.verdict : NM} | ${typeof e === 'object' ? `cold max ${e.coldBuildMaxMs} ms; reload p95 ${JSON.stringify(e.reloadP95Ms)}` : ''} |`);
  else md.push(`| ${k} | ${v.verdict ?? NM} | ${k === 'H-PILOT v2' ? `over: ${v.failures.join('; ') || 'none'}; ties: ${v.ties.join('; ') || 'none'}` : k === 'H-DEFAULTS' ? Object.entries(v.each).map(([c, e]) => `${c} ${e.ratio}`).join(', ') : k === 'H-ERRORS' ? `${v.useful}/${v.cases} useful` : k === 'H-WIRE-A v2' ? `×${v.ratio}` : k === 'H-PUBLIC-STATIC (CPU part)' ? `×${v.ratio}` : k === 'H-CREATE' ? `ok ${v.ok}; check ${v.check?.join(' ')}; ASEF ${v.asef}; headers ${v.headerCount}/10; edits ${v.edits}` : v.definition ?? ''} |`);
}
md.push('');

writeFileSync(join(DIR, 'summary.md'), `${md.join('\n')}\n`);
writeFileSync(join(DIR, 'sprint11-summary.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(md.join('\n'));
