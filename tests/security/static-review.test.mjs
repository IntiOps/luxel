// Sprint 11 (SEC-STATIC-REVIEW, ADR-049): the static login after the security review.
//   - a static view's load cannot read the session (LUXEL-E056 at build, in luxel check, and at run
//     time: reading ctx.session throws and the host does not start);
//   - the per-account lockout has a configurable mitigation: accountLimit "delay" and "handler";
//   - the spent-nonce store's limits: the memory guard fails closed when full and recovers after
//     expiry; the PostgreSQL guard keeps one row per claim until it expires, then sweeps it; the
//     cost of filling each is measured.
// The browser policy is checked in tests/browsers (Chromium, Firefox, WebKit).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { buildApp, createMemoryReplayGuard, fillStaticPages, loadViews, readHostConfig, startHost } from '@luxel-framework/gateway';
import { createPgReplayGuard } from '@luxel-framework/postgres';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { CLI, classicApp } from '../helpers/template-app.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const results = {};
after(() => writeFileSync(join(import.meta.dirname, '.results', 'static-review.json'), `${JSON.stringify(results, null, 2)}\n`));

const edit = (dir, file, from, to) => {
  const path = join(dir, file);
  const text = readFileSync(path, 'utf8');
  assert.ok(text.includes(from), `${file}: ${from}`);
  writeFileSync(path, text.replace(from, to));
};

/** The template with a load for its static login that shows a notice; `body` is the load's body. */
function withStaticLoad(body) {
  const app = classicApp({ build: false });
  edit(app.dir, 'server/contract.ts', '  login: {\n    state: {},', '  login: {\n    state: { login: { notice: text() } },');
  edit(app.dir, 'src/views/login.view.tsx', '<Status id="result"', '<Text bind="login.notice" as="p" className="hint" />\n        <Status id="result"');
  edit(app.dir, 'server/events.ts', "import { checkCredentials } from './users.mjs';", `import { checkCredentials } from './users.mjs';\n\nexport const loginLoad = defineLoad(views.login, async (ctx) => ${body});`);
  return app;
}

