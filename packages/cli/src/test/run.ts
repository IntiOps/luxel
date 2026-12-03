// `luxel test [files…] [--mutate-bindings [--jobs <n>] [--mutant-timeout <ms>]] [--json] [--root <dir>]` (Sprint 12.3, criterion D4).
//
// Runs the app's screen tests (tests/**/*.test.{mjs,js,ts,mts}, or the files given) with node:test,
// against the app's build. It does not compile: a missing build, or one older than a source file, is
// refused with the file named.
//
// --mutate-bindings answers "would a test notice if the view lost this?": for each bound zone of
// each compiled view (a zone with a slot: a bound text or collection, a field, an action, a status
// zone), the suite runs again with that zone removed from the compiled view the page is built from
// (the served page and the manifest, before anything is mounted: mutate.ts; no source and no build
// file is touched, and nothing is rebuilt). A zone whose removal no test notices is reported, a run
// that could not be evaluated is reported as such, and in both cases the command fails. The runs are
// one at a time (`--jobs <n>` for more), each with a time limit (`--mutant-timeout <ms>`), and the
// unmutated suite runs before and after them: it has to pass both times.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { logoutZones } from '@luxel-framework/check/markup';
import { buildProblem, findBuild, refuseProduction, REMOVE_VARIABLE, ROOT_VARIABLE, type ScreenTestError } from './app.js';

export interface TestCommand {
  root: string;
  /** Test files (absolute). Empty: the app's tests/ directory. */
  files: string[];
  mutate: boolean;
  json: boolean;
  /** --mutate-bindings: the most one run of the suite may take before it is stopped and reported as not evaluated. */
  mutantTimeoutMs?: number;
  /** --mutate-bindings: how many runs of the suite at a time (default 1). */
  jobs?: number;
}

const DEFAULT_MUTANT_TIMEOUT_MS = 300_000;

export interface BoundZone {
  view: string;
  zone: string;
  kind: string;
}

export interface MutationReport {
  ok: boolean;
  total: number;
  /** Zones whose removal made at least one test fail. */
  detected: number;
  /** Zones whose run could not be evaluated (never counted as detected). */
  errors: number;
  zones: (BoundZone & { detected: boolean; error?: string })[];
}

const TEST_FILE = /\.test\.(mjs|js|cjs|ts|mts)$/;

/** The app's test files: tests/**, by name. */
export function testFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(join(dir, entry.name));
      else if (entry.isFile() && TEST_FILE.test(entry.name)) found.push(join(dir, entry.name));
    }
  };
  walk(join(root, 'tests'));
  return found.sort();
}

/** The bound zones of every compiled view of the build: the zones of each manifest's address table (one per slot). */
export function boundZones(root: string): BoundZone[] {
  const build = findBuild(root);
  if (!build) return [];
  const config = JSON.parse(readFileSync(build.configPath, 'utf8')) as { views: Record<string, { manifest?: string }>; assets?: Record<string, string> };
  const zones: BoundZone[] = [];
  for (const [view, declared] of Object.entries(config.views)) {
    if (!declared.manifest) continue;
    const manifest = JSON.parse(readFileSync(join(build.out, declared.manifest), 'utf8')) as { zones: { zoneId: string; kind: string }[]; addresses?: string[] };
    for (const zone of new Set(manifest.addresses ?? [])) zones.push({ view, zone, kind: manifest.zones.find((z) => z.zoneId === zone)?.kind ?? 'unknown' });
    // A sign-out form (`<Logout>`) has no slot, but it is something the screen does: a test that
    // signs out must fail without it. Read from the compiled template with the host's own check.
    const template = config.assets?.[`${view}.html`];
    if (!template) continue;
    for (const zone of logoutZones(readFileSync(join(build.out, template), 'utf8'))) if (zone !== '') zones.push({ view, zone, kind: 'sign-out' });
  }
  return zones;
}

export interface SuiteRun {
  /** The runner's exit code, or null when it did not exit by itself. */
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The runner could not be started. */
  spawnError?: string;
  /** The run was stopped after `mutantTimeoutMs`. */
  timedOut: boolean;
  /** A captured run: processes the run started were still there when everything was over, after being killed. */
  survivors?: boolean;
  output: string;
}

