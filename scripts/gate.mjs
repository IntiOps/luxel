#!/usr/bin/env node
// The test gate, in one command: every suite in the order of SUITES below, one log per suite,
// one summary line per suite with its pass / fail / skip counts, and a non-zero exit if any suite failed.
//
//   node scripts/gate.mjs                       every suite
//   node scripts/gate.mjs --list                the suites, in order, with their commands
//   node scripts/gate.mjs --only unit,e2e       only these (the order stays the documented one)
//   node scripts/gate.mjs --skip cluster        all but these
//   node scripts/gate.mjs --no-build            the tree is already built (CI jobs build in their own step)
//   node scripts/gate.mjs --out <dir>           where the logs and the summary go (default .gate/<UTC time>)
//   node scripts/gate.mjs --site-committed      only the check of the a11y suite: site/ is the committed one
//
// It changes no check: each suite is the npm script CI runs. It needs what the suites need (CONTRIBUTING.md):
// `npm ci`, `npm --prefix examples ci` after the first build, Docker for PostgreSQL, the Playwright browsers.
// PostgreSQL: DATABASE_URL if set; otherwise the documented local one (`npm run db:up`, 127.0.0.1:54329).
// Root: on Linux the provenance harness needs root (tests/helpers/service-harness.mjs). As root the suites run
// as they are; otherwise, with passwordless sudo (a CI runner), the suites that need it run through sudo exactly as
// .github/workflows/ci.yml does; with neither, those tests fail and say why. On macOS they are skipped with a reason.
// A suite that ran no test at all is a failure: a gate that is green because nothing ran is not green.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const MINUTE = 60_000;
/** A path as shown: relative to the repository when inside it. */
const show = (path) => (relative(ROOT, path).startsWith('..') ? path : relative(ROOT, path) || '.');

const npm = (script, env) => ({ run: ['npm', 'run', '-s', script], env });
const luxel = (...args) => ({ run: ['node', 'packages/cli/dist/src/cli.js', ...args] });

/**
 * The suites, in the documented order. `tests: false`: a step with no test count (its exit status is its result).
 * `root`: needs root on Linux (a step with `root: false` never goes through sudo). `browserHome`: Firefox as root
 * needs a root-owned HOME and no user XDG runtime.
 *
 * a11y checks the documentation site AS COMMITTED: it builds and checks the tracked sources of site/ (the build
 * writes only ignored outputs) and fails if site/ differs from the commit. It never runs site/scripts/generate.mjs,
 * which rewrites the tracked views from the working tree's docs/: regenerating the site is a publishing step
 * (`npm run site:build`), made and committed on purpose, not something a verification run does to the tree.
 */
export const SUITES = [
  { name: 'build', tests: false, timeout: 20 * MINUTE, steps: [{ run: ['npx', 'tsc', '-b'] }, { run: ['npm', 'run', '-s', 'bundle', '-w', '@luxel-framework/runtime'] }, npm('build')] },
  { name: 'lint', tests: false, timeout: 10 * MINUTE, steps: [npm('lint')] },
  { name: 'unit', timeout: 20 * MINUTE, steps: [npm('test:unit')] },
  { name: 'conformance', timeout: 30 * MINUTE, steps: [npm('test:conformance')] },
  { name: 'types-compat', timeout: 15 * MINUTE, steps: [npm('test:types-compat')] },
  { name: 'create-luxel', tests: false, timeout: 30 * MINUTE, steps: [{ run: ['npm', 'run', '-s', 'pack:local', '--', '--out', '{tmp}/packs'] }, { run: ['node', 'examples/bench/create-luxel-check.mjs', '--packs', '{tmp}/packs', '--work', '{tmp}/create-luxel', '--out', '{out}/create-luxel.json'] }] },
  { name: 'security', root: true, timeout: 60 * MINUTE, steps: 'security' },
  { name: 'sessions', root: true, timeout: 15 * MINUTE, steps: [npm('test:sessions')] },
  { name: 'consistency', root: true, timeout: 15 * MINUTE, steps: [npm('test:consistency')] },
  { name: 'cluster', root: true, timeout: 30 * MINUTE, steps: [npm('test:cluster')] },
  { name: 'e2e', root: true, timeout: 45 * MINUTE, steps: [npm('test:e2e')] },
  { name: 'e2e-cluster', root: true, timeout: 45 * MINUTE, steps: [npm('test:e2e:cluster')] },
  { name: 'browsers', root: true, browserHome: true, timeout: 20 * MINUTE, steps: [npm('test:browsers')] },
  { name: 'e2e-firefox', root: true, browserHome: true, timeout: 20 * MINUTE, steps: [{ run: ['npm', 'run', '-s', 'test:e2e:engines', '--', '--project=firefox'] }] },
  { name: 'e2e-webkit', root: true, browserHome: true, timeout: 20 * MINUTE, steps: [{ run: ['npm', 'run', '-s', 'test:e2e:engines', '--', '--project=webkit'] }] },
  { name: 'tamper', root: true, timeout: 30 * MINUTE, steps: [npm('test:tamper')] },
  {
    name: 'a11y',
    root: true,
    timeout: 40 * MINUTE,
    steps: [luxel('build', '--root', 'site'), luxel('check', '--root', 'site'), { run: ['node', 'scripts/gate.mjs', '--site-committed'], root: false }, npm('test:a11y')],
  },
];