test('SEC-STATIC-REVIEW: a static load that reads the session does not build (LUXEL-E056) and is caught by luxel check', () => {
  const cases = {
    'ctx.session.userId': "ctx.snapshot(0, { 'login.notice': String((ctx as unknown as { session: { userId: string } }).session.userId) })",
    'roles': "ctx.snapshot(0, { 'login.notice': String((ctx as unknown as { roles: string[] }).roles) })",
  };
  results.compiler = {};
  for (const [name, body] of Object.entries(cases)) {
    const app = withStaticLoad(body);
    try {
      const run = spawnSync(process.execPath, [CLI, 'build', '--json'], { cwd: app.dir, encoding: 'utf8' });
      const found = JSON.parse(run.stdout).diagnostics.find((d) => d.code === 'LUXEL-E056');
      results.compiler[name] = found ? `${found.file}:${found.line} ${found.message}` : null;
      assert.equal(run.status, 1, name);
      assert.ok(found, `${name}: LUXEL-E056`);
    } finally {
      app.remove();
    }
  }
  // luxel check on the built bundle: a clean static load, then the bundle changed to read the session.
  const app = withStaticLoad("ctx.snapshot(0, { 'login.notice': 'Welcome.' })");
  try {
    assert.equal(spawnSync(process.execPath, [CLI, 'build'], { cwd: app.dir, encoding: 'utf8' }).status, 0);
    assert.equal(spawnSync(process.execPath, [CLI, 'check'], { cwd: app.dir, encoding: 'utf8' }).status, 0);
    const bundle = join(app.dir, '.luxel', 'events.mjs');
    const code = readFileSync(bundle, 'utf8');
    assert.match(code, /["']Welcome\.["']/);
    writeFileSync(bundle, code.replace(/["']Welcome\.["']/, 'ctx.session.userId'));
    const checked = spawnSync(process.execPath, [CLI, 'check', '--json'], { cwd: app.dir, encoding: 'utf8' });
    assert.equal(checked.status, 1);
    assert.ok(JSON.parse(checked.stdout).diagnostics.some((d) => d.code === 'LUXEL-E056'));
  } finally {
    app.remove();
  }
});

test('SEC-STATIC-REVIEW: at run time a static load has no session: reading it throws and the host does not start', async () => {
  // Written so the build's text check cannot see it: the run-time guard is what stops it.
  const app = withStaticLoad("ctx.snapshot(0, { 'login.notice': String((ctx as unknown as Record<string, Record<string, string>>)['ses' + 'sion']?.['user' + 'Id'] ?? 'none') })");
  try {
    assert.equal(spawnSync(process.execPath, [CLI, 'build'], { cwd: app.dir, encoding: 'utf8' }).status, 0);
    process.env.LUXEL_VIEW_KEYS = `sr:${randomBytes(32).toString('base64')}`;
    process.env.LUXEL_GATEWAY_LOG = '0';
    // B1: the host refuses by code; fillStaticPages, which it runs, names the reason.
    await assert.rejects(startHost(join(app.dir, 'luxel.config.json'), 0), (error) => error.message === 'LUXEL-S043 (static-page-failed)');
    const { config, dir } = readHostConfig(join(app.dir, 'luxel.config.json'));
    const built = buildApp(config, dir);
    await assert.rejects(fillStaticPages(config, built, (await loadViews(config, dir, built)).views), /is static: its load runs once, for everyone, and has no session/);
    results.runtime = 'startHost refused: the static load read ctx.session';
  } finally {
    app.remove();
  }
});

/** A host of the template whose login view has `accountLimit`; returns its origin and a closer. */
async function hostWith(accountLimit, handlerChange) {
  const app = classicApp({ build: false });
  edit(app.dir, 'luxel.config.ts', "login: { public: true, static: true, identity: 'username' },", `login: { public: true, static: true, identity: 'username', accountLimit: '${accountLimit}' },`);
  if (handlerChange) edit(app.dir, 'server/events.ts', handlerChange[0], handlerChange[1]);
  const built = spawnSync(process.execPath, [CLI, 'build'], { cwd: app.dir, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  process.env.LUXEL_VIEW_KEYS = `sr:${randomBytes(32).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_TRUST_PROXY = '127.0.0.1,::1';
  const host = await startHost(join(app.dir, 'luxel.config.json'), 0);
  const origin = `http://127.0.0.1:${host.port}`;
  let address = 0;
  const login = async (username, password) => {
    const from = `198.51.100.${(address++ % 250) + 1}`;
    const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', 'X-Forwarded-For': from };
    const form = await (await fetch(`${origin}/_luxel/view/login`, { headers: meta })).json();
    const started = Date.now();
    const res = await fetch(`${origin}/_luxel/event`, { method: 'POST', headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken }, body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, [username, password]]) });
    const text = await res.text();
    return { status: res.status, ms: Date.now() - started, body: text, signedIn: res.headers.getSetCookie().some((c) => c.startsWith('__Host-luxel_session=')) };
  };
  return { login, close: async () => { await host.close(); app.remove(); } };
}

test('SEC-STATIC-REVIEW: the per-account lockout and its mitigations (refuse, delay, handler)', async () => {
  results.lockout = {};
  // An attacker spends the victim's account bucket from many addresses (10 wrong passwords).
  const spend = async (login) => {
    for (let i = 0; i < 10; i += 1) await login('demo', 'wrong-password');
  };
  {
    const h = await hostWith('refuse');
    try {
      await spend(h.login);
      const victim = await h.login('demo', 'demo-password');
      results.lockout.refuse = { status: victim.status, signedIn: victim.signedIn };
      assert.equal(victim.status, 429, 'refuse: the victim is locked out until the bucket refills (the trade-off)');
    } finally {
      await h.close();
    }
  }
  {
    const h = await hostWith('delay');
    try {
      await spend(h.login);
      const victim = await h.login('demo', 'demo-password');
      const [a, b] = await Promise.all([h.login('demo', 'x'), h.login('demo', 'y')]);
      results.lockout.delay = { status: victim.status, signedIn: victim.signedIn, ms: victim.ms, parallel: [a.status, b.status] };
      assert.equal(victim.status, 200, 'delay: the victim signs in');
      assert.ok(victim.signedIn);
      assert.ok(victim.ms >= 1_000 && victim.ms <= 6_500, `delay: after waiting for the account's next slot (${victim.ms} ms)`);
      // Sprint 11 (red team RT-3): no attempt holds the account; parallel attempts all wait and go on.
      assert.deepEqual([a.status, b.status], [400, 400], 'delay: parallel attempts are delayed, never refused');
    } finally {
      await h.close();
    }
  }
  {
    // The app asks for a second factor when told the account is under attack.
    const h = await hostWith('handler', [
      "  const user = await checkCredentials(username, password);",
      "  if (ctx.throttled) return ctx.reject('VALIDATION', 'Second factor required.');\n  const user = await checkCredentials(username, password);",
    ]);
    try {
      await spend(h.login);
      const victim = await h.login('demo', 'demo-password');
      results.lockout.handler = { status: victim.status, body: victim.body };
      assert.equal(victim.status, 400);
      assert.match(victim.body, /Second factor required/, 'handler: the handler saw ctx.throttled and asked for more');
    } finally {
      await h.close();
    }
  }
  // An invalid accountLimit does not build.
  const app = classicApp({ build: false });
  try {
    edit(app.dir, 'luxel.config.ts', "identity: 'username' },", "identity: 'username', accountLimit: 'ignore' as never },");
    const run = spawnSync(process.execPath, [CLI, 'build', '--json'], { cwd: app.dir, encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.ok(JSON.parse(run.stdout).diagnostics.some((d) => d.code === 'LUXEL-E051'));
  } finally {
    app.remove();
  }
});

test('SEC-STATIC-REVIEW: the spent-nonce store fails closed when full, recovers after expiry, and costs what is measured', async () => {
  // Memory: bounded. Full of unexpired claims → refuses (no eviction: an evicted nonce could be replayed).
  const max = 10_000;
  const guard = createMemoryReplayGuard({ max });
  const now = 1_000_000;
  const started = process.hrtime.bigint();
  for (let i = 0; i < max; i += 1) assert.equal(guard.claim(`k${i}`, now + 120_000, now), true);
  const perClaimUs = Number(process.hrtime.bigint() - started) / 1000 / max;
  const heap = process.memoryUsage().heapUsed;
  assert.equal(guard.claim('new', now + 120_000, now + 1), false, 'full: a new claim is refused');
  assert.equal(guard.claim('k5', now + 120_000, now + 1), false, 'a spent key stays spent');
  assert.equal(guard.claim('new', now + 240_000, now + 120_001), true, 'after expiry, claims are accepted again');
  assert.equal(guard.claim('k5', now + 240_000, now + 120_002), true, 'an expired key can be claimed again (its token has expired too)');
  // PostgreSQL: one row per claim (a hash), kept until expiry, swept on a later claim.
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  const schema = `nonce_${randomBytes(3).toString('hex')}`;
  await db.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 4, options: `-c search_path=${schema}` });
  try {
    const pgGuard = createPgReplayGuard({ pool });
    const t0 = Date.now();
    const N = 2_000;
    const t = process.hrtime.bigint();
    for (let i = 0; i < N; i += 1) assert.equal(await pgGuard.claim(`p${i}`, t0 + 120_000, t0), true);
    const pgPerClaimMs = Number(process.hrtime.bigint() - t) / 1e6 / N;
    assert.equal(await pgGuard.claim('p7', t0 + 120_000, t0 + 1), false, 'a spent key stays spent (every node sees it)');
    const rows = Number((await db.query(`SELECT count(*) FROM ${schema}.luxel_replay`)).rows[0].count);
    const bytes = Number((await db.query(`SELECT pg_total_relation_size('${schema}.luxel_replay') AS b`)).rows[0].b);
    // A claim after the tokens expired (and over a minute later) sweeps the expired rows.
    await pgGuard.claim('late', t0 + 400_000, t0 + 200_000);
    await new Promise((r) => setTimeout(r, 300));
    const afterSweep = Number((await db.query(`SELECT count(*) FROM ${schema}.luxel_replay`)).rows[0].count);
    results.nonces = {
      memory: { max, perClaimMicroseconds: Number(perClaimUs.toFixed(2)), heapMiBAfterFill: Number((heap / 2 ** 20).toFixed(1)), fullRefuses: true, recoversAfterExpiry: true },
      postgres: { claims: N, rows, bytesPerRow: Math.round(bytes / rows), perClaimMilliseconds: Number(pgPerClaimMs.toFixed(3)), rowsAfterSweep: afterSweep },
    };
    assert.equal(rows, N);
    assert.equal(afterSweep, 1, 'the expired rows are swept; only the live claim remains');
  } finally {
    await pool.end();
    await db.query(`DROP SCHEMA ${schema} CASCADE`);
    await db.end();
  }
});
