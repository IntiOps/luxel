// H-CREATE (ADR-047 and ADR-069): scaffold, build and exercise an app from create-luxel without app edits.
//   1. npx --yes --package=<packs>/create-luxel-<v>.tgz create-luxel <dir> --packages <packs>
//   2. npm install
//   3. npm run build                      (luxel build && luxel check: 0 errors)
//   4. npx playwright install chromium && npm run test:e2e
//   5. Run the app's luxel-host in development (LUXEL_VIEW_KEYS, PORT). Check the 10 H-DEFAULTS
//      header and cookie checks after signing in through the static form's protocol over loopback HTTP.
//      tests/conformance/starter-deploy.test.mjs covers the production npm start launcher.
//   6. ASEF = 0 (luxel check --json: the asef policy passes) and no app file in what is served
//   7. npm run typecheck                  (the starter's own script: its sources against the packed declarations)
//   8. The consumer app: a second app from create-luxel, with tests/fixtures/consumer-app copied over it and the
//      tenth tarball (@luxel-framework/postgres) installed: npm run typecheck, npm run build (0 errors).
//      It names the public types as an application does (tests/types-compat/README.md).
// The script never writes into the first app: every file there comes from create-luxel, npm or the build.
//   node bench/create-luxel-check.mjs --packs <dir> --work <dir> [--out file.json]
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

/** sha256 of every file of the app (outside node_modules and the build outputs). */
function snapshot(app) {
  const out = {};
  const skip = new Set(['node_modules', 'manifests', 'pages', 'assets', '.luxel', 'test-results', 'playwright-report']);
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (skip.has(name) || name === 'luxel.config.json' || name === 'package-lock.json') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(app, path)] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  };
  walk(app);
  return out;
}

/** The consumer app's sources: copied over a second app made by create-luxel (step 8). */
const FIXTURE = resolve(import.meta.dirname, '..', '..', 'tests', 'fixtures', 'consumer-app');

const csp = (h) => h.get('content-security-policy') ?? '';
const CHECKS = {
  CSP: (h) => csp(h) !== '',
  'Trusted Types': (h) => /require-trusted-types-for\s+'script'/.test(csp(h)),
  COOP: (h) => /^same-origin/.test(h.get('cross-origin-opener-policy') ?? ''),
  CORP: (h) => Boolean(h.get('cross-origin-resource-policy')),
  nosniff: (h) => (h.get('x-content-type-options') ?? '').toLowerCase() === 'nosniff',
  'frame-ancestors': (h) => /frame-ancestors\s+'none'|frame-ancestors\s+'self'/.test(csp(h)),
  'Referrer-Policy': (h) => Boolean(h.get('referrer-policy')),
};
const COOKIE_CHECKS = {
  'cookie HttpOnly': (c) => /;\s*HttpOnly/i.test(c),
  'cookie Secure': (c) => /;\s*Secure/i.test(c),
  'cookie SameSite': (c) => /;\s*SameSite=(Strict|Lax)/i.test(c),
};

export function startDevelopmentHost(app, port) {
  const require = createRequire(join(app, 'package.json'));
  const cli = join(dirname(require.resolve('@luxel-framework/gateway')), 'cli.js');
  return spawn(process.execPath, [cli, 'luxel.config.json'], {
    cwd: app,
    env: {
      ...process.env,
      LUXEL_ENV: 'development',
      PORT: String(port),
      LUXEL_VIEW_KEYS: `chk:${randomBytes(32).toString('base64')}`,
      LUXEL_GATEWAY_LOG: '0',
    },
    stdio: 'ignore',
  });
}

