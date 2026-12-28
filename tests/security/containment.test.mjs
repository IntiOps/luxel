// ADR-075 (graded containment, first delivery) on a real luxel-host, beside incident.test.mjs: the classic app with a
// containment list in its bindings. What an operator's entry does to a running host (read-only, one event, one view),
// what it leaves working, that a release needs no restart, the stale ceiling of Amendment 2 (writes refused,
// /healthz at 200 with `controls: stale`), the role check at start (LUXEL-S066), the settings, the command's refusals
// and what the host's lines carry. The exact order of each check is in critical/containment.test.mjs; three nodes on
// PostgreSQL, the roles, the audit and the confirmations are in tests/cluster/containment.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { CLI, classicApp, ROOT, templateApp } from '../helpers/template-app.mjs';

const TEXT = 'Esta acción no está disponible temporalmente.';
const K1 = `k1:${Buffer.alloc(32, 21).toString('base64')}`;
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const POLL = 100;
const by = { actor: 'test-operator', ref: 'INC-TEST' };
let app;
let bindings;
let manifest;

before(async () => {
  app = classicApp({ build: false });
  // The app's bindings gain a containment list and a revocation list whose reads a test can fail, and whose
  // `writable` answer a test sets. `LUXEL_TEST_NO_WRITABLE=1`: a list that cannot answer the question at all.
  // `control.initialized` / `LUXEL_TEST_UNINITIALIZED=1`: a list whose storage does not exist (Amendment 3, A3.2).
  appendFileSync(
    join(app.dir, 'server', 'bindings.mjs'),
    `
import { createMemoryContainmentList, createMemoryRevocationList } from '@luxel-framework/gateway';
export const control = { failContainment: false, failRevocations: false, writable: false, initialized: true, reads: 0 };
const memoryContainment = createMemoryContainmentList();
const { writable: _writable, ...withoutWritable } = memoryContainment;
export const containment = {
  ...(process.env.LUXEL_TEST_NO_WRITABLE ? withoutWritable : { ...memoryContainment, writable: async () => control.writable }),
  initialized: async () => control.initialized && !process.env.LUXEL_TEST_UNINITIALIZED,
  read: () => {
    control.reads += 1;
    return control.failContainment ? Promise.reject(new Error('the store is down')) : memoryContainment.read();
  },
};
const memoryRevocations = createMemoryRevocationList();
export const revocations = { ...memoryRevocations, list: () => (control.failRevocations ? Promise.reject(new Error('the store is down')) : memoryRevocations.list()) };
export { contactOps as testContacts } from './contacts.mjs';
`,
  );
  const built = spawnSync(process.execPath, [CLI, 'build'], { cwd: app.dir, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  bindings = await import(pathToFileURL(join(app.dir, 'server', 'bindings.mjs')).href);
  manifest = JSON.parse(readFileSync(join(app.dir, 'manifests', 'contacts.json'), 'utf8'));
  process.env.LUXEL_GATEWAY_LOG = '0';
});
after(() => app?.remove());

const ENV = { LUXEL_VIEW_KEYS: K1, LUXEL_REVOCATION_POLL_MS: String(POLL), LUXEL_CONTROL_STALE_MAX_MS: '400' };
async function withEnv(env, run) {
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await run();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
async function withHost(env, run) {
  return withEnv({ ...ENV, ...env }, async () => {
    const host = await startHost(join(app.dir, 'luxel.config.json'), 0);
    try {
      return await run(`http://127.0.0.1:${host.port}`);
    } finally {
      await host.close();
      await bindings.containment.release('all', by);
      Object.assign(bindings.control, { failContainment: false, failRevocations: false, writable: false, initialized: true });
    }
  });
}
/** The host's own lines (jsonLogger writes them to this process), recorded while `run` runs; everything is still written. */
async function recording(run) {
  const lines = [];
  const originals = { out: process.stdout.write, err: process.stderr.write };
  const tap = (original, stream) =>
    function write(chunk, ...rest) {
      for (const line of String(chunk).split('\n')) {
        if (!line.startsWith('{"ts":')) continue;
        try {
          lines.push(JSON.parse(line));
        } catch {}
      }
      return original.call(stream, chunk, ...rest);
    };
  process.stdout.write = tap(originals.out, process.stdout);
  process.stderr.write = tap(originals.err, process.stderr);
  try {
    await run(lines);
  } finally {
    process.stdout.write = originals.out;
    process.stderr.write = originals.err;
  }
  return lines;
}
const poll = (times = 3) => new Promise((done) => setTimeout(done, POLL * times));

async function signIn(origin) {
  const form = await (await fetch(`${origin}/_luxel/view/login`, { headers: meta })).json();
  const res = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'demo-password']]),
  });
  return { status: res.status, body: await res.text(), cookie: res.headers.getSetCookie()[0]?.split(';')[0] };
}
async function contacts(origin, cookie) {
  const res = await fetch(`${origin}/_luxel/view/contacts`, { headers: { ...meta, Cookie: cookie } });
  const text = await res.text();
  return { status: res.status, text, state: res.status === 200 ? JSON.parse(text) : null, csrf: res.headers.get('x-luxel-csrf') };
}
const indexOf = (name) => manifest.events.findIndex((e) => e.event === name);
const eventId = () => randomBytes(16).toString('base64url');
async function send(origin, cookie, s, body) {
  const res = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...meta, Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', Avt: s.state.viewToken, 'X-CSRF-Token': s.csrf },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: text.startsWith('{') ? JSON.parse(text) : null, retryAfter: res.headers.get('retry-after') };
}
const add = (origin, cookie, s, name, id = eventId()) => send(origin, cookie, s, [PROTOCOL_VERSION, 'contacts', indexOf('contact.add'), id, s.state.stateVersion, [name, `${name}@example.com`]]);
const page = (origin, cookie, s) => send(origin, cookie, s, [PROTOCOL_VERSION, 'contacts', indexOf('contacts.page'), s.state.stateVersion, [], 'p1']);
const stored = () => bindings.testContacts.page('u-demo', 1, 50).total;
const refused = (r, name) => {
  assert.equal(r.status, 403, `${name}: ${r.text}`);
  assert.deepEqual(r.json, { e: 'CONTAINED', m: TEXT, r: 'retry' }, name);
  assert.equal(r.retryAfter, null, `${name}: no Retry-After`);
};
/** A page with everything that changes per request masked (tokens, nonces, ids of 16 or more characters). */
const masked = (html) => html.replace(/[A-Za-z0-9_+/=.-]{16,}/g, '~');
const healthz = async (origin) => {
  const res = await fetch(`${origin}/healthz`);
  return { status: res.status, text: await res.text() };
};

test('C-1 read-only on a host: no declared write reaches its handler; the page, the state and the reads of the same view answer as before; a release needs no restart', async () => {
  await withHost({}, async (origin) => {
    const { cookie } = await signIn(origin);
    const held = await contacts(origin, cookie);
    assert.equal((await add(origin, cookie, held, 'before')).status, 200);
    const s = await contacts(origin, cookie);
    const before = { page: await (await fetch(`${origin}/dom/contacts`, { headers: { Cookie: cookie } })).text(), read: await page(origin, cookie, s), total: stored() };
    const lines = await recording(async () => {
      const entry = await bindings.containment.contain({ level: 'read-only' }, by);
      await poll();
      const id = eventId();
      refused(await add(origin, cookie, s, 'during', id), 'a declared write under read-only');
      refused(await send(origin, cookie, s, [PROTOCOL_VERSION, 'contacts', indexOf('contact.remove'), eventId(), s.state.stateVersion, [], 'c000000000000']), 'another declared write');
      assert.equal(stored(), before.total, 'nothing was written');
      const during = { page: await fetch(`${origin}/dom/contacts`, { headers: { Cookie: cookie } }), read: await page(origin, cookie, s), state: await contacts(origin, cookie) };
      assert.equal(during.page.status, 200);
      assert.equal(masked(await during.page.text()), masked(before.page), 'the page of the same view is the same');
      assert.equal(during.read.status, 200);
      assert.equal(during.read.text, before.read.text, 'a read of the same view answers the same bytes');
      assert.equal(during.state.status, 200);
      assert.deepEqual(during.state.state.zones, s.state.zones);
      // C-22 (A3.1): containment goes by the declaration. This app declares its sign-in `effect: 'read'`, so
      // read-only does not keep anyone out.
      assert.equal((await signIn(origin)).status, 200, 'a sign-in the contract declares a read still works under read-only');
      // Release: the same event id that was refused runs now, once, on the same process.
      const released = await bindings.containment.release(entry.entry, by);
      assert.equal(released.length, 1);
      await poll();
      const fresh = await contacts(origin, cookie);
      assert.equal((await add(origin, cookie, fresh, 'during', id)).status, 200, 'the refused event id runs after release');
      assert.equal(stored(), before.total + 1, 'exactly once');
      assert.equal((await add(origin, cookie, await contacts(origin, cookie), 'during', id)).json?.e === 'CONTAINED', false);
      assert.equal(stored(), before.total + 1, 'the same event id again does not run twice');
    });
    // C-12: a node's lines carry the entry id and no target, view, event, user or actor value.
    const mine = lines.filter((l) => l.msg === 'luxel.containment');
    assert.deepEqual(mine.map((l) => l.reason), ['containment-applied', 'containment-released']);
    for (const line of mine) {
      assert.match(line.entry, /^c-[0-9a-f]{12}$/);
      // A3.6: the entry's level is the field `control`; `level` is the line's severity, as on every other line.
      assert.equal(line.control, 'read-only');
      assert.equal(line.level, 'warn');
    }
    const text = lines.filter((l) => /containment|control/.test(l.msg)).map((l) => JSON.stringify(l)).join('\n');
    for (const value of ['contacts', 'contact.add', 'u-demo', 'demo', 'test-operator', 'INC-TEST']) assert.equal(text.includes(value), false, `no line carries "${value}"`);
  });
});

test('A3.1 / C-22 on a host: the sign-in event contained refuses the sign-in in the static form and spends no token; the sign-in page, the sessions that exist and their writes continue; a release needs no restart; the command accepts the name', async () => {
  await withHost({}, async (origin) => {
    const { cookie } = await signIn(origin);
    assert.ok(cookie, 'signed in before the entry');
    const s = await contacts(origin, cookie);
    const form = await (await fetch(`${origin}/_luxel/view/login`, { headers: meta })).json();
    // The classic fixture's sign-in: a static public view's form, declared `publicEvent({ effect: 'read' })`.
    const attempt = async () => {
      const res = await fetch(`${origin}/_luxel/event`, {
        method: 'POST',
        headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken },
        body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'demo-password']]),
      });
      const text = await res.text();
      return { status: res.status, text, json: text.startsWith('{') ? JSON.parse(text) : null, retryAfter: res.headers.get('retry-after'), cookies: res.headers.getSetCookie() };
    };
    const entry = await bindings.containment.contain({ level: 'event', view: 'login', event: 'session.login' }, by);
    await poll();
    const first = await attempt();
    refused(first, 'the sign-in, sent as the static form');
    assert.deepEqual(first.cookies, [], 'no session is opened');
    refused(await attempt(), 'again with the same form token: it was not spent');
    // The entry names the event: the sign-in page and its state are still served.
    assert.equal((await fetch(`${origin}/dom/login`)).status, 200);
    assert.equal((await fetch(`${origin}/_luxel/view/login`, { headers: meta })).status, 200);
    // The session that exists keeps reading and writing.
    assert.equal((await contacts(origin, cookie)).status, 200);
    assert.equal((await page(origin, cookie, s)).status, 200);
    assert.equal((await add(origin, cookie, await contacts(origin, cookie), 'still-in')).status, 200, 'a session that exists keeps writing');
    // Release: the same form token signs in, on the same process.
    assert.equal((await bindings.containment.release(entry.entry, by)).length, 1);
    await poll();
    const after = await attempt();
    assert.equal(after.status, 200, `the SAME form token after the release: ${after.text}`);
    assert.equal(after.cookies.length > 0, true, 'and the session is opened');
  });
  // The route an operator takes: the command accepts the name, because the build declares it.
  const run = spawnSync(process.execPath, [CLI, 'contain', 'event', 'login', 'session.login', '--actor', 'ana', '--json', '--wait', '0'], { cwd: app.dir, encoding: 'utf8', timeout: 30_000, env: { PATH: process.env.PATH } });
  assert.notEqual(run.stdout, '', run.stderr);
  const out = JSON.parse(run.stdout);
  assert.match(out.entry, /^c-[0-9a-f]{12}$/);
  assert.deepEqual({ level: out.level, target: out.target }, { level: 'event', target: 'login session.login' });
});

