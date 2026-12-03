// Sprint 9 (H-DEFAULTS, ADR-045): what each implementation brings AS IT SHIPS in the lab.
//
//   1. The same list of security headers checked on every implementation's original build (01, 02,
//      04, 05 "tal cual") and on Luxel with its defaults: the Scenario A page signed in, the login
//      page, and the session cookie the login sets.
//   2. What the baselines needed to tie Luxel in Sprints 7–8 (ADR-023, ADR-030, ADR-031, ADR-038):
//      the files written only for their control variants, their lines, the build and serve scripts
//      added, and the tools they import. Counted from the repository, not estimated. Luxel: its
//      measured configuration IS its default (nothing added for the comparison).
// The timing half (cold FVP and interactivity of the originals against Luxel, 4G + CPU ×4,
// Scenario A) comes from the 4G series (phase0.mjs) and is read by sprint9-summary.mjs.
//
//   node bench/defaults.mjs --out bench/results/sprint9/defaults.json
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { loginLuxel } from './luxel-login.mjs';

const EXAMPLES = join(import.meta.dirname, '..');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const { values } = parseArgs({ options: { out: { type: 'string' } } });

const IMPLEMENTATIONS = [
  { name: '01-react-spa', args: ['shared/server/server.mjs', '01-react-spa/dist'], page: '/secure-transfer', login: '/login' },
  { name: '02-react-astro', args: ['shared/server/server.mjs', '02-react-astro/dist'], page: '/secure-transfer', login: '/login' },
  { name: '04-vanilla', args: ['shared/server/server.mjs', '04-vanilla/dist', '04-vanilla/routes.mjs'], page: '/secure-transfer', login: '/login' },
  { name: '05-htmx', args: ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], page: '/secure-transfer', login: '/login' },
  { name: '03-luxel-dom', args: ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], page: '/dom/secure-transfer', login: '/dom/login', luxel: true },
];

/** The common list (the brief's), each a test on the headers of a document or on the cookie. */
const csp = (h) => h['content-security-policy'] ?? '';
const CHECKS = {
  CSP: (h) => csp(h) !== '',
  'Trusted Types': (h) => /require-trusted-types-for\s+'script'/.test(csp(h)),
  COOP: (h) => /^same-origin/.test(h['cross-origin-opener-policy'] ?? ''),
  CORP: (h) => Boolean(h['cross-origin-resource-policy']),
  nosniff: (h) => (h['x-content-type-options'] ?? '').toLowerCase() === 'nosniff',
  'frame-ancestors': (h) => /frame-ancestors\s+'none'|frame-ancestors\s+'self'/.test(csp(h)),
  'Referrer-Policy': (h) => Boolean(h['referrer-policy']),
};
const COOKIE_CHECKS = {
  'cookie HttpOnly': (c) => /;\s*HttpOnly/i.test(c),
  'cookie Secure': (c) => /;\s*Secure/i.test(c),
  'cookie SameSite': (c) => /;\s*SameSite=(Strict|Lax)/i.test(c),
};