/** The process groups of the captured runs in progress: ended with the command (Ctrl-C, SIGTERM). */
const groups = new Set<number>();
let guarded = false;
function guardGroups(): void {
  if (guarded) return;
  guarded = true;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      for (const group of groups) killGroup(group);
      process.exit(1);
    });
  }
}

/** Signals a process group this command created (its id is the pid of the child spawned as its leader). False: nothing of it is left. */
function signalGroup(group: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-group, signal);
    return true;
  } catch (error) {
    // EPERM: something of the group exists that we may not signal. ESRCH: nothing is left.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
const killGroup = (group: number): boolean => signalGroup(group, 'SIGKILL');

/** What /proc/<pid>/stat says that matters here: the state letter, the process group and the number of threads. */
export interface ProcStat {
  state: string;
  group: number;
  threads: number;
}

/**
 * Reads the text of a /proc/<pid>/stat file: `pid (comm) state ppid pgrp … num_threads …` (fields 3,
 * 5 and 20). The command name is whatever the program is called and may hold spaces and
 * parentheses, so the fields are counted from the LAST ")". Null when the text is not that file.
 */
export function parseStat(text: string): ProcStat | null {
  const end = text.lastIndexOf(')');
  if (end < 0) return null;
  // After the name: field 3 is first, so field n is at n - 3.
  const fields = text.slice(end + 1).trim().split(/\s+/);
  const state = fields[0];
  const group = fields[2];
  const threads = fields[17];
  if (!state || !/^[A-Za-z]$/.test(state) || !group || !/^-?\d+$/.test(group) || !threads || !/^\d+$/.test(threads)) return null;
  return { state, group: Number(group), threads: Number(threads) };
}

/** One read of a process's stat: its text; `gone` (no such process: it vanished); `unknown` (it could not be read for another reason). */
export type StatRead = { kind: 'stat'; text: string } | { kind: 'gone' } | { kind: 'unknown' };

/** How the process table is read: the pids there are (null: the table could not be listed), and one pid's stat. */
export interface ProcReader {
  pids(): number[] | null;
  stat(pid: number): StatRead;
}

/** What decides whether this process's /proc can be believed: read once, injectable. */
export interface ProcFacts {
  /** This process's pid, as the OS gave it. */
  pid: number;
  /** The target of the /proc/self link, or null (no /proc, or not readable). */
  self(): string | null;
  /** The text of /proc/self/mountinfo, or null. */
  mountinfo(): string | null;
}

/**
 * Why /proc cannot be used to say that a process has ended, or null when it can. The scan may only
 * ever turn "it exists" (signal 0) into "it has ended", so it must be certain to see every process
 * this one can signal, under the ids this one knows:
 *   - /proc/self must name this process's own pid. A process in a child PID namespace can inherit a
 *     procfs mounted in an ancestor namespace: its entries, pids and group ids are that namespace's
 *     numbers, and /proc/self then shows this process under another pid;
 *   - the procfs at /proc must not be filtered: with `hidepid=` (other than 0 or off) it leaves out
 *     processes of other users, and a listing that succeeds says nothing about them.
 */
export function procProblem(facts: ProcFacts): string | null {
  const self = facts.self();
  if (self === null) return 'there is no /proc here';
  if (self !== String(facts.pid)) return `/proc belongs to another PID namespace (/proc/self is ${self}, this process is ${facts.pid})`;
  const mounts = facts.mountinfo();
  if (mounts === null) return 'the mount options of /proc cannot be read';
  // mountinfo: "id parent major:minor root mountpoint options [optional…] - fstype source superoptions".
  let found = false;
  for (const line of mounts.split('\n')) {
    const [before, after] = line.split(' - ');
    const fields = (before ?? '').split(' ');
    const [type, , superOptions] = (after ?? '').split(' ');
    if (fields[4] !== '/proc' || type !== 'proc') continue;
    found = true;
    for (const option of `${fields[5] ?? ''},${superOptions ?? ''}`.split(',')) {
      if (option.startsWith('hidepid=') && option !== 'hidepid=0' && option !== 'hidepid=off') return `/proc is filtered (${option})`;
    }
  }
  return found ? null : 'no procfs mount at /proc is listed';
}

const OWN_FACTS: ProcFacts = {
  pid: process.pid,
  self: () => {
    try {
      return readlinkSync('/proc/self');
    } catch {
      return null;
    }
  },
  mountinfo: () => {
    try {
      return readFileSync('/proc/self/mountinfo', 'utf8');
    } catch {
      return null;
    }
  },
};

let trusted: boolean | undefined;

/**
 * Linux's /proc when it can be believed (`procProblem`, checked once per process), or null: where
 * there is none (macOS, Windows), where it is filtered, or where it is another PID namespace's.
 * With null, signal 0 decides everything, as before /proc was read: a zombie nobody collects then
 * counts as running.
 */
export function procReader(): ProcReader | null {
  trusted ??= procProblem(OWN_FACTS) === null;
  if (!trusted) return null;
  return {
    pids: () => {
      try {
        return readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number);
      } catch {
        return null;
      }
    },
    stat: (pid) => {
      try {
        return { kind: 'stat', text: readFileSync(`/proc/${pid}/stat`, 'utf8') };
      } catch (error) {
        // ENOENT: no such entry. ESRCH: the process went away between the open and the read.
        const code = (error as NodeJS.ErrnoException).code;
        return code === 'ENOENT' || code === 'ESRCH' ? { kind: 'gone' } : { kind: 'unknown' };
      }
    },
  };
}