test('C-2 / C-3 on a host: one event off leaves the view\'s other events; one view off refuses its page, state and events and leaves the other view', async () => {
  await withHost({}, async (origin) => {
    const { cookie } = await signIn(origin);
    const s = await contacts(origin, cookie);
    const total = stored();
    await bindings.containment.contain({ level: 'event', view: 'contacts', event: 'contact.add' }, by);
    await poll();
    refused(await add(origin, cookie, s, 'off'), 'the contained event');
    assert.equal((await page(origin, cookie, s)).status, 200, 'another event of the same view');
    assert.equal((await fetch(`${origin}/dom/contacts`, { headers: { Cookie: cookie } })).status, 200, 'the page');
    assert.equal(stored(), total);
    await bindings.containment.release('all', by);
    await bindings.containment.contain({ level: 'view', view: 'contacts' }, by);
    await poll();
    const pageRes = await fetch(`${origin}/dom/contacts`, { headers: { Cookie: cookie } });
    assert.equal(pageRes.status, 403);
    assert.match(pageRes.headers.get('content-type'), /^text\/plain/);
    assert.equal(pageRes.headers.get('cache-control'), 'no-store');
    assert.equal(await pageRes.text(), TEXT, 'a fixed plain-text refusal');
    const state = await contacts(origin, cookie);
    assert.equal(state.status, 403);
    assert.deepEqual(JSON.parse(state.text), { e: 'CONTAINED', m: TEXT, r: 'retry' });
    refused(await page(origin, cookie, s), 'a read of the contained view');
    refused(await add(origin, cookie, s, 'off'), 'a write of the contained view');
    // C-7 on the page: a visitor without a session is sent to sign in, as today; the refusal tells them nothing.
    const visitor = await fetch(`${origin}/dom/contacts`, { redirect: 'manual' });
    assert.equal(visitor.status, 302);
    // The other view answers: its static page, its form token and a sign-in.
    assert.equal((await fetch(`${origin}/dom/login`)).status, 200);
    assert.equal((await signIn(origin)).status, 200);
    // A static view contained: its page (the same bytes for everyone) is refused too.
    await bindings.containment.contain({ level: 'view', view: 'login' }, by);
    await poll();
    const login = await fetch(`${origin}/dom/login`);
    assert.equal(login.status, 403);
    assert.equal(await login.text(), TEXT);
    await bindings.containment.release('all', by);
    await poll();
    assert.equal((await contacts(origin, cookie)).status, 200, 'released: the view answers again, same process');
    assert.equal((await fetch(`${origin}/dom/login`)).status, 200);
  });
});

