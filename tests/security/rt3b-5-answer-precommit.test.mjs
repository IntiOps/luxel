import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkProject } from '@luxel-framework/check';
import { buildProject } from '@luxel-framework/compiler';
import { compileProjection, fillProjection } from '@luxel-framework/gateway';
import { checkEventAnswer, encodeEventRequest, PROTOCOL_VERSION, validateStaticManifest } from '@luxel-framework/protocol';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
import { createGateway, wireView } from '../../packages/gateway/dist/src/gateway.js';

// The probes' contacts fixture, reduced to its shared book, latest-contact summary and Add action.
// Exercise the real gateway with streams, without listening on a socket (as in m4-event-screen).
const viewId = 'contacts';
const event = 'add';
const manifest = {
  vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId, title: 'Contacts',
  requires: [], optional: [], trustDomain: 'self', dataClass: 'internal',
  zones: [
    { zoneId: 'summary', kind: 'text', label: 'Latest contact' },
    { zoneId: 'notice', kind: 'status', label: 'Notice' },
    { zoneId: 'add', kind: 'action', label: 'Add', action: { event, statusZone: 'notice' } },
  ],
  addresses: ['summary', 'notice', 'add'],
  events: [{ event, fields: [{ name: 'name', type: 'text' }] }],
  texts: ['Added {0}!', 'Contact saved.'],
};
const projection = compileProjection('<p data-s="0">No contacts.</p>', {
  viewId, slots: [{ i: 0, zone: 'summary', kind: 'text' }],
});
const internal = { e: 'INTERNAL', m: 'Error interno.', r: 'none' };
const refresh = { e: 'INTERNAL', m: 'The change may have been saved. Reload the page.', r: 'refresh' };
const validation = { e: 'VALIDATION', m: 'Mensaje inválido ($[5][0]).', r: 'none' };
const rejectedInputs = ['Eve<', 'a<b', 'x<!', 'y</', 'z<?', '<', 'x'.repeat(513)];