/** The security suite: one run as root; through sudo, the two runs of ci.yml (the provenance files keep the caller's environment). */
function securitySteps(mode) {
  if (mode !== 'sudo') return [npm('test:security')];
  const find = (not) => `files=$(find tests/security -name '*.test.mjs' ${not} -name 'provenance*.test.mjs' | LC_ALL=C sort); exec node --test --test-concurrency=1 $files`;
  return [
    { run: ['bash', '-c', find('!')], browserHome: true },
    { run: ['bash', '-c', find('')] },
  ];
}

/** Whether something accepts connections on this loopback port (the documented local PostgreSQL, already up). */
function listening(port) {
  return new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.once('error', () => done(false));
  });
}

/** How a suite that needs root gets it: 'root' (we are root), 'sudo' (passwordless), 'none' (not Linux, or neither). */
function rootMode() {
  if (process.platform !== 'linux') return 'none';
  if (process.getuid() === 0) return 'root';
  return spawnSync('sudo', ['-n', 'true'], { stdio: 'ignore' }).status === 0 ? 'sudo' : 'none';
}

function command(step, suite, mode) {
  if (!suite.root || step.root === false || mode !== 'sudo') return step.run;
  const browserHome = step.browserHome ?? suite.browserHome;
  const env = browserHome
    ? ['env', '-u', 'XDG_RUNTIME_DIR', `PATH=${process.env.PATH}`, 'HOME=/root', `PLAYWRIGHT_BROWSERS_PATH=${process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright')}`]
    : ['env', `PATH=${process.env.PATH}`];
  return ['sudo', '-E', ...env, ...step.run];
}

/** Runs one command, its output appended to the suite's log. Resolves with the exit status (124: timed out). */
function run(argv, { env, log, deadline }) {
  return new Promise((done) => {
    const fd = openSync(log, 'a');
    writeFileSync(fd, `\n$ ${argv.join(' ')}\n`);
    const child = spawn(argv[0], argv.slice(1), { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', fd, fd], detached: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, 'SIGKILL'); // the whole group: a test runner leaves servers behind
      } catch {}
    }, Math.max(1, deadline - Date.now()));
    const finish = (status) => {
      clearTimeout(timer);
      closeSync(fd);
      done(timedOut ? 124 : status);
    };
    child.on('error', (error) => {
      writeFileSync(fd, `${error.message}\n`);
      finish(127);
    });
    child.on('exit', (code, signal) => finish(code ?? (signal ? 128 : 1)));
  });
}

/** Terminal colour sequences (ESC [ … m), which Playwright writes around its summary lines. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
/**
 * The counts of a log: node:test prints "ℹ pass 12" (one block per run), Playwright "12 passed (3.4s)".
 * Several runs in one log are added up. `skips` holds the skipped tests as printed: node:test prints the reason
 * after "#"; Playwright's list prints the test only (its reason is in the spec, at test.skip).
 */
