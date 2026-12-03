#!/usr/bin/env node
// Sprint 5: derived tables from bench/results/sprint5/ (phase0-{local,4g}.json and
// server-cost.json), all measured in one execution on the official machine (the benchmark machine).
// Aegis DOM appears twice: in the Sprint 4 model and in the slot model. The frozen Sprint 5
// criteria that depend on measurements are computed here (docs/criteria-phase1b.md). Nothing is
// measured here; numbers from earlier sprints (another machine) are not compared.
//
//   node bench/sprint5-summary.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(import.meta.dirname, 'results', 'sprint5');
const load = (file) => (existsSync(join(DIR, file)) ? JSON.parse(readFileSync(join(DIR, file), 'utf8')) : null);
const runs = { local: load('phase0-local.json'), '4g': load('phase0-4g.json') };
const cost = load('server-cost.json');
const NM = 'NOT MEASURED';

const A = ['01-react-spa', '02-react-astro', '03-aegis-dom [sprint4 model]', '03-aegis-dom', '03-aegis-visual', '03-aegis-visual-pure', '04-vanilla', '05-htmx'];
const D = ['03-aegis-dom device-panel [sprint4 model]', '03-aegis-dom device-panel', '03-aegis-visual device-panel', '03-aegis-visual-pure device-panel', '05-htmx device-panel'];
const LABEL = (t) => t.replace('03-aegis-dom [sprint4 model]', '03 DOM (S4 model)').replace('03-aegis-dom device-panel [sprint4 model]', '03 DOM (S4 model)').replace(/^03-aegis-dom( device-panel)?$/, '03 DOM (slots)').replace(/^03-aegis-visual-pure( device-panel)?$/, '03 Pure').replace(/^03-aegis-visual( device-panel)?$/, '03 Visual').replace(' device-panel', '');
const r0 = (v) => (v === null || v === undefined ? NM : String(Math.round(v)));
const kib = (v) => (v === null || v === undefined ? NM : (v / 1024).toFixed(1));

const METRICS = [
  ['cold FCP (ms)', (d, t) => d.results.loads[t]?.cold.fcp, r0],
  ['cold FVP (ms)', (d, t) => d.results.loads[t]?.cold.fvp, r0],
  ['cold interactive from TTFB (ms)', (d, t) => d.results.loads[t]?.cold.interactiveFromTtfb, r0],
  ['warm FVP (ms)', (d, t) => d.results.loads[t]?.warm.fvp, r0],
  ['cold load (KiB)', (d, t) => d.results.loads[t]?.cold.wire, kib],
  ['warm load (KiB)', (d, t) => d.results.loads[t]?.warm.wire, kib],
  ['typical session (KiB)', (d, t) => d.results.typical[t]?.sessionWire, kib],
  ['bytes per update, warm (B)', (d, t) => d.results.intensive[t]?.warm.bytesPerUpdate, r0],
  ['valid action latency (ms)', (d, t) => d.results.typical[t]?.latency.valid, r0],
  ['update latency, intensive warm (ms)', (d, t) => d.results.intensive[t]?.warm.updateLatency, r0],
  ['INP (ms)', (d, t) => d.results.typical[t]?.inp, r0],
  ['transfer response on the wire (B, HAR)', (d, t) => d.results.delta?.[t]?.negotiated.responseWire, r0],
];

const md = ['# Sprint 5 — measured results (the benchmark machine)', '', 'Derived by `examples/bench/sprint5-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses where it matters. Do not edit by hand.', ''];
const out = { criteria: {} };

