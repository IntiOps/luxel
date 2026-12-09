// PENTEST-1 P4, owner decision (c) (2026-12-05, "the most secure architecture"): every write event carries a
// stateVersion and is checked against an EXPLICIT lock scope its view declares ('view': every user of the view, or
// 'user'); a write without a version, or on a view without a declared scope, is refused (fail closed, coded). No
// implicit fallback. ADR-068 decisions 9-14.
//
// Covered here: a write without a (valid) version -> VALIDATION, nothing claimed or run; a view with a write and no
// lockScope -> LUXEL-S048 at adapter creation, at host start, and inside the write's transaction; luxel build and luxel
// check -> LUXEL-E067; a store that cannot hold the declared scope -> LUXEL-S047; the scope lock is taken by every write
// (with `lock` too, and on a static view) with the key the declaration names; no exemption for a session the load
// policy excludes. The PostgreSQL proof (two different users, one shared row) is
// tests/security/p4-lock-scope-pg.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkProject } from '@luxel-framework/check';
import { startFailure, startHost } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
import { CLI, templateApp } from '../helpers/template-app.mjs';

const newId = () => randomBytes(16).toString('base64url');
const session = (userId, roles = ['user']) => ({ id: `s-${userId}`, userId, csrfToken: 'c'.repeat(43), roles });

function counterStore() {
  const data = { n: 0, version: 3, runs: 0 };
  const store = createMemoryEventStore({ snapshot: () => {
    const before = { ...data };
    return () => Object.assign(data, before);
  } });
  return { ...store, data };
}

/** A memory store that records every lockScope call (its writes still run one at a time). */
function recordingStore(lockScopes = ['view', 'user']) {
  const memory = counterStore();
  const locks = [];
  return { ...memory, lockScopes, lockScope: async (_tx, scope) => locks.push(scope), locks, claims: memory.claims };
}

/**
 * One shared counter (the same row for every user). `bump` writes without `lock`, `locked` writes with it, `look`
 * reads. `lockScope` is the view's declaration (null: none).
 */
function sharedCounter({ store = counterStore(), lockScope = 'view', isStatic, loadRoles } = {}) {
  const { data } = store;
  const contract = {
    counter: { subject: 'none',
      zones: {},
      ...(lockScope === null ? {} : { lockScope }),
      ...(loadRoles ? { load: { roles: loadRoles } } : {}),
      events: {
        'counter.bump': { fields: [], policy: { target: 'own', roles: ['user', 'guest'] } },
        'counter.locked': { fields: [], policy: { target: 'own', roles: ['user', 'guest'] } },
        'counter.look': { fields: [], policy: { roles: ['user'], effect: 'read' } },
      },
    },
  };
  const write = async (_input, ctx) => {
    data.runs += 1;
    const before = data.n;
    await new Promise((resolve) => setTimeout(resolve, 20));
    data.n = before + 1;
    data.version += 1;
    return ctx.version(data.version);
  };
  const make = () =>
    createAdapterFactory({
      contract,
      store,
      manifest: () => ({ viewId: 'counter', zones: [], events: [{ event: 'counter.bump', fields: [] }, { event: 'counter.locked', fields: [] }, { event: 'counter.look', fields: [], read: true }] }),
      formatMoney: String,
      ...(isStatic ? { isStatic } : {}),
      definitions: [
        defineLoad(viewRef('counter'), async (ctx) => ctx.snapshot(data.version, {})),
        defineEvent(eventRef('counter', 'counter.bump'), write),
        defineEvent(eventRef('counter', 'counter.locked'), write, { lock: async () => data.version }),
        defineEvent(eventRef('counter', 'counter.look'), async (_input, ctx) => ctx),
      ],
    });
  return { data, contract, store, make };
}
const ev = (name, stateVersion, eventId = newId()) => ({ event: `counter.${name}`, stateVersion, payload: {}, ...(name === 'look' ? {} : { eventId }) });

/* ── The version ───────────────────────────────────────────────── */