export function counts(text) {
  const total = { pass: 0, fail: 0, skip: 0, other: 0, skips: [] };
  const add = (key, n) => {
    total[key] += Number(n);
  };
  for (const raw of text.split('\n')) {
    const line = raw.replace(ANSI, '');
    const node = /^ℹ (pass|fail|skipped|cancelled|todo) (\d+)$/.exec(line);
    const playwright = /^\s+(\d+) (passed|failed|skipped|flaky|interrupted|did not run)\b/.exec(line);
    if (node) add({ pass: 'pass', fail: 'fail', skipped: 'skip', todo: 'skip' }[node[1]] ?? 'other', node[2]);
    else if (playwright) add({ passed: 'pass', failed: 'fail', skipped: 'skip' }[playwright[2]] ?? 'other', playwright[1]);
    else if (/^\s*﹣ /.test(line) || /^\s+-\s+\d+ \S/.test(line)) total.skips.push(line.trim());
  }
  return total;
}

/**
 * What differs between site/ and the commit, as `git status` prints it: changed, staged, deleted and untracked
 * paths (ignored build outputs are not listed). Throws when the tree cannot be compared with a commit: a check
 * that passes because it compared nothing is not a check.
 */
export function siteChanges(root = ROOT) {
  const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=all', '--', 'site'], { cwd: root, encoding: 'utf8' });
  if (status.error || status.status !== 0) {
    throw new Error(`site/ cannot be compared with the commit: ${(status.error?.message ?? status.stderr.trim()) || `git status exit ${status.status}`}`);
  }
  return status.stdout.split('\n').filter((entry) => entry !== '');
}

/** The a11y suite's check, as a command: 0 when site/ is the committed one; 1 with the paths that differ. */
function siteCommitted() {
  const changes = siteChanges();
  if (changes.length === 0) {
    console.log('site/ is the committed one: no tracked file changed, no file added');
    return 0;
  }
  console.error(`site/ differs from the commit in ${changes.length} path(s):`);
  for (const entry of changes.slice(0, 40)) console.error(`  ${entry}`);
  if (changes.length > 40) console.error(`  … and ${changes.length - 40} more (git status --porcelain -- site)`);
  console.error('The a11y suite checks the site as committed. Commit the regenerated site (npm run site:build) or restore it (git checkout -- site, git clean -n site), then run the suite again.');
  return 1;
}

