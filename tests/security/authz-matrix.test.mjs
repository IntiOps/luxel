// H-AUTHZ-MATRIX (Sprint 7, docs/criteria-phase1d.md): no unauthorized combination has an effect or
// leaks data. The matrix is GENERATED from the compiled contract (examples/03-luxel/.luxel/events.json:
// each event's policy, roles, effect and refs) and sent without the runtime, by a hand-written HTTP
// client on the compact wire:
//   principal  anonymous; demo (customer + operator, zone norte); demo2 (customer + reader, zone sur)
//   event      every event of every view (but login, which creates the session)
//   resource   for each id the event carries, by its refs kind: one of the principal's scope, one of
//              another scope (when the kind has scopes), and one that does not exist
// Expected: allowed only when the session is signed in, the policy names one of its roles, and every
// id is its own. Allowed combinations must not be refused for authorization; denied ones must be
// refused (401, 403, or the generic 400 for an id out of scope), change nothing in the database
// (digest before and after), and name no resource of another scope in their answer. Every page a
// principal can read is checked for data of another zone too.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { loginLuxel } from '../../examples/bench/luxel-login.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const APP = join(EXAMPLES, '03-luxel');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `s7authz_${randomBytes(3).toString('hex')}`;
const PORT = 9400 + Math.floor(Math.random() * 90);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CONTRACT = JSON.parse(readFileSync(join(APP, '.luxel', 'events.json'), 'utf8')).views;
const { rolesOf, zoneOf } = await import('../../examples/shared/server/roles.mjs');
const manifest = (view) => JSON.parse(readFileSync(join(APP, 'manifests', `${view}.json`), 'utf8'));
const newId = () => randomBytes(16).toString('base64url');
let host;
let db;
const rows = [];

/** Ids per resource kind and case, for a principal's zone. */
// Sprint 9 (SEC-S9, the corrections view): movements are scoped per user. The ledger's seed books
// usr-1001's movements first (ids 1–10 000), then usr-1002's (10 001–20 000); demo is "norte", demo2 "sur".
const SCOPED = { agency: true, product: false, device: false, movement: true };
const idOf = (kind, which, zone) => {
  if (kind === 'agency') return which === 'own' ? (zone === 'sur' ? 'ag-002' : 'ag-001') : which === 'other' ? (zone === 'sur' ? 'ag-001' : 'ag-002') : 'ag-999';
  if (kind === 'product') return which === 'own' ? 'p01' : 'p99';
  if (kind === 'device') return which === 'own' ? 'd03' : 'd99';
  if (kind === 'movement') return which === 'own' ? (zone === 'sur' ? 'mv-10001' : 'mv-1') : which === 'other' ? (zone === 'sur' ? 'mv-1' : 'mv-10001') : 'mv-999999999';
  throw new Error(`no ids for kind ${kind}`);
};
const caseList = (policy) => {
  const kinds = Object.values(policy?.refs ?? {}).filter((k) => k !== 'local');
  if (!kinds.length) return ['none'];
  return kinds.some((k) => SCOPED[k]) ? ['own', 'other', 'unknown'] : ['own', 'unknown'];
};
const VALUE = { text: 'Prueba', decimal: '1.00', integer: '1', date: '2026-11-30', password: 'x' };

/** Codes of the agencies of a zone: none may appear in an answer to someone of the other zone. */
const codesByZone = {};
const digest = async () =>
  (
    await db.query(`SELECT md5(concat_ws('|',
      (SELECT string_agg(id || active || flagged || version, ',' ORDER BY id) FROM luxel_agencies),
      (SELECT count(*) FROM luxel_guides), (SELECT count(*) FROM luxel_guide_lines),
      (SELECT string_agg(user_id || balance_cents || version, ',' ORDER BY user_id) FROM luxel_accounts),
      (SELECT string_agg(user_id || coalesce(selected, '-') || version, ',' ORDER BY user_id) FROM luxel_device_panels),
      (SELECT count(*) FROM luxel_device_actions),
      (SELECT count(*) FROM luxel_ledger), (SELECT string_agg(id || ':' || voided_version, ',' ORDER BY id) FROM luxel_ledger WHERE voided_version IS NOT NULL))) AS d`)
  ).rows[0].d;

async function principal(name) {
  if (name === 'anonymous') {
    const first = await fetch(`${ORIGIN}/_luxel/view/login`);
    return { name, cookie: (first.headers.getSetCookie()[0] ?? '').split(';')[0], userId: null };
  }
  const cookie = await loginLuxel(ORIGIN, name === 'demo' ? {} : { username: 'demo2', password: 'luxel-demo-2' });
  return { name, cookie, userId: name === 'demo' ? 'usr-1001' : 'usr-1002' };
}

