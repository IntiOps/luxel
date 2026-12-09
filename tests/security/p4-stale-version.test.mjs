// PENTEST-1 P4 (owner's frontend pentest, 2026-12-05): a WRITE event that carries a stateVersion older than the view's
// current one must be refused with STATE_CONFLICT (recovery "refresh") and change nothing; a READ with an old version
// stays accepted. VSA 0.9 M-RW-2: "A write MUST compare the version the person saw with the current version under lock,
// in the same transaction". Before P4 the framework compared only for an event that declared `lock`; a write without
// it (the create-luxel template's add and remove, the demo's order creation) accepted any version.
//
// Part 1: the create-luxel template over HTTP, as a browser's runtime would send it (POST /_luxel/event).
// Part 2: the adapter factory with the in-memory event store: the check, two concurrent writes at one version, a
// replay of an applied event, the version an answer carries, and the controls (reads, `lock` unchanged).
// (The PostgreSQL case is tests/security/p4-stale-version-pg.test.mjs.)
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
import { templateApp } from '../helpers/template-app.mjs';

const ENV = { LUXEL_GATEWAY_LOG: process.env.LUXEL_GATEWAY_LOG, LUXEL_VIEW_KEYS: process.env.LUXEL_VIEW_KEYS };
const META = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
let app;
let origin;