async function healthy(origin) {
  for (let i = 0; i < 200; i += 1) {
    try {
      if ((await fetch(`${origin}/healthz`)).status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${origin} did not start`);
}

async function loginBaseline(origin) {
  const first = await fetch(`${origin}/api/session`);
  const anonymous = (first.headers.getSetCookie()[0] ?? '').split(';')[0];
  const { csrfToken } = await first.json();
  const r = await fetch(`${origin}/api/login`, { method: 'POST', headers: { Origin: origin, Cookie: anonymous, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }) });
  return { setCookie: r.headers.getSetCookie()[0] ?? '', cookie: (r.headers.getSetCookie()[0] ?? '').split(';')[0] };
}

async function headersOf(impl, port) {
  const schema = `defaults_${impl.name.replace(/[^a-z0-9]/g, '_')}_${randomBytes(2).toString('hex')}`;
  const server = spawn(process.execPath, impl.args, {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(port), DATABASE_URL, LUXEL_PG_SCHEMA: schema, LUXEL_PG_POOL: '4', LUXEL_VIEW_KEYS: `d:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const origin = `http://127.0.0.1:${port}`;
  try {
    await healthy(origin);
    let setCookie;
    let cookie;
    if (impl.luxel) {
      // The cookie the login answer sets (the same login the bench uses).
      const first = await fetch(`${origin}/_luxel/view/login`);
      setCookie = first.headers.getSetCookie()[0] ?? '';
      cookie = await loginLuxel(origin);
    } else ({ setCookie, cookie } = await loginBaseline(origin));
    const page = await fetch(`${origin}${impl.page}`, { headers: { Cookie: cookie }, redirect: 'manual' });
    await page.text();
    const login = await fetch(`${origin}${impl.login}`, { redirect: 'manual' });
    await login.text();
    const h = (r) => Object.fromEntries(r.headers);
    const pageHeaders = h(page);
    const loginHeaders = h(login);
    const row = {};
    for (const [name, check] of Object.entries(CHECKS)) row[name] = check(pageHeaders) && check(loginHeaders);
    for (const [name, check] of Object.entries(COOKIE_CHECKS)) row[name] = check(setCookie);
    return { status: { page: page.status, login: login.status }, checks: row, page: pageHeaders, login: loginHeaders, cookie: setCookie.replace(/=[^;]+/, '=<redacted>') };
  } finally {
    server.kill('SIGKILL');
    try {
      execFileSync('psql', [DATABASE_URL, '-c', `DROP SCHEMA IF EXISTS ${schema} CASCADE`], { stdio: 'ignore' });
    } catch {}
  }
}

/** What each baseline's control variant added (Sprints 7–8), from the repository. */
function configChanges() {
  const lines = (file) => readFileSync(join(EXAMPLES, file), 'utf8').split('\n').filter((l) => l.trim() !== '').length;
  const grepCount = (file, pattern) => readFileSync(join(EXAMPLES, file), 'utf8').split('\n').filter((l) => pattern.test(l)).length;
  const scripts = (pkg) => Object.keys(JSON.parse(readFileSync(join(EXAMPLES, pkg), 'utf8')).scripts ?? {}).filter((s) => /css-control/.test(s));
  const tools = (files) => [...new Set(files.flatMap((f) => [...readFileSync(join(EXAMPLES, f), 'utf8').matchAll(/from '([^.'][^']*)'/g)].map((m) => m[1]).filter((m) => !m.startsWith('node:') && !m.startsWith('.'))))].sort();
  const shared = ['shared/css-control/prune.mjs', 'shared/css-control/csp.mjs'];
  const per = {
    '02-react-astro': { only: ['02-react-astro/astro.css-control.config.mjs', '02-react-astro/css-control.mjs'], build: [], pkg: '02-react-astro/package.json' },
    '04-vanilla': { only: ['04-vanilla/routes-css.mjs'], build: ['04-vanilla/build.mjs'], pkg: '04-vanilla/package.json' },
    '05-htmx': { only: ['05-htmx/server/routes-css.mjs'], build: ['05-htmx/build.mjs'], pkg: '05-htmx/package.json' },
  };
  const out = {};
  for (const [name, p] of Object.entries(per)) {
    const files = [...p.only, ...shared].filter((f) => existsSync(join(EXAMPLES, f)));
    const flagged = p.build.filter((f) => existsSync(join(EXAMPLES, f))).map((f) => ({ file: f, linesWithTheFlag: grepCount(f, /cssControl|css-control|CSS_CONTROL/) }));
    out[name] = {
      filesAdded: files.length,
      linesAdded: files.reduce((n, f) => n + lines(f), 0),
      files: files.map((f) => ({ file: f, lines: lines(f) })),
      buildScriptsChanged: flagged,
      packageScripts: scripts(p.pkg),
      toolsImported: tools(files),
      measures: ['inline pruned CSS with its hash (ADR-023)', 'the same COOP header as Luxel (ADR-030)', 'early flush or streaming of the head (ADR-031, ADR-038)', 'CSP with hashes and Trusted Types like Luxel (ADR-023)'],
    };
  }
  out['01-react-spa'] = { filesAdded: 0, note: 'no control variant: a client-rendered SPA cannot inline the per-page CSS of a page it renders in the browser (ADR-023)' };
  out['03-luxel'] = { filesAdded: 0, linesAdded: 0, note: 'measured with its default configuration in every sprint (critical CSS, CSP with hashes, Trusted Types, COOP are the host\'s defaults)' };
  return out;
}

const results = { date: new Date().toISOString(), headers: {}, configChanges: configChanges() };
let port = 13_100;
for (const impl of IMPLEMENTATIONS) {
  results.headers[impl.name] = await headersOf(impl, port);
  port += 10;
  console.log(impl.name, JSON.stringify(results.headers[impl.name].checks));
}
const names = [...Object.keys(CHECKS), ...Object.keys(COOKIE_CHECKS)];
results.missingAgainstLuxel = Object.fromEntries(
  IMPLEMENTATIONS.filter((i) => !i.luxel).map((i) => [i.name, names.filter((n) => results.headers[i.name].checks[n] && !results.headers['03-luxel-dom'].checks[n])]),
);
results.luxelHasAll = names.every((n) => results.headers['03-luxel-dom'].checks[n]);
if (values.out) {
  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify(results, null, 2)}\n`);
}
console.log('baselines with a listed header Luxel lacks:', JSON.stringify(results.missingAgainstLuxel));