async function send(who, view, event, inputs, param) {
  // Fresh state and token (the anonymous principal reuses the login view's: it has none of its own).
  const stateResponse = await fetch(`${ORIGIN}/_luxel/view/${who.userId ? view : 'login'}`, { headers: { Cookie: who.cookie } });
  const state = await stateResponse.json();
  const csrf = stateResponse.headers.get('x-luxel-csrf');
  const index = manifest(view).events.findIndex((e) => e.event === event);
  // Sprint 9 (VSA 0.8, ADR-042; encoding only): the view token in the Avt header (0.8.1; X-Luxel-View in 0.8.0).
  // Sprint 11 (VSA 0.9, ADR-050; encoding only): a read event carries no event id.
  const read = manifest(view).events[index]?.read === true;
  const body = JSON.stringify([PROTOCOL_VERSION, view, index, ...(read ? [] : [newId()]), state.stateVersion ?? 0, inputs, ...(param === undefined ? [] : [param])]);
  const viewToken = state.viewToken ?? 'v2.k.a.b.cccccccccccccccccccccc';
  for (;;) {
    const response = await fetch(`${ORIGIN}/_luxel/event`, { method: 'POST', headers: { Origin: ORIGIN, Cookie: who.cookie, 'X-CSRF-Token': csrf ?? 'x', 'Avt': viewToken, 'Content-Type': 'application/json' }, body });
    const text = await response.text();
    // The rate limiter answers before anything else: wait and send the same request again.
    if (response.status === 429) {
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    return { status: response.status, text, state };
  }
}

before(async () => {
  host = spawn(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '6', LUXEL_VIEW_KEYS: `az:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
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
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'authz-matrix.json'), `${JSON.stringify({ combinations: rows.length, rows }, null, 2)}\n`);
});

test('H-AUTHZ-MATRIX: role × event × resource, generated from the contract and sent without the runtime', async () => {
  const people = { anonymous: await principal('anonymous'), demo: await principal('demo'), demo2: await principal('demo2') };
  // Every view's state, once per principal, creates its rows (accounts, panels, the seed).
  for (const who of [people.demo, people.demo2]) for (const view of Object.keys(CONTRACT)) if (view !== 'login') await fetch(`${ORIGIN}/_luxel/view/${view}`, { headers: { Cookie: who.cookie } });
  for (const zone of ['norte', 'sur']) codesByZone[zone] = (await db.query('SELECT code FROM luxel_agencies WHERE zone = $1', [zone])).rows.map((r) => r.code);
  const failures = [];
  for (const [view, spec] of Object.entries(CONTRACT)) {
    if (view === 'login') continue;
    for (const [event, ev] of Object.entries(spec.events)) {
      const policy = ev.policy;
      for (const who of Object.values(people)) {
        const roles = rolesOf(who.userId);
        const zone = zoneOf(who.userId) ?? 'norte';
        for (const which of caseList(policy)) {
          const refs = policy?.refs ?? {};
          const pick = (key) => (refs[key] && refs[key] !== 'local' ? idOf(refs[key], which, zone) : undefined);
          // The inputs, from the event's fields in the compiled contract.
          const inputs = ev.fields.map((f) => {
            if (f.type === 'rows') return [['l1', ...(f.columns ?? []).map((c) => (c.input === 'select' ? pick(`${f.name}.${c.name}`) ?? 'p01' : (VALUE[c.input] ?? 'x')))]];
            if (f.input === 'select') return pick(f.name) ?? '';
            return VALUE[f.input] ?? 'x';
          });
          // The param: a resource id by its kind, or a key the view itself shows (local).
          let param;
          if (ev.param) {
            if (refs.param && refs.param !== 'local') param = pick('param');
            else {
              const state = await (await fetch(`${ORIGIN}/_luxel/view/${view}`, { headers: { Cookie: who.userId ? who.cookie : people.demo.cookie } })).json();
              param = state.zones?.[ev.param.collection]?.items?.[0]?.key ?? 'l1';
            }
          }
          const allowed = Boolean(who.userId) && (policy?.public === true || (policy?.roles ?? []).some((r) => roles.includes(r))) && ['own', 'none'].includes(which);
          const before = await digest();
          const answer = await send(who, view, event, inputs, param);
          const changed = (await digest()) !== before;
          const foreign = codesByZone[zone === 'norte' ? 'sur' : 'norte'].filter((code) => answer.text.includes(code));
          const authzRefused = [401, 403].includes(answer.status) || (answer.status === 400 && /"e":"VALIDATION"/.test(answer.text) && which !== 'own' && which !== 'none');
          const row = { principal: who.name, roles, view, event, effect: policy?.effect ?? 'write', resource: which, expected: allowed ? 'allow' : 'deny', status: answer.status, changed, foreign };
          let ok;
          // Allowed: done, or refused by a business rule (e.g. the last line of a guide), never for
          // authorization and never a server error.
          if (allowed) ok = (answer.status === 200 || [400, 404, 409, 422].includes(answer.status)) && foreign.length === 0;
          else ok = (authzRefused || [401, 403].includes(answer.status)) && !changed && foreign.length === 0 && answer.status !== 200;
          row.ok = ok;
          rows.push(row);
          if (!ok) failures.push(row);
        }
      }
    }
  }
  // Reads: no page or state of a view shows an agency of another zone.
  for (const who of [people.demo, people.demo2]) {
    const zone = zoneOf(who.userId);
    for (const view of ['guide', 'agencies', 'cobranza']) {
      const page = await (await fetch(`${ORIGIN}/dom/${view}`, { headers: { Cookie: who.cookie } })).text();
      const foreign = codesByZone[zone === 'norte' ? 'sur' : 'norte'].filter((code) => page.includes(code));
      const row = { principal: who.name, view, event: '(page load)', resource: 'own', expected: 'allow', status: 200, foreign, ok: foreign.length === 0 };
      rows.push(row);
      if (!row.ok) failures.push(row);
    }
  }
  assert.ok(rows.length >= 60, `combinations: ${rows.length}`);
  assert.ok(rows.some((r) => r.expected === 'allow' && r.status === 200 && r.changed), 'allowed writes do take effect (the matrix has teeth)');
  assert.deepEqual(failures, []);
});
