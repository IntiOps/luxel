// scripts/gate.mjs: how a suite's log becomes its counts, that the suite list names real npm scripts, and that the
// a11y suite checks the documentation site as committed (it never regenerates it; a site that differs fails).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { counts, SUITES, siteChanges } from './gate.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const GATE = join(import.meta.dirname, 'gate.mjs');

test('the counts of a node:test log: every run in the log is added, a skip keeps its reason', () => {
  const log = ['✔ one (1ms)', '﹣ two (0.01ms) # needs Linux', 'ℹ tests 3', 'ℹ suites 0', 'ℹ pass 2', 'ℹ fail 0', 'ℹ cancelled 0', 'ℹ skipped 1', 'ℹ todo 0', 'ℹ duration_ms 12.5', '', 'ℹ tests 4', 'ℹ pass 3', 'ℹ fail 1', 'ℹ cancelled 0', 'ℹ skipped 0', 'ℹ todo 0'].join('\n');
  assert.deepEqual(counts(log), { pass: 5, fail: 1, skip: 1, other: 0, skips: ['﹣ two (0.01ms) # needs Linux'] });
});

test('the counts of a Playwright log: passed, failed, skipped; flaky, interrupted and not-run tests are never a pass', () => {
  const log = ['  ✓  1 a.spec.mjs:1:1 › works (1.0s)', '  -  2 [webkit] › a.spec.mjs:9:1 › signs in', '\u001b[32m  3 passed\u001b[39m (4.2s)', '  1 skipped', '', '  2 failed', '  1 flaky', '  4 did not run', '  5 passed (1.1m)'].join('\n');
  assert.deepEqual(counts(log), { pass: 8, fail: 2, skip: 1, other: 5, skips: ['-  2 [webkit] › a.spec.mjs:9:1 › signs in'] });
});

test('a log with no count line counts nothing (the gate then fails the suite: no test ran)', () => {
  assert.deepEqual(counts('ready\n12 passed the border\nℹ pass many\n'), { pass: 0, fail: 0, skip: 0, other: 0, skips: [] });
});

test('every npm script the gate names exists', () => {
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;
  const named = SUITES.flatMap((suite) => (Array.isArray(suite.steps) ? suite.steps : [])).filter((step) => step.run[0] === 'npm' && step.run[1] === 'run' && !step.run.includes('-w'));
  assert.ok(named.length >= 12);
  for (const step of named) assert.ok(scripts[step.run[3]], `package.json has no script ${step.run[3]}`);
  assert.ok(scripts['test:security'], 'the security suite');
  assert.equal(new Set(SUITES.map((s) => s.name)).size, SUITES.length, 'suite names are unique');
});

test('an unknown suite or option is refused before anything runs', () => {
  for (const args of [['--only', 'unit,nope'], ['--skip', 'nope'], ['--fast'], ['--only']]) {
    const r = spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^gate: /);
  }
  const list = spawnSync(process.execPath, [GATE, '--list'], { encoding: 'utf8' });
  assert.equal(list.status, 0);
  assert.deepEqual(list.stdout.trimEnd().split('\n').map((l) => l.split(' ')[0]), SUITES.map((s) => s.name));
});

test('a11y checks the site as committed: no step regenerates it, and the suite stops before its tests when site/ differs from the commit', (t) => {
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;
  const steps = SUITES.find((suite) => suite.name === 'a11y').steps;
  const commands = steps.map((step) => step.run.join(' '));
  // The generator rewrites the tracked views from the working tree's docs/: it is `npm run site:build`, and no step is that.
  assert.match(scripts['site:build'], /^node site\/scripts\/generate\.mjs && /);
  for (const command of commands) assert.doesNotMatch(command, /site:build|generate\.mjs/, command);
  // What site:build does after generating, then the comparison with the commit, then the tests.
  assert.deepEqual(commands, [
    'node packages/cli/dist/src/cli.js build --root site',
    'node packages/cli/dist/src/cli.js check --root site',
    'node scripts/gate.mjs --site-committed',
    'npm run -s test:a11y',
  ]);
  assert.equal(scripts['site:build'], `node site/scripts/generate.mjs && ${commands[0]} && ${commands[1]}`);
  // git as the caller, never through sudo: root is refused a checkout it does not own.
  assert.equal(steps[2].root, false);

  // A repository with a committed site, an ignored build output and a copy of the gate (its root is the repository it is in).
  const repo = mkdtempSync(join(realpathSync(tmpdir()), 'luxel-gate-site-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: resolve(repo, '..'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[name];
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=gate', '-c', 'user.email=gate@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  const write = (path, text) => {
    mkdirSync(resolve(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const gate = () => spawnSync(process.execPath, [join(repo, 'scripts', 'gate.mjs'), '--site-committed'], { env, encoding: 'utf8' });
  const changes = () => {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    try {
      return siteChanges(repo);
    } finally {
      for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
      Object.assign(process.env, saved);
    }
  };
  cpSync(GATE, join(repo, 'scripts', 'gate.mjs'), { recursive: true });
  write('site/.gitignore', 'pages/\n');
  write('site/src/views/claims.view.tsx', 'export const text = "one claim";\n');
  write('site/luxel.config.ts', 'export default {};\n');
  write('docs/claims.md', 'one claim\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'site');

  // An untouched tree passes; so does a tree that was built (the build writes ignored outputs only).
  assert.deepEqual(changes(), []);
  assert.equal(gate().status, 0, gate().stderr);
  write('site/pages/claims.html', '<p>one claim</p>\n');
  assert.deepEqual(changes(), []);
  assert.equal(gate().status, 0);
  // A change outside site/ is not this check's.
  write('docs/claims.md', 'two claims\n');
  assert.equal(gate().status, 0);

  // Regenerated differently (the docs changed): a tracked view rewritten, a new page file added.
  write('site/src/views/claims.view.tsx', 'export const text = "two claims";\n');
  write('site/src/views/claims-2.view.tsx', 'export const text = "the second page";\n');
  assert.deepEqual(changes(), [' M site/src/views/claims.view.tsx', '?? site/src/views/claims-2.view.tsx']);
  const differs = gate();
  assert.equal(differs.status, 1);
  assert.match(differs.stderr, /^site\/ differs from the commit in 2 path\(s\):\n {3}M site\/src\/views\/claims\.view\.tsx\n {2}\?\? site\/src\/views\/claims-2\.view\.tsx\n/);
  assert.match(differs.stderr, /npm run site:build/);
  // Staging the regenerated site does not make it the commit's.
  git('add', '-A', 'site');
  assert.equal(gate().status, 1);
  assert.equal(changes().length, 2);
  // Committed, it is the site the suite checks.
  git('commit', '-q', '-m', 'the regenerated site');
  assert.deepEqual(changes(), []);
  assert.equal(gate().status, 0);
  // A tracked file that is gone differs too.
  rmSync(join(repo, 'site/luxel.config.ts'));
  assert.deepEqual(changes(), [' D site/luxel.config.ts']);
  assert.equal(gate().status, 1);
  git('checkout', '--', 'site');
  assert.equal(gate().status, 0);

  // No commit to compare with (not a repository): refused, never taken as "nothing changed".
  rmSync(join(repo, '.git'), { recursive: true, force: true });
  assert.throws(changes, /site\/ cannot be compared with the commit/);
  const none = gate();
  assert.equal(none.status, 2);
  assert.match(none.stderr, /^gate: site\/ cannot be compared with the commit/);
});