test('P4 (c) missing version (adapter): a write whose stateVersion is missing or not a non-negative safe integer is VALIDATION; nothing is claimed, no handler runs, nothing changes; control: the same write at the current version is applied', async () => {
  const { data, store, make } = sharedCounter();
  const adapter = make().adapters[0];
  for (const bad of [undefined, null, -1, 2.5, '3', Number.NaN, 2 ** 53]) {
    const answer = await adapter.handleEvent(session('u1'), ev('bump', bad));
    assert.ok(!answer.ok, `refused: ${String(bad)} -> ${JSON.stringify(answer)}`);
    assert.equal(answer.code, 'VALIDATION', String(bad));
    assert.equal(answer.recovery, 'none');
  }
  assert.equal(data.runs, 0, 'no handler ran');
  assert.deepEqual({ n: data.n, version: data.version }, { n: 0, version: 3 }, 'nothing changed');
  assert.equal(store.claims.size, 0, 'no event id claimed');
  const ok = await adapter.handleEvent(session('u1'), ev('bump', 3));
  assert.ok(ok.ok && ok.stateVersion === 4, JSON.stringify(ok));
  // Control: a read needs no version comparison (unchanged).
  assert.ok((await adapter.handleEvent(session('u1'), ev('look', 0))).ok);
});

/* ── The declaration ───────────────────────────────────────────── */

test('P4 (c) missing scope (adapter factory): a view with a write event and no lockScope is refused at creation with LUXEL-S048 (write-without-lock-scope); an invalid value too; control: a view with only reads needs none', () => {
  for (const lockScope of [null, 'row', 'users', '']) {
    const { make } = sharedCounter({ lockScope });
    assert.throws(make, (error) => error.code === 'LUXEL-S048' && /^LUXEL-S048 \(write-without-lock-scope\): view "counter" has the write event "counter.bump" and declares no lockScope/.test(error.message), String(lockScope));
  }
  const reads = createAdapterFactory({
    contract: { list: { zones: {}, events: { 'list.look': { fields: [], policy: { roles: ['user'], effect: 'read' } } } } },
    store: createMemoryEventStore(),
    manifest: () => ({ viewId: 'list', zones: [], events: [{ event: 'list.look', fields: [], read: true }] }),
    formatMoney: String,
    definitions: [defineLoad(viewRef('list'), async () => ({})), defineEvent(eventRef('list', 'list.look'), async (_i, ctx) => ctx)],
  });
  assert.equal(reads.adapters.length, 1);
});

test('P4 (c) missing scope (inside the write): a contract that loses its lockScope after the adapters were made refuses the write with LUXEL-S048 before the handler; nothing is stored or changed', async () => {
  const { data, contract, store, make } = sharedCounter();
  const adapter = make().adapters[0];
  delete contract.counter.lockScope;
  await assert.rejects(adapter.handleEvent(session('u1'), ev('bump', 3)), (error) => error.code === 'LUXEL-S048');
  assert.equal(data.runs, 0);
  assert.equal(data.n, 0);
  assert.equal(store.claims.size, 0, 'rolled back: nothing kept under the event id');
});

test('P4 (c) the store must hold the declared scope: a store without lockScopes listing it (or without lockScope) refuses the adapters with LUXEL-S047; inside the write too; control: a store listing it builds', async () => {
  const userOnly = recordingStore(['user']);
  assert.throws(() => sharedCounter({ store: userOnly, lockScope: 'view' }).make(), (error) => error.code === 'LUXEL-S047' && /view "counter" declares lockScope "view"/.test(error.message));
  const unlisted = counterStore();
  delete unlisted.lockScopes;
  assert.throws(() => sharedCounter({ store: unlisted, lockScope: 'user' }).make(), (error) => error.code === 'LUXEL-S047');
  assert.doesNotThrow(() => sharedCounter({ store: userOnly, lockScope: 'user' }).make());
  // Lost later: refused inside the write, before the handler.
  const store = recordingStore();
  const { data, make } = sharedCounter({ store });
  const adapter = make().adapters[0];
  store.lockScopes = ['user'];
  await assert.rejects(adapter.handleEvent(session('u1'), ev('bump', 3)), (error) => error.code === 'LUXEL-S047');
  assert.equal(data.runs, 0);
  assert.equal(store.locks.length, 0, 'no lock taken without the capability');
});

/* ── The lock and the comparison ───────────────────────────────── */

test('P4 (c) view-wide scope (memory store): two DIFFERENT users writing the shared counter at one version: one applied, one STATE_CONFLICT (refresh, the current version); the counter changed once', async () => {
  const { data, make } = sharedCounter({ lockScope: 'view' });
  const adapter = make().adapters[0];
  const [a, b] = await Promise.all([adapter.handleEvent(session('u1'), ev('bump', 3)), adapter.handleEvent(session('u2'), ev('bump', 3))]);
  const conflicts = [a, b].filter((r) => !r.ok && r.code === 'STATE_CONFLICT');
  assert.equal([a, b].filter((r) => r.ok).length, 1, JSON.stringify([a, b]));
  assert.equal(conflicts.length, 1, JSON.stringify([a, b]));
  assert.equal(conflicts[0].recovery, 'refresh');
  assert.equal(conflicts[0].stateVersion, 4);
  assert.deepEqual({ n: data.n, runs: data.runs }, { n: 1, runs: 1 });
});