test('C-24 / C-15 /healthz carries `controls` and nothing else about containment: the same body with no entry, with one and with 256; always 200', async () => {
  await withHost({}, async (origin) => {
    const none = await healthz(origin);
    assert.equal(none.status, 200);
    assert.equal(JSON.parse(none.text).controls, 'ok');
    assert.deepEqual(Object.keys(JSON.parse(none.text)).sort(), ['controls', 'provenance', 'status']);
    await bindings.containment.contain({ level: 'read-only' }, by);
    await poll();
    assert.deepEqual(await healthz(origin), none, 'one entry');
    for (let i = 0; i < 255; i += 1) await bindings.containment.contain({ level: 'view', view: `v-${i}` }, by);
    await poll();
    assert.deepEqual(await healthz(origin), none, '256 entries');
    await assert.rejects(bindings.containment.contain({ level: 'view', view: 'one-too-many' }, by), /256/);
  });
});

test('C-10 / C-15 / C-16 the stale ceiling on a host: `controls: stale` at 200 from the first failed read; past the ceiling writes are refused and reads, state and pages continue; the first good read lifts it', async () => {
  for (const list of ['failContainment', 'failRevocations']) {
    await withHost({}, async (origin) => {
      const { cookie } = await signIn(origin);
      const s = await contacts(origin, cookie);
      const total = stored();
      const lines = await recording(async () => {
        const failedAt = performance.now();
        bindings.control[list] = true;
        await poll(2);
        const early = await healthz(origin);
        assert.equal(early.status, 200, list);
        assert.equal(JSON.parse(early.text).controls, 'stale', `${list}: stale before the ceiling`);
        assert.equal((await add(origin, cookie, s, 'early')).status, 200, `${list}: before the ceiling a write is accepted`);
        let refusedAt = 0;
        let fresh = await contacts(origin, cookie);
        for (let i = 0; i < 40 && !refusedAt; i += 1) {
          const r = await add(origin, cookie, fresh, `w${i}`);
          if (r.status === 403) {
            refused(r, `${list}: a write past the ceiling`);
            refusedAt = performance.now();
          } else {
            fresh = await contacts(origin, cookie);
            await new Promise((d) => setTimeout(d, 25));
          }
        }
        assert.ok(refusedAt, `${list}: writes are refused past the ceiling`);
        const elapsed = refusedAt - failedAt;
        assert.ok(elapsed >= 400 && elapsed < 400 + 6 * POLL, `${list}: first refused write ${Math.round(elapsed)} ms after the first failed read (ceiling 400 ms)`);
        const written = stored();
        refused(await add(origin, cookie, fresh, 'late'), list);
        assert.equal(stored(), written);
        const past = await healthz(origin);
        assert.equal(past.status, 200, `${list}: /healthz stays 200 past the ceiling`);
        assert.equal(JSON.parse(past.text).controls, 'stale');
        assert.equal(JSON.parse(past.text).status, 'ok');
        assert.equal((await page(origin, cookie, fresh)).status, 200, `${list}: reads continue`);
        assert.equal((await contacts(origin, cookie)).status, 200, `${list}: state continues`);
        assert.equal((await fetch(`${origin}/dom/contacts`, { headers: { Cookie: cookie } })).status, 200, `${list}: pages continue`);
        bindings.control[list] = false;
        await poll();
        assert.equal(JSON.parse((await healthz(origin)).text).controls, 'ok');
        assert.equal((await add(origin, cookie, await contacts(origin, cookie), 'after')).status, 200, `${list}: writes are accepted again`);
        assert.ok(stored() > total);
      });
      const name = list === 'failContainment' ? 'containment' : 'revocations';
      const reasons = lines.filter((l) => l.msg === 'luxel.control.list' && l.list === name).map((l) => `${l.level} ${l.reason}`);
      assert.deepEqual(reasons, ['warn list-unreadable', 'error list-stale-ceiling', 'info list-readable'], name);
    });
  }
});

