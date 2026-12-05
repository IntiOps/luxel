// Sprint 12.6, E7 (items 5 and 22): what the two measurements share. Nothing here changes how luxel-host behaves:
// it builds a copy of the tests' screen-app fixture and starts the real luxel-host on it, in this process.
//
// The view is the fixture's contacts screen (a table of contacts with an action per row, a pager and a summary),
// with `rows` contacts on its page instead of 5, every one of them filled. With rows = 50 (the fixture's own
// `maxCollectionItems`) it is the size of a list page of an operations console. Identity is identity.mode "gateway-jwt", the mode the alpha supports, with an RS256 key
// made here and a JWKS server on 127.0.0.1.
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

export const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const ISS = 'https://sso.example.test/realms/perf';
const REGISTRY = Symbol.for('luxel.perf.e7');

const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
// The measurement's session store (memory or PostgreSQL), handed over by docs/perf/lab.mjs.
export const sessionStore = globalThis[Symbol.for('luxel.perf.e7')]?.take();
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: String(claims.name ?? '') });
// Limits out of the way: the measurement is the request, not the limiter's refusals.
const open = () => createRateLimiter({ capacity: 1e9, refillPerSecond: 1e9 });
export const rateLimiter = open();
export const anonymousRateLimiter = open();
export const sessionStartLimiter = open();
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;

/** The fixture's contact book, seeded: every user's book starts with `rows` contacts, so the page is full. */
const seeded = (source, rows) =>
  replaced(
    source,
    'book = { version: 1, contacts: [] };',
    `book = { version: 1, contacts: Array.from({ length: ${rows} }, (_, i) => ({ id: 'c' + String(i).padStart(12, '0'), name: 'Contact number ' + (i + 1) + ' of the operations team', email: 'contact.' + (i + 1) + '@operations.example.com', addedAt: Date.UTC(2026, 10, 1 + (i % 28)) })) };`,
  );

function replaced(source, from, to) {
  if (!source.includes(from)) throw new Error(`docs/perf/lab.mjs: the fixture changed ("${from}" not found); update the lab`);
  return source.replace(from, to);
}

/**
 * Builds the app with `rows` contacts per page, under `docs/perf/.tmp-*` (the packages resolve from the repository's
 * node_modules). Returns its directory and the built luxel.config.json (without the JWKS address yet).
 */
export function buildPerfApp({ rows }) {
  if (!Number.isSafeInteger(rows) || rows < 1 || rows > 50) throw new Error('rows: 1 to 50 (the fixture allows 50 items per collection)');
  const dir = mkdtempSync(join(import.meta.dirname, '.tmp-'));
  cpSync(FIXTURE, dir, { recursive: true });
  const screen = join(dir, 'src', 'screens', 'contacts.screen.tsx');
  writeFileSync(screen, replaced(replaced(readFileSync(screen, 'utf8'), 'const PAGE_SIZE = 5;', `const PAGE_SIZE = ${rows};`), 'maxItems={5}', `maxItems={${rows}}`));
  const contacts = join(dir, 'server', 'contacts.mjs');
  writeFileSync(contacts, seeded(readFileSync(contacts, 'utf8'), rows));
  const configTs = join(dir, 'luxel.config.ts');
  writeFileSync(configTs, replaced(readFileSync(configTs, 'utf8'), "  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-perf', jwksUrl: 'http://127.0.0.1:9/jwks' },`));
  writeFileSync(join(dir, 'server', 'bindings.mjs'), BINDINGS);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: dir, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`luxel build failed:\n${run.stdout}\n${run.stderr}`);
  return built(dir, JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8')));
}

/**
 * A built app. `copy()`: the same build in a directory of its own. One host or one loadViews per directory: each
 * imports the app's bindings module once (its URL), and the bindings take the session store when they are imported.
 */
function built(dir, config) {
  return {
    dir,
    built: config,
    copy() {
      const other = mkdtempSync(join(import.meta.dirname, '.tmp-'));
      cpSync(dir, other, { recursive: true });
      return built(other, config);
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** An RS256 key, its JWKS server on 127.0.0.1, and tokens for any subject. */
export async function startIdentity() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keys = [{ ...publicKey.export({ format: 'jwk' }), kid: 'perf-1', use: 'sig' }];
  const server = createServer((req, res) => (req.url === '/jwks' ? res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys })) : res.writeHead(404).end()));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const token = (sub) => {
    const now = Math.floor(Date.now() / 1000);
    const input = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'perf-1' })}.${b64({ iss: ISS, sub, aud: 'account', azp: 'luxel-perf', iat: now - 5, exp: now + 3600, name: `Name of ${sub}` })}`;
    return `${input}.${sign('sha256', Buffer.from(input), privateKey).toString('base64url')}`;
  };
  return {
    jwksUrl: `http://127.0.0.1:${server.address().port}/jwks`,
    token,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

const QUIET = ['{"ts":', '{"access":'];
/**
 * Starts luxel-host on the built app with `store` as its session store, in this process. luxel-host's JSON log lines
 * are dropped while it runs (the measurement prints its own output). Returns its origin and `close`.
 */
export async function startPerfHost({ app, store, jwksUrl }) {
  const { startHost } = await import('@luxel-framework/gateway');
  const env = { LUXEL_VIEW_KEYS: process.env.LUXEL_VIEW_KEYS, LUXEL_GATEWAY_LOG: process.env.LUXEL_GATEWAY_LOG };
  process.env.LUXEL_VIEW_KEYS = `perf:${Buffer.alloc(32, 7).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => (QUIET.some((p) => String(chunk).startsWith(p)) ? true : write(chunk, ...rest));
  const configPath = join(app.dir, 'luxel.config.json');
  writeFileSync(configPath, JSON.stringify({ ...app.built, identity: { ...app.built.identity, jwksUrl } }));
  globalThis[REGISTRY] = { take: () => store };
  const host = await startHost(configPath, 0);
  delete globalThis[REGISTRY];
  return {
    origin: `http://127.0.0.1:${host.port}`,
    async close() {
      await host.close();
      process.stdout.write = write;
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

export const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
export const api = (origin) => ({ Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });

/**
 * One GET on its own connection. `ttfbMs`: from the request sent to the response head received (performance.now()).
 * The body is read whole.
 */
export function get(origin, path, headers) {
  const url = new URL(`${origin}${path}`);
  return new Promise((resolve, reject) => {
    const sent = performance.now();
    const r = request({ host: url.hostname, port: url.port, path: url.pathname, method: 'GET', headers, agent: false }, (res) => {
      const ttfbMs = performance.now() - sent;
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), ttfbMs, totalMs: performance.now() - sent }));
      res.on('error', reject);
    });
    r.on('error', reject);
    r.end();
  });
}

/** The `__Host-luxel_session=…` pair a response sets, or null. */
export const sessionCookieOf = (response) => [response.headers['set-cookie'] ?? []].flat().map((c) => c.split(';')[0]).find((c) => c.startsWith('__Host-luxel_session=') && c.length > 21) ?? null;

/** The value at quantile q (0..1) of a list of numbers, nearest rank. */
export function quantile(values, q) {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

/** p50 / p95 / max of a list, rounded to 3 decimals. */
export const summary = (values) => ({ n: values.length, p50: round(quantile(values, 0.5)), p95: round(quantile(values, 0.95)), max: round(Math.max(...values)) });
export const round = (value, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Reads `--name value` and `--flag` arguments. */
export function args(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]?.replace(/^--/, '');
    if (!key) continue;
    if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out[key] = argv[++i];
    else out[key] = true;
  }
  return out;
}
