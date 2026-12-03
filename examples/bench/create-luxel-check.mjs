// Sprint 10 (H-CREATE, ADR-047): an app made by create-luxel works and is secure WITHOUT touching
// anything, with the documented commands only:
//   1. npx --yes --package=<packs>/create-luxel-<v>.tgz create-luxel <dir> --packages <packs>
//   2. npm install
//   3. npm run build                      (luxel build && luxel check: 0 errors)
//   4. npx playwright install chromium && npm run test:e2e
//   5. npm start (LUXEL_VIEW_KEYS, PORT): the 10 security headers of H-DEFAULTS on the page and the
//      session cookie (the static login, signed in through its own form protocol)
//   6. ASEF = 0 (luxel check --json: the asef policy passes) and no app file in what is served
// The script never writes into the app: every file there comes from create-luxel, npm or the build.
//   node bench/create-luxel-check.mjs --packs <dir> --work <dir> [--out file.json]
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { packs: { type: 'string' }, work: { type: 'string' }, out: { type: 'string' }, port: { type: 'string', default: '4420' } } });
const PACKS = resolve(values.packs);
const WORK = resolve(values.work);
const APP = join(WORK, 'my-app');
const result = { meta: { date: new Date().toISOString(), node: process.version, npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim() }, steps: [], headers: {}, asef: null, edits: null };

function step(name, cmd, args, options = {}) {
  const started = performance.now();
  const run = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  const entry = { name, command: [cmd, ...args].join(' ').replace(PACKS, '<packs>').replace(WORK, '<work>'), exit: run.status, seconds: Math.round((performance.now() - started) / 100) / 10 };
  result.steps.push(entry);
  console.log(`${name}: exit ${run.status} (${entry.seconds} s)`);
  if (run.status !== 0) {
    entry.output = `${run.stdout}\n${run.stderr}`.slice(-4000);
    throw new Error(`${name} failed`);
  }
  return run;
}

/** sha256 of every file of the app (outside node_modules and the build outputs). */
function snapshot() {
  const out = {};
  const skip = new Set(['node_modules', 'manifests', 'pages', 'assets', '.luxel', 'test-results', 'playwright-report']);
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (skip.has(name) || name === 'luxel.config.json' || name === 'package-lock.json') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(APP, path)] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  };
  walk(APP);
  return out;
}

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

async function served() {
  const port = Number(values.port);
  const origin = `http://127.0.0.1:${port}`;
  const host = spawn('npm', ['start'], { cwd: APP, env: { ...process.env, PORT: String(port), LUXEL_VIEW_KEYS: `chk:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0' }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 300; i++) {
      try {
        if ((await fetch(`${origin}/healthz`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    const browserish = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
    // Sprint 12.3: the template's screens declare clean paths (the sign-in at /sign-in, the contacts at /).
    const loginPage = await fetch(`${origin}/sign-in`);
    const manifest = JSON.parse(readFileSync(join(APP, 'manifests', 'login.json'), 'utf8'));
    const state = await (await fetch(`${origin}/_luxel/view/login`, { headers: browserish })).json();
    const { PROTOCOL_VERSION } = await import(join(APP, 'node_modules', '@luxel-framework', 'protocol', 'dist', 'src', 'index.js'));
    const signin = await fetch(`${origin}/_luxel/event`, {
      method: 'POST',
      headers: { ...browserish, Origin: origin, 'Content-Type': 'application/json', Avt: state.viewToken },
      // Sprint 11 (VSA 0.9): the login is a read event: no event id.
      body: JSON.stringify([PROTOCOL_VERSION, manifest.viewId, 0, state.stateVersion, ['demo', 'demo-password']]),
    });
    const cookie = signin.headers.getSetCookie()[0] ?? '';
    const page = await fetch(`${origin}/`, { headers: { Cookie: cookie.split(';')[0] }, redirect: 'manual' });
    result.headers = {
      page: '/',
      status: page.status,
      loginPage: { status: loginPage.status, setCookie: loginPage.headers.get('set-cookie'), cacheControl: loginPage.headers.get('cache-control') },
      checks: {
        ...Object.fromEntries(Object.entries(CHECKS).map(([k, f]) => [k, f(page.headers)])),
        ...Object.fromEntries(Object.entries(COOKIE_CHECKS).map(([k, f]) => [k, f(cookie)])),
      },
    };
    result.headers.count = Object.values(result.headers.checks).filter(Boolean).length;
  } finally {
    host.kill('SIGTERM');
  }
}

try {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  const tarball = readdirSync(PACKS).find((f) => /^create-luxel-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.tgz$/.test(f));
  step('create-luxel', 'npx', ['--yes', `--package=${join(PACKS, tarball)}`, 'create-luxel', 'my-app', '--packages', PACKS], { cwd: WORK });
  const before = snapshot();
  step('npm install', 'npm', ['install', '--no-audit', '--no-fund'], { cwd: APP });
  const build = step('npm run build', 'npm', ['run', 'build'], { cwd: APP });
  result.check = /luxel check: (\w+) — (\d+) error\(s\), (\d+) warning\(s\)/.exec(build.stdout)?.slice(1) ?? null;
  step('npx playwright install chromium', 'npx', ['playwright', 'install', 'chromium'], { cwd: APP });
  step('npm run test:e2e', 'npm', ['run', 'test:e2e'], { cwd: APP, env: { ...process.env, CI: '1' } });
  const json = JSON.parse(spawnSync('npx', ['luxel', 'check', '--json'], { cwd: APP, encoding: 'utf8' }).stdout);
  result.asef = json.policies.find((p) => p.policy === 'asef') ?? null;
  await served();
  const after = snapshot();
  result.edits = { changedFiles: Object.keys({ ...before, ...after }).filter((f) => before[f] !== after[f]) };
  result.ok = result.check?.[0] === 'ok' && result.check?.[1] === '0' && result.asef?.verdict === 'pass' && result.headers.count === 10 && result.edits.changedFiles.length === 0;
} catch (error) {
  result.ok = false;
  result.error = error instanceof Error ? error.message : String(error);
}
console.log(JSON.stringify({ ok: result.ok, check: result.check, asef: result.asef?.verdict, headers: result.headers.count, edits: result.edits }));
if (values.out) {
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(resolve(values.out), `${JSON.stringify(result, null, 2)}\n`);
}
process.exit(result.ok ? 0 : 1);