test('C-17 the role check at start: in production a list the host can write, or one that cannot answer, refuses the start (LUXEL-S066); in development it starts and warns', async () => {
  const production = { LUXEL_ENV: 'production', LUXEL_HOSTS: 'localhost,127.0.0.1', LUXEL_PROVENANCE_LEVEL: 'off', LUXEL_PROVENANCE_FORCE_OFF: '1', LUXEL_CONTROL_STALE_MAX_MS: '300000' };
  const start = (env) => withEnv({ ...ENV, ...env }, async () => {
    const host = await startHost(join(app.dir, 'luxel.config.json'), 0);
    await host.close();
  });
  bindings.control.writable = true;
  try {
    await assert.rejects(start(production), (error) => {
      assert.equal(error.code, 'LUXEL-S066');
      assert.equal(error.message, 'LUXEL-S066 (containment-writable)', 'the code and its name, no value');
      return true;
    });
    const lines = await recording(() => start({ LUXEL_ENV: 'development' }));
    assert.ok(lines.some((l) => l.msg === 'luxel.control.list' && l.reason === 'list-writable' && l.level === 'warn'), 'development: the warning');
  } finally {
    bindings.control.writable = false;
  }
  await start(production);
  // A list that does not implement the question: the host cannot show what it was asked to show.
  const child = spawnSync(process.execPath, [join(app.dir, 'node_modules/@luxel-framework/gateway/dist/src/cli.js'), 'luxel.config.json'], {
    cwd: app.dir, encoding: 'utf8', timeout: 20_000, env: { PATH: process.env.PATH, PORT: '0', ...ENV, ...production, LUXEL_TEST_NO_WRITABLE: '1', LUXEL_GATEWAY_LOG: '0' },
  });
  assert.equal(child.status, 1);
  assert.equal(child.stderr, 'luxel-host: not starting: LUXEL-S066 (containment-writable); see docs/guide/reference/start-up-codes.md\n');
});