function fixture({ rollback = true, latest, refusal, maxLength, rows = false, insert = false, loadWrites, normalizeInputs } = {}) {
  let names = [];
  let audit = [];
  let calls = 0;
  let loads = 0;
  let dispatches = 0;
  let readOnly = false;
  const store = createMemoryEventStore(rollback ? { snapshot: () => {
    const saved = [...names];
    const savedAudit = [...audit];
    return () => { names = saved; audit = savedAudit; };
  } } : {});
  if (loadWrites === 'read-only') {
    const discard = store.discardEffects;
    store.discardEffects = async (tx, work) => {
      readOnly = true;
      try { return await discard(tx, work); } finally { readOnly = false; }
    };
  }
  const version = () => 1 + names.length;
  const sessions = Object.fromEntries(['eve', 'bob', 'carol'].map((userId) => [userId, {
    id: `session-${userId}`, userId, csrfToken: `csrf-${userId}`, roles: [userId === 'eve' ? 'writer' : 'reader'],
  }]));
  const summary = { summary: { kind: 'text', bind: 'summary' } };
  const column = { name: 'name', input: 'text', maxLength, required: true };
  const field = rows ? { name: 'names', type: 'rows' } : { name: 'name', type: 'text' };
  const collectionZone = { zoneId: 'names', kind: 'collection', label: 'Names', collection: { itemKind: 'text', maxItems: 8 } };
  const book = {
    ...manifest,
    zones: [
      ...manifest.zones,
      ...(rows || insert ? [{ ...collectionZone, collection: {
        ...collectionZone.collection,
        ...(rows ? { row: { inputs: [{ inputType: 'text', maxLength }] } } : {}),
      } }] : []),
      ...(maxLength !== undefined && !rows ? [{ zoneId: 'name', kind: 'input', input: { inputType: 'text', maxLength } }] : []),
    ],
    addresses: [...manifest.addresses, ...(rows || insert ? ['names'] : [])],
    events: [{ event, fields: [field] }],
  };
  const messages = { added: 0, saved: 1 };
  const directory = { ...manifest, viewId: 'directory', zones: manifest.zones.slice(0, 1), addresses: ['summary'], events: [] };
  const manifests = { [viewId]: book, directory };
  const { adapters, surface } = createAdapterFactory({
    contract: {
      [viewId]: { subject: 'none',
        lockScope: 'view', zones: { ...summary, ...(insert ? { names: { kind: 'collection', bind: 'names', itemKey: 'key', itemText: 'text' } } : {}) }, messages,
        events: { [event]: { fields: [rows ? { ...field, columns: [column] } : { ...field, ...column }], policy: { target: 'own', public: true } } },
      },
      ...(latest ? { directory: { zones: summary, messages, load: { roles: ['reader'] }, events: {} } } : {}),
    },
    manifest: (id) => manifests[id], store, formatMoney: String,
    definitions: [
      defineLoad(viewRef(viewId), (ctx) => {
        loads += 1;
        if (readOnly) throw new Error('the audit insert needs a writable transaction');
        if (loadWrites) audit.push(version());
        return ctx.snapshot(version(), {
          summary: latest && names.length && ctx.session.roles.includes('reader') ? latest(ctx, names.at(-1)) : `Contacts: ${names.length}`,
          ...(insert ? { names: names.map((text, index) => ({ key: `n${index + 1}`, text })) } : {}),
        });
      }),
      ...(latest ? [defineLoad(viewRef('directory'), (ctx) => ctx.snapshot(version(), {
        summary: names.length ? latest(ctx, names.at(-1)) : `Contacts: ${names.length}`,
      }))] : []),
      defineEvent(eventRef(viewId, event), (input, ctx) => {
        const name = rows ? input.names[0].name : input.name;
        calls += 1;
        names.push(name);
        if (refusal && name === 'refuse') return ctx.reject('VALIDATION', refusal(ctx));
        if (insert) return ctx.insert('names', `n${names.length}`, { text: name }, '');
        if (name === 'MISSING-ARGUMENT') return ctx.success('added');
        if (name === 'ECHO-B64') return ctx.success('added', name, 'unused');
        return latest ? ctx.success('saved') : ctx.success('added', name);
      }, { lock: version }),
    ],
  });
  const adapter = adapters.find((candidate) => candidate.viewId === viewId);
  const handleEvent = adapter.handleEvent;
  adapter.handleEvent = (...args) => { dispatches += 1; return handleEvent(...args); };
  const gateway = createGateway({
    views: adapters, manifests: (id) => manifests[id], resolveSession: (cookie) => sessions[cookie?.slice(4)],
    viewKeys: [{ kid: 'test', secret: Buffer.alloc(32, 5) }], logger() {}, normalizeInputs,
  });
  if (latest) {
    const manifest = { ...directory, viewId: 'directory-surface' };
    gateway.register(surface({ viewId: manifest.viewId, contractView: 'directory', zones: summary, manifest }), manifest);
  }

  function request(user, path, body, headers = {}) {
    const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
      url: path, method: body ? 'POST' : 'GET', socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: 'localhost', origin: 'http://localhost', cookie: `sid=${user}`, 'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', ...headers,
      },
    });
    return new Promise((resolve) => {
      const res = Object.assign(new EventEmitter(), {
        req, headersSent: false,
        writeHead(status) { this.headersSent = true; this.status = status; return this; },
        end(payload) { resolve({ status: this.status, body: JSON.parse(String(payload)) }); return this; },
      });
      assert.equal(gateway.handle(req, res), true);
    });
  }

  const payload = (name) => rows ? { names: [['n1', name]] } : { name };
  return {
    names: () => [...names], calls: () => calls, claims: store.claims,
    loads: () => loads, audit: () => [...audit], dispatches: () => dispatches,
    state: (user, id = viewId) => request(user, `/_luxel/view/${id}`),
    async page(user, id = viewId) {
      // The filled page uses precisely this gateway loader, then projects the same state.
      const session = sessions[user];
      const { fill, ...state } = await gateway.viewState(session, id);
      return fillProjection({ ...projection, viewId: id }, state, session.csrfToken, 'luxel-resume', fill);
    },
    send(user, state, name, eventId = randomUUID()) {
      return request(user, '/_luxel/event', encodeEventRequest(book, { event, eventId, stateVersion: state.stateVersion, payload: payload(name) }), {
        'content-type': 'application/json', 'x-csrf-token': sessions[user].csrfToken, avt: state.viewToken,
      });
    },
    direct(user, state, name) {
      return handleEvent(sessions[user], { event, eventId: randomUUID(), stateVersion: state.stateVersion, payload: payload(name) });
    },
  };
}

