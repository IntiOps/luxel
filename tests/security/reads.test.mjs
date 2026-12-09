// Sprint 11 (SEC-READ, ADR-050): separating reads from writes opens no hole.
//   - a read handler that writes does not build (LUXEL-E055), and at run time a write through the
//     read connection fails and changes nothing;
//   - reads carry no event id (one that does is refused) and still pass authentication, CSRF and
//     Origin, the view token (view, build, session), roles, object scopes and the rate limit;
//   - repeating a read changes nothing (no idempotency claim, no business row).
// GET for reads is not implemented (ADR-051): nothing to test there.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { createAdapterFactory, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
import { createPgEventStore } from '../../examples/shared/server/vsa/event-store.mjs';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { loginLuxel } from '../../examples/bench/luxel-login.mjs';
import { CLI, classicApp } from '../helpers/template-app.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const APP = join(EXAMPLES, '03-luxel');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `reads_${randomBytes(3).toString('hex')}`;
const PORT = 9_600 + Math.floor(Math.random() * 90);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const results = {};
let host;
let db;

const manifest = (view) => JSON.parse(readFileSync(join(APP, 'manifests', `${view}.json`), 'utf8'));
const indexOf = (view, event) => manifest(view).events.findIndex((e) => e.event === event);

before(async () => {
  host = spawn(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '6', LUXEL_VIEW_KEYS: `r:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 150; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/healthz`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  db = new pg.Client({ connectionString: DATABASE_URL, options: `-c search_path=${SCHEMA}` });
  await db.connect();
});

after(async () => {
  host?.kill();
  await db?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
  await db?.end();
  writeFileSync(join(import.meta.dirname, '.results', 'reads.json'), `${JSON.stringify(results, null, 2)}\n`);
});

async function page(cookie, view) {
  const res = await fetch(`${ORIGIN}/_luxel/view/${view}`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200, `state of ${view}`);
  return { state: await res.json(), csrf: res.headers.get('x-luxel-csrf') };
}

/** A read sent by hand (no runtime). `withId`: an event id in the body (a 0.8 habit, now refused). */
async function read(cookie, view, event, inputs, { context, param, withId = false, headers = {}, token } = {}) {
  const { state, csrf } = context ?? (await page(cookie, view));
  const body = [PROTOCOL_VERSION, view, indexOf(view, event), ...(withId ? [randomBytes(16).toString('base64url')] : []), state.stateVersion, inputs, ...(param === undefined ? [] : [param])];
  const res = await fetch(`${ORIGIN}/_luxel/event`, {
    method: 'POST',
    headers: { Origin: ORIGIN, Cookie: cookie, 'X-CSRF-Token': csrf ?? '', Avt: token ?? state.viewToken, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, code: text.startsWith('{') ? JSON.parse(text).e : undefined, text };
}

test('SEC-READ: a read handler that writes does not build (LUXEL-E055, at the handler)', () => {
  const cases = {
    'reads the event id': "const page = Number(/^p(\\d{1,2})$/.exec(ctx.param)?.[1] ?? 0); void (ctx as unknown as { eventId: string }).eventId;",
    'an SQL write': "const page = Number(/^p(\\d{1,2})$/.exec(ctx.param)?.[1] ?? 0); await (ctx.tx as { query: (q: string) => Promise<unknown> }).query('UPDATE contacts SET name = name');",
    "a store's write()": "const page = Number(/^p(\\d{1,2})$/.exec(ctx.param)?.[1] ?? 0); await (globalThis as unknown as { store: { write: () => Promise<void> } }).store.write();",
  };
  results.compiler = {};
  for (const [name, line] of Object.entries(cases)) {
    const app = classicApp({ build: false });
    try {
      const file = join(app.dir, 'server', 'events.ts');
      const source = readFileSync(file, 'utf8');
      const from = 'const page = Number(/^p(\\d{1,2})$/.exec(ctx.param)?.[1] ?? 0);';
      assert.ok(source.includes(from), 'the template has the page handler');
      writeFileSync(file, source.replace(from, line));
      const run = spawnSync(process.execPath, [CLI, 'build', '--json'], { cwd: app.dir, encoding: 'utf8' });
      const out = JSON.parse(run.stdout);
      const found = out.diagnostics.find((d) => d.code === 'LUXEL-E055');
      results.compiler[name] = found ? `${found.file}:${found.line}:${found.column} ${found.message}` : null;
      assert.equal(run.status, 1, name);
      assert.ok(found, `${name}: LUXEL-E055`);
      assert.match(found.message, /contacts\.page/);
      assert.equal(found.file, 'server/events.ts');
    } finally {
      app.remove();
    }
  }
  // The untouched template builds (its reads do not write), and luxel check applies the same rule
  // to the built handlers bundle (what the host will run).
  const clean = classicApp();
  try {
    assert.equal(spawnSync(process.execPath, [CLI, 'check'], { cwd: clean.dir, encoding: 'utf8' }).status, 0);
    const bundle = join(clean.dir, '.luxel', 'events.mjs');
    const code = readFileSync(bundle, 'utf8');
    const at = code.indexOf('events.contactsPage');
    assert.ok(at > 0, 'the bundle keeps the events table');
    const brace = code.indexOf('{', at);
    writeFileSync(bundle, `${code.slice(0, brace + 1)} await ctx.tx.query("DELETE FROM contacts"); ${code.slice(brace + 1)}`);
    const checked = spawnSync(process.execPath, [CLI, 'check', '--json'], { cwd: clean.dir, encoding: 'utf8' });
    const found = JSON.parse(checked.stdout).diagnostics.find((d) => d.code === 'LUXEL-E055');
    results.compiler['luxel check on the built bundle'] = found ? `${found.file}:${found.line} ${found.message}` : null;
    assert.equal(checked.status, 1);
    assert.ok(found, 'luxel check: LUXEL-E055');
  } finally {
    clean.remove();
  }
});

test('SEC-READ: at run time a write through a read connection fails and changes nothing', async () => {
  const schema = `${SCHEMA}_store`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.query(`CREATE TABLE ${schema}.probe (n int); CREATE TABLE ${schema}.luxel_event_idempotency (user_id text NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL, result jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, idempotency_key))`);
  const store = createPgEventStore({ connectionString: DATABASE_URL, schema, poolSize: 2, views: { v: { idempotencyTable: 'luxel_event_idempotency' } } });
  const insert = async (_input, ctx) => {
    await ctx.tx.query('INSERT INTO probe VALUES (1)');
    return ctx.success ? ctx : ctx;
  };
  const contract = {
    v: { subject: 'none',
      zones: {},
      lockScope: 'user',
      events: {
        'v.look': { fields: [], policy: { roles: ['user'], effect: 'read' } },
        'v.save': { fields: [], policy: { target: 'own', roles: ['user'] } },
      },
    },
  };
  const factory = createAdapterFactory({
    contract,
    store,
    manifest: () => ({ viewId: 'v', zones: [], events: [{ event: 'v.look', fields: [], read: true }, { event: 'v.save', fields: [] }] }),
    formatMoney: String,
    definitions: [defineLoad(viewRef('v'), async () => ({})), defineEvent(eventRef('v', 'v.look'), insert), defineEvent(eventRef('v', 'v.save'), insert)],
  });
  const session = { id: 's', userId: 'u', csrfToken: 'c', roles: ['user'] };
  try {
    const looked = await factory.adapters[0].handleEvent(session, { event: 'v.look', stateVersion: 0, payload: {} }).then(
      (a) => ({ answered: a }),
      (e) => ({ threw: String(e.message) }),
    );
    const afterRead = Number((await admin.query(`SELECT count(*) FROM ${schema}.probe`)).rows[0].count);
    const saved = await factory.adapters[0].handleEvent(session, { event: 'v.save', eventId: randomBytes(16).toString('base64url'), stateVersion: 0, payload: {} });
    const afterWrite = Number((await admin.query(`SELECT count(*) FROM ${schema}.probe`)).rows[0].count);
    results.runtime = { read: looked.threw ?? looked.answered, rowsAfterRead: afterRead, write: saved.ok, rowsAfterWrite: afterWrite };
    assert.match(looked.threw ?? '', /read-only transaction/, 'the write through the read connection fails');
    assert.equal(afterRead, 0, 'and changes nothing');
    assert.equal(saved.ok, true, 'the same handler as a write does write (control)');
    assert.equal(afterWrite, 1);
  } finally {
    await store.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});

test('SEC-READ: reads carry no event id, and pass session, CSRF, Origin, view token, roles, scopes and the rate limit', async () => {
  const demo = await loginLuxel(ORIGIN);
  const demo2 = await loginLuxel(ORIGIN, { username: 'demo2', password: 'luxel-demo-2' });
  const apply = (cookie, opts) => read(cookie, 'transactions', 'transactions.apply', ['', 'all', 'date-desc'].slice(0, manifest('transactions').events[indexOf('transactions', 'transactions.apply')].fields.length), opts);
  const ok = await apply(demo);
  const cases = {
    'a valid read': ok,
    'a read with an event id': await apply(demo, { withId: true }),
    'no session': await read('', 'transactions', 'transactions.apply', [], { context: (await page(demo, 'transactions')) }),
    'no CSRF token': await apply(demo, { headers: { 'X-CSRF-Token': '' } }),
    'a CSRF token of another session': await apply(demo, { headers: { 'X-CSRF-Token': (await page(demo2, 'transactions')).csrf } }),
    'another Origin': await apply(demo, { headers: { Origin: 'https://evil.example' } }),
    'a view token of another view': await apply(demo, { token: (await page(demo, 'dashboard')).state.viewToken }),
    'a view token of another session': await apply(demo, { token: (await page(demo2, 'transactions')).state.viewToken }),
    'a role the read does not allow (demo2 is no operator)': await read(demo2, 'guide', 'guide.agency-search', ['x'].slice(0, manifest('guide').events[indexOf('guide', 'guide.agency-search')].fields.length)),
  };
  // Object scope: an agency of the other zone (demo is "norte").
  const other = (await db.query("SELECT id FROM luxel_agencies WHERE zone = 'sur' ORDER BY id LIMIT 1")).rows[0].id;
  const own = (await db.query("SELECT id FROM luxel_agencies WHERE zone = 'norte' ORDER BY id LIMIT 1")).rows[0].id;
  cases['an agency of the own scope'] = await read(demo, 'agencies', 'agency.show', [], { param: own });
  cases['an agency of another scope'] = await read(demo, 'agencies', 'agency.show', [], { param: other });
  cases['an agency that does not exist'] = await read(demo, 'agencies', 'agency.show', [], { param: 'ag999' });
  results.refusals = Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, `${v.status} ${v.code ?? ''}`.trim()]));
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([cases['a read with an event id'].status, cases['a read with an event id'].code], [400, 'VALIDATION']);
  assert.ok([401, 403].includes(cases['no session'].status), 'no session');
  assert.equal(cases['no CSRF token'].status, 403);
  assert.equal(cases['a CSRF token of another session'].status, 403);
  assert.equal(cases['another Origin'].status, 403);
  assert.equal(cases['a view token of another view'].code, 'TOKEN_INVALID');
  assert.equal(cases['a view token of another session'].code, 'TOKEN_INVALID');
  assert.equal(cases['a role the read does not allow (demo2 is no operator)'].code, 'FORBIDDEN');
  assert.equal(cases['an agency of the own scope'].status, 200);
  assert.equal(cases['an agency of another scope'].code, 'VALIDATION');
  assert.equal(cases['an agency of another scope'].text, cases['an agency that does not exist'].text, 'another scope answers like an id that does not exist');
  // The rate limit counts reads (30 at once, then 10 per second per session).
  const burst = await loginLuxel(ORIGIN);
  const context = await page(burst, 'transactions');
  const statuses = await Promise.all(Array.from({ length: 45 }, () => apply(burst, { context }).then((r) => r.status)));
  results.rateLimit = { sent: 45, ok: statuses.filter((s) => s === 200).length, limited: statuses.filter((s) => s === 429).length };
  assert.ok(results.rateLimit.limited > 0, 'reads are rate limited');
});

test('SEC-READ: repeating a read changes nothing (no idempotency claim, no business row)', async () => {
  const demo = await loginLuxel(ORIGIN);
  const context = await page(demo, 'transactions');
  const tables = (await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE 'luxel_%'")).rows.map((r) => r.table_name);
  const snapshot = async () => {
    const counts = {};
    for (const t of tables) counts[t] = Number((await db.query(`SELECT count(*) FROM ${t}`)).rows[0].count);
    return counts;
  };
  const before = await snapshot();
  const answers = [];
  for (let i = 0; i < 5; i += 1) answers.push((await read(demo, 'transactions', 'transactions.apply', ['', 'all', 'date-desc'].slice(0, manifest('transactions').events[indexOf('transactions', 'transactions.apply')].fields.length), { context })).text);
  const afterReads = await snapshot();
  results.repeat = { tables: tables.length, identicalAnswers: new Set(answers).size === 1, changed: Object.keys(before).filter((t) => before[t] !== afterReads[t]) };
  assert.equal(new Set(answers).size, 1, 'the same read gives the same answer');
  assert.deepEqual(afterReads, before, 'no table changed (no claim, no row)');
});
