// Sprint 10 (H-DEV-RELOAD, ADR-047): the development cycle of a project, as a developer sees it.
//
//   cold build   `luxel build` in a fresh process, outputs removed first (a full, cold build), N runs
//   reload       `luxel dev` serving the project, a Chromium page open on --page; for each kind of
//                change (a view's text, a handler file, the stylesheet), from just before the file
//                is written to the reloaded page's load event AND its context mounted (for a view:
//                the new text is in the page). p50 and p95 over --runs saves per kind.
//
// It edits the project's files IN PLACE and writes every original back at the end (run it on a
// disposable clone; the measurement clone on the benchmark machine is one).
//
//   node bench/dev-reload.mjs --project 03-luxel --page /dom/login --view src/views/login.view.tsx \
//        --view-text "Inicia sesión" --handler server/events.ts --css ../shared/app-template/src/styles.css \
//        [--runs 20] [--builds 5] [--out file.json]
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values } = parseArgs({
  options: {
    project: { type: 'string' },
    page: { type: 'string', default: '/dom/login' },
    view: { type: 'string' },
    'view-text': { type: 'string' },
    handler: { type: 'string' },
    css: { type: 'string' },
    runs: { type: 'string', default: '20' },
    builds: { type: 'string', default: '5' },
    port: { type: 'string', default: '4391' },
    cli: { type: 'string' },
    out: { type: 'string' },
    'disable-gpu': { type: 'boolean', default: false },
  },
});
const PROJECT = resolve(values.project);
const CLI = resolve(values.cli ?? join(import.meta.dirname, '..', '..', 'packages', 'cli', 'dist', 'src', 'cli.js'));
const RUNS = Number(values.runs);
const BUILDS = Number(values.builds);
const PORT = Number(values.port);
const OUTPUTS = ['luxel.config.json', 'manifests', 'pages', 'assets', '.luxel'];
const pct = (xs, q) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * q) - 1] : null);
const round = (x) => Math.round(x * 10) / 10;

/** The cold build: outputs removed, a new process each time. */
function coldBuilds() {
  const out = readFileSync(join(PROJECT, 'luxel.config.ts'), 'utf8').match(/outDir:\s*'([^']+)'/)?.[1] ?? 'dist';
  const samples = [];
  for (let i = 0; i < BUILDS; i++) {
    for (const o of OUTPUTS) rmSync(join(PROJECT, out, o), { recursive: true, force: true });
    const started = performance.now();
    const run = spawnSync(process.execPath, [CLI, 'build', '--root', PROJECT], { encoding: 'utf8' });
    const ms = performance.now() - started;
    if (run.status !== 0) throw new Error(`luxel build failed:\n${run.stderr}`);
    samples.push(round(ms));
  }
  return { runs: BUILDS, samplesMs: samples, p50Ms: pct(samples, 0.5), maxMs: Math.max(...samples), views: Number(/(\d+) views/.exec(spawnSync(process.execPath, [CLI, 'build', '--root', PROJECT], { encoding: 'utf8' }).stdout)?.[1] ?? 0) };
}

const originals = new Map();
const keep = (file) => {
  const path = resolve(PROJECT, file);
  if (!originals.has(path)) originals.set(path, readFileSync(path, 'utf8'));
  return path;
};
const restore = () => {
  for (const [path, text] of originals) writeFileSync(path, text);
};

async function main() {
  const result = { meta: { date: new Date().toISOString(), project: values.project, page: values.page, runs: RUNS, node: process.version }, coldBuild: coldBuilds(), reload: {} };
  console.log('cold build', JSON.stringify(result.coldBuild));
  const log = [];
  const dev = spawn(process.execPath, [CLI, 'dev', '--port', String(PORT), '--root', PROJECT], { env: { ...process.env, LUXEL_GATEWAY_LOG: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  dev.stdout.on('data', (b) => log.push(...String(b).split('\n').filter(Boolean)));
  dev.stderr.on('data', (b) => log.push(...String(b).split('\n').filter(Boolean)));
  const browser = await chromium.launch({ args: values['disable-gpu'] ? ['--disable-gpu'] : [] });
  try {
    for (let i = 0; i < 200 && !log.some((l) => l.includes('serving on')); i++) await new Promise((r) => setTimeout(r, 100));
    if (!log.some((l) => l.includes('serving on'))) throw new Error(`luxel dev did not start:\n${log.join('\n')}`);
    const page = await browser.newPage();
    const url = `http://127.0.0.1:${PORT}${values.page}`;
    const mounted = () => page.waitForSelector('[data-luxel-context][data-luxel-phase="mounted"]', { timeout: 30_000 });
    await page.goto(url);
    await mounted();
    const kinds = {
      view: values.view && values['view-text'] ? { file: values.view, change: (_text, i) => originals.get(resolve(PROJECT, values.view)).replace(values['view-text'], `${values['view-text']} ·${i}`), expect: (i) => `${values['view-text']} ·${i}` } : null,
      handler: values.handler ? { file: values.handler, change: (text, i) => `${originals.get(resolve(PROJECT, values.handler))}\n// dev-reload ${i}\n` } : null,
      css: values.css ? { file: values.css, change: (_text, i) => `${originals.get(resolve(PROJECT, values.css))}\n.dev-reload-${i} { color: #123456; }\n` } : null,
    };
    for (const [kind, spec] of Object.entries(kinds)) {
      if (!spec) {
        result.reload[kind] = 'NOT MEASURED (no file given)';
        continue;
      }
      const path = keep(spec.file);
      const samples = [];
      const buildLines = [];
      for (let i = 1; i <= RUNS; i++) {
        const before = log.length;
        const loaded = page.waitForEvent('load', { timeout: 30_000 });
        const started = performance.now();
        writeFileSync(path, spec.change(readFileSync(path, 'utf8'), i));
        await loaded;
        await mounted();
        if (spec.expect) await page.waitForFunction((t) => document.body.innerText.includes(t), spec.expect(i), { timeout: 30_000 });
        samples.push(round(performance.now() - started));
        buildLines.push(...log.slice(before).filter((l) => l.includes('built in') || l.includes('failed')));
        await new Promise((r) => setTimeout(r, 250));
      }
      writeFileSync(path, originals.get(path));
      await page.waitForEvent('load', { timeout: 30_000 }).catch(() => {});
      await mounted().catch(() => {});
      result.reload[kind] = { file: spec.file, runs: RUNS, samplesMs: samples, p50Ms: pct(samples, 0.5), p95Ms: pct(samples, 0.95), maxMs: Math.max(...samples), devLog: buildLines.slice(0, 5) };
      console.log('reload', kind, JSON.stringify({ p50: result.reload[kind].p50Ms, p95: result.reload[kind].p95Ms, max: result.reload[kind].maxMs }));
    }
  } finally {
    restore();
    await browser.close();
    dev.kill('SIGTERM');
  }
  result.devLogTail = log.slice(-12);
  if (values.out) {
    mkdirSync(dirname(resolve(values.out)), { recursive: true });
    writeFileSync(resolve(values.out), `${JSON.stringify(result, null, 2)}\n`);
  }
}

await main().catch((error) => {
  restore();
  console.error(error);
  process.exit(1);
});