async function current(app, user) {
  const state = await app.state(user);
  assert.equal(state.status, 200);
  assert.equal(state.body.type, 'DynamicState');
  return state.body;
}

function accepted(answer, version, message) {
  assert.equal(answer.status, 200);
  const checked = checkEventAnswer(wireView(manifest), answer.body, '');
  assert.ok(checked.ok);
  assert.equal(checked.value.kind, 'success');
  assert.equal(checked.value.response.stateVersion, version);
  assert.deepEqual(checked.value.response.delta.ops, [{ op: 'set', zoneId: 'notice', state: { text: message, status: 'success' } }]);
}

for (const [label, name] of [['a missing argument', 'MISSING-ARGUMENT'], ['an unused argument', 'ECHO-B64']]) {
  test(`a snapshot rolls back the write and claim for ${label}`, async () => {
    const app = fixture();
    accepted(await app.send('eve', await current(app, 'eve'), 'Alice'), 2, 'Added Alice!');
    const before = await current(app, 'eve');
    const id = randomUUID();
    const answer = await app.send('eve', before, name, id);
    assert.equal(answer.status, 500);
    assert.deepEqual(app.names(), ['Alice']);
    assert.equal(app.claims.size, 1);
    assert.deepEqual(answer.body, internal);
    const again = await app.send('eve', before, name, id);
    assert.deepEqual(again, answer);
    assert.equal(app.calls(), 3, 'the rejected result was never saved as a replay');
    assert.deepEqual(app.names(), ['Alice']);
    assert.equal(app.claims.size, 1);
    accepted(await app.send('eve', before, 'Eve', id), 3, 'Added Eve!');
    assert.deepEqual(app.names(), ['Alice', 'Eve']);
    assert.equal(app.claims.size, 2);
  });
}

for (const [label, latest] of [
  ['composed messages', (ctx, name) => ctx.message('added', name)],
  ['plain text', (_ctx, name) => `Added ${name}!`],
]) {
  test(`input validation protects reader views and pages with ${label}`, async () => {
    const app = fixture({ latest });
    accepted(await app.send('eve', await current(app, 'eve'), 'Alice'), 2, 'Contact saved.');
    const before = await current(app, 'bob');
    assert.equal(before.zones.summary.text, 'Added Alice!');
    assert.match(await app.page('bob'), /<p data-s="0">Added Alice!<\/p>/);
    assert.equal((await current(app, 'eve')).zones.summary.text, 'Contacts: 1');
    const denied = await app.send('eve', await current(app, 'eve'), 'Eve<');
    const [bob, directory, surface] = await Promise.all([
      app.state('bob'), app.state('carol', 'directory'), app.state('carol', 'directory-surface'),
    ]);
    assert.equal(bob.status, 200, 'another user can still load the shared state');
    assert.deepEqual(bob.body.zones, before.zones);
    for (const user of ['bob', 'carol']) assert.match(await app.page(user), /<p data-s="0">Added Alice!<\/p>/);
    for (const [id, reader] of [['directory', directory], ['directory-surface', surface]]) {
      assert.equal(reader.status, 200, id);
      assert.deepEqual(reader.body.zones, before.zones, id);
      assert.match(await app.page('carol', id), /<p data-s="0">Added Alice!<\/p>/);
    }
    assert.equal(denied.status, 400);
    assert.deepEqual(denied.body, validation);
    assert.deepEqual(app.names(), ['Alice']);
    assert.equal(app.claims.size, 1);
    assert.equal(app.calls(), 1);
    accepted(await app.send('bob', bob.body, 'Bob'), 3, 'Contact saved.');
    assert.equal((await current(app, 'carol')).zones.summary.text, 'Added Bob!');
    assert.match(await app.page('carol'), /<p data-s="0">Added Bob!<\/p>/);
  });
}

