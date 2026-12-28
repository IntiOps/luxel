// ADR-075 criterion C-14: one mutation per control of graded containment. Each control is removed by hand from
// the compiled JavaScript (one at a time, the file restored afterwards), and the suites named for it must fail.
// A control whose removal no suite notices is a SURVIVOR and the run exits 1.
//   node tests/mutation/containment-controls.mjs [--only <name>] [--with-cluster] [--out <file.json>]
// Needs built workspace packages. `--with-cluster` also runs the control that only the three-node suite with
// PostgreSQL can see (the start refusal LUXEL-S066 for a real database role); without it that one is reported as not run.
// The Stryker group `containment` (tests/mutation/run.mjs) mutates containment.js at large; this file is the
// exact list: a reviewer reads here which line is each control and which test holds it.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const ONLY = arg('--only', null);
const CLUSTER = args.includes('--with-cluster');
const OUT = arg('--out', join(import.meta.dirname, '.results', 'containment-controls.json'));

const GATEWAY = 'packages/gateway/dist/src/gateway.js';
const LIST = 'packages/gateway/dist/src/containment.js';
const HOST = 'packages/gateway/dist/src/host.js';
const COMMAND = 'packages/cli/dist/src/containment.js';
const PG_LIST = 'packages/postgres/dist/src/index.js';
const CRITICAL = 'tests/security/critical/containment.test.mjs';
const EXACT = 'tests/security/critical/containment-exact.test.mjs';
const HOSTED = 'tests/security/containment.test.mjs';
const CLUSTER_SUITE = 'tests/cluster/containment.test.mjs';
// Containment together with what 0.5.0 added (a load in parts, its automatic read, a poll): on a real host.
const HOSTED_050 = 'tests/security/containment-050.test.mjs';

