// Sprint 11 (H-PROVENANCE, ADR-048): what was built is what is served.
//   - a signed build starts in production; the bytes it serves are the ones the provenance names;
//   - a changed, removed or added build file, a static page that fills differently, another key's
//     signature, an edited provenance or a missing one: the host does not start;
//   - a revoked build stops accepting its view and form tokens on every node (shared list), and a
//     node of another build refuses them too.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { freePorts } from '../helpers/free-port.mjs';
import { CLASSIC, ROOT } from '../helpers/template-app.mjs';
import { CLI_PATH, HOST_PATH, SIGUSR1, cleanEnv, command, copyDependencies, installFixture, launchService, protect, serviceFixture, spawnService } from './provenance-fixture.mjs';
import { SERVICE_HARNESS_SKIP } from '../helpers/service-harness.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const VIEW_KEYS = `p11:${Buffer.alloc(32, 11).toString('base64')}`;
const PG = join(ROOT, 'examples', 'node_modules', 'pg', 'lib', 'index.js');
const results = { cases: {} };
const toolPackages = ['@luxel-framework/cli', '@luxel-framework/ui'];

let tools;
const cli = (dir, args, env = {}) => command([join(tools, CLI_PATH), ...args], dir, env);
const hostArgs = [...SIGUSR1, HOST_PATH, 'luxel.config.json'];
const hostEnv = { ...cleanEnv, PORT: '0', LUXEL_ENV: 'production', LUXEL_HOSTS: 'localhost,127.0.0.1', LUXEL_VIEW_KEYS: VIEW_KEYS, LUXEL_GATEWAY_LOG: '0' };

function prepare(dir, env) {
  const prepared = cli(dir, ['sign', '--prepare'], env);
  assert.equal(prepared.status, 0, prepared.stderr);
}

function keys() {
  const out = cli(ROOT, ['keygen', '--kid', `t${randomBytes(2).toString('hex')}`]).stdout;
  return { signing: /LUXEL_SIGNING_KEY=(\S+)/.exec(out)[1], provenance: /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(out)[1] };
}

/** Starts luxel-host in production and reports whether it started (it is stopped at once). */
async function startsInProduction(dir, env) {
  const { stdout, stderr } = await launchService({ dir, env: { ...hostEnv, ...env } });
  const out = stdout + stderr;
  return { started: /luxel-host: serving/.test(out), out };
}

/**
 * The template with one change: the static login shows a notice its load reads from an app module
 * the events bundle does not inline (server/notice.mjs). Editing that module after signing changes
 * the static page and no build file.
 */