for (const rows of [false, true]) {
  const field = rows ? 'row cells' : 'form fields';
  test(`the gateway refuses unsafe ${field} before dispatch`, async () => {
    const app = fixture({ rows });
    const before = await current(app, 'eve');
    for (const name of rejectedInputs) {
      const answer = await app.send('eve', before, name);
      assert.equal(answer.status, 400, JSON.stringify(name));
      assert.equal(answer.body.e, 'VALIDATION');
      assert.equal(answer.body.r, 'none');
    }
    assert.equal(app.dispatches(), 0);
    assert.equal(app.calls(), 0);
    assert.equal(app.claims.size, 0);
    assert.deepEqual(app.names(), []);
    accepted(await app.send('eve', before, 'Eve <3'), 2, 'Added Eve <3!');
    const limit = 'x'.repeat(512);
    accepted(await app.send('eve', await current(app, 'eve'), limit), 3, `Added ${limit}!`);
    assert.deepEqual(app.names(), ['Eve <3', limit]);
  });

  test(`the standalone adapter enforces the same text rule on ${field}`, async () => {
    const app = fixture({ rows });
    const before = await current(app, 'eve');
    for (const name of rows ? [...rejectedInputs, 42] : rejectedInputs) {
      const answer = await app.direct('eve', before, name);
      assert.equal(answer.ok, false, JSON.stringify(name));
      assert.equal(answer.code, 'VALIDATION');
      assert.equal(answer.recovery, 'none');
    }
    assert.equal(app.calls(), 0);
    assert.equal(app.claims.size, 0);
    assert.deepEqual(app.names(), []);
    assert.equal((await app.direct('eve', before, 'Eve <3')).ok, true);
    const limit = 'x'.repeat(512);
    assert.equal((await app.direct('eve', await current(app, 'eve'), limit)).ok, true);
    assert.deepEqual(app.names(), ['Eve <3', limit]);
  });
}

test('a field can declare a smaller maxLength', async () => {
  const app = fixture({ maxLength: 4 });
  const before = await current(app, 'eve');
  assert.equal((await app.direct('eve', before, 'Alice')).code, 'VALIDATION');
  const answer = await app.send('eve', before, 'Alice');
  assert.equal(answer.status, 400);
  assert.deepEqual(answer.body, validation);
  assert.equal(app.calls(), 0);
  assert.equal(app.claims.size, 0);
  accepted(await app.send('eve', before, 'Eve!'), 2, 'Added Eve!!');
});

test('the gateway validates text after normalization and before dispatch', async () => {
  const app = fixture({ normalizeInputs: () => ({ name: 'NFKC' }) });
  const before = await current(app, 'eve');
  for (const name of ['Eve＜', 'a＜b', 'ﬀ'.repeat(257)]) {
    const answer = await app.send('eve', before, name);
    assert.equal(answer.status, 400);
    assert.deepEqual(answer.body, validation);
  }
  assert.equal(app.dispatches(), 0);
  assert.equal(app.claims.size, 0);
  accepted(await app.send('eve', before, 'Eve ＜3'), 2, 'Added Eve <3!');
});

test('a lock write succeeds without rerunning a load that writes', async () => {
  const app = fixture({ loadWrites: 'read-only' });
  const before = await current(app, 'eve');
  assert.deepEqual(app.audit(), [1]);
  accepted(await app.send('eve', before, 'Alice'), 2, 'Added Alice!');
  assert.deepEqual(app.names(), ['Alice']);
  assert.equal(app.claims.size, 1);
  assert.equal(app.loads(), 1);
  assert.deepEqual(app.audit(), [1]);
});

test('an insert write keeps the effects of the load that checks its collection', async () => {
  const app = fixture({ insert: true, loadWrites: 'discard' });
  const before = await current(app, 'eve');
  assert.deepEqual(app.audit(), [1]);
  const answer = await app.send('eve', before, 'Alice');
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body[1], [[3, 'n1', { t: 'Alice' }, ''], [1]]);
  assert.deepEqual(app.names(), ['Alice']);
  assert.equal(app.claims.size, 1);
  assert.equal(app.loads(), 2);
  assert.deepEqual(app.audit(), [1, 2]);
});

function temporaryProject(t) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-rt3b-5-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, contents) => {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  return { dir, write };
}