test('P4 (c) every write takes the declared scope lock with its key: view -> { kind: view, viewId } for every user; user -> { kind: user, viewId, userId }; with `lock` and on a static view too; a read takes none', async () => {
  const view = recordingStore();
  const shared = sharedCounter({ store: view, lockScope: 'view' }).make().adapters[0];
  assert.ok((await shared.handleEvent(session('u1'), ev('bump', 3))).ok);
  assert.ok((await shared.handleEvent(session('u2'), ev('locked', 4))).ok);
  assert.ok((await shared.handleEvent(session('u2'), ev('look', 0))).ok);
  assert.deepEqual(view.locks, [{ kind: 'view', viewId: 'counter' }, { kind: 'view', viewId: 'counter' }]);

  const user = recordingStore();
  const own = sharedCounter({ store: user, lockScope: 'user' }).make().adapters[0];
  assert.ok((await own.handleEvent(session('u1'), ev('bump', 3))).ok);
  assert.ok((await own.handleEvent(session('u2'), ev('locked', 4))).ok);
  assert.deepEqual(user.locks, [
    { kind: 'user', viewId: 'counter', userId: 'u1' },
    { kind: 'user', viewId: 'counter', userId: 'u2' },
  ]);

  // A static view is checked too (no write path skips the check): a stale version is a conflict.
  const fixed = recordingStore();
  const app = sharedCounter({ store: fixed, lockScope: 'view', isStatic: () => true });
  const adapter = app.make().adapters[0];
  const stale = await adapter.handleEvent(session('u1'), ev('bump', 2));
  assert.ok(!stale.ok && stale.code === 'STATE_CONFLICT' && stale.stateVersion === 3, JSON.stringify(stale));
  assert.equal(app.data.runs, 0);
  assert.deepEqual(fixed.locks, [{ kind: 'view', viewId: 'counter' }]);
});

test('P4 (c) per-user scope: two users do not hold each other back (one user\'s lock never waits for another\'s); one user\'s two writes at one version: one applied, one conflict', async () => {
  // A store whose writes run concurrently and whose lockScope is a real per-key mutex, as PostgreSQL's advisory lock.
  const memory = createMemoryEventStore();
  const held = new Map();
  const order = [];
  const store = {
    lockScopes: ['view', 'user'],
    discardEffects: (tx, work) => work(tx),
    appliedVersion: memory.appliedVersion,
    claims: memory.claims,
    read: (_scope, work) => work(null),
    write: async (scope, work) => {
      const releases = [];
      const result = await work({ releases });
      for (const release of releases) release();
      memory.claims.set(`${scope.userId}|${scope.eventId}`, result);
      return { kind: 'done', result, replayed: false };
    },
    lockScope: async (tx, scope) => {
      const key = JSON.stringify(scope);
      while (held.has(key)) await held.get(key);
      let release;
      held.set(key, new Promise((resolve) => (release = resolve)));
      tx.releases.push(() => {
        held.delete(key);
        release();
      });
      order.push(scope.userId);
    },
  };
  const versions = new Map([
    ['u1', 3],
    ['u2', 3],
  ]);
  const runs = [];
  const factory = createAdapterFactory({
    contract: { own: { subject: 'none', zones: {}, lockScope: 'user', events: { 'own.bump': { fields: [], policy: { target: 'own', roles: ['user'] } } } } },
    store,
    manifest: () => ({ viewId: 'own', zones: [], events: [{ event: 'own.bump', fields: [] }] }),
    formatMoney: String,
    definitions: [
      defineLoad(viewRef('own'), async (ctx) => ctx.snapshot(versions.get(ctx.session.userId), {})),
      defineEvent(eventRef('own', 'own.bump'), async (_input, ctx) => {
        runs.push(`${ctx.session.userId}:start`);
        await new Promise((resolve) => setTimeout(resolve, 40));
        versions.set(ctx.session.userId, versions.get(ctx.session.userId) + 1);
        runs.push(`${ctx.session.userId}:end`);
        return ctx.version(versions.get(ctx.session.userId));
      }),
    ],
  });
  const adapter = factory.adapters[0];
  const bump = (userId) => adapter.handleEvent(session(userId), { event: 'own.bump', eventId: newId(), stateVersion: 3, payload: {} });
  const [a, b] = await Promise.all([bump('u1'), bump('u2')]);
  assert.ok(a.ok && b.ok, JSON.stringify([a, b]));
  assert.deepEqual(runs.slice(0, 2).sort(), ['u1:start', 'u2:start'], `both handlers ran at once (no wait on the other user): ${runs}`);
  // The same user, twice at one version: the second waits for the first's lock, then sees the new version.
  const [c, d] = await Promise.all([bump('u1'), bump('u1')]);
  assert.equal([c, d].filter((r) => !r.ok && r.code === 'STATE_CONFLICT').length, 2, `u1 is at 4 now: both stale: ${JSON.stringify([c, d])}`);
  const [e, f] = await Promise.all([
    adapter.handleEvent(session('u1'), { event: 'own.bump', eventId: newId(), stateVersion: 4, payload: {} }),
    adapter.handleEvent(session('u1'), { event: 'own.bump', eventId: newId(), stateVersion: 4, payload: {} }),
  ]);
  assert.equal([e, f].filter((r) => r.ok).length, 1, JSON.stringify([e, f]));
  assert.equal([e, f].filter((r) => !r.ok && r.code === 'STATE_CONFLICT').length, 1, JSON.stringify([e, f]));
  assert.equal(versions.get('u1'), 5);
});