/** `nth` is which occurrence of `find` (0-based) is replaced; the control fails to apply if it is not there. */
const CONTROLS = [
  // The gateway's checks (where a request is refused).
  { name: 'gateway: state of a static view', file: GATEWAY, find: 'const off = contained(viewId, undefined);', nth: 0, put: 'const off = null;', tests: [CRITICAL] },
  { name: 'gateway: state of a public view (before a visitor session is opened)', file: GATEWAY, find: 'const off = contained(viewId, undefined);', nth: 1, put: 'const off = null;', tests: [CRITICAL] },
  { name: 'gateway: state of a view (before its load)', file: GATEWAY, find: 'const off = contained(viewId, dynamic.get(viewId)?.contractView);', nth: 0, put: 'const off = null;', tests: [CRITICAL] },
  { name: 'gateway: event (before the adapter)', file: GATEWAY, find: 'const off = contained(message.viewId, surface?.contractView, message.event, manifest);', nth: 0, put: 'const off = null;', tests: [CRITICAL] },
  { name: 'gateway: static form (before the single-use claim)', file: GATEWAY, find: 'const off = contained(message.viewId, undefined, message.event, manifest);', nth: 0, put: 'const off = null;', tests: [CRITICAL] },
  { name: 'gateway: a part of an answer in parts', file: GATEWAY, find: 'const off = line === undefined ? null : containedNow();', nth: 0, put: 'const off = null;', tests: [CRITICAL] },
  { name: 'gateway: a surface is contained through its contract view (state)', file: GATEWAY, find: 'contained(viewId, dynamic.get(viewId)?.contractView)', nth: 0, put: 'contained(viewId, undefined)', tests: [CRITICAL] },
  { name: 'gateway: a surface is contained through its contract view (event)', file: GATEWAY, find: 'contained(message.viewId, surface?.contractView, message.event, manifest);', nth: 0, put: 'contained(message.viewId, undefined, message.event, manifest);', tests: [CRITICAL] },
  // The levels (what an entry refuses).
  { name: 'level: view', file: LIST, find: "return { reason: 'contained-view', entry };", nth: 0, put: ';', tests: [CRITICAL] },
  { name: 'level: event', file: LIST, find: "return { reason: 'contained-event', entry };", nth: 0, put: ';', tests: [CRITICAL] },
  { name: 'level: read-only', file: LIST, find: "return { reason: 'contained-read-only', entry: snapshot.readOnly };", nth: 0, put: ';', tests: [CRITICAL] },
  { name: 'level: read-only refuses writes only', file: LIST, find: 'if (write) {', nth: 0, put: 'if (true) {', tests: [CRITICAL] },
  { name: 'rule 8: the stale ceiling refuses writes', file: LIST, find: "return { reason: 'contained-stale' };", nth: 0, put: ';', tests: [CRITICAL] },
  // The poll.
  { name: 'poll: the new list replaces the old one', file: LIST, find: 'swap(next);', nth: 0, put: ';', tests: [CRITICAL] },
  // The host's pages.
  { name: 'host: page of a static view', file: HOST, find: 'if (pageContained(res, [viewId]))', nth: 0, put: 'if (false)', tests: [HOSTED] },
  { name: 'host: page of a view', file: HOST, find: 'if (pageContained(res, view.contexts ?? [viewId]))', nth: 0, put: 'if (false)', tests: [HOSTED] },
  { name: 'host: page of a surface', file: HOST, find: 'if (pageContained(res, [surface.contract]))', nth: 0, put: 'if (false)', tests: [HOSTED] },
  // With what 0.5.0 added: each control again, seen only by the suite of a view whose load leaves values pending.
  { name: '0.5.0: read-only leaves the automatic read of a load in parts and a poll alone', file: LIST, find: 'if (write) {', nth: 0, put: 'if (true) {', tests: [HOSTED_050] },
  { name: '0.5.0: a write of a view with pending values under read-only', file: LIST, find: "return { reason: 'contained-read-only', entry: snapshot.readOnly };", nth: 0, put: ';', tests: [HOSTED_050] },
  { name: '0.5.0: the stale ceiling on a view with pending values', file: LIST, find: "return { reason: 'contained-stale' };", nth: 0, put: ';', tests: [HOSTED_050] },
  { name: '0.5.0: the automatic read of a contained view (before the adapter)', file: GATEWAY, find: 'const off = contained(message.viewId, surface?.contractView, message.event, manifest);', nth: 0, put: 'const off = null;', tests: [HOSTED_050] },
  { name: '0.5.0: the document of a contained view with pending values', file: HOST, find: 'if (pageContained(res, view.contexts ?? [viewId]))', nth: 0, put: 'if (false)', tests: [HOSTED_050] },
  { name: '0.5.0: a part of the automatic read, contained while it is sent', file: GATEWAY, find: 'const off = line === undefined ? null : containedNow();', nth: 0, put: 'const off = null;', tests: [HOSTED_050] },
  // Amendment 3 (the owner's answers to the first delivery's open points).
  { name: 'A3.9: a malformed row makes the read unreadable (the node keeps its list)', file: LIST, find: "throw new Error('containment: a row of the list is malformed');", nth: 0, put: 'continue;', tests: [CRITICAL] },
  { name: 'A3.9: a target field that is not text is never a name', file: LIST, find: "typeof value === 'string' && grammar.test(value)", nth: 0, put: 'grammar.test(value)', tests: [EXACT] },
  { name: 'A3.9: the table refuses a malformed target (three-node suite)', file: PG_LIST, find: '_target CHECK (CASE level', nth: 0, put: '_target CHECK (true OR CASE level', tests: [CLUSTER_SUITE], cluster: true },
  { name: 'A3.4: a node that stops in order marks its confirmation', file: LIST, find: 'unknown: current.unknownLevel + current.unknownTarget, stopped: true };', nth: 0, put: 'unknown: current.unknownLevel + current.unknownTarget };', tests: [CRITICAL] },
  { name: 'A3.7: no node seen is exit 5, never 0', file: COMMAND, find: 'nodes.seen === 0 ? 5 :', nth: 0, put: 'false ? 5 :', tests: [HOSTED] },
  { name: 'A3.8: the command refuses a reserved name', file: COMMAND, find: 'if (event !== undefined && RESERVED_EVENTS.includes(event))', nth: 0, put: 'if (false)', tests: [HOSTED] },
  { name: 'A3.2: a host whose containment storage does not exist does not start (LUXEL-S067)', file: HOST, find: "throw new HostStartError('LUXEL-S067');", nth: 0, put: ';', tests: [HOSTED] },
  { name: 'A3.2: LUXEL-S067 with real PostgreSQL tables missing (three-node suite)', file: HOST, find: "throw new HostStartError('LUXEL-S067');", nth: 0, put: ';', tests: [CLUSTER_SUITE], cluster: true },
  // The start refusal (with a real database role it is also in the three-node suite: --with-cluster).
  { name: 'host: a production host whose role can write the list does not start (LUXEL-S066)', file: HOST, find: "throw new HostStartError('LUXEL-S066');", nth: 0, put: ';', tests: [HOSTED] },
  { name: 'host: LUXEL-S066 with a real PostgreSQL role (three-node suite)', file: HOST, find: "throw new HostStartError('LUXEL-S066');", nth: 0, put: ';', tests: [CLUSTER_SUITE], cluster: true },
];