test('the compiler refuses a message template with < immediately before a placeholder', async (t) => {
  const { dir, write } = temporaryProject(t);
  symlinkSync(fileURLToPath(new URL('../../node_modules', import.meta.url)), join(dir, 'node_modules'), 'dir');
  write('luxel.config.ts', 'export default { server: { bindings: "server/bindings.mjs" }, views: { home: { path: "/", public: true } }, variants: { dom: { renderer: "dom", projection: "slots" } } };');
  write('server/bindings.mjs', 'export {}');
  write('src/views/home.view.tsx', `import { Text, View } from '@luxel-framework/ui';
    export default function Home() { return <View title="Home" dataClass="public"><Text id="readme">Welcome</Text></View>; }`);
  const build = (template) => {
    write('server/contract.ts', `export default { home: { state: {}, load: { public: true }, events: {}, messages: { saved: ${JSON.stringify(template)} } } };`);
    return buildProject({ root: dir });
  };
  const control = await build('Total < {0}');
  assert.equal(control.ok, true, JSON.stringify(control.diagnostics));
  const result = await build('Total <{0}');
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E022' && d.message.includes('placeholder')), JSON.stringify(result.diagnostics));
});

test('luxel check refuses the same message template in a compiled manifest', (t) => {
  const { dir, write } = temporaryProject(t);
  write('luxel.config.json', JSON.stringify({
    runtime: '@luxel-framework/runtime', assets: {}, views: { home: { manifest: 'home.json', page: 'home.html' } }, variants: { dom: { renderer: 'dom' } }, home: '/dom/home',
  }));
  const authorManifest = (template) => ({
    ...manifest, viewId: 'home', requires: [{ name: 'zone.text', version: '^1.0.0' }], zones: manifest.zones.slice(0, 1), addresses: ['summary'], events: [], texts: [template],
  });
  const check = (template) => {
    write('home.json', JSON.stringify(authorManifest(template)));
    return checkProject({ dir, runtime: {
      protocol: PROTOCOL_VERSION, modules: {}, profiles: {},
      renderers: { dom: { capability: 'render.dom', module: 'core', zones: {} } },
    } });
  };
  const control = check('Total < {0}');
  assert.equal(control.ok, true, JSON.stringify(control.diagnostics));
  const result = check('Total <{0}');
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E022' && d.file === 'home.json' && d.message.includes('placeholder')), JSON.stringify(result.diagnostics));
  const template = 'a<{0}';
  const vsa = validateStaticManifest(authorManifest(template));
  assert.ok(vsa.ok, JSON.stringify(vsa));
  assert.ok(check(template).diagnostics.some((d) => d.code === 'LUXEL-E022' && d.file === 'home.json' && d.message.includes('placeholder')));
});

for (const [label, makeRefusal] of [
  ['a composed refusal over 512 characters', (ctx) => ctx.message('added', 'x '.repeat(253))],
  ['a refusal with an unused message argument', (ctx) => ctx.message('added', 'Alice', 'extra')],
]) {
  test(`the refusal screen rolls back a write with ${label}`, async () => {
    const app = fixture({ refusal: makeRefusal });
    accepted(await app.send('eve', await current(app, 'eve'), 'Alice'), 2, 'Added Alice!');
    const id = randomUUID();
    const before = await current(app, 'eve');
    const denied = await app.send('eve', before, 'refuse', id);
    assert.equal(denied.status, 500);
    assert.deepEqual(denied.body, internal);
    assert.deepEqual(app.names(), ['Alice']);
    assert.equal(app.claims.size, 1);
    accepted(await app.send('eve', before, 'Eve', id), 3, 'Added Eve!');
  });
}

test('a store without rollback requests refresh and keeps no invalid claim', async () => {
  const app = fixture({ rollback: false });
  accepted(await app.send('eve', await current(app, 'eve'), 'Alice'), 2, 'Added Alice!');
  const id = randomUUID();
  const before = await current(app, 'eve');
  const denied = await app.send('eve', before, 'ECHO-B64', id);
  assert.equal(denied.status, 500);
  assert.deepEqual(denied.body, refresh);
  assert.deepEqual(app.names(), ['Alice', 'ECHO-B64']);
  assert.equal(app.claims.size, 1);
  const now = await current(app, 'eve');
  assert.equal(now.stateVersion, 3);
  const stale = await app.send('eve', before, 'ECHO-B64', id);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.e, 'STATE_CONFLICT');
  assert.equal(stale.body.r, 'refresh');
  assert.equal(app.calls(), 2);
  accepted(await app.send('eve', now, 'Eve'), 4, 'Added Eve!');
});