test('A3.2 / C-17 a list whose storage does not exist: the host does not start, in production or outside it, with LUXEL-S067, whose name gives the command; the list is not read; a list that cannot say is read as before', async () => {
  const production = { LUXEL_ENV: 'production', LUXEL_HOSTS: 'localhost,127.0.0.1', LUXEL_PROVENANCE_LEVEL: 'off', LUXEL_PROVENANCE_FORCE_OFF: '1', LUXEL_CONTROL_STALE_MAX_MS: '300000' };
  const start = (env) => withEnv({ ...ENV, ...env }, async () => {
    const host = await startHost(join(app.dir, 'luxel.config.json'), 0);
    await host.close();
  });
  const NAME = 'LUXEL-S067 (containment-tables-missing-run-luxel-contain-init)';
  bindings.control.initialized = false;
  const reads = bindings.control.reads;
  try {
    for (const env of [production, { LUXEL_ENV: 'development' }, {}]) {
      await assert.rejects(start(env), (error) => {
        assert.equal(error.code, 'LUXEL-S067');
        assert.equal(error.message, NAME, 'the code and its name, no value');
        return true;
      });
    }
    assert.equal(bindings.control.reads, reads, 'a list that says its storage does not exist is not read');
  } finally {
    bindings.control.initialized = true;
  }
  await start(production);
  // What a failed start prints: one line, and it names the command.
  const child = spawnSync(process.execPath, [join(app.dir, 'node_modules/@luxel-framework/gateway/dist/src/cli.js'), 'luxel.config.json'], {
    cwd: app.dir, encoding: 'utf8', timeout: 20_000, env: { PATH: process.env.PATH, PORT: '0', ...ENV, LUXEL_TEST_UNINITIALIZED: '1', LUXEL_GATEWAY_LOG: '0' },
  });
  assert.equal(child.status, 1);
  assert.equal(child.stderr, `luxel-host: not starting: ${NAME}; see docs/guide/reference/start-up-codes.md\n`);
  assert.match(child.stderr, /luxel-contain-init/);
  // A list that does not implement the question is read directly, as before.
  const ask = bindings.containment.initialized;
  delete bindings.containment.initialized;
  try {
    const before = bindings.control.reads;
    await start({});
    assert.ok(bindings.control.reads > before);
  } finally {
    bindings.containment.initialized = ask;
  }
});

