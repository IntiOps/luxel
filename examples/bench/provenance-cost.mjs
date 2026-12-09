// ADR-048: the startup cost of whole-tree provenance on a standalone copy of the Luxel lab.
//   node examples/bench/provenance-cost.mjs [--runs 30] [--out <file.json>]
// Needs built workspace packages, the lab's installed dependencies, and the Linux service harness.
// Starts alternate between keys and no keys, using the same release and environment in both cases.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleFixture, cleanEnv, HOST_PATH, launchService, serviceFixture, viewEnv } from '../../tests/security/provenance-fixture.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const LAB = join(EXAMPLES, '03-luxel');
const env = { LUXEL_ENV: 'test', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' };

export function stageLab(dir) {
  const sourceOnly = (path) => !path.split('/').some((part) => part === 'node_modules' || part === '.git');
  mkdirSync(dir, { recursive: true });
  for (const file of ['i18n', 'luxel.config.ts', 'package.json', 'server', 'src', 'tsconfig.json']) {
    cpSync(join(LAB, file), join(dir, file), { recursive: true, dereference: true, filter: sourceOnly });
  }
  cpSync(join(EXAMPLES, 'shared'), join(dir, 'shared'), { recursive: true, dereference: true, filter: sourceOnly });
  cpSync(join(EXAMPLES, 'package-lock.json'), join(dir, 'package-lock.json'));

  // The lab normally gets pg and shared code from the examples workspace.
  const pkgPath = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.dependencies.pg = JSON.parse(readFileSync(join(EXAMPLES, 'package.json'), 'utf8')).dependencies.pg;
  writeFileSync(pkgPath, JSON.stringify(pkg));
  for (const file of ['luxel.config.ts', 'server/lab.ts', 'server/contract.ts', 'server/events.ts']) {
    const path = join(dir, file);
    const from = file.startsWith('server/') ? '../../shared/' : '../shared/';
    const to = file.startsWith('server/') ? '../shared/' : './shared/';
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll(from, to));
  }
  return Object.keys(pkg.dependencies);
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const p95 = (a) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1];

// The signature, whole tree and served hashes, without spawning or loading the bindings per sample.
export async function measureChecks(release, verifying, runs) {
  const gateway = dirname(join(release, HOST_PATH));
  const { buildApp, fillStaticPages, loadViews, readHostConfig, servedHashes } = await import(pathToFileURL(join(gateway, 'host.js')).href);
  const { checkBuildFiles, checkServed, parseProvenanceKeys } = await import(pathToFileURL(join(gateway, 'provenance.js')).href);
  const keys = parseProvenanceKeys(verifying);
  const { config, dir } = readHostConfig(join(release, 'luxel.config.json'));
  const app = buildApp(config, dir);
  const { views } = await loadViews(config, dir, app);
  const statics = await fillStaticPages(config, app, views);
  const files = [];
  const served = [];
  let provenance;
  for (let i = 0; i < runs; i += 1) {
    let t = process.hrtime.bigint();
    const checked = checkBuildFiles(dir, keys);
    files.push(Number(process.hrtime.bigint() - t) / 1e6);
    if (checked.problems.length || !checked.provenance) throw new Error(JSON.stringify(checked.problems));
    provenance = checked.provenance;
    t = process.hrtime.bigint();
    const problems = checkServed(provenance, servedHashes(app, statics));
    served.push(Number(process.hrtime.bigint() - t) / 1e6);
    if (problems.length) throw new Error(JSON.stringify(problems));
  }
  return {
    build: { files: Object.values(provenance.tree).filter((entry) => entry.startsWith('sha256-')).length, served: Object.keys(provenance.served).length },
    inProcessMs: { buildFiles: { median: median(files), p95: p95(files) }, servedBytes: { median: median(served), p95: p95(served) } },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
  const runs = Number(arg('--runs', 30));
  const out = arg('--out');
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('--runs must be a positive integer');

  let cleanup;
  try {
    const parent = serviceFixture({ after: (remove) => { cleanup = remove; } });
    const dir = join(parent, 'release');
    const deps = stageLab(dir);
    const sources = [join(EXAMPLES, '03-luxel/node_modules'), join(EXAMPLES, 'node_modules'), join(ROOT, 'node_modules')];
    const verifying = await assembleFixture(join(parent, 'tools'), dir, deps, { sources, env });
    // Keys enable the same provenance checks as production. Both samples have the same compression
    // and other startup behavior, and time through the host's announcement after it starts listening.
    const withKeys = [];
    const without = [];
    const modes = [{ samples: withKeys, keys: verifying }, { samples: without }];
    for (let i = 0; i < runs; i += 1) {
      for (const { samples, keys } of i % 2 ? [...modes].reverse() : modes) {
        const result = await launchService({ dir, env: { ...viewEnv, ...env, LUXEL_PROVENANCE_KEYS: keys } });
        if (result.elapsed === undefined || result.status !== 0) throw new Error(result.stderr || result.stdout || 'luxel-host did not start');
        samples.push(result.elapsed);
      }
    }
    const originalEnv = process.env;
    let checks;
    try {
      process.env = { ...cleanEnv, ...env };
      checks = await measureChecks(dir, verifying, runs);
    } finally {
      process.env = originalEnv;
    }
    const report = {
      runs,
      node: process.version,
      build: checks.build,
      startMs: { withProvenance: { median: median(withKeys), p95: p95(withKeys) }, without: { median: median(without), p95: p95(without) }, differenceMedian: median(withKeys) - median(without) },
      inProcessMs: checks.inProcessMs,
      samples: { withProvenance: withKeys, without },
    };
    if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`provenance cost: start ${report.startMs.withProvenance.median.toFixed(1)} vs ${report.startMs.without.median.toFixed(1)} ms (median, ${runs} runs); checks in process ${report.inProcessMs.buildFiles.median.toFixed(2)} + ${report.inProcessMs.servedBytes.median.toFixed(2)} ms`);
  } finally {
    cleanup?.();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