function parseArgs(argv) {
  const options = { only: null, skip: [], build: true, list: false, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      i += 1;
      if (argv[i] === undefined) throw new Error(`${arg} needs a value`);
      return argv[i];
    };
    if (arg === '--only') options.only = value().split(',');
    else if (arg === '--skip') options.skip = value().split(',');
    else if (arg === '--no-build') options.build = false;
    else if (arg === '--list') options.list = true;
    else if (arg === '--out') options.out = resolve(value());
    else throw new Error(`unknown option ${arg} (see the head of scripts/gate.mjs)`);
  }
  const known = new Set(SUITES.map((s) => s.name));
  for (const name of [...(options.only ?? []), ...options.skip]) if (!known.has(name)) throw new Error(`unknown suite ${name}; the suites: ${[...known].join(', ')}`);
  return options;
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--site-committed') return siteCommitted();
  const options = parseArgs(process.argv.slice(2));
  const mode = rootMode();
  const selected = SUITES.filter((s) => (options.only ? options.only.includes(s.name) : true) && !options.skip.includes(s.name) && (options.build || s.name !== 'build'));
  const stepsOf = (suite) => (suite.steps === 'security' ? securitySteps(mode) : suite.steps);
  if (options.list) {
    for (const suite of SUITES) console.log(`${suite.name.padEnd(13)} ${stepsOf(suite).map((s) => s.run.join(' ')).join('  &&  ')}`);
    return 0;
  }
  const out = options.out ?? join(ROOT, '.gate', new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, 'Z'));
  mkdirSync(out, { recursive: true });
  const env = { CI: process.env.CI ?? '1' };
  // PostgreSQL: the caller's, or the documented local one: already listening, or started here.
  if (!process.env.DATABASE_URL && selected.some((s) => s.root || s.name === 'security') && !(await listening(54329))) {
    const up = await run(['npm', 'run', '-s', 'db:up'], { env, log: join(out, 'db-up.log'), deadline: Date.now() + 5 * MINUTE });
    if (up !== 0) {
      console.error(`gate: PostgreSQL did not start (npm run db:up, ${show(join(out, 'db-up.log'))}); set DATABASE_URL to use another one`);
      return 1;
    }
  }
  const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
  console.log(`gate: ${selected.length} suite(s) at ${head} on ${process.platform}, node ${process.version}, root: ${mode}; logs in ${show(out)}`);
  const results = [];
  let scratch;
  for (const suite of selected) {
    const log = join(out, `${suite.name}.log`);
    writeFileSync(log, '');
    const started = Date.now();
    const deadline = started + suite.timeout;
    let status = 0;
    for (const step of stepsOf(suite)) {
      // {tmp}: outside the repository, so an app installed there resolves nothing from this checkout's node_modules.
      if (step.run.some((part) => part.includes('{tmp}'))) scratch ??= mkdtempSync(join(realpathSync(tmpdir()), 'luxel-gate-'));
      const argv = command(step, suite, mode).map((part) => part.replaceAll('{out}', out).replaceAll('{tmp}', scratch));
      const code = await run(argv, { env: { ...env, ...step.env }, log, deadline });
      if (code !== 0) {
        status = code;
        break; // a later step of the same suite depends on this one
      }
    }
    const seconds = (Date.now() - started) / 1000;
    const c = counts(readFileSync(log, 'utf8'));
    const counted = suite.tests !== false;
    let verdict = 'PASS';
    let why = '';
    if (status === 124) [verdict, why] = ['FAIL', `timed out after ${suite.timeout / MINUTE} min`];
    else if (status !== 0) [verdict, why] = ['FAIL', `exit ${status}`];
    else if (counted && (c.fail > 0 || c.other > 0)) [verdict, why] = ['FAIL', 'failed, cancelled or not-run tests with exit 0'];
    else if (counted && c.pass === 0) [verdict, why] = ['FAIL', 'no test ran'];
    const result = { suite: suite.name, verdict, why, pass: c.pass, fail: c.fail, skip: c.skip, other: c.other, seconds: Math.round(seconds), log: show(log), skips: c.skips };
    results.push(result);
    console.log(line(result, counted));
    if (verdict === 'FAIL') {
      // The end of the failing log, so a CI job or a terminal shows the cause without opening the file.
      const tail = readFileSync(log, 'utf8').replace(ANSI, '').trimEnd().split('\n').slice(-40);
      console.error(tail.map((l) => `    | ${l.slice(0, 300)}`).join('\n'));
    }
    if (suite.name === 'build' && verdict === 'FAIL') {
      console.error('gate: the build failed; no suite can run');
      break;
    }
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  const failed = results.filter((r) => r.verdict === 'FAIL');
  const sum = (key) => results.reduce((n, r) => n + r[key], 0);
  const totalLine = `gate: ${failed.length === 0 && results.length === selected.length ? 'GREEN' : 'RED'} at ${head}: ${results.length - failed.length}/${selected.length} suites passed; tests: ${sum('pass')} passed, ${sum('fail')} failed, ${sum('skip')} skipped${failed.length ? `; failed: ${failed.map((r) => r.suite).join(', ')}` : ''}`;
  const skipped = results.filter((r) => r.skips.length > 0).flatMap((r) => [`${r.suite}:`, ...r.skips.map((s) => `  ${s}`)]);
  const byName = new Map(SUITES.map((s) => [s.name, s]));
  writeFileSync(join(out, 'summary.txt'), `${[...results.map((r) => line(r, byName.get(r.suite).tests !== false)), totalLine, '', 'Skipped tests, with the reason each gives:', ...(skipped.length ? skipped : ['  none'])].join('\n')}\n`);
  writeFileSync(join(out, 'summary.json'), `${JSON.stringify({ head, platform: process.platform, node: process.version, root: mode, green: failed.length === 0 && results.length === selected.length, results }, null, 2)}\n`);
  console.log(totalLine);
  console.log(`gate: summary in ${show(join(out, 'summary.txt'))}`);
  return failed.length === 0 && results.length === selected.length ? 0 : 1;
}

function line(r, counted) {
  const numbers = counted ? `pass=${r.pass} fail=${r.fail} skip=${r.skip}${r.other ? ` other=${r.other}` : ''}` : '(no test count)';
  return `${r.suite.padEnd(13)} ${r.verdict}  ${numbers.padEnd(34)} ${String(r.seconds).padStart(5)}s  ${r.log}${r.why ? `  [${r.why}]` : ''}`;
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`gate: ${error.message}`);
      process.exit(2);
    },
  );
}