test('P4 (c) no exemption for a session the load policy excludes (the old code skipped its check): its stale write without `lock` is STATE_CONFLICT, nothing run; at the current version it is applied', async () => {
  const { data, make } = sharedCounter({ loadRoles: ['user'] });
  const adapter = make().adapters[0];
  const guest = session('g1', ['guest']);
  assert.equal(adapter.mayLoad(guest), false, 'the guest may not load the view, but its event policy lets it write');
  const stale = await adapter.handleEvent(guest, ev('bump', 2));
  assert.ok(!stale.ok && stale.code === 'STATE_CONFLICT' && stale.stateVersion === 3, JSON.stringify(stale));
  assert.equal(data.runs, 0);
  assert.ok((await adapter.handleEvent(guest, ev('bump', 3))).ok);
  assert.equal(data.n, 1);
});

/* ── Build, check and host on the create-luxel template ─────────── */

const ENV = { LUXEL_GATEWAY_LOG: process.env.LUXEL_GATEWAY_LOG, LUXEL_VIEW_KEYS: process.env.LUXEL_VIEW_KEYS };
const META = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };

function templateForHostTest(t) {
  let app;
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.close();
    app?.remove();
    for (const [k, v] of Object.entries(ENV)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = `p4c:${Buffer.alloc(32, 46).toString('base64')}`;
  app = templateApp();
  return { app, hosts };
}

test('P4 (c) missing scope (luxel build): the template without its lockScope does not build: LUXEL-E067 names the view and its write; control: the template as shipped builds', () => {
  const copy = templateApp({ build: false });
  try {
    const file = join(copy.dir, 'src', 'screens', 'contacts.screen.tsx');
    const source = readFileSync(file, 'utf8');
    assert.match(source, /lockScope: 'user',/, 'the template declares its scope');
    writeFileSync(file, source.replace("lockScope: 'user',", ''));
    const result = spawnSync(process.execPath, [CLI, 'build', '--json'], { cwd: copy.dir, encoding: 'utf8' });
    assert.notEqual(result.status, 0, 'the build fails');
    const codes = JSON.parse(result.stdout).diagnostics.map((d) => `${d.code} ${d.message}`);
    assert.ok(
      codes.some((d) => /^LUXEL-E067 View "contacts" has the write event "(add|remove)" and declares no lockScope/.test(d)),
      codes.join('\n'),
    );
  } finally {
    copy.remove();
  }
});

test('P4 (c) missing scope (luxel check and luxel-host): a built app whose .luxel/events.json lost the lockScope fails luxel check (LUXEL-E067) and luxel-host does not start (LUXEL-S048, printed as its code); control: the shipped build passes the rule and starts', async (t) => {
  const { app, hosts } = templateForHostTest(t);
  const contractFile = join(app.dir, '.luxel', 'events.json');
  const original = readFileSync(contractFile, 'utf8');
  assert.equal(JSON.parse(original).views.contacts.lockScope, 'user', 'the build writes the declaration into the contract');
  assert.ok(!checkProject({ dir: app.dir }).diagnostics.some((d) => d.code === 'LUXEL-E067'), 'control: the shipped build passes the rule');
  const edited = JSON.parse(original);
  delete edited.views.contacts.lockScope;
  writeFileSync(contractFile, JSON.stringify(edited));
  try {
    const report = checkProject({ dir: app.dir });
    const found = report.diagnostics.filter((d) => d.code === 'LUXEL-E067');
    assert.equal(found.length, 1, JSON.stringify(report.diagnostics));
    assert.equal(found[0].file, '.luxel/events.json');
    assert.equal(found[0].rule, 'write-without-lock-scope');
    assert.equal(report.ok, false);
    let failure;
    try {
      hosts.push(await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1'));
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'luxel-host did not start');
    assert.equal(failure.code, 'LUXEL-S048', String(failure));
    assert.equal(startFailure(failure), 'LUXEL-S048 (write-without-lock-scope); see docs/guide/reference/start-up-codes.md');
  } finally {
    writeFileSync(contractFile, original);
  }
  const host = await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1');
  hosts.push(host);
  assert.ok(host.port > 0, 'control: the shipped build starts');
});

test('P4 (c) missing version (template over HTTP): a write whose body has no stateVersion, or a negative or fractional one, is 400 VALIDATION and adds nothing; control: at the version the page holds it is applied (guard: the wire decoder already refused it)', async (t) => {
  const { app, hosts } = templateForHostTest(t);
  const host = await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1');
  hosts.push(host);
  const origin = `http://127.0.0.1:${host.port}`;
  const manifestOf = (view) => JSON.parse(readFileSync(join(app.dir, 'manifests', `${view}.json`), 'utf8'));
  const index = (view, name) => manifestOf(view).events.findIndex((e) => e.event === name);
  const stateOf = async (view, cookie) => {
    const res = await fetch(`${origin}/_luxel/view/${view}`, { headers: { ...META, ...(cookie ? { Cookie: cookie } : {}) } });
    return { ...(await res.json()), csrf: res.headers.get('x-luxel-csrf') };
  };
  const form = await stateOf('login');
  const signed = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...META, Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', index('login', 'sign.in'), form.stateVersion, ['demo', 'demo-password']]),
  });
  const cookie = signed.headers.getSetCookie()[0].split(';')[0];
  const post = async (version) => {
    const state = await stateOf('contacts', cookie);
    const body = [PROTOCOL_VERSION, 'contacts', index('contacts', 'add'), newId(), ...(version === undefined ? [] : [version]), ['Ada', 'ada@example.com']];
    const res = await fetch(`${origin}/_luxel/event`, { method: 'POST', headers: { ...META, Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', Avt: state.viewToken, 'X-CSRF-Token': state.csrf }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json(), version: state.stateVersion };
  };
  const count = async () => /(\d+) contacts? · page/.exec(await (await fetch(`${origin}/`, { headers: { Cookie: cookie } })).text())?.[1] ?? '0';
  for (const bad of [undefined, -1, 1.5, '0', null]) {
    const answer = await post(bad);
    assert.equal(answer.status, 400, `${String(bad)}: ${JSON.stringify(answer.json)}`);
    assert.equal(answer.json.e, 'VALIDATION');
  }
  assert.equal(await count(), '0', 'nothing added');
  const { version } = await post(-1);
  const ok = await post(version);
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(await count(), '1');
});

test('P4 (c) a FUTURE version (memory store, blind review finding 1): two users at 4 on the shared counter at 3 are both STATE_CONFLICT carrying 3 and nothing runs; one write above the current version too; control: at 3 it is applied', async () => {
  const { data, make } = sharedCounter({ lockScope: 'view' });
  const adapter = make().adapters[0];
  const both = await Promise.all([adapter.handleEvent(session('u1'), ev('bump', 4)), adapter.handleEvent(session('u2'), ev('bump', 4))]);
  for (const r of both) assert.ok(!r.ok && r.code === 'STATE_CONFLICT' && r.stateVersion === 3 && r.recovery === 'refresh', JSON.stringify(both));
  const single = await adapter.handleEvent(session('u1'), ev('bump', 7));
  assert.ok(!single.ok && single.code === 'STATE_CONFLICT' && single.stateVersion === 3, JSON.stringify(single));
  assert.deepEqual({ n: data.n, runs: data.runs }, { n: 0, runs: 0 });
  assert.ok((await adapter.handleEvent(session('u2'), ev('bump', 3))).ok);
  assert.deepEqual({ n: data.n, runs: data.runs, version: data.version }, { n: 1, runs: 1, version: 4 });
});