/**
 * A process has ended when its leader is a zombie (Z) or being removed (X, x) AND it has no other
 * thread. A leader that called pthread_exit is a zombie while its other threads go on running, with
 * the process's files and ports: its stat says Z with `num_threads` 2 or more. A process that has
 * really ended and waits to be collected says Z with `num_threads` 1 (the leader itself is counted
 * until it is collected). `num_threads` is read from the same line as the state, in one read; a
 * listing of /proc/<pid>/task would be a second read at another moment.
 */
const ended = (stat: ProcStat): boolean => (stat.state === 'Z' || stat.state === 'X' || stat.state === 'x') && stat.threads <= 1;

/**
 * What signal 0 answers: true (delivered: it exists, a zombie included, and it is ours to look at),
 * false (ESRCH: nothing is there), 'denied' (EPERM: something is there that this process may not
 * signal, so it cannot be assumed to see into it either).
 */
export type Probe = boolean | 'denied';
function probe(target: number): Probe {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM' ? 'denied' : false;
  }
}

/**
 * The reader to use for one run's group, or null. The run's child was spawned as the leader of a new
 * process group, so its group id is its pid: /proc must say exactly that about it. This is the check
 * of the group field itself (Node has no getpgid to compare this process's own with): a procfs that
 * numbered processes or groups differently, or did not show the child, fails it. Together with
 * /proc/self naming this process's pid (`procProblem`) it shows that the ids read are the ids used
 * to signal.
 */
export function readerFor(leader: number, reader: ProcReader | null = procReader()): ProcReader | null {
  if (!reader) return null;
  const read = reader.stat(leader);
  const stat = read.kind === 'stat' ? parseStat(read.text) : null;
  return stat && stat.group === leader ? reader : null;
}

/**
 * Whether a process is still running. A killed process whose parent never collects it stays in the
 * process table as a zombie, and signal 0 succeeds on a zombie: in a container whose first process
 * collects nothing (Docker without `--init`, many CI images) every killed orphan would look alive
 * for ever. So, when signal 0 succeeds and /proc can be believed, the state is read. See
 * `groupAlive` for the rule; it is the same for one process.
 */
export function processAlive(pid: number, reader: ProcReader | null = procReader(), exists: (pid: number) => Probe = probe): boolean {
  const answer = exists(pid);
  if (answer !== true) return answer === 'denied';
  if (!reader) return true;
  const read = reader.stat(pid);
  if (read.kind === 'gone') return false;
  const stat = read.kind === 'stat' ? parseStat(read.text) : null;
  return stat ? !ended(stat) : true;
}

/**
 * Whether anything of a process group is still running. The scan of /proc can only ever turn
 * "exists" into "has ended", and only when it is certain to see the whole group:
 *   1. signal 0 to the group fails with ESRCH: nothing of it exists. Gone.
 *   2. signal 0 answers EPERM: something of it exists that this process may not signal. Running,
 *      whatever /proc shows.
 *   3. signal 0 succeeds and /proc cannot be believed (`procReader`, `readerFor`: none, filtered,
 *      another PID namespace) or the scan is incomplete (the table could not be listed, an entry
 *      could not be read or understood): running.
 *   4. signal 0 succeeds and the scan is complete: running if a process of the group has not ended
 *      (a zombie without other threads has).
 */