function noticeApp(t, { shared = false, starts = true } = {}) {
  const dir = starts ? serviceFixture(t) : mkdtempSync(join(tmpdir(), 'luxel-provenance-signing-'));
  const app = { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
  t.after(app.remove);
  cpSync(CLASSIC, dir, { recursive: true });
  if (shared) {
    const sources = [join(ROOT, 'examples/node_modules'), join(ROOT, 'node_modules')];
    copyDependencies(dir, [...toolPackages, '@luxel-framework/postgres', 'pg'], sources);
    const runtime = 'node_modules/@luxel-framework/runtime/dist';
    cpSync(join(tools, runtime), join(dir, runtime), { recursive: true });
  } else {
    cpSync(join(tools, 'node_modules'), join(dir, 'node_modules'), { recursive: true, dereference: true });
  }
  copyFileSync(join(ROOT, 'package-lock.json'), join(app.dir, 'package-lock.json'));
  const edit = (file, from, to) => {
    const path = join(app.dir, file);
    const text = readFileSync(path, 'utf8');
    assert.ok(text.includes(from), `${file}: ${from}`);
    writeFileSync(path, text.replace(from, to));
  };
  edit('server/contract.ts', "  login: {\n    state: {},", "  login: {\n    state: { login: { notice: text() } },");
  edit('src/views/login.view.tsx', '<Status id="result"', '<Text bind="login.notice" as="p" className="hint" />\n        <Status id="result"');
  // The notice comes from the environment at start-up (not from a file the provenance covers).
  writeFileSync(join(app.dir, 'server', 'notice.mjs'), "export const notice = process.env.LUXEL_TEST_NOTICE ?? 'Welcome.';\n");
  edit('server/events.ts', "import { checkCredentials } from './users.mjs';", "import { checkCredentials } from './users.mjs';\nimport { notice } from './notice.mjs';\n\nexport const loginLoad = defineLoad(views.login, async (ctx) => ctx.snapshot(0, { 'login.notice': notice }));");
  if (shared) {
    // Several nodes: sessions, limits, the replay guard and the revocation list in PostgreSQL.
    const schema = `prov_${randomBytes(3).toString('hex')}`;
    appendFileSync(
      join(app.dir, 'server', 'bindings.mjs'),
      `\nimport pg from 'pg';\nimport { createPgRateLimiter, createPgReplayGuard, createPgRevocationList, createPgSessionStore as pgSessions } from '@luxel-framework/postgres';\nconst pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4, options: '-c search_path=${schema}' });\nawait pool.query('CREATE SCHEMA IF NOT EXISTS ${schema}');\nexport const sharedSessionStore = pgSessions({ pool });\nexport const rateLimiter = createPgRateLimiter({ pool, capacity: 1000, refillPerSecond: 100 });\nexport const publicRateLimiter = createPgRateLimiter({ pool, capacity: 1000, refillPerSecond: 100, table: 'luxel_login_bucket' });\nexport const replayGuard = createPgReplayGuard({ pool });\nexport const revocations = createPgRevocationList({ pool });\n`,
    );
    edit('server/bindings.mjs', 'export const sessionStore = createMemorySessionStore();', 'const memorySessions = createMemorySessionStore();\nexport { sharedSessionStore as sessionStore };');
    // Test-only: this test sends only read events (the login read and contacts.page), so per-node claims cannot
    // matter. A real deployment binds a PostgreSQL event store (ADR-070); without the flag the nodes refuse (S004).
    edit('server/bindings.mjs', 'export const eventStore = createMemoryEventStore();', 'export const eventStore = { ...createMemoryEventStore(), shared: true };');
    // The production nodes below need the development user (the template has none in production).
    edit('server/users.mjs', "process.env.LUXEL_ENV === 'production' ? []", 'false ? []');
    app.schema = schema;
  }
  const built = cli(app.dir, ['build']);
  assert.equal(built.status, 0, built.stderr);
  return app;
}

let pair;
before(async () => {
  tools = mkdtempSync(join(tmpdir(), 'luxel-provenance-tools-'));
  await installFixture(tools, toolPackages);
  pair = keys();
});

after(() => {
  if (tools) rmSync(tools, { recursive: true, force: true });
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'provenance.json'), `${JSON.stringify(results, null, 2)}\n`);
});

