#!/usr/bin/env node
// Sprint 11 (H-PROVENANCE, ADR-048): builds one commit from a clean copy and prints the SHA-256 of
// every artifact, so two environments can be compared byte for byte.
//
//   node scripts/reproducible-build.mjs [<commit>] [--work <dir>] [--out <file.json>]
//
// Steps, in a fresh directory (default: a new temporary directory):
//   1. `git archive <commit>` of this repository (no working-tree file, no .git);
//   2. `npm ci` at the root and in examples/ (lockfiles with integrity);
//   3. `tsc -b` and the runtime bundle (every package's dist/src, the runtime modules);
//   4. `luxel build` of the lab (examples/03-luxel) and of the create-luxel template.
// The output lists those files with their hashes, sorted, plus the environment (Node, platform) for
// the record. Two runs are identical when their `files` objects are equal.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const REPO = resolve(import.meta.dirname, '..');
const commit = args.find((a, i) => !a.startsWith('--') && !['--work', '--out'].includes(args[i - 1] ?? '')) ?? 'HEAD';
const work = flag('--work') ? resolve(flag('--work')) : mkdtempSync(join(tmpdir(), 'luxel-repro-'));
const out = flag('--out');
const sha = execFileSync('git', ['-C', REPO, 'rev-parse', commit], { encoding: 'utf8' }).trim();

const run = (cmd, argv, cwd) => execFileSync(cmd, argv, { cwd, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, LUXEL_PACKAGES: '' } });

mkdirSync(work, { recursive: true });
const src = join(work, 'src');
// The work directory remembers which commit its source tree is. A tree left by another run is never
// built under this commit's name (Sprint 12.1: a directory kept from Sprint 12 was built and reported
// as the new commit).
const stamp = join(work, 'COMMIT');
if (existsSync(src)) {
  const held = existsSync(stamp) ? readFileSync(stamp, 'utf8').trim() : null;
  if (held !== sha) {
    console.error(`reproducible-build: ${work} already holds a source tree ${held ? `of ${held.slice(0, 7)}` : 'of an unrecorded commit'}; give an empty --work directory to build ${sha.slice(0, 7)}`);
    process.exit(1);
  }
} else {
  mkdirSync(src);
  const tar = execFileSync('git', ['-C', REPO, 'archive', '--format=tar', sha], { maxBuffer: 1 << 30 });
  execFileSync('tar', ['-x', '-C', src], { input: tar });
  writeFileSync(stamp, `${sha}\n`);
}
run('npm', ['ci', '--no-audit', '--no-fund', '--ignore-scripts=false'], src);
run('npm', ['ci', '--no-audit', '--no-fund'], join(src, 'examples'));
run('npx', ['tsc', '-b'], src);
run('npm', ['run', 'bundle', '-w', '@luxel-framework/runtime'], src);
const cli = join(src, 'packages', 'cli', 'dist', 'src', 'cli.js');
run(process.execPath, [cli, 'build', '--root', join(src, 'examples', '03-luxel')], src);
const app = join(work, 'template-app');
if (!existsSync(app)) {
  cpSync(join(src, 'packages', 'create-luxel', 'template'), app, { recursive: true });
  renameSync(join(app, '_gitignore'), join(app, '.gitignore'));
  symlinkSync(join(src, 'node_modules'), join(app, 'node_modules'), 'dir');
}
run(process.execPath, [cli, 'build'], app);

const files = {};
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
function add(dir, label, keep = () => true) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) add(full, label, keep);
    else if (keep(full)) files[`${label}/${relative(label === 'repo' ? src : label === 'app' ? app : src, full).split(sep).join('/')}`] = hash(full);
  }
}
for (const pkg of readdirSync(join(src, 'packages'))) {
  add(join(src, 'packages', pkg, 'dist'), 'repo', (f) => !f.includes(`${sep}test${sep}`) && !f.endsWith('.tsbuildinfo'));
}
const lab = join(src, 'examples', '03-luxel');
for (const d of ['assets', 'manifests', 'pages', '.luxel']) add(join(lab, d), 'repo');
files['repo/examples/03-luxel/luxel.config.json'] = hash(join(lab, 'luxel.config.json'));
for (const d of ['assets', 'manifests', 'pages', '.luxel']) add(join(app, d), 'app');
files['app/luxel.config.json'] = hash(join(app, 'luxel.config.json'));

const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const report = {
  commit: sha,
  environment: { node: process.version, platform: `${process.platform}-${process.arch}`, npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim() },
  count: Object.keys(sorted).length,
  digest: createHash('sha256').update(JSON.stringify(sorted)).digest('hex'),
  files: sorted,
};
if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(`reproducible-build: ${report.count} files from ${sha.slice(0, 7)}, digest ${report.digest} (${report.environment.node}, ${report.environment.platform})`);
