// Run by hand after `npx tsc -b`, in a checkout with the baseline commit.
// Use --baseline=HEAD to compare the worktree with its current commit.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { brotliCompressSync, constants } from 'node:zlib';
import { transform } from 'esbuild';

const ROOT = resolve(import.meta.dirname, '../..');
const RELEASE_BASE = '6f95ece1';
const APPS = ['tests/fixtures/theming-app', 'examples/03-luxel'];
const run = promisify(execFile);
const brotli = (bytes) => brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
const sum = (sizes, key) => Object.values(sizes).reduce((total, size) => total + size[key], 0);

async function measureCss() {
  const { buildProject, formatText } = await import('@luxel-framework/compiler');
  const apps = {};
  for (const app of APPS) {
    const root = resolve(ROOT, app);
    const result = await buildProject({ root });
    assert.equal(result.ok, true, formatText(result.diagnostics, root));
    const { assets } = JSON.parse(result.files.get('luxel.config.json').toString('utf8'));
    const files = {};
    for (const [name, path] of Object.entries(assets)) {
      if (!/\.(?:page|critical)\.css$/.test(name)) continue;
      const bytes = result.files.get(path);
      files[name] = { raw: bytes.length, brotli: brotli(bytes) };
    }
    assert.ok(Object.keys(files).some((name) => name.endsWith('.page.css')), `${app} produced no page CSS`);
    apps[app] = { raw: sum(files, 'raw'), brotli: sum(files, 'brotli'), files };
  }
  return apps;
}

async function measureRuntime(bundleRuntime) {
  const { manifest } = await bundleRuntime({ write: false });
  return Object.fromEntries(Object.entries(manifest.modules).map(([name, { sha256, bytes, brotli }]) => [name, { sha256, raw: bytes, brotli }]));
}

// Build the baseline runtime and its protocol using the installed toolchain.
async function measureBaselineRuntime(revision) {
  const snapshot = await mkdtemp(join(tmpdir(), 'luxel-theming-runtime-'));
  try {
    const archive = join(snapshot, 'sources.tar');
    await run('git', ['archive', `--output=${archive}`, revision, 'tsconfig.base.json', 'packages/runtime', 'packages/protocol'], { cwd: ROOT });
    await run('tar', ['-xf', archive], { cwd: snapshot });
    const scope = join(snapshot, 'node_modules', '@luxel-framework');
    await mkdir(scope, { recursive: true });
    await symlink(join(snapshot, 'packages', 'protocol'), join(scope, 'protocol'), 'dir');
    for (const dependency of ['@types', 'esbuild']) {
      await symlink(join(ROOT, 'node_modules', dependency), join(snapshot, 'node_modules', dependency), 'dir');
    }
    await run(join(ROOT, 'node_modules', '.bin', 'tsc'), ['-p', 'packages/protocol'], { cwd: snapshot });

    const { bundleRuntime } = await import(pathToFileURL(join(snapshot, 'packages', 'runtime', 'build.mjs')).href);
    return await measureRuntime(bundleRuntime);
  } finally {
    await rm(snapshot, { recursive: true, force: true });
  }
}

// Load the baseline extractor in an isolated module graph.
const loader = `
  let extractor;
  export function initialize(data) { extractor = data; }
  export async function load(url, context, nextLoad) {
    if (url === extractor.url) return { format: 'module', source: extractor.source, shortCircuit: true };
    return nextLoad(url, context);
  }
`;

if (!isMainThread) {
  register(`data:text/javascript,${encodeURIComponent(loader)}`, { data: workerData });
  parentPort.postMessage(await measureCss());
} else {
  const baselineRef = process.argv.find((arg) => arg.startsWith('--baseline='))?.slice('--baseline='.length) ?? RELEASE_BASE;
  const { stdout } = await run('git', ['rev-parse', '--verify', '--end-of-options', `${baselineRef}^{commit}`], { cwd: ROOT });
  const baseline = stdout.trim();
  const { stdout: source } = await run('git', ['show', `${baseline}:packages/compiler/src/css.ts`], { cwd: ROOT });
  const { code } = await transform(source, { loader: 'ts', format: 'esm' });
  const url = new URL('./css.js', import.meta.resolve('@luxel-framework/compiler')).href;
  const beforeApps = await new Promise((resolveBefore, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { source: code, url } });
    worker.once('message', resolveBefore);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`Baseline worker exited before reporting measurements (code ${code})`)));
  });
  const { bundleRuntime } = await import('../../packages/runtime/build.mjs');
  const before = { apps: beforeApps, modules: await measureBaselineRuntime(baseline) };
  const after = { apps: await measureCss(), modules: await measureRuntime(bundleRuntime) };
  assert.deepEqual(after.modules, before.modules, 'runtime module hashes and sizes');
  const runtimeBytesAdded = { raw: sum(after.modules, 'raw') - sum(before.modules, 'raw'), brotli: sum(after.modules, 'brotli') - sum(before.modules, 'brotli') };
  const report = { baseline, before, after, runtimeBytesAdded };

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Baseline ${baseline}`);
    console.table(APPS.map((app) => ({ app, rawBefore: before.apps[app].raw, rawAfter: after.apps[app].raw, brotliBefore: before.apps[app].brotli, brotliAfter: after.apps[app].brotli })));
    console.log(`Runtime added ${runtimeBytesAdded.raw} raw bytes and ${runtimeBytesAdded.brotli} Brotli bytes. All ${Object.keys(after.modules).length} SHA-256 hashes match.`);
  }
}
