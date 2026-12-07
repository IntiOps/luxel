// node docs/perf/view-transitions.mjs --json
// Counts compiled CSS assets once per build, compressing each asset separately at Brotli quality 11.
// Verifies every flag-off stylesheet (including authored copies) and the runtime against the pre-change hashes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import { buildProject, formatText } from '@luxel-framework/compiler';
import { bundleRuntime } from '../../packages/runtime/build.mjs';

const repo = join(import.meta.dirname, '../..');
const baseline = JSON.parse(readFileSync(join(import.meta.dirname, 'view-transitions.baseline.json'), 'utf8'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const measure = (bytes) => ({
  raw: bytes.length,
  brotli: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
  sha256: sha256(bytes),
});
const compiled = (css) => Object.entries(css)
  .filter(([path]) => /(?:^assets\/luxel-view-transitions-[^.]+|\.(?:page|critical))\.[a-f0-9]+\.css$/.test(path))
  .reduce((total, [, { raw, brotli }]) => ({ raw: total.raw + raw, brotli: total.brotli + brotli }), { raw: 0, brotli: 0 });

async function buildCss(root) {
  const build = await buildProject({ root });
  assert.ok(build.ok, formatText(build.diagnostics, root));
  return Object.fromEntries([...build.files].filter(([path]) => path.endsWith('.css')).map(([path, bytes]) => [path, measure(bytes)]));
}

async function compareCss(root, before) {
  const off = await buildCss(root);
  // Compare hashes for byte identity independently of the installed Brotli version.
  const hashes = (assets) => Object.fromEntries(Object.entries(assets).map(([path, { sha256 }]) => [path, sha256]));
  assert.deepEqual(hashes(off), hashes(before));
  const config = join(root, 'luxel.config.ts');
  writeFileSync(config, readFileSync(config, 'utf8').replace('defineConfig({', 'defineConfig({ transitions: true,'));
  const on = await buildCss(root);
  assert.ok(Object.keys(on).some((path) => path.startsWith('assets/luxel-view-transitions-')));
  return { before: compiled(before), off: compiled(off), on: compiled(on) };
}

const scratch = mkdtempSync(join(tmpdir(), 'luxel-view-transitions-perf-'));
try {
  symlinkSync(join(repo, 'node_modules'), join(scratch, 'node_modules'), 'dir');
  const fixture = join(scratch, 'transitions-app');
  cpSync(join(repo, 'tests/fixtures/transitions-app'), fixture, { recursive: true });
  const examples = join(scratch, 'examples');
  const example = join(examples, '03-luxel');
  mkdirSync(example, { recursive: true });
  for (const path of ['luxel.config.ts', 'package.json', 'tsconfig.json', 'i18n', 'server', 'src']) {
    cpSync(join(repo, 'examples/03-luxel', path), join(example, path), { recursive: true });
  }
  cpSync(join(repo, 'examples/shared'), join(examples, 'shared'), { recursive: true });

  const fixtureCss = await compareCss(fixture, baseline.fixture);
  const exampleCss = await compareCss(example, baseline.example);
  const { modules } = await bundleRuntime({ write: false });
  const runtime = Object.fromEntries(modules.map(({ name, code }) => [name, { raw: code.length, sha256: sha256(code) }]));
  assert.deepEqual(runtime, baseline.runtime);
  const total = (entries) => Object.values(entries).reduce((bytes, info) => bytes + info.raw, 0);
  const report = { css: { fixture: fixtureCss, example: exampleCss }, runtime: { bytesAdded: total(runtime) - total(baseline.runtime), modules: runtime } };
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.table(report.css);
    console.log('Runtime bytes added', report.runtime.bytesAdded);
    console.table(runtime);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