export function groupAlive(group: number, reader: ProcReader | null = procReader(), exists: (group: number) => Probe = (g) => probe(-g)): boolean {
  const answer = exists(group);
  if (answer !== true) return answer === 'denied';
  if (!reader) return true;
  const pids = reader.pids();
  if (pids === null) return true;
  let complete = true;
  for (const pid of pids) {
    const read = reader.stat(pid);
    if (read.kind === 'gone') continue;
    const stat = read.kind === 'stat' ? parseStat(read.text) : null;
    if (!stat) complete = false;
    else if (stat.group === group && !ended(stat)) return true;
  }
  return !complete;
}

/** The least time between two scans of one cleanup. */
const POLL_MS = 100;

/**
 * Waits until nothing of the group is running; false if something still is after `ms`.
 *
 * The scan of /proc is synchronous on purpose: one listing and one small read per process, with
 * nothing of this program running in between, so the answer is about one moment. An asynchronous
 * scan would interleave with the exits it is looking for, and with other runs' cleanup. Its cost is
 * the time it holds the event loop, and with it other runs' kill timers (`--jobs`): measured on the
 * development machine, about 38 ms for 3 104 entries (12 µs an entry). It is bounded here: at least
 * one scan; the deadline is checked before every further scan and after each; and between two scans
 * the loop is free for `POLL_MS` or three times the last scan, whichever is longer, so scanning
 * takes at most a quarter of the time however large the table is.
 */
export async function groupGone(group: number, ms: number, reader: ProcReader | null = procReader(), exists?: (group: number) => Probe): Promise<boolean> {
  const until = Date.now() + ms;
  for (let first = true; ; first = false) {
    if (!first && Date.now() >= until) return false;
    const started = Date.now();
    if (!groupAlive(group, reader, exists)) return true;
    const took = Date.now() - started;
    if (Date.now() >= until) return false;
    await new Promise((next) => setTimeout(next, Math.min(Math.max(POLL_MS, 3 * took), Math.max(1, until - Date.now()))));
  }
}

/**
 * One run of the suite. `inherit`: its output is the command's, and it is an ordinary child (the
 * terminal's Ctrl-C reaches it). Otherwise the output is kept, the runner reports in TAP, which
 * `verdict` reads, and the run has a time limit.
 *
 * A captured run is the leader of a process group of its own. node:test runs every test file in a
 * further process, and each of those starts a host: ending the runner alone would leave them. At the
 * time limit, and after any captured run, the whole group is killed (by its id, which is the pid of
 * the child spawned here) and the run is over only when nothing of the group is running (`groupAlive`:
 * zombies nobody collects do not count). On Windows
 * there are no process groups: only the runner is ended there.
 */
export function runSuite(command: TestCommand, files: string[], extra: NodeJS.ProcessEnv, inherit: boolean): Promise<SuiteRun> {
  // NODE_TEST_CONTEXT is node:test's own mark on a test file's process: with it, a `node --test`
  // started from there reports to a parent runner instead of running as one. `luxel test` is its own
  // run wherever it is called from (a script, another test).
  const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;
  const grouped = !inherit && process.platform !== 'win32';
  if (grouped) guardGroups();
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--test', ...(inherit ? [] : ['--test-reporter=tap']), ...files], {
      cwd: command.root,
      env: { ...env, [ROOT_VARIABLE]: command.root, ...extra },
      stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      detached: grouped,
    });
    const group = grouped ? child.pid : undefined;
    if (group !== undefined) groups.add(group);
    let output = '';
    let timedOut = false;
    let spawnError: string | undefined;
    const keep = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const timer = inherit
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          if (group === undefined || !killGroup(group)) child.kill('SIGKILL');
        }, command.mutantTimeoutMs ?? DEFAULT_MUTANT_TIMEOUT_MS);
    // After the time limit is armed (nothing is read from /proc before it), and while the leader is
    // certainly there: whether /proc shows this run's group as it is. One small read.
    const reader = group === undefined ? null : readerFor(group);
    child.on('error', (error) => {
      spawnError = error.message;
      clearTimeout(timer);
      if (group !== undefined) groups.delete(group);
      done({ code: null, signal: null, spawnError, timedOut, output });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (spawnError !== undefined) return;
      if (group === undefined) return done({ code, signal, timedOut, output });
      // Whatever the run left behind (a test file's process the runner did not wait for) ends here.
      killGroup(group);
      void groupGone(group, 5_000, reader).then((gone) => {
        groups.delete(group);
        done({ code, signal, timedOut, output, ...(gone ? {} : { survivors: true }) });
      });
    });
  });
}