async function startTemplate(t) {
  let host;
  t.after(async () => {
    await host?.close();
    app?.remove();
    for (const [k, v] of Object.entries(ENV)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = `p4:${Buffer.alloc(32, 44).toString('base64')}`;
  app = templateApp();
  host = await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1');
  origin = `http://127.0.0.1:${host.port}`;
}

const manifestOf = (view) => JSON.parse(readFileSync(join(app.dir, 'manifests', `${view}.json`), 'utf8'));
const eventIndex = (view, name) => manifestOf(view).events.findIndex((e) => e.event === name);
const newId = () => randomBytes(16).toString('base64url');

async function stateOf(view, cookie) {
  const res = await fetch(`${origin}/_luxel/view/${view}`, { headers: { ...META, ...(cookie ? { Cookie: cookie } : {}) } });
  assert.equal(res.status, 200, `${view} state: ${res.status}`);
  return { ...(await res.json()), csrf: res.headers.get('x-luxel-csrf') };
}

async function signIn() {
  const form = await stateOf('login');
  const res = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...META, Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', eventIndex('login', 'sign.in'), form.stateVersion, ['demo', 'demo-password']]),
  });
  assert.equal(res.status, 200, await res.clone().text());
  return res.headers.getSetCookie()[0].split(';')[0];
}

/** One contacts event at the version the caller gives (the runtime sends the one its page holds). */
async function send(cookie, name, stateVersion, { inputs = [], param, read = false, eventId = newId() } = {}) {
  const state = await stateOf('contacts', cookie);
  const body = [PROTOCOL_VERSION, 'contacts', eventIndex('contacts', name), ...(read ? [] : [eventId]), stateVersion, inputs, ...(param === undefined ? [] : [param])];
  const res = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...META, Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', Avt: state.viewToken, 'X-CSRF-Token': state.csrf },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) };
}

const summary = async (cookie) => {
  const res = await fetch(`${origin}/`, { headers: { Cookie: cookie } });
  return /(\d+) contacts? · page/.exec(await res.text())?.[1] ?? '0';
};

test('P4 (template over HTTP): a write with a stale stateVersion is refused with STATE_CONFLICT (409, refresh, the current version) and changes nothing; a read with it is answered', async (t) => {
  await startTemplate(t);
  const cookie = await signIn();
  const seen = (await stateOf('contacts', cookie)).stateVersion;
  const firstId = newId();
  const first = await send(cookie, 'add', seen, { inputs: ['Ada', 'ada@example.com'], eventId: firstId });
  assert.equal(first.status, 200, `control: a write at the current version is applied: ${first.text}`);
  const current = (await stateOf('contacts', cookie)).stateVersion;
  assert.ok(current > seen, `the write moved the version (${seen} -> ${current})`);
  assert.equal(await summary(cookie), '1');

  // The pentest's case: the same page (version `seen`) sends another write after the state moved.
  const stale = await send(cookie, 'add', seen, { inputs: ['Grace', 'grace@example.com'] });
  assert.equal(stale.status, 409, `a stale write is refused: ${stale.text}`);
  assert.equal(stale.json.e, 'STATE_CONFLICT');
  assert.equal(stale.json.r, 'refresh', 'the client reloads the state');
  assert.equal(stale.json.v, current, 'the answer carries the current version');
  assert.equal(await summary(cookie), '1', 'nothing was added');

  const id = /data-key="(c[0-9a-f]{12})"/.exec(await (await fetch(`${origin}/`, { headers: { Cookie: cookie } })).text())?.[1];
  assert.ok(id, 'the page carries the key of a contact');
  const staleRemove = await send(cookie, 'remove', seen, { param: id });
  assert.equal(staleRemove.status, 409, `a stale remove is refused: ${staleRemove.text}`);
  assert.equal(staleRemove.json.e, 'STATE_CONFLICT');
  assert.equal(await summary(cookie), '1', 'nothing was removed');

  // Control: a read with the old version is answered (a read changes nothing).
  const read = await send(cookie, 'page', seen, { param: 'p1', read: true });
  assert.equal(read.status, 200, `a read with an old version is answered: ${read.text}`);

  // Control: the replay of the write applied first (same event id, same request, its version now old) gets the stored
  // answer, replayed, and no second effect.
  const replay = await send(cookie, 'add', seen, { inputs: ['Ada', 'ada@example.com'], eventId: firstId });
  assert.equal(replay.status, 200, `a replay keeps its stored answer: ${replay.text}`);
  assert.equal(replay.json[2]?.r, 1, 'marked replayed');
  assert.equal(await summary(cookie), '1', 'no second effect');

  // Control: at the current version the same writes are applied.
  const again = await send(cookie, 'add', current, { inputs: ['Grace', 'grace@example.com'] });
  assert.equal(again.status, 200, again.text);
  assert.equal(await summary(cookie), '2');
});

/* ── Part 2: the adapter factory ─────────────────────────────────── */

const SESSION = { id: 's1', userId: 'u1', csrfToken: 'c'.repeat(43), roles: ['user'] };

/** A view whose load reads a counter and its version; `bump` writes without `lock`, `look` is a read, `locked` has `lock`. */
function counterApp({ store, delay = 0, setsVersion = true } = {}) {
  const data = { n: 0, version: 3, runs: 0 };
  store ??= createMemoryEventStore({ snapshot: () => {
    const before = { ...data };
    return () => Object.assign(data, before);
  } });
  const contract = {
    counter: { subject: 'none',
      zones: {},
      lockScope: 'user',
      events: {
        'counter.bump': { fields: [], policy: { target: 'own', roles: ['user'] } },
        'counter.look': { fields: [], policy: { roles: ['user'], effect: 'read' } },
        'counter.locked': { fields: [], policy: { target: 'own', roles: ['user'] } },
      },
    },
  };
  const write = async (_input, ctx) => {
    data.runs += 1;
    const before = data.n;
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    data.n = before + 1;
    data.version += 1;
    return setsVersion ? ctx.version(data.version) : ctx;
  };
  const factory = createAdapterFactory({
    contract,
    store,
    manifest: () => ({ viewId: 'counter', zones: [], events: [{ event: 'counter.bump', fields: [] }, { event: 'counter.look', fields: [], read: true }, { event: 'counter.locked', fields: [] }] }),
    formatMoney: String,
    definitions: [
      defineLoad(viewRef('counter'), async (ctx) => ctx.snapshot(data.version, {})),
      defineEvent(eventRef('counter', 'counter.bump'), write),
      defineEvent(eventRef('counter', 'counter.look'), async (_input, ctx) => ctx),
      defineEvent(eventRef('counter', 'counter.locked'), write, { lock: async () => data.version }),
    ],
  });
  return { adapter: factory.adapters[0], data, store };
}
const event = (name, stateVersion, eventId = newId()) => ({ event: `counter.${name}`, stateVersion, payload: {}, ...(name === 'look' ? {} : { eventId }) });

test('P4 (adapter): a write without `lock` at a version older than the load\'s is STATE_CONFLICT (refresh, the current version) and its handler never runs; at the current version it runs', async () => {
  const { adapter, data } = counterApp();
  const stale = await adapter.handleEvent(SESSION, event('bump', 2));
  assert.ok(!stale.ok, `refused: ${JSON.stringify(stale)}`);
  assert.equal(stale.code, 'STATE_CONFLICT');
  assert.equal(stale.recovery, 'refresh');
  assert.equal(stale.stateVersion, 3);
  assert.equal(data.runs, 0, 'the handler did not run');
  assert.equal(data.n, 0, 'nothing changed');
  const current = await adapter.handleEvent(SESSION, event('bump', 3));
  assert.ok(current.ok && current.stateVersion === 4, JSON.stringify(current));
  assert.equal(data.n, 1);
});

test('P4 (adapter): two concurrent writes at one version: one is applied, the other is STATE_CONFLICT; the state changed once', async () => {
  const { adapter, data } = counterApp({ delay: 30 });
  const [a, b] = await Promise.all([adapter.handleEvent(SESSION, event('bump', 3)), adapter.handleEvent(SESSION, event('bump', 3))]);
  const ok = [a, b].filter((r) => r.ok);
  const conflicts = [a, b].filter((r) => !r.ok && r.code === 'STATE_CONFLICT');
  assert.equal(ok.length, 1, JSON.stringify([a, b]));
  assert.equal(conflicts.length, 1, JSON.stringify([a, b]));
  assert.equal(data.n, 1, 'changed once');
  assert.equal(data.runs, 1, 'one handler ran');
});

test('P4 (adapter): a replay of an applied write keeps its stored answer after the version moved; a refused stale write is replayed as the same refusal', async () => {
  const { adapter, data } = counterApp();
  const id = newId();
  const first = await adapter.handleEvent(SESSION, event('bump', 3, id));
  assert.ok(first.ok && !first.replayed);
  const replay = await adapter.handleEvent(SESSION, event('bump', 3, id));
  assert.ok(replay.ok && replay.replayed && replay.stateVersion === first.stateVersion, JSON.stringify(replay));
  assert.equal(data.n, 1, 'no second effect');
  const staleId = newId();
  const stale = await adapter.handleEvent(SESSION, event('bump', 3, staleId));
  assert.ok(!stale.ok && stale.code === 'STATE_CONFLICT');
  const staleAgain = await adapter.handleEvent(SESSION, event('bump', 3, staleId));
  assert.ok(!staleAgain.ok && staleAgain.code === 'STATE_CONFLICT', 'the stored refusal');
  assert.equal(data.n, 1);
});

test('P4 (adapter): after a write without `lock` whose handler sets no version, the answer carries the view\'s version after the write (not the stale one it was sent with)', async () => {
  const { adapter } = counterApp({ setsVersion: false });
  const done = await adapter.handleEvent(SESSION, event('bump', 3));
  assert.ok(done.ok && done.stateVersion === 4, JSON.stringify(done));
  const next = await adapter.handleEvent(SESSION, event('bump', done.stateVersion));
  assert.ok(next.ok && next.stateVersion === 5, 'the page can send its next write at the version it was given');
});

test('P4 controls: a read with an old version is answered; an event with `lock` keeps its own comparison', async () => {
  const { adapter, data } = counterApp();
  const read = await adapter.handleEvent(SESSION, event('look', 0));
  assert.ok(read.ok, JSON.stringify(read));
  const lockedStale = await adapter.handleEvent(SESSION, event('locked', 2));
  assert.ok(!lockedStale.ok && lockedStale.code === 'STATE_CONFLICT' && lockedStale.stateVersion === 3);
  const locked = await adapter.handleEvent(SESSION, event('locked', 3));
  assert.ok(locked.ok && locked.stateVersion === 4);
  assert.equal(data.n, 1);
});