function replaceNth(text, find, nth, put) {
  let at = -1;
  for (let i = 0; i <= nth; i += 1) {
    at = text.indexOf(find, at + 1);
    if (at < 0) return null;
  }
  return text.slice(0, at) + put + text.slice(at + find.length);
}

function suiteFails(tests) {
  const run = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...tests], { cwd: ROOT, encoding: 'utf8', timeout: 900_000, env: { ...process.env, LUXEL_GATEWAY_LOG: '0' } });
  const out = `${run.stdout}\n${run.stderr}`;
  const fail = Number(/^ℹ fail (\d+)/m.exec(out)?.[1] ?? /^# fail (\d+)/m.exec(out)?.[1] ?? -1);
  const names = [...out.matchAll(/^\s*(?:✖|not ok \d+ -) (.+)$/gm)].map((m) => m[1].replace(/ \(\d+(\.\d+)?ms\)$/, '')).filter((n, i, a) => a.indexOf(n) === i);
  return { failed: run.status !== 0, fail, firstFailing: names.slice(0, 3) };
}

// Control of the control: unmutated, the suites pass (otherwise every "kill" below would mean nothing).
const baseline = suiteFails([CRITICAL, EXACT, HOSTED, HOSTED_050]);
if (baseline.failed) {
  console.error('the suites fail before any mutation: nothing can be concluded');
  process.exit(2);
}

const results = [];
for (const control of CONTROLS) {
  if (ONLY && control.name !== ONLY) continue;
  if (control.cluster && !CLUSTER) {
    results.push({ control: control.name, status: 'not run (needs --with-cluster)' });
    console.log(`-        ${control.name}: not run (needs --with-cluster)`);
    continue;
  }
  const path = join(ROOT, control.file);
  const original = readFileSync(path, 'utf8');
  const mutated = replaceNth(original, control.find, control.nth, control.put);
  if (mutated === null) {
    results.push({ control: control.name, status: 'NOT APPLIED', find: control.find });
    console.log(`NOT APPLIED ${control.name}`);
    continue;
  }
  let outcome;
  try {
    writeFileSync(path, mutated);
    outcome = suiteFails(control.tests);
  } finally {
    writeFileSync(path, original);
  }
  const status = outcome.failed ? 'killed' : 'SURVIVED';
  results.push({ control: control.name, file: control.file, removed: control.find, tests: control.tests, status, failingTests: outcome.fail, firstFailing: outcome.firstFailing });
  console.log(`${status.padEnd(8)} ${control.name} (${outcome.fail} failing)`);
}
const ran = results.filter((r) => r.status === 'killed' || r.status === 'SURVIVED');
const summary = { at: new Date().toISOString(), node: process.version, controls: results.length, ran: ran.length, killed: ran.filter((r) => r.status === 'killed').length, survived: ran.filter((r) => r.status === 'SURVIVED').map((r) => r.control), notApplied: results.filter((r) => r.status === 'NOT APPLIED').map((r) => r.control), results };
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(summary, null, 2));
console.log(`containment controls: ${summary.killed}/${summary.ran} killed, ${summary.survived.length} survived, ${summary.notApplied.length} not applied`);
process.exit(summary.survived.length || summary.notApplied.length ? 1 : 0);