test('C-16 / A2.3 the setting: a ceiling below two polls is refused anywhere; 0 is refused in production and means no ceiling elsewhere', async () => {
  const refusal = async (env) => {
    try {
      await withEnv({ ...ENV, ...env }, async () => (await startHost(join(app.dir, 'luxel.config.json'), 0)).close());
      return 'started';
    } catch (error) {
      return error.message;
    }
  };
  const production = { LUXEL_ENV: 'production', LUXEL_HOSTS: 'localhost', LUXEL_PROVENANCE_LEVEL: 'off', LUXEL_PROVENANCE_FORCE_OFF: '1' };
  assert.equal(await refusal({ LUXEL_CONTROL_STALE_MAX_MS: '199' }), 'LUXEL-S001 (env-invalid) var=LUXEL_CONTROL_STALE_MAX_MS', 'below twice the poll');
  assert.equal(await refusal({ LUXEL_CONTROL_STALE_MAX_MS: 'soon' }), 'LUXEL-S001 (env-invalid) var=LUXEL_CONTROL_STALE_MAX_MS');
  assert.equal(await refusal({ LUXEL_CONTROL_STALE_MAX_MS: '200' }), 'started');
  assert.equal(await refusal({ ...production, LUXEL_CONTROL_STALE_MAX_MS: '0' }), 'LUXEL-S001 (env-invalid) var=LUXEL_CONTROL_STALE_MAX_MS', '0 in production');
  assert.equal(await refusal({ ...production, LUXEL_CONTROL_STALE_MAX_MS: undefined, LUXEL_REVOCATION_POLL_MS: undefined }), 'started', 'the default (300 000) with the default poll');
  // Outside production 0 means no ceiling: a list unreadable for many polls never refuses a write.
  await withHost({ LUXEL_CONTROL_STALE_MAX_MS: '0' }, async (origin) => {
    const { cookie } = await signIn(origin);
    bindings.control.failContainment = true;
    await poll(8);
    assert.equal(JSON.parse((await healthz(origin)).text).controls, 'stale');
    assert.equal((await add(origin, cookie, await contacts(origin, cookie), 'no-ceiling')).status, 200);
  });
});