async function served(app, port) {
  const origin = `http://127.0.0.1:${port}`;
  const host = startDevelopmentHost(app, port);
  const stopped = new Promise((resolve) => host.once('close', resolve));
  let launchError;
  host.once('error', (error) => { launchError = error; });
  try {
    for (let i = 0; i < 300; i++) {
      if (launchError) throw launchError;
      if (host.exitCode !== null || host.signalCode !== null) throw new Error('luxel-host exited before it became healthy');
      try {
        if ((await fetch(`${origin}/healthz`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    const browserish = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
    // Sprint 12.3: the template's screens declare clean paths (the sign-in at /sign-in, the contacts at /).
    const loginPage = await fetch(`${origin}/sign-in`);
    const manifest = JSON.parse(readFileSync(join(app, 'manifests', 'login.json'), 'utf8'));
    const state = await (await fetch(`${origin}/_luxel/view/login`, { headers: browserish })).json();
    const { PROTOCOL_VERSION } = await import(join(app, 'node_modules', '@luxel-framework', 'protocol', 'dist', 'src', 'index.js'));
    const signin = await fetch(`${origin}/_luxel/event`, {
      method: 'POST',
      headers: { ...browserish, Origin: origin, 'Content-Type': 'application/json', Avt: state.viewToken },
      // Sprint 11 (VSA 0.9): the login is a read event: no event id.
      body: JSON.stringify([PROTOCOL_VERSION, manifest.viewId, 0, state.stateVersion, ['demo', 'demo-password']]),
    });
    const cookie = signin.headers.getSetCookie()[0] ?? '';
    const page = await fetch(`${origin}/`, { headers: { Cookie: cookie.split(';')[0] }, redirect: 'manual' });
    const headers = {
      page: '/',
      status: page.status,
      loginPage: { status: loginPage.status, setCookie: loginPage.headers.get('set-cookie'), cacheControl: loginPage.headers.get('cache-control') },
      checks: {
        ...Object.fromEntries(Object.entries(CHECKS).map(([k, f]) => [k, f(page.headers)])),
        ...Object.fromEntries(Object.entries(COOKIE_CHECKS).map(([k, f]) => [k, f(cookie)])),
      },
    };
    return { ...headers, count: Object.values(headers.checks).filter(Boolean).length };
  } finally {
    host.kill('SIGTERM');
    await stopped;
  }
}

async function main() {
  const { values } = parseArgs({ options: { packs: { type: 'string' }, work: { type: 'string' }, out: { type: 'string' }, port: { type: 'string', default: '4420' } } });
  const packs = resolve(values.packs);
  const work = resolve(values.work);
  const app = join(work, 'my-app');
  const result = { meta: { date: new Date().toISOString(), node: process.version, npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim() }, steps: [], headers: {}, asef: null, edits: null };

  function step(name, cmd, args, options = {}) {
    const started = performance.now();
    const run = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
    const entry = { name, command: [cmd, ...args].join(' ').replace(packs, '<packs>').replace(work, '<work>'), exit: run.status, seconds: Math.round((performance.now() - started) / 100) / 10 };
    result.steps.push(entry);
    console.log(`${name}: exit ${run.status} (${entry.seconds} s)`);
    if (run.status !== 0) {
      entry.output = `${run.stdout}\n${run.stderr}`.slice(-4000);
      throw new Error(`${name} failed`);
    }
    return run;
  }

  try {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    const tarball = readdirSync(packs).find((f) => /^create-luxel-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.tgz$/.test(f));
    step('create-luxel', 'npx', ['--yes', `--package=${join(packs, tarball)}`, 'create-luxel', 'my-app', '--packages', packs], { cwd: work });
    const before = snapshot(app);
    step('npm install', 'npm', ['install', '--no-audit', '--no-fund'], { cwd: app });
    const build = step('npm run build', 'npm', ['run', 'build'], { cwd: app });
    result.check = /luxel check: (\w+) — (\d+) error\(s\), (\d+) warning\(s\)/.exec(build.stdout)?.slice(1) ?? null;
    step('npx playwright install chromium', 'npx', ['playwright', 'install', 'chromium'], { cwd: app });
    step('npm run test:e2e', 'npm', ['run', 'test:e2e'], { cwd: app, env: { ...process.env, CI: '1' } });
    const json = JSON.parse(spawnSync('npx', ['luxel', 'check', '--json'], { cwd: app, encoding: 'utf8' }).stdout);
    result.asef = json.policies.find((p) => p.policy === 'asef') ?? null;
    result.headers = await served(app, Number(values.port));
    step('npm run typecheck', 'npm', ['run', 'typecheck'], { cwd: app });
    const after = snapshot(app);
    result.edits = { changedFiles: Object.keys({ ...before, ...after }).filter((f) => before[f] !== after[f]) };
    // The consumer app: what the starter does not use of the public types, from the same tarballs (all ten).
    const consumer = join(work, 'consumer-app');
    const packOf = (name) => join(packs, readdirSync(packs).find((f) => f.startsWith(`${name}-`) && f.endsWith('.tgz')));
    step('create-luxel (consumer app)', 'npx', ['--yes', `--package=${join(packs, tarball)}`, 'create-luxel', 'consumer-app', '--packages', packs], { cwd: work });
    cpSync(FIXTURE, consumer, { recursive: true });
    step('npm install (consumer app)', 'npm', ['install', '--no-audit', '--no-fund'], { cwd: consumer });
    step('npm install the postgres tarball (consumer app)', 'npm', ['install', '--no-audit', '--no-fund', packOf('luxel-framework-postgres')], { cwd: consumer });
    const installed = readdirSync(join(consumer, 'node_modules', '@luxel-framework')).sort();
    step('npm run typecheck (consumer app)', 'npm', ['run', 'typecheck'], { cwd: consumer });
    const consumerBuild = step('npm run build (consumer app)', 'npm', ['run', 'build'], { cwd: consumer });
    result.consumer = { fixture: readdirSync(FIXTURE, { recursive: true }).filter((f) => /\.tsx?$/.test(f)).sort(), installed, check: /luxel check: (\w+) — (\d+) error\(s\), (\d+) warning\(s\)/.exec(consumerBuild.stdout)?.slice(1) ?? null };
    const consumerOk = result.consumer.check?.[0] === 'ok' && result.consumer.check?.[1] === '0' && installed.length === 9 && result.consumer.fixture.length >= 2;
    result.ok = consumerOk && result.check?.[0] === 'ok' && result.check?.[1] === '0' && result.asef?.verdict === 'pass' && result.headers.count === 10 && result.edits.changedFiles.length === 0;
  } catch (error) {
    result.ok = false;
    result.error = error instanceof Error ? error.message : String(error);
  }
  if (result.error) console.error(`${result.error}\n${result.steps.at(-1)?.output ?? ''}`);
  console.log(JSON.stringify({ ok: result.ok, check: result.check, asef: result.asef?.verdict, headers: result.headers.count, edits: result.edits, consumer: result.consumer?.check ?? null }));
  if (values.out) {
    mkdirSync(dirname(resolve(values.out)), { recursive: true });
    writeFileSync(resolve(values.out), `${JSON.stringify(result, null, 2)}\n`);
  }
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) await main();
