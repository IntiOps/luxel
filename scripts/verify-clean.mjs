#!/usr/bin/env node
// npm run verify:clean (Sprint 6, Step 7): proves the repository builds and passes its suites from
// a fresh clone, in the order that works for a clean tree:
//   1. git clone of HEAD into a temporary directory (committed work only);
//   2. npm ci at the root, then the packages: tsc -b and the runtime modules;
//   3. npm ci in examples/ AFTER the packages are built: npm links a package's bin (luxel,
//      luxel-host) only if its target exists (the "clean clone" problem of Sprint 5);
//   4. the examples' build (luxel build + luxel-host --check for 03-luxel);
//   5. unit, conformance, security and E2E suites (PostgreSQL from `npm run db:up`).
//
//   node scripts/verify-clean.mjs [--keep] [--skip-e2e] [--from <repo dir>]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { keep: { type: 'boolean', default: false }, 'skip-e2e': { type: 'boolean', default: false }, from: { type: 'string', default: join(import.meta.dirname, '..') } } });
const work = mkdtempSync(join(tmpdir(), 'luxel-verify-'));
const repo = join(work, 'luxel');
const steps = [];

function run(name, command, args, cwd = repo) {
  const started = Date.now();
  process.stdout.write(`▶ ${name}\n`);
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, CI: '1' } });
  const step = { name, command: `${command} ${args.join(' ')}`, status: result.status, seconds: Math.round((Date.now() - started) / 100) / 10 };
  steps.push(step);
  if (result.status !== 0) throw new Error(`${name} failed (exit ${result.status})`);
}

let ok = false;
try {
  run('clone', 'git', ['clone', '--quiet', '--no-hardlinks', values.from, repo], work);
  run('install (root)', 'npm', ['ci', '--no-audit', '--no-fund']);
  run('build packages (tsc -b)', 'npx', ['tsc', '-b']);
  run('build runtime modules', 'npm', ['run', 'bundle', '-w', '@luxel-framework/runtime']);
  run('install (examples, after the packages)', 'npm', ['--prefix', 'examples', 'ci', '--no-audit', '--no-fund']);
  run('build examples', 'npm', ['run', 'build:examples']);
  run('unit', 'npm', ['run', 'test:unit']);
  run('conformance', 'npm', ['run', 'test:conformance']);
  run('security', 'npm', ['run', 'test:security']);
  if (!values['skip-e2e']) run('e2e', 'npm', ['run', 'test:e2e']);
  ok = true;
} catch (error) {
  console.error(`verify:clean: ${error.message}`);
} finally {
  const report = { ok, from: values.from, clone: repo, steps };
  writeFileSync(join(values.from, 'verify-clean.json'), `${JSON.stringify(report, null, 2)}\n`);
  if (!values.keep) rmSync(work, { recursive: true, force: true });
  console.log(`verify:clean: ${ok ? 'ok' : 'FAILED'} (${steps.map((s) => `${s.name} ${s.seconds}s`).join(', ')})`);
  process.exit(ok ? 0 : 1);
}