for (const [series, data] of Object.entries(runs)) {
  if (!data) {
    md.push(`## Series ${series}: ${NM}`, '');
    continue;
  }
  const m = data.meta;
  md.push(`## Series ${series}`, '');
  md.push(`- Commit \`${m.commit}\`${m.dirty ? ' (**dirty**)' : ''}, Sprint 4 checkout \`${m.s4Checkout?.commit ?? NM}\`; ${m.date}; ${m.durationMinutes} min.`);
  md.push(`- ${m.cpu}, ${m.ramGiB} GiB, ${m.os}; Node ${m.node}; Chromium ${m.chromium} ${JSON.stringify(m.chromiumArgs ?? [])}; ${m.postgres ?? 'PostgreSQL ' + NM}.`);
  md.push(`- Throttle: ${m.throttle ? `${m.throttle.latency} ms RTT, ${Math.round((m.throttle.downloadThroughput * 8) / 1024)} kbps down, CPU ×${m.throttle.cpu}` : 'none (local)'}; ${m.runs} runs + ${m.warmupRuns} warm-up; GPU ${m.gpu ?? NM}; load average at the end ${JSON.stringify(m.loadAverageAtEnd)}.`, '');
  for (const [title, targets] of [
    ['Scenario A', A],
    ['D-mini', D],
  ]) {
    const present = targets.filter((t) => data.results.loads[t]);
    md.push(`### ${title}`, '', `| Metric | ${present.map(LABEL).join(' | ')} |`, `|---|${present.map(() => '---').join('|')}|`);
    for (const [name, pick, fmt] of METRICS) {
      const cells = present.map((t) => {
        const s = pick(data, t);
        if (!s) return '—';
        return name.includes('FVP') || name.includes('interactive') ? `${fmt(s.p50)} (${fmt(s.p95)})` : fmt(s.p50);
      });
      if (cells.every((c) => c === '—')) continue;
      md.push(`| ${name} | ${cells.join(' | ')} |`);
    }
    md.push('');
  }
}

/* ── criteria ───────────────────────────────────────────────────── */
const g4 = runs['4g'];
const fvp = (t) => g4?.results.loads[t]?.cold.fvp.p50;
const inter = (t) => g4?.results.loads[t]?.cold.interactiveFromTtfb.p50;
if (g4) {
  const ratio = fvp('03-aegis-dom') / fvp('02-react-astro');
  out.criteria['H-BOOT v2'] = { aegisDom: fvp('03-aegis-dom'), astro: fvp('02-react-astro'), ratio: Number(ratio.toFixed(3)), verdict: ratio > 1.2 ? 'REFUTED' : ratio > 1.0 ? 'PARTIALLY VERIFIED' : 'VERIFIED', samples: { aegis: g4.raw.loads['03-aegis-dom']?.map((x) => x.cold.fvp), astro: g4.raw.loads['02-react-astro']?.map((x) => x.cold.fvp) } };
  out.criteria['H-INTERACTIVE'] = { aegisDom: inter('03-aegis-dom'), astro: inter('02-react-astro'), verdict: inter('03-aegis-dom') >= inter('02-react-astro') ? 'REFUTED' : 'VERIFIED' };
  out.criteria.sprint4ModelInSameRun = { coldFvp: fvp('03-aegis-dom [sprint4 model]'), coldInteractiveFromTtfb: inter('03-aegis-dom [sprint4 model]') };
}
if (cost) {
  out.criteria['H-SLOT-COST'] = { ratio: cost.verdictRatio.aegisOverAstro, verdict: cost.verdictRatio.aegisOverAstro > 0.25 ? 'REFUTED' : 'VERIFIED', results: cost.results };
  md.push('## Server cost per page view (1,000 warm requests, sequential)', '', `Commit \`${cost.meta.commit}\`${cost.meta.dirty ? ' (**dirty**)' : ''}; ${cost.meta.cpu}; Node ${cost.meta.node}; ${cost.meta.postgres ?? ''}`, '');
  md.push('| Target | p50 (ms) | p95 (ms) | mean (ms) | CPU per view (ms) | bytes per view |', '|---|---|---|---|---|---|');
  for (const r of cost.results) md.push(`| ${r.name}${r.informative ? ' (informative)' : ''} | ${r.ms.p50} | ${r.ms.p95} | ${r.ms.mean} | ${r.cpuMsPerView} | ${r.encodedBytesPerView} |`);
  md.push('', `H-SLOT-COST: Aegis p50 / Astro p50 = **${cost.verdictRatio.aegisOverAstro}** (refuted if > 0.25).`, '');
}
md.push('## Criteria computed from the measurements', '', '```json', JSON.stringify(out.criteria, (k, v) => (k === 'results' ? undefined : v), 2), '```', '');
writeFileSync(join(DIR, 'sprint5-summary.md'), `${md.join('\n')}\n`);
writeFileSync(join(DIR, 'sprint5-summary.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(md.slice(-12).join('\n'));