test('H-PROVENANCE: a signed build starts in production, and serves exactly the bytes its provenance names', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const signedApp = noticeApp(t);
  prepare(signedApp.dir);
  const signed = cli(signedApp.dir, ['sign'], { LUXEL_SIGNING_KEY: pair.signing });
  assert.equal(signed.status, 0, signed.stderr);
  signedApp.digest = /build digest ([0-9a-f]{64})/.exec(signed.stdout)[1];
  protect(signedApp.dir);
  const verified = cli(signedApp.dir, ['verify'], { LUXEL_PROVENANCE_KEYS: pair.provenance });
  assert.equal(verified.status, 0, verified.stderr);
  const provenance = JSON.parse(readFileSync(join(signedApp.dir, '.luxel', 'provenance.json'), 'utf8'));
  assert.equal(provenance.format, 'luxel-provenance/2');
  assert.ok(Object.keys(provenance.served).some((u) => u.startsWith('static:')), 'the static page is in the provenance');
  assert.ok(provenance.sbom.components.length > 0, 'the SBOM lists the dependencies');
  // A running host: every public file it serves hashes to the provenance's entry.
  const [port] = await freePorts(1);
  const child = spawnService(hostArgs, signedApp.dir, { ...hostEnv, PORT: String(port), LUXEL_PROVENANCE_KEYS: pair.provenance });
  try {
    const origin = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i += 1) {
      try {
        if ((await fetch(`${origin}/healthz`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    let checked = 0;
    for (const [url, hash] of Object.entries(provenance.served)) {
      const path = url.startsWith('static:') ? `/${url.slice('static:'.length)}` : url;
      const res = await fetch(`${origin}${path}`, { headers: { 'Accept-Encoding': 'identity' } });
      assert.equal(res.status, 200, path);
      const body = Buffer.from(await res.arrayBuffer());
      assert.equal(`sha256-${createHash('sha256').update(body).digest('base64')}`, hash, path);
      checked += 1;
    }
    results.cases.served = { files: checked, digest: signedApp.digest };
    assert.ok(checked >= 10);
  } finally {
    child.kill();
  }
});

test('H-PROVENANCE: the host does not start with a changed, removed or added build file', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const cases = {
    'an asset changed': (dir) => appendFileSync(join(dir, 'assets', readdirSync(join(dir, 'assets')).find((f) => f.endsWith('.css'))), '\n/* x */'),
    'a manifest removed': (dir) => rmSync(join(dir, 'manifests', readdirSync(join(dir, 'manifests'))[0])),
    'a file added to assets': (dir) => writeFileSync(join(dir, 'assets', 'extra.css'), 'body{}'),
    'a page shell changed': (dir) => appendFileSync(join(dir, 'pages', readdirSync(join(dir, 'pages'))[0]), ' '),
    'the events bundle changed': (dir) => appendFileSync(join(dir, '.luxel', 'events.mjs'), '\n// x\n'),
    'the host config changed': (dir) => {
      const config = JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8'));
      config.home = '/dom/contacts';
      writeFileSync(join(dir, 'luxel.config.json'), JSON.stringify(config));
    },
  };
  for (const [name, tamper] of Object.entries(cases)) {
    const app = noticeApp(t);
    try {
      prepare(app.dir);
      assert.equal(cli(app.dir, ['sign'], { LUXEL_SIGNING_KEY: pair.signing }).status, 0);
      protect(app.dir);
      assert.equal((await startsInProduction(app.dir, { LUXEL_PROVENANCE_KEYS: pair.provenance })).started, true, `${name}: the untouched build starts`);
      tamper(app.dir);
      const run = await startsInProduction(app.dir, { LUXEL_PROVENANCE_KEYS: pair.provenance });
      results.cases[name] = run.out.trim().split('\n').pop();
      assert.equal(run.started, false, name);
      assert.match(run.out, /not starting: LUXEL-S061 \(provenance-build-files\) count=1; see /, name);
    } finally {
      app.remove();
    }
  }
});

test('H-PROVENANCE: a static page that fills differently at start-up stops the host (no build file changed)', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const app = noticeApp(t);
  try {
    prepare(app.dir);
    assert.equal(cli(app.dir, ['sign'], { LUXEL_SIGNING_KEY: pair.signing }).status, 0);
    protect(app.dir);
    const run = await startsInProduction(app.dir, { LUXEL_PROVENANCE_KEYS: pair.provenance, LUXEL_TEST_NOTICE: 'Changed after signing.' });
    results.cases['static page changed'] = run.out.trim().split('\n').pop();
    assert.equal(run.started, false);
    assert.match(run.out, /not starting: LUXEL-S063 \(provenance-served-files\) count=1; see /);
    assert.equal(cli(app.dir, ['verify'], { LUXEL_PROVENANCE_KEYS: pair.provenance, LUXEL_TEST_NOTICE: 'Changed after signing.' }).status, 0);
    assert.doesNotMatch(run.out, /build file/);
  } finally {
    app.remove();
  }
});

test('H-PROVENANCE: another key, an edited provenance, no provenance or no key → the host does not start', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const app = noticeApp(t);
  try {
    // B1: the host prints LUXEL-S060; luxel verify names the reason.
    const S060 = /not starting: LUXEL-S060 \(provenance-signature\); see /;
    const verified = (keys) => cli(app.dir, ['verify'], { LUXEL_PROVENANCE_KEYS: keys }).stderr;
    protect(app.dir);
    assert.match((await startsInProduction(app.dir, { LUXEL_PROVENANCE_KEYS: pair.provenance })).out, S060, 'unsigned');
    assert.equal(verified(pair.provenance).includes('has no signed provenance'), true, 'unsigned');
    prepare(app.dir);
    assert.equal(cli(app.dir, ['sign'], { LUXEL_SIGNING_KEY: pair.signing }).status, 0);
    protect(app.dir);
    const other = keys();
    const wrongKey = await startsInProduction(app.dir, { LUXEL_PROVENANCE_KEYS: other.provenance });
    assert.equal(wrongKey.started, false);
    assert.match(wrongKey.out, S060);
    assert.match(verified(other.provenance), /not in LUXEL_PROVENANCE_KEYS/);
    const noKey = await startsInProduction(app.dir, {});
    assert.equal(noKey.started, false);
    assert.match(noKey.out, /LUXEL-S002 \(env-required-in-production\) var=LUXEL_PROVENANCE_KEYS/);
    // Same key id, another key: the signature does not verify.
    const sameKid = `${pair.provenance.split(':')[0]}:${other.provenance.split(':')[1]}`;
    assert.match((await startsInProduction(app.dir, { LUXEL_PROVENANCE_KEYS: sameKid })).out, S060);
    assert.match(verified(sameKid), /signature does not verify/);
    // An edited provenance (a file's hash replaced to match a tampered file) fails the signature.
    const path = join(app.dir, '.luxel', 'provenance.json');
    writeFileSync(path, readFileSync(path, 'utf8').replace('"format":"luxel-provenance/2"', '"format":"luxel-provenance/2" '));
    const edited = await startsInProduction(app.dir, { LUXEL_PROVENANCE_KEYS: pair.provenance });
    assert.equal(edited.started, false);
    assert.match(edited.out, S060);
    assert.match(verified(pair.provenance), /signature does not verify/);
    results.cases.keys = 'unsigned, wrong key, no key, same kid with another key, edited provenance: refused';
  } finally {
    app.remove();
  }
});