/** What one captured run says: tests passed and none failed, at least one test failed, or the run cannot be read as either. */
export type Verdict = { kind: 'passed' } | { kind: 'failed' } | { kind: 'error'; reason: string };

/**
 * Reads a captured run from the test runner's own report (TAP), never from the exit code alone.
 *
 * "failed": the runner ran to its end, every test file's process ended by itself, and the runner
 * counted at least one failing test. "passed": the same, with no failing test and **at least one
 * passing test**. Everything else is an error, because it does not say whether a test noticed
 * anything: a runner that could not start, was stopped by a signal or by the time limit, or printed
 * no summary; a test file whose process was killed, crashed or exited before its tests finished; a
 * test that timed out or was cancelled; a run in which no test passed and none failed.
 *
 * Skipped and todo tests: they are neither passing nor failing tests. A suite made only of them is
 * not a baseline (nothing in it checks anything), and a mutant run made only of them is not
 * evaluated. A todo test that fails is counted by the runner as todo, not as a failure: it detects
 * nothing. Next to at least one passing test they change nothing.
 */
export function verdict(run: SuiteRun): Verdict {
  if (run.spawnError !== undefined) return { kind: 'error', reason: `the test runner could not start (${run.spawnError})` };
  if (run.timedOut) return { kind: 'error', reason: `timeout: the run was stopped at its time limit${run.survivors ? ', and some of its processes could not be ended' : ''}` };
  if (run.survivors) return { kind: 'error', reason: 'processes the run started could not be ended' };
  if (run.signal) return { kind: 'error', reason: `the test runner was ended by ${run.signal}` };
  const count = (name: string): number | undefined => {
    const found = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(run.output);
    return found ? Number(found[1]) : undefined;
  };
  const tests = count('tests');
  const passed = count('pass');
  const failed = count('fail');
  const cancelled = count('cancelled');
  if (tests === undefined || passed === undefined || failed === undefined || cancelled === undefined) return { kind: 'error', reason: 'the test runner ended without its summary' };
  // A test file's process that did not end by itself after its tests: the runner reports the file
  // (not a test of it) as failed, with the exit code or the signal.
  const file = /^not ok \d+ - (.+)\n {2}---\n(?:(?! {2}\.\.\.\n)[^\n]*\n)*? {2}exitCode: ([^\n]+)\n {2}signal: ([^\n]+)\n/m.exec(run.output);
  if (file) return { kind: 'error', reason: `the process of ${file[1]} ${file[3] === '~' ? `exited with code ${file[2]} before its tests finished` : `was ended by ${file[3]?.replaceAll("'", '')}`}` };
  if (/^ {2,}failureType: 'testTimeoutFailure'$/m.test(run.output)) return { kind: 'error', reason: 'a test timed out' };
  if (cancelled > 0) return { kind: 'error', reason: `${cancelled} test(s) were cancelled` };
  if (failed > 0) return run.code === 1 ? { kind: 'failed' } : { kind: 'error', reason: `the runner counted ${failed} failing test(s) and exited with code ${run.code}` };
  if (tests === 0) return { kind: 'error', reason: 'no test ran' };
  if (passed === 0) return { kind: 'error', reason: `no test passed and none failed (${tests} skipped or todo)` };
  return run.code === 0 ? { kind: 'passed' } : { kind: 'error', reason: `the runner counted no failing test and exited with code ${run.code}` };
}

