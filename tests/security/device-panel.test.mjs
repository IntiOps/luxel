// Direct requests, no client, against the authorized action of app D-mini
// (device-panel, Sprint 3). Not part of the H-SEC-EQ verdict (that matrix is
// frozen and VERIFIED); it covers the new endpoint surface the same way:
// rejection, no data leak, and actions counted in PostgreSQL.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import pg from '../../examples/node_modules/pg/lib/index.js';
// Sprint 7: the harness's client speaks the current protocol (VSA 0.7.0) instead of a literal 0.6.0.
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';

const ROOT = join(import.meta.dirname, '..', '..');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const PORT = 9631;
const ORIGIN = `http://localhost:${PORT}`;
const SCHEMA = `devsec_${Date.now().toString(36)}`;
let child;
let db;

before(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  child = spawn(process.execPath, [join(ROOT, 'tests/security/hosts/gateway-host.mjs')], {
    cwd: join(ROOT, 'examples'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DATABASE_URL,
      LUXEL_PG_SCHEMA: SCHEMA,
      LUXEL_PG_POOL: '4',
      LUXEL_VIEW_KEYS: `ds:${randomBytes(32).toString('base64')}`,
      LUXEL_RUNTIME_HASH: `sha256-${randomBytes(32).toString('base64')}`,
      LOGIN_LATENCY_MS: '0',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 150; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/api/session`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('gateway host did not start');
});

after(async () => {
  child?.kill();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
});

async function login(username) {
  const first = await fetch(`${ORIGIN}/api/session`);
  const anonymous = (first.headers.getSetCookie()[0] ?? '').split(';')[0];
  const { csrfToken } = await first.json();
  const response = await fetch(`${ORIGIN}/api/login`, {
    method: 'POST',
    headers: { Origin: ORIGIN, Cookie: anonymous, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: username === 'demo' ? 'luxel-demo' : 'luxel-demo-2' }),
  });
  assert.equal(response.status, 200);
  const cookie = (response.headers.getSetCookie()[0] ?? '').split(';')[0];
  return { cookie, csrfToken: (await response.json()).csrfToken };
}

async function view(session) {
  const response = await fetch(`${ORIGIN}/_luxel/view/device-panel`, { headers: { Cookie: session.cookie } });
  assert.equal(response.status, 200);
  return response.json();
}

// 0.6 compact wire (ADR-016): events by index in the device-panel manifest; an unknown event gets
// an index the manifest does not have.
const EVENT_INDEX = { 'device.select': 0, 'device.restart': 1 };
// Sprint 9 (VSA 0.8, ADR-042; encoding only): the view token travels in the Avt header (0.8.1; X-Luxel-View in 0.8.0).
const compact = ({ event, state, eventId, payload = {}, param }) =>
  JSON.stringify([PROTOCOL_VERSION, 'device-panel', EVENT_INDEX[event] ?? 2, eventId, state.stateVersion, Object.values(payload), ...(param === undefined ? [] : [param])]);

function send(session, { event, state, eventId = randomBytes(16).toString('base64url'), csrf = session?.csrfToken, origin = ORIGIN, payload = {}, param, raw }) {
  const headers = { 'Content-Type': 'application/json' };
  if (session) headers.Cookie = session.cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  if (origin) headers.Origin = origin;
  if (state?.viewToken) headers['Avt'] = state.viewToken;
  return fetch(`${ORIGIN}/_luxel/event`, {
    method: 'POST',
    headers,
    body: raw ?? compact({ event, state, eventId, payload, param }),
  });
}

const actions = async () => {
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.luxel_device_actions`).catch(() => ({ rows: [{ n: 0 }] }));
  return rows[0].n;
};

const STALE = { e: 'STALE_VIEW', r: 'none', m: 'This page is out of date. Reload the page.' };

test('device-panel: the authorized action rejects direct attacks and runs exactly once', async () => {
  const alice = await login('demo');
  const bob = await login('demo2');
  let state = await view(alice);
  const before = await actions();

  // No session: 401 and no panel data.
  const anonymous = await fetch(`${ORIGIN}/_luxel/view/device-panel`);
  assert.equal(anonymous.status, 401);
  assert.doesNotMatch(await anonymous.text(), /DEV-\d\d/);
  assert.equal((await send(null, { event: 'device.restart', param: 'd07', state, csrf: 'x'.repeat(43) })).status, 401);

  // CSRF and Origin.
  assert.equal((await send(alice, { event: 'device.restart', param: 'd07', state, csrf: null })).status, 403);
  assert.equal((await send(alice, { event: 'device.restart', param: 'd07', state, csrf: bob.csrfToken })).status, 403);
  assert.equal((await send(alice, { event: 'device.restart', param: 'd07', state, origin: 'https://evil.example' })).status, 403);

  // Another user's view token.
  const bobState = await view(bob);
  assert.equal((await send(alice, { event: 'device.restart', param: 'd07', state: bobState })).status, 403);

  // Closed contract (0.4): unknown key, missing param, unknown event, extra payload field.
  // 2026-12-08 P0.2 approach A: restart now requires exactly one key; the old unkeyed shape is invalid.
  assert.equal((await send(alice, { event: 'device.select', state, param: 'd31' })).status, 400);
  assert.equal((await send(alice, { event: 'device.select', state })).status, 400);
  const unkeyed = await send(alice, { event: 'device.restart', state });
  assert.equal(unkeyed.status, 400);
  assert.equal((await unkeyed.json()).e, 'VALIDATION');
  assert.equal((await send(alice, { event: 'device.delete', state })).status, 400);
  assert.equal((await send(alice, { event: 'device.restart', param: 'd07', state, payload: { deviceId: 'd07' } })).status, 400);

  // 2026-12-08 P0.2 approach A: restart carries its target; no selection = stale target
  const absent = await send(alice, { event: 'device.restart', param: 'd07', state });
  assert.equal(absent.status, 409);
  assert.deepEqual(await absent.json(), STALE);
  assert.equal(await actions(), before);
  const unchanged = await view(alice);
  assert.equal(unchanged.stateVersion, state.stateVersion);
  assert.deepEqual(unchanged.zones, state.zones);

  // Select an offline device, then restart it twice with the SAME eventId (concurrently): one action.
  const selected = await send(alice, { event: 'device.select', state, param: 'd07' });
  assert.equal(selected.status, 200);
  // 0.4: the answer re-issues the viewToken only near expiry; the client keeps its own.
  // 0.6: a success answer is [stateVersion, ops, extras?]; extras.r = 1 marks a replay.
  state = { stateVersion: (await selected.json())[0], viewToken: state.viewToken };
  const wrongTarget = await send(alice, { event: 'device.restart', param: 'd14', state });
  assert.equal(wrongTarget.status, 409);
  assert.deepEqual(await wrongTarget.json(), STALE);
  assert.equal(await actions(), before);

  const eventId = randomBytes(16).toString('base64url');
  const twins = await Promise.all(Array.from({ length: 10 }, () => send(alice, { event: 'device.restart', param: 'd07', state, eventId })));
  assert.deepEqual([...new Set(twins.map((r) => r.status))], [200]);
  const bodies = await Promise.all(twins.map((r) => r.json()));
  assert.equal(bodies.filter((b) => b[2]?.r !== 1).length, 1);
  assert.equal(await actions(), before + 1);

  // Stale stateVersion with a new eventId: 409, no action. Same eventId, other event: mismatch.
  const staleVersion = await send(alice, { event: 'device.restart', param: 'd07', state });
  assert.equal(staleVersion.status, 409);
  assert.equal((await staleVersion.json()).e, 'STATE_CONFLICT');
  assert.equal((await send(alice, { event: 'device.select', state: { stateVersion: bodies[0][0], viewToken: state.viewToken }, eventId, param: 'd01' })).status, 409);
  assert.equal(await actions(), before + 1);

  // The device is online now: a second restart is refused by the rule.
  const fresh = await view(alice);
  const again = await send(alice, { event: 'device.restart', param: 'd07', state: fresh });
  assert.equal(again.status, 400);
  const online = await again.json();
  assert.equal(online.e, 'VALIDATION');
  assert.match(online.m, /en línea/);
  assert.equal(await actions(), before + 1);

  // Bob's panel is untouched by Alice's action.
  const bobPanel = await view(bob);
  assert.match(bobPanel.zones.devices.items.find((i) => i.key === 'd07').text, /Sin conexión/);
});

// Fuzzing of the 0.4 grammar (collections and parameters), H-SEC-EQ regression: hostile and
// non-existent item keys, wrong types, and hostile item-op-like payloads. Every one must be
// rejected with no effect: the selection, the version and the actions in PostgreSQL stay put.
test('device-panel fuzzing: hostile or non-existent parameters never change anything', async () => {
  const alice = await login('demo');
  const state = await view(alice);
  const before = { actions: await actions(), version: state.stateVersion, selected: state.zones.selected.text };
  // Deterministic generator (seeded), so a failure can be replayed.
  let seed = 0x5eed;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const alphabet = ['a', 'z', '0', '9', '-', '_', 'D', '.', '/', '\\', '<', '>', '"', "'", ';', '%', ' ', '\u0000', '\u202e', '０', 'é', '$', '{', '}'];
  const cases = [
    'd00', 'd31', 'd99', 'd7', 'd007', 'x01', '0', 'dd01', 'd01 ', ' d01', 'D01', 'd01\n', '../d01', 'd01/../d02', '%64%30%31',
    '<img src=x onerror=1>', "d01' OR '1'='1", 'd01;DROP TABLE luxel_devices', '__proto__', 'constructor', 'd'.repeat(33), '', 7, true, null, ['d01'], { key: 'd01' },
  ];
  for (let i = 0; i < 150; i += 1) {
    const len = rnd(40);
    let key = '';
    for (let j = 0; j < len; j += 1) key += alphabet[rnd(alphabet.length)];
    cases.push(key);
  }
  const statuses = new Map();
  for (const param of cases) {
    const raw = JSON.stringify([PROTOCOL_VERSION, 'device-panel', 0, randomBytes(16).toString('base64url'), state.stateVersion, [], param]);
    // A 429 means the rate limiter answered before the grammar: wait and send the same case
    // again, so every case is really judged by the validator and the adapter.
    let response = await send(alice, { state, raw });
    while (response.status === 429) {
      await new Promise((r) => setTimeout(r, 300));
      response = await send(alice, { state, raw });
    }
    statuses.set(response.status, (statuses.get(response.status) ?? 0) + 1);
    assert.equal(response.status, 400, `param ${JSON.stringify(param)} → ${response.status}`);
  }
  const after = await view(alice);
  assert.equal(await actions(), before.actions, 'no action recorded');
  assert.equal(after.stateVersion, before.version, 'the panel version did not move');
  assert.equal(after.zones.selected.text, before.selected, 'the selection did not change');
  console.log(`fuzzing: ${cases.length} parameters, statuses ${JSON.stringify(Object.fromEntries(statuses))}`);
});

// The same fuzzing against the 05-htmx device panel (Sprint 4 baseline): its select endpoint
// takes the device id as a form field. Every hostile or unknown id must be refused with no effect.
test('05-htmx device panel fuzzing: hostile or non-existent device ids never change anything', async () => {
  const port = 9632;
  const origin = `http://localhost:${port}`;
  const schema = `${SCHEMA}_htmx`;
  const htmx = spawn(process.execPath, ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], {
    cwd: join(ROOT, 'examples'),
    env: { ...process.env, PORT: String(port), DATABASE_URL, LUXEL_PG_SCHEMA: schema, LUXEL_PG_POOL: '4', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  try {
    for (let i = 0; i < 150; i += 1) {
      try {
        if ((await fetch(`${origin}/api/session`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    const first = await fetch(`${origin}/api/session`);
    const anonymous = (first.headers.getSetCookie()[0] ?? '').split(';')[0];
    const { csrfToken } = await first.json();
    const loggedIn = await fetch(`${origin}/api/login`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: anonymous, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }),
    });
    const cookie = (loggedIn.headers.getSetCookie()[0] ?? '').split(';')[0];
    const csrf = (await loggedIn.json()).csrfToken;
    const page = await (await fetch(`${origin}/device-panel`, { headers: { Cookie: cookie } })).text();
    const countActions = async () =>
      (await db.query(`SELECT count(*)::int AS n FROM ${schema}.luxel_device_actions`).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n;
    const selectedOf = async () => (await db.query(`SELECT selected, version FROM ${schema}.luxel_device_panels`).catch(() => ({ rows: [] }))).rows[0] ?? null;
    const before = { actions: await countActions(), panel: await selectedOf() };
    assert.match(page, /data-key="d01"/);
    const ids = ['d00', 'd31', 'd99', 'D01', '../d01', '<b>d01</b>', "d01' OR '1'='1", 'd01;--', '', 'd'.repeat(64), '%00', 'd01 ', '__proto__'];
    let seed = 0xbeef;
    for (let i = 0; i < 100; i += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      ids.push(Buffer.from(String(seed)).toString('base64').slice(0, seed % 30));
    }
    const statuses = new Map();
    for (const deviceId of ids) {
      const body = new URLSearchParams({ deviceId, _csrf: csrf, idempotencyKey: randomBytes(16).toString('base64url') }).toString();
      let response;
      do {
        response = await fetch(`${origin}/htmx/devices/select`, {
          method: 'POST',
          headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'HX-Request': 'true' },
          body,
        });
        if (response.status === 429) await new Promise((r) => setTimeout(r, 300));
      } while (response.status === 429);
      await response.text();
      statuses.set(response.status, (statuses.get(response.status) ?? 0) + 1);
      assert.equal(response.status, 400, `deviceId ${JSON.stringify(deviceId)} → ${response.status}`);
    }
    assert.equal(await countActions(), before.actions);
    assert.deepEqual(await selectedOf(), before.panel, 'selection and version unchanged');
    console.log(`htmx fuzzing: ${ids.length} device ids, statuses ${JSON.stringify(Object.fromEntries(statuses))}`);
  } finally {
    htmx.kill();
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  }
});