test('C-19 / C-20 / C-2 / C-11 the command: without --actor it changes nothing and exits non-zero; an undeclared name is refused unless --any-build; a reserved name and a malformed target are refused always; with no node seen it is written, not confirmed (exit 5)', async () => {
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: app.dir, encoding: 'utf8', timeout: 30_000, env: { PATH: process.env.PATH } });
  for (const args of [['contain', 'read-only'], ['contain', 'view', 'contacts'], ['release', '--all'], ['release', 'c-0123456789ab']]) {
    const run = cli(...args);
    assert.notEqual(run.status, 0, args.join(' '));
    assert.match(run.stderr, /--actor/, args.join(' '));
    assert.equal(run.stdout, '');
  }
  for (const args of [['contain', 'user', 'u-1', '--actor', 'a'], ['contain', 'sessions', '--actor', 'a']]) {
    const later = cli(...args);
    assert.notEqual(later.status, 0, 'a level of a later delivery is not a command of this one');
  }
  const unknown = cli('contain', 'view', 'no-such-view', '--actor', 'ana');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /does not declare/);
  const unknownEvent = cli('contain', 'event', 'contacts', 'contact.nothing', '--actor', 'ana');
  assert.equal(unknownEvent.status, 1);
  // A3.8: a reserved name is refused by the command, declared or not, with or without --any-build.
  for (const extra of [[], ['--any-build']]) {
    const reserved = cli('contain', 'event', 'contacts', 'luxel.load', '--actor', 'ana', '--json', '--wait', '0', ...extra);
    assert.equal(reserved.status, 1, `a reserved name ${extra.join(' ')}: ${reserved.stdout} ${reserved.stderr}`);
    assert.equal(reserved.stdout, '', 'nothing was written');
    assert.match(reserved.stderr, /luxel\.load is a reserved name/);
    assert.match(reserved.stderr, /luxel contain view/, 'the message names what refuses a view\'s load');
  }
  // A3.9: a malformed target is refused before anything is written, also for another build's names.
  for (const target of [['view', 'Bad_View'], ['view', 'UPPER'], ['view', 'a'.repeat(64)], ['view', '9lives'], ['event', 'contacts', 'Contact.Add'], ['event', 'contacts', 'contact add'], ['event', 'con_tacts', 'contact.add'], ['event', 'contacts', 'a.b.c.d.e.f']]) {
    const bad = cli('contain', ...target, '--actor', 'ana', '--any-build', '--json', '--wait', '0');
    assert.equal(bad.status, 1, `${target.join(' ')}: ${bad.stdout} ${bad.stderr}`);
    assert.equal(bad.stdout, '', `${target.join(' ')}: nothing was written`);
    assert.match(bad.stderr, /a view id is lowercase|an event name is lowercase/, target.join(' '));
  }
  // The memory list lives in the command's own process: the change is written there and reported; no node sees it.
  // A3.7: written, and with no node seen the exit is 5 ("written, not confirmed"), never 0.
  const ok = cli('contain', 'event', 'contacts', 'contact.add', '--actor', 'ana', '--ref', 'INC-9', '--for', '30m', '--json', '--wait', '0');
  assert.equal(ok.status, 5, ok.stderr);
  assert.match(ok.stderr, /written, not confirmed/);
  const out = JSON.parse(ok.stdout);
  assert.match(out.entry, /^c-[0-9a-f]{12}$/);
  assert.deepEqual({ level: out.level, target: out.target, store: out.store, active: out.active }, { level: 'event', target: 'contacts contact.add', store: 'memory', active: 1 });
  assert.equal(out.expiresAt - out.at, 30 * 60_000);
  assert.deepEqual(out.nodes, { seen: 0, applied: 0, pending: 0, unknown: 0, missing: 0 });
  const any = cli('contain', 'view', 'no-such-view', '--actor', 'ana', '--any-build', '--json', '--wait', '0', '--nodes', '3');
  assert.equal(any.status, 5, 'three nodes expected, none seen: written, not confirmed (A3.7), not "not everywhere"');
  assert.match(any.stderr, /written, not confirmed/);
  assert.equal(JSON.parse(any.stdout).nodes.missing, 3);
  const text = cli('contain', 'view', 'contacts', '--actor', 'ana', '--wait', '0');
  assert.equal(text.status, 5);
  assert.match(text.stdout, /written to the memory list/, 'the change is reported as written');
  const nothing = cli('release', 'c-0123456789ab', '--actor', 'ana', '--wait', '0');
  assert.equal(nothing.status, 3, 'nothing to release');
  const list = cli('contain', '--list', '--json');
  assert.equal(list.status, 5, `no node seen: nothing confirms what is listed (A3.7): ${list.stderr}`);
  assert.deepEqual(JSON.parse(list.stdout).entries, []);
  assert.match(list.stderr, /no node was seen/);
});

