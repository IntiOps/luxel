#!/usr/bin/env node
// Sprint 11 (H-MUTATION): mutation testing of the critical modules with Stryker (command runner,
// mutants switched in place by environment variable, so child processes see them too).
//
//   node tests/mutation/run.mjs [--groups tokens,support,…] [--concurrency N] [--out <dir>]
//
// Each group mutates the compiled JavaScript of one critical area (packages/*/dist/src, what runs)
// and runs the tests that must kill those mutants. In a large file only the security-relevant
// functions are mutated (found by name, so the ranges follow the code). The summary lists every
// survivor; docs/sprints/sprint-11-report.md analyses them.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const OUT = arg('--out', join(import.meta.dirname, '.results'));
const CONCURRENCY = Number(arg('--concurrency', 8));
mkdirSync(OUT, { recursive: true });
const WORK = join(import.meta.dirname, '.work');
mkdirSync(WORK, { recursive: true });

/** Lines of the function that starts at the first line matching `start`, to its closing line at the same indent. */
function range(file, start) {
  const lines = readFileSync(join(ROOT, file), 'utf8').split('\n');
  const from = lines.findIndex((l) => start.test(l));
  if (from < 0) throw new Error(`${file}: no line matches ${start}`);
  const indent = lines[from].match(/^\s*/)[0];
  const to = lines.findIndex((l, i) => i > from && (l === `${indent}}` || l === `${indent}},` || l === `${indent}};`));
  return `${file}:${from + 1}-${to + 1}`;
}