async function mutateBindings(command: TestCommand, files: string[]): Promise<{ report: MutationReport | null; text: string }> {
  // The suite must pass as it is, or a failing run says nothing about a removed zone.
  const baseline = await runSuite(command, files, {}, false);
  const first = verdict(baseline);
  if (first.kind !== 'passed') {
    return { report: null, text: `${baseline.output}\nluxel test --mutate-bindings: ${first.kind === 'failed' ? 'the suite fails before any zone is removed; fix it first' : `the suite could not be evaluated before any zone is removed (${first.reason})`}\n` };
  }
  const zones = boundZones(command.root);
  let results: MutationReport['zones'] = [];
  const queue = [...zones.entries()];
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [index, zone] = next;
      const result = verdict(await runSuite(command, files, { [REMOVE_VARIABLE]: `${zone.view}/${zone.zone}` }, false));
      results[index] = { ...zone, detected: result.kind === 'failed', ...(result.kind === 'error' ? { error: result.reason } : {}) };
    }
  };
  // One run at a time unless told otherwise. The harness cannot know what the app's stores are (the
  // bindings are the app's code): with a store the runs share (a database, a file), two copies of
  // the suite at once fail each other, and that failure is not a detection. `--jobs <n>` is for a
  // suite whose state lives in each test process (in-memory stores).
  const jobs = Math.max(1, Math.min(command.jobs ?? 1, zones.length));
  await Promise.all(Array.from({ length: jobs }, worker));
  // The same suite, unmutated, once more in the conditions the mutants ran in. If it does not pass
  // now, a mutant's failure may be the state earlier runs left and not the missing zone: nothing
  // was evaluated.
  const again = verdict(await runSuite(command, files, {}, false));
  let unrepeatable = '';
  if (again.kind !== 'passed') {
    const why = again.kind === 'failed' ? 'the suite, unchanged, fails when it runs again after the mutant runs: its runs share state it does not reset' : `the suite, unchanged, could not be evaluated when it ran again after the mutant runs: ${again.reason}`;
    results = results.map((r) => ({ view: r.view, zone: r.zone, kind: r.kind, detected: false, error: why }));
    unrepeatable = `luxel test --mutate-bindings: ${why}. Make every test set up or reset what it needs (see "State between runs" in docs/guide/testing-screens.md)`;
  }
  const detected = results.filter((r) => r.detected).length;
  const errors = results.filter((r) => r.error !== undefined).length;
  const missed = results.length - detected - errors;
  const report: MutationReport = { ok: detected === results.length, total: results.length, detected, errors, zones: results };
  const width = Math.max(0, ...results.map((r) => `${r.view}/${r.zone}`.length));
  const lines = [
    `luxel test --mutate-bindings: ${results.length} bound zone(s), each removed from its compiled view in turn${jobs > 1 ? ` (${jobs} runs at a time)` : ''}`,
    ...(unrepeatable ? [] : results.map((r) => `  ${`${r.view}/${r.zone}`.padEnd(width)}  ${r.kind.padEnd(10)}  ${r.error !== undefined ? `error: not evaluated (${r.error})` : r.detected ? 'detected' : 'NOT DETECTED: no test fails without it'}`)),
    ...(unrepeatable ? [unrepeatable] : []),
    `luxel test --mutate-bindings: ${detected} of ${results.length} detected${missed ? ` — ${missed} zone(s) no test would miss` : ''}${errors ? ` — ${errors} zone(s) not evaluated` : ''}`,
  ];
  return { report, text: `${lines.join('\n')}\n` };
}

/** Runs the command; resolves to its exit code (0 ok, 1 failed or refused). */
export async function runTestCommand(command: TestCommand): Promise<number> {
  try {
    refuseProduction();
  } catch (error) {
    process.stderr.write(`luxel test: refused: ${(error as ScreenTestError).message}\n`);
    return 1;
  }
  const problem = buildProblem(command.root);
  if (problem) {
    process.stderr.write(`luxel test: ${problem}\n`);
    return 1;
  }
  const files = command.files.length ? command.files : testFiles(command.root);
  if (files.length === 0) {
    process.stderr.write(`luxel test: no test files in ${relative(process.cwd(), join(command.root, 'tests')) || 'tests'} (tests/**/*.test.mjs, .js, .ts or .mts), and none given\n`);
    return 1;
  }
  if (!command.mutate) return (await runSuite(command, files, {}, true)).code ?? 1;
  const { report, text } = await mutateBindings(command, files);
  if (command.json && report) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else (report?.ok ? process.stdout : process.stderr).write(text);
  return report?.ok ? 0 : 1;
}