test('C-3 / decision 2 on a host: the page of a dynamic surface is refused through its contract view, before its bindings produce anything; a release needs no restart', async (t) => {
  // The surface fixture of p02-stale-view.test.mjs (a surface `checked` whose contract is the view `surface-base`),
  // with a containment list in its bindings.
  const FIXTURE = join(ROOT, 'tests', 'fixtures', 'p02-stale-view');
  const project = templateApp({ build: false });
  t.after(project.remove);
  const edit = (file, from, to) => {
    const source = readFileSync(join(project.dir, file), 'utf8');
    assert.ok(source.includes(from), `fixture edit in ${file}: ${from}`);
    writeFileSync(join(project.dir, file), source.replace(from, to));
  };
  cpSync(join(FIXTURE, 'src'), join(project.dir, 'src'), { recursive: true });
  cpSync(join(FIXTURE, 'server'), join(project.dir, 'server'), { recursive: true });
  edit('server/bindings.mjs', 'export const scopes = {', 'export const scopes = {\n  pick: async (_tx, session, ids) => ownedPicks(session.userId, ids),');
  const file = join(project.dir, 'server', 'bindings.mjs');
  writeFileSync(
    file,
    `import { owned as ownedPicks } from './p02.mjs';
import { createMemoryContainmentList } from '@luxel-framework/gateway';
${readFileSync(file, 'utf8')}
export const containment = { ...createMemoryContainmentList(), writable: async () => false };
export const produced = { count: 0 };
export const records = new Map();
export const surfaceStore = {
  async put(entry, owner) { records.set(entry.viewId, { entry, owner }); },
  async get(id, owner) { const existing = records.get(id); return existing?.owner === owner ? existing.entry : null; },
};
export const surfaces = { async checked() {
  produced.count += 1;
  return { surface: 'checked', contract: 'surface-base', title: 'Checked', dataClass: 'internal', components: [
    { type: 'List', id: 'rows', bind: 'rows', maxItems: 1, event: 'surface.mark', label: 'Mark', status: 'result' },
    { type: 'Status', id: 'result' },
  ] };
} };
`,
  );
  edit('luxel.config.ts', 'defineConfig({', 'defineConfig({ surfaces: { checked: { title: "Checked", contract: "surface-base", loginView: "login" } }, views: { "surface-base": { loginView: "login" }, pollfill: { path: "/pollfill", loginView: "login", pollMs: 1000 } },');
  edit('luxel.config.ts', '  server: {', '  server: { contract: "server/contract.ts", events: "server/events.ts",');
  edit('luxel.config.ts', "allowedComponents: ['Text'", "allowedComponents: ['List', 'Text'");
  const built = spawnSync(process.execPath, [CLI, 'build'], { cwd: project.dir, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stdout + built.stderr);
  const own = await import(pathToFileURL(file).href);
  const records = await import(pathToFileURL(join(project.dir, 'server', 'p02.mjs')).href);
  records.scenario('u-demo', [['ca', 'Alpha'], ['cb', 'Bravo']]);
  records.select('u-demo', 'ca');
  const login = JSON.parse(readFileSync(join(project.dir, 'manifests', 'login.json'), 'utf8'));
  await withEnv(ENV, async () => {
    const host = await startHost(join(project.dir, 'luxel.config.json'), 0);
    try {
      const origin = `http://127.0.0.1:${host.port}`;
      const form = await (await fetch(`${origin}/_luxel/view/login`, { headers: meta })).json();
      const signed = await fetch(`${origin}/_luxel/event`, {
        method: 'POST',
        headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken },
        body: JSON.stringify([PROTOCOL_VERSION, 'login', login.events.findIndex((e) => e.event === 'sign.in'), form.stateVersion, ['demo', 'demo-password']]),
      });
      assert.equal(signed.status, 200, await signed.text());
      const cookie = signed.headers.getSetCookie()[0].split(';')[0];
      const surface = async () => {
        const res = await fetch(`${origin}/dom/checked`, { headers: { ...meta, Cookie: cookie }, redirect: 'manual' });
        return { status: res.status, text: await res.text(), type: res.headers.get('content-type') };
      };
      const open = await surface();
      assert.equal(open.status, 200, open.text.slice(0, 300));
      assert.equal(own.produced.count, 1, 'control: the page of the surface runs its binding');

      const entry = await own.containment.contain({ level: 'view', view: 'surface-base' }, by);
      await poll();
      const off = await surface();
      assert.equal(off.status, 403, 'the page of a surface whose contract view is contained');
      assert.equal(off.text, TEXT);
      assert.match(off.type, /^text\/plain/);
      assert.equal(own.produced.count, 1, 'the binding of the surface did not run');
      assert.equal(own.records.size, 1, 'no surface was stored');

      await own.containment.release(entry.entry, by);
      await poll();
      const again = await surface();
      assert.equal(again.status, 200, 'released: the same host serves the surface again');
      assert.equal(own.produced.count, 2);
    } finally {
      await host.close();
    }
  });
});