test('H-PROVENANCE: signing refuses a build changed since luxel build', (t) => {
  const app = noticeApp(t, { starts: false });
  try {
    prepare(app.dir);
    writeFileSync(join(app.dir, 'assets', 'x.svg'), '<svg/>');
    const signed = cli(app.dir, ['sign'], { LUXEL_SIGNING_KEY: pair.signing });
    assert.equal(signed.status, 1);
    assert.match(signed.stderr, /files the build did not write: assets\/x\.svg/);
  } finally {
    app.remove();
  }
});

/** Three nodes of one build on PostgreSQL, and a fourth of another build. */
test('H-PROVENANCE: a revoked build stops accepting its view and form tokens on every node; another build refuses them', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const app = noticeApp(t, { shared: true });
  const other = noticeApp(t, { shared: true });
  const { default: pg } = await import(PG);
  const children = [];
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  try {
    prepare(app.dir, { DATABASE_URL });
    const signedShared = cli(app.dir, ['sign'], { LUXEL_SIGNING_KEY: pair.signing, DATABASE_URL });
    assert.equal(signedShared.status, 0, signedShared.stderr);
    const digest = /build digest ([0-9a-f]{64})/.exec(cli(app.dir, ['verify'], { LUXEL_PROVENANCE_KEYS: pair.provenance, DATABASE_URL }).stdout)[1];
    // The other build: same app, one text changed (another digest), the same database schema.
    writeFileSync(join(other.dir, 'server', 'bindings.mjs'), readFileSync(join(app.dir, 'server', 'bindings.mjs'), 'utf8'));
    writeFileSync(join(other.dir, 'src', 'views', 'login.view.tsx'), readFileSync(join(other.dir, 'src', 'views', 'login.view.tsx'), 'utf8').replace('Sign in</Text>', 'Log in</Text>'));
    assert.equal(cli(other.dir, ['build']).status, 0);
    prepare(other.dir, { DATABASE_URL });
    assert.equal(cli(other.dir, ['sign'], { LUXEL_SIGNING_KEY: pair.signing, DATABASE_URL }).status, 0);
    protect(app.dir);
    protect(other.dir);
    const ports = await freePorts(4);
    const env = { ...hostEnv, DATABASE_URL, LUXEL_NODES: '3', LUXEL_PROVENANCE_KEYS: pair.provenance, LUXEL_REVOCATION_POLL_MS: '200', LUXEL_TRUST_PROXY: '127.0.0.1,::1' };
    const start = (dir, port) => {
      const child = spawnService(hostArgs, dir, { ...env, PORT: String(port) }, ['ignore', 'ignore', 'pipe']);
      let err = '';
      child.stderr.on('data', (d) => {
        err += d;
      });
      child.err = () => err;
      children.push(child);
      return `http://127.0.0.1:${port}`;
    };
    const nodes = [0, 1, 2].map((i) => start(app.dir, ports[i]));
    const otherNode = start(other.dir, ports[3]);
    for (const origin of [...nodes, otherNode]) {
      let up = false;
      for (let i = 0; i < 150 && !up; i += 1) {
        try {
          up = (await fetch(`${origin}/healthz`)).ok;
        } catch {}
        if (!up) await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(up, `${origin} started: ${children.map((c) => c.err()).join(' | ')}`);
    }
    const fetchMeta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
    const formToken = async (origin) => {
      const res = await fetch(`${origin}/_luxel/view/login`, { headers: fetchMeta });
      return { status: res.status, token: res.status === 200 ? (await res.json()).viewToken : null };
    };
    const login = async (origin, token) => {
      const res = await fetch(`${origin}/_luxel/event`, {
        method: 'POST',
        headers: { ...fetchMeta, Origin: origin, 'Content-Type': 'application/json', Avt: token },
        body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'demo-password']]), // a read: no event id (VSA 0.9)
      });
      const text = await res.text();
      return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : text, cookie: res.headers.getSetCookie()[0]?.split(';')[0] };
    };
    // Before: a form token from node 0 works on node 1 (shared replay guard, same build).
    const signedIn = await login(nodes[1], (await formToken(nodes[0])).token);
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.json));
    const cookie = signedIn.cookie;
    const state = async (origin) => {
      const res = await fetch(`${origin}/_luxel/view/contacts`, { headers: { ...fetchMeta, Cookie: cookie } });
      return { status: res.status, json: res.status === 200 ? await res.json() : null, csrf: res.headers.get('x-luxel-csrf') };
    };
    const contacts = await state(nodes[2]);
    assert.equal(contacts.status, 200);
    const pageIndex = JSON.parse(readFileSync(join(app.dir, 'manifests', 'contacts.json'), 'utf8')).events.findIndex((e) => e.event === 'contacts.page');
    const pageEvent = async (origin, token, csrf) => {
      const res = await fetch(`${origin}/_luxel/event`, {
        method: 'POST',
        headers: { ...fetchMeta, Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', Avt: token, 'X-CSRF-Token': csrf },
        body: JSON.stringify([PROTOCOL_VERSION, 'contacts', pageIndex, contacts.json.stateVersion, [], 'p1']), // a read: no event id
      });
      const text = await res.text();
      return { status: res.status, code: text.startsWith('{') ? JSON.parse(text).e : text };
    };
    assert.equal((await pageEvent(nodes[0], contacts.json.viewToken, contacts.csrf)).status, 200, 'a view token works on another node of the same build');
    // Another build refuses this build's tokens (the build digest is inside their MAC).
    const formForOther = await login(otherNode, (await formToken(nodes[0])).token);
    assert.equal(formForOther.json?.e, 'TOKEN_INVALID', `another build refuses the form token: ${JSON.stringify(formForOther.json)}`);
    const viewForOther = await pageEvent(otherNode, contacts.json.viewToken, contacts.csrf);
    assert.equal(viewForOther.code, 'TOKEN_INVALID', 'another build refuses the view token');
    // Revoke the build: every node of it stops within a poll; tokens it issued are refused.
    const heldForm = (await formToken(nodes[0])).token;
    const revoked = cli(app.dir, ['revoke', digest], { DATABASE_URL });
    assert.equal(revoked.status, 0, revoked.stderr);
    await new Promise((r) => setTimeout(r, 1_000));
    const after = [];
    for (const origin of nodes) {
      const health = await fetch(`${origin}/healthz`);
      const form = await login(origin, heldForm);
      const view = await pageEvent(origin, contacts.json.viewToken, contacts.csrf);
      const fresh = await formToken(origin);
      after.push({ health: health.status, form: form.status, view: view.status, freshToken: fresh.status });
    }
    results.cases.revocation = { nodes: after, otherBuild: { form: formForOther.json?.e, view: viewForOther.code } };
    for (const n of after) assert.deepEqual(n, { health: 503, form: 503, view: 503, freshToken: 503 });
    // The other build keeps working, and it was never revoked.
    assert.equal((await fetch(`${otherNode}/healthz`)).status, 200);
    // A revoked build does not start again.
    const again = await startsInProduction(app.dir, { DATABASE_URL, LUXEL_NODES: '3', LUXEL_PROVENANCE_KEYS: pair.provenance });
    assert.equal(again.started, false);
    assert.match(again.out, /not starting: LUXEL-S064 \(build-revoked\); see /);
  } finally {
    for (const c of children) c.kill();
    await admin.query(`DROP SCHEMA IF EXISTS ${app.schema} CASCADE`).catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${other.schema} CASCADE`).catch(() => {});
    await admin.end();
    app.remove();
    other.remove();
  }
});
