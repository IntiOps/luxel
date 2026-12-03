// Sprint 11 (informative, ADR-048): what verifying the signed provenance costs at start-up.
//   node examples/bench/provenance-cost.mjs [--runs 30] [--out <file.json>]
// The lab's build is signed with a key made for this run. Then, alternately, luxel-host starts with
// LUXEL_PROVENANCE_KEYS (verifying every build file and every served byte) and without (no check),
// and the time from spawn to the first 200 on /healthz is recorded; plus the checks alone, in process.
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { buildApp, checkBuildFiles, checkServed, fillStaticPages, loadViews, parseProvenanceKeys, readHostConfig, servedHashes } from '@luxel-framework/gateway';

const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const RUNS = Number(arg('--runs', 30));
const OUT = arg('--out');
const ROOT = join(import.meta.dirname, '..', '..');
const LAB = join(ROOT, 'examples', '03-luxel');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const HOST = join(ROOT, 'packages', 'gateway', 'dist', 'src', 'cli.js');
const pair = spawnSync(process.execPath, [CLI, 'keygen', '--kid', 'cost'], { encoding: 'utf8' }).stdout;
const signing = /LUXEL_SIGNING_KEY=(\S+)/.exec(pair)[1];
const verifying = /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(pair)[1];
const signed = spawnSync(process.execPath, [CLI, 'sign', '--root', LAB], { encoding: 'utf8', env: { ...process.env, LUXEL_SIGNING_KEY: signing } });
if (signed.status !== 0) throw new Error(signed.stderr);

async function start(withKeys, port) {
  const t0 = process.hrtime.bigint();
  const child = spawn(process.execPath, [HOST, join(LAB, 'luxel.config.json')], {
    cwd: join(ROOT, 'examples'),
    env: { ...process.env, PORT: String(port), LUXEL_VIEW_KEYS: `c:${Buffer.alloc(32, 3).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0', ...(withKeys ? { LUXEL_PROVENANCE_KEYS: verifying } : {}) },
    stdio: 'ignore',
  });
  try {
    for (;;) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 5));
    }
    return Number(process.hrtime.bigint() - t0) / 1e6;
  } finally {
    child.kill();
    await new Promise((r) => child.once('exit', r));
  }
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const p95 = (a) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1];
const withKeys = [];
const without = [];
for (let i = 0; i < RUNS; i += 1) {
  if (i % 2) {
    without.push(await start(false, 15_400 + i));
    withKeys.push(await start(true, 15_500 + i));
  } else {
    withKeys.push(await start(true, 15_500 + i));
    without.push(await start(false, 15_400 + i));
  }
}
// The checks alone, in process (no spawn, no import of the bindings counted twice).
const keys = parseProvenanceKeys(verifying);
const { config, dir } = readHostConfig(join(LAB, 'luxel.config.json'));
const app = buildApp(config, dir);
const { views } = await loadViews(config, dir, app);
const statics = await fillStaticPages(config, app, views);
const files = [];
const served = [];
for (let i = 0; i < RUNS; i += 1) {
  let t = process.hrtime.bigint();
  const checked = checkBuildFiles(dir, keys);
  files.push(Number(process.hrtime.bigint() - t) / 1e6);
  t = process.hrtime.bigint();
  const problems = checkServed(checked.provenance, servedHashes(app, statics));
  served.push(Number(process.hrtime.bigint() - t) / 1e6);
  if (checked.problems.length || problems.length) throw new Error(JSON.stringify([...checked.problems, ...problems]));
}
const report = {
  runs: RUNS,
  node: process.version,
  build: { files: Object.keys(JSON.parse(spawnSync('cat', [join(LAB, '.luxel', 'provenance.json')], { encoding: 'utf8' }).stdout).files).length, served: Object.keys(servedHashes(app, statics)).length },
  startMs: { withProvenance: { median: median(withKeys), p95: p95(withKeys) }, without: { median: median(without), p95: p95(without) }, differenceMedian: median(withKeys) - median(without) },
  inProcessMs: { buildFiles: { median: median(files), p95: p95(files) }, servedBytes: { median: median(served), p95: p95(served) } },
  samples: { withProvenance: withKeys, without },
};
const text = `${JSON.stringify(report, null, 2)}\n`;
if (OUT) (await import('node:fs')).writeFileSync(OUT, text);
console.log(`provenance cost: start ${report.startMs.withProvenance.median.toFixed(1)} vs ${report.startMs.without.median.toFixed(1)} ms (median, ${RUNS} runs); checks in process ${report.inProcessMs.buildFiles.median.toFixed(2)} + ${report.inProcessMs.servedBytes.median.toFixed(2)} ms`);
process.exit(0);
