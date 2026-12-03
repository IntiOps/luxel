#!/usr/bin/env node
// Sprint 4: derived tables from bench/results/sprint4/phase0-{local,4g}.json, compared with the
// Phase 0 results (bench/results/phase0/), plus the frozen Sprint 4 criteria computed from the
// measurements (docs/criteria-phase1a.md). Nothing is measured here.
//
//   node bench/sprint4-summary.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const EXAMPLES = join(import.meta.dirname, '..');
const load = (dir, series) => {
  const p = join(EXAMPLES, 'bench', 'results', dir, `phase0-${series}.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
};
const s4 = { local: load('sprint4', 'local'), '4g': load('sprint4', '4g') };
const p0 = { local: load('phase0', 'local'), '4g': load('phase0', '4g') };
if (!s4.local) throw new Error('sprint4/phase0-local.json not found');

const A = ['01-react-spa', '02-react-astro', '03-aegis-dom', '03-aegis-visual', '03-aegis-visual-pure', '04-vanilla', '05-htmx'];
const AEGIS_A = ['03-aegis-dom', '03-aegis-visual', '03-aegis-visual-pure'];
const D = ['03-aegis-dom device-panel', '03-aegis-visual device-panel', '03-aegis-visual-pure device-panel', '05-htmx device-panel'];
const NM = 'NOT MEASURED';
const md = [];
const out = { commits: Object.fromEntries(Object.entries(s4).map(([k, v]) => [k, v ? { commit: v.meta.commit, dirty: v.meta.dirty, date: v.meta.date } : null])), criteria: {} };
const r0 = (v) => (v === null || v === undefined ? NM : Math.round(v));
const kib = (v) => (v === null || v === undefined ? NM : (v / 1024).toFixed(1));

/* ── comparison Phase 0 → Sprint 4 ────────────────────────────────── */

const METRICS = [
  ['cold FCP (ms)', (d, t) => d.results.loads[t]?.cold.fcp.p50, r0],
  ['cold FVP (ms)', (d, t) => d.results.loads[t]?.cold.fvp.p50, r0],
  ['cold interactive from TTFB (ms)', (d, t) => d.results.loads[t]?.cold.interactiveFromTtfb.p50, r0],
  ['warm FVP (ms)', (d, t) => d.results.loads[t]?.warm.fvp.p50, r0],
  ['cold load (KiB)', (d, t) => d.results.loads[t]?.cold.wire.p50, kib],
  ['warm load (KiB)', (d, t) => d.results.loads[t]?.warm.wire.p50, kib],
  ['typical session (KiB)', (d, t) => d.results.typical[t]?.sessionWire.p50, kib],
  ['bytes per update, warm (B)', (d, t) => d.results.intensive[t]?.warm.bytesPerUpdate.p50, r0],
  ['valid action latency (ms)', (d, t) => d.results.typical[t]?.latency.valid?.p50, r0],
  ['duplicate latency (ms)', (d, t) => d.results.typical[t]?.latency.duplicate?.p50, r0],
  ['update latency, intensive warm (ms)', (d, t) => d.results.intensive[t]?.warm.updateLatency.p50, r0],
  ['INP (ms)', (d, t) => d.results.typical[t]?.inp.p50, r0],
  ['transfer response on the wire (B, HAR)', (d, t) => d.results.delta?.[t]?.negotiated.responseWire.p50, r0],
];

function comparison(series, targets, title) {
  const now = s4[series];
  const before = p0[series];
  if (!now) return;
  md.push(`\n### ${title} — series ${series}: Phase 0 → Sprint 4 (p50)\n`);
  md.push(`| Metric | ${targets.join(' | ')} |`);
  md.push(`|---|${targets.map(() => '---').join('|')}|`);
  for (const [name, pick, fmt] of METRICS) {
    const cells = targets.map((t) => {
      const b = before ? pick(before, t) : undefined;
      const a = pick(now, t);
      if ((a === undefined || a === null) && (b === undefined || b === null)) return '—';
      return `${b === undefined || b === null ? NM : fmt(b)} → **${a === undefined || a === null ? NM : fmt(a)}**`;
    });
    md.push(`| ${name} | ${cells.join(' | ')} |`);
  }
}

/* ── criteria ─────────────────────────────────────────────────────── */

function criteria() {
  const L = s4.local;
  const G = s4['4g'];
  // H-DELTA-REL v2: Aegis ≥ 10 % smaller than HTMX on the transferred size.
  const htmx = L.results.delta['05-htmx']?.negotiated.responseWire.p50;
  const delta = AEGIS_A.map((t) => {
    const a = L.results.delta[t]?.negotiated.responseWire.p50;
    return { target: t, aegis: a, htmx, smallerBy: a && htmx ? (htmx - a) / htmx : null };
  });
  const deltaOk = delta.every((x) => x.smallerBy !== null && x.smallerBy >= 0.1);
  out.criteria['H-DELTA-REL v2'] = { verdict: deltaOk ? 'VERIFIED' : 'REFUTED', delta };

  // H-AMORTIZATION v2: d̄ < f̄ (warm), and from some n ≤ 20 the Aegis curve stays below HTMX.
  const amort = {};
  for (const [scenario, htmxTarget, aegisTargets] of [
    ['A', '05-htmx', ['03-aegis-dom', '03-aegis-visual']],
    ['D-mini', '05-htmx device-panel', ['03-aegis-dom device-panel', '03-aegis-visual device-panel']],
  ]) {
    const h = L.results.intensive[htmxTarget];
    if (!h) {
      amort[scenario] = { status: NM };
      continue;
    }
    const H = h.warm.curve.map((p) => p.p50);
    const f = h.warm.bytesPerUpdate.p50;
    amort[scenario] = {
      fBar: f,
      aegis: aegisTargets.map((t) => {
        const r = L.results.intensive[t];
        const B = r.warm.curve.map((p) => p.p50);
        const d = r.warm.bytesPerUpdate.p50;
        // First n from which Aegis stays strictly below HTMX up to 20.
        let from = null;
        for (let n = 20; n >= 0; n -= 1) {
          if (B[n] < H[n]) from = n;
          else break;
        }
        return { target: t, dBar: d, dLessThanF: d < f, belowFrom: from, B0: B[0], B20: B[20], H0: H[0], H20: H[20] };
      }),
    };
    amort[scenario].holds = amort[scenario].aegis.every((x) => x.dLessThanF && x.belowFrom !== null);
  }
  const holdsA = amort.A?.holds === true;
  const holdsD = amort['D-mini']?.holds === true;
  out.criteria['H-AMORTIZATION v2'] = {
    verdict: holdsA && holdsD ? 'VERIFIED' : holdsA || holdsD ? 'PARTIALLY VERIFIED' : amort['D-mini']?.status === NM ? 'REFUTED (D-mini NOT MEASURED)' : 'REFUTED',
    amort,
  };

  // H-BOOT: Aegis DOM cold FVP ≤ 1.2 × Astro's, 4G series, Scenario A.
  if (G) {
    const aegis = G.results.loads['03-aegis-dom']?.cold.fvp.p50;
    const astro = G.results.loads['02-react-astro']?.cold.fvp.p50;
    out.criteria['H-BOOT'] = { verdict: aegis !== undefined && astro ? (aegis <= 1.2 * astro ? 'VERIFIED' : 'REFUTED') : NM, aegisDomColdFvp: aegis, astroColdFvp: astro, ratio: aegis && astro ? aegis / astro : null, limit: astro ? 1.2 * astro : null };
  } else {
    out.criteria['H-BOOT'] = { verdict: NM };
  }

  // Informative: ASEF of the two Aegis apps, runtime file shared.
  const inv = (t) => L.results.inventory[t] ?? [];
  const aegisHashes = new Set([...AEGIS_A, ...D.slice(0, 3)].flatMap((t) => inv(t).map((i) => i.sha256)));
  out.criteria['ASEF (informative)'] = { aegisDistinctExecutables: aegisHashes.size, files: [...new Set([...AEGIS_A, ...D.slice(0, 3)].flatMap((t) => inv(t).map((i) => i.path)))] };

  md.push('\n## Frozen Sprint 4 criteria, computed\n');
  md.push(`- **H-DELTA-REL v2:** ${out.criteria['H-DELTA-REL v2'].verdict}. ${delta.map((x) => `${x.target}: ${x.aegis} B against HTMX ${x.htmx} B (${x.smallerBy === null ? NM : `${(x.smallerBy * 100).toFixed(1)} % smaller`})`).join('; ')}.`);
  for (const [scenario, a] of Object.entries(amort)) {
    if (a.status) {
      md.push(`- **H-AMORTIZATION v2, ${scenario}:** ${a.status}.`);
      continue;
    }
    md.push(`- **H-AMORTIZATION v2, ${scenario}:** f̄ (HTMX) = ${r0(a.fBar)} B. ${a.aegis.map((x) => `${x.target}: d̄ = ${r0(x.dBar)} B (${x.dLessThanF ? 'd̄ < f̄' : 'd̄ ≥ f̄'}), below HTMX from n = ${x.belowFrom ?? 'never'} (B(0) ${x.B0} vs ${x.H0}, B(20) ${x.B20} vs ${x.H20})`).join('; ')}.`);
  }
  md.push(`  → **${out.criteria['H-AMORTIZATION v2'].verdict}**`);
  const b = out.criteria['H-BOOT'];
  md.push(`- **H-BOOT:** ${b.verdict}. Aegis DOM cold FVP ${r0(b.aegisDomColdFvp)} ms against Astro ${r0(b.astroColdFvp)} ms (limit 1.2 × = ${r0(b.limit)} ms; ratio ${b.ratio ? b.ratio.toFixed(2) : NM}).`);
  md.push(`- **ASEF (informative):** the six Aegis pages load ${out.criteria['ASEF (informative)'].aegisDistinctExecutables} distinct executable(s): ${out.criteria['ASEF (informative)'].files.join(', ')}.`);
}

md.push(`# Sprint 4 — derived tables\n\nSprint 4: ${Object.entries(out.commits).map(([k, v]) => (v ? `${k} commit ${v.commit}${v.dirty ? ' (dirty)' : ''}, ${v.date}` : `${k} ${NM}`)).join('; ')}. Phase 0: commit ${p0.local?.meta.commit ?? NM}.`);
criteria();
for (const series of ['local', '4g']) {
  comparison(series, A, 'Scenario A');
  comparison(series, D, 'D-mini');
}
const inf = Object.keys(s4.local.results.loads).filter((t) => t.includes(' build]'));
if (inf.length) {
  md.push('\n### Informative builds (local; not used for verdicts)\n');
  md.push('| Target | cold load KiB | cold FVP ms |');
  md.push('|---|---|---|');
  for (const t of inf) md.push(`| ${t} | ${kib(s4.local.results.loads[t].cold.wire.p50)} | ${r0(s4.local.results.loads[t].cold.fvp.p50)} |`);
}
const dir = join(EXAMPLES, 'bench', 'results', 'sprint4');
writeFileSync(join(dir, 'sprint4-summary.json'), JSON.stringify(out, null, 2));
writeFileSync(join(dir, 'sprint4-summary.md'), `${md.join('\n')}\n`);
console.log(`wrote ${join(dir, 'sprint4-summary.md')}`);