const unit = (pkg) => `packages/${pkg}/dist/test/`;
// The security suites that exercise the gateway through real hosts. Only suites that are safe to run
// in parallel are listed (port 0 or OS-assigned ports, per-process or random schemas): with mutants
// run concurrently, a port collision would fail a run and count as a kill. Not listed for that
// reason: reads, wire-fuzz, matrix, authz-matrix, sprint7/8/9 (fixed or narrow random ports).
const s = (name) => `tests/security/${name}.test.mjs`;
const HOSTED = [s('redteam'), s('static-review'), s('sprint10'), s('incident')];
export const GROUPS = {
  tokens: { mutate: ['packages/gateway/dist/src/view-token.js'], tests: ['tests/security/critical/tokens.test.mjs', unit('gateway'), s('sprint10'), s('provenance')] },
  support: { mutate: ['packages/gateway/dist/src/support.js'], tests: ['tests/security/critical/support.test.mjs', 'tests/security/critical/gateway-exact.test.mjs', unit('gateway'), ...HOSTED] },
  gateway: { mutate: ['packages/gateway/dist/src/gateway.js'], tests: ['tests/security/critical/gateway.test.mjs', 'tests/security/critical/gateway-exact.test.mjs', unit('gateway'), ...HOSTED, s('provenance'), s('pilot-gaps')] },
  // ADR-075 (0.6.0): the containment list, its rules and the poll. The checks inside gateway.js and host.js are
  // removed one by one by tests/mutation/containment-controls.mjs (criterion C-14).
  containment: { mutate: ['packages/gateway/dist/src/containment.js'], tests: ['tests/security/critical/containment.test.mjs', 'tests/security/critical/containment-exact.test.mjs', s('containment')] },
  provenance: { mutate: ['packages/gateway/dist/src/provenance.js'], tests: ['tests/security/critical/provenance-unit.test.mjs', s('provenance'), s('incident'), s('redteam')] },
  policies: {
    mutate: () => [
      range('packages/server/dist/src/index.js', /^\s+const allowedBy = /),
      range('packages/server/dist/src/index.js', /^\s+async load\(session\) \{/),
      range('packages/server/dist/src/index.js', /^\s+async handleEvent\(session, event\) \{/),
      range('packages/server/dist/src/index.js', /^function inputProblem\(/),
    ],
    tests: ['tests/security/critical/policies.test.mjs', 'tests/security/critical/policies-exact.test.mjs', unit('server'), s('redteam'), s('static-review')],
  },
  protocol: {
    mutate: ['packages/protocol/dist/src/wire.js', 'packages/protocol/dist/src/lean.js', 'packages/protocol/dist/src/grammar.js', 'packages/protocol/dist/src/codes.js'],
    // The runtime decodes answers and states, the gateway encodes them: their unit suites use the codecs.
    tests: ['tests/security/critical/protocol.test.mjs', unit('protocol'), unit('runtime'), unit('gateway'), 'scripts/fixtures.test.mjs', 'tests/security/fuzz-regressions.test.mjs'],
  },
  projector: { mutate: ['packages/gateway/dist/src/projector.js'], tests: ['tests/security/critical/projector.test.mjs', unit('gateway'), 'tests/security/slots-projector.test.mjs', 'tests/security/mxss.test.mjs'] },
  sessions: { mutate: ['packages/gateway/dist/src/session-store.js'], tests: ['tests/security/critical/sessions.test.mjs', 'tests/security/critical/sessions-exact.test.mjs', 'tests/sessions/session-store.test.mjs', unit('gateway'), 'tests/security/critical/gateway.test.mjs', s('redteam'), s('sprint10')] },
};

const chosen = (arg('--groups', Object.keys(GROUPS).join(','))).split(',');
const summary = { started: new Date().toISOString(), node: process.version, concurrency: CONCURRENCY, groups: {} };
for (const name of chosen) {
  const group = GROUPS[name];
  if (!group) throw new Error(`no group ${name}`);
  const mutate = typeof group.mutate === 'function' ? group.mutate() : group.mutate;
  for (const f of group.tests) if (!existsSync(join(ROOT, f))) throw new Error(`${name}: missing ${f}`);
  const report = join(OUT, `${name}.json`);
  const config = {
    testRunner: 'command',
    commandRunner: { command: `node --test --test-concurrency=1 --test-force-exit ${group.tests.join(' ')}` },
    mutate,
    inPlace: true,
    // The compiled JavaScript is mutated; Stryker must not add `// @ts-nocheck` to project files (it
    // changed a runtime bundle's hash and broke the projector group's dry run, Sprint 11).
    disableTypeChecks: false,
    concurrency: CONCURRENCY,
    coverageAnalysis: 'off',
    reporters: ['json', 'clear-text'],
    jsonReporter: { fileName: report },
    tempDirName: join(WORK, `tmp-${name}`),
    timeoutMS: 60_000,
    timeoutFactor: 2,
    cleanTempDir: 'always',
  };
  const configPath = join(WORK, `${name}.stryker.json`);
  writeFileSync(configPath, JSON.stringify(config, null, 2));
  const started = Date.now();
  let status = 0;
  try {
    execFileSync('npx', ['--yes', '--package=@stryker-mutator/core@10.1.1', 'stryker', 'run', configPath], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'] });
  } catch (error) {
    status = error.status ?? 1;
  }
  // A test process Stryker kills on a timeout leaves the template servers it started (tests/helpers/
  // template-app.mjs) running with no parent; the first run on the benchmark machine left 31. Stop them here.
  spawnSync('pkill', ['-f', `${tmpdir()}/luxel-template-[^/]+/node_modules/@luxel-framework/gateway/dist/src/cli\\.js`]);
  const r = existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')) : { files: {} };
  const files = {};
  const survivors = [];
  for (const [file, f] of Object.entries(r.files)) {
    const count = (s) => f.mutants.filter((m) => m.status === s).length;
    const killed = count('Killed') + count('Timeout');
    const total = f.mutants.filter((m) => !['Ignored', 'CompileError', 'RuntimeError'].includes(m.status)).length;
    files[file] = { killed: count('Killed'), timeout: count('Timeout'), survived: count('Survived'), noCoverage: count('NoCoverage'), errors: count('RuntimeError') + count('CompileError'), total, score: total ? Number(((killed / total) * 100).toFixed(2)) : null };
    for (const m of f.mutants.filter((x) => x.status === 'Survived' || x.status === 'NoCoverage')) survivors.push({ file, line: m.location.start.line, column: m.location.start.column, mutator: m.mutatorName, replacement: (m.replacement ?? '').slice(0, 120), status: m.status });
  }
  const killed = Object.values(files).reduce((a, f) => a + f.killed + f.timeout, 0);
  const total = Object.values(files).reduce((a, f) => a + f.total, 0);
  summary.groups[name] = { mutate, tests: group.tests, seconds: Math.round((Date.now() - started) / 1000), exit: status, killed, total, score: total ? Number(((killed / total) * 100).toFixed(2)) : null, files, survivors };
  writeFileSync(join(OUT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`mutation ${name}: ${killed}/${total} killed (${summary.groups[name].score} %), ${survivors.length} survivors, ${summary.groups[name].seconds} s`);
}
const killed = Object.values(summary.groups).reduce((a, g) => a + g.killed, 0);
const total = Object.values(summary.groups).reduce((a, g) => a + g.total, 0);
summary.total = { killed, total, score: total ? Number(((killed / total) * 100).toFixed(2)) : null };
writeFileSync(join(OUT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(`mutation: ${killed}/${total} killed (${summary.total.score} %)`);
