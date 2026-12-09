import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request, Server } from 'node:http';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { test } from 'node:test';
import { compileProjection, fillProjection, startHost } from '@luxel-framework/gateway';
import { checkDynamicState, checkEventAnswer, encodeEventRequest, MAX_INPUT_LENGTH, MAX_TEXT_LENGTH, PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { wireView } from '../../packages/gateway/dist/src/gateway.js';
import { sessionSetCookie } from '../../packages/gateway/dist/src/session-store.js';

const viewId = 'contacts';
const replacement = '\ufffd';
const warning = 'LUXEL-W005';
const optionKeyCode = 'LUXEL-E070';
const itemKeyCode = 'LUXEL-E071';
const noteMaxLength = 16;
const manifest = {
  vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId,
  title: 'Contacts', requires: [{ name: 'projection.slots', version: '^1.0.0' }], optional: [], trustDomain: 'self', dataClass: 'public',
  zones: [
    { zoneId: 'summary', kind: 'text' },
    { zoneId: 'detail', kind: 'text' },
    { zoneId: 'mode', kind: 'input', input: { inputType: 'text', maxLength: 32, required: true } },
    { zoneId: 'choice', kind: 'input', input: { inputType: 'select', maxLength: 32, required: false, maxOptions: 4 } },
    { zoneId: 'rows', kind: 'collection', collection: { itemKind: 'row', maxItems: 4, row: {
      texts: 1, inputs: [
        { inputType: 'text', maxLength: noteMaxLength, required: false },
        { inputType: 'select', maxLength: 32, required: false, maxOptions: 4 },
      ], numbers: [], enums: [], actions: [],
    } } },
    { zoneId: 'notice', kind: 'status' },
    { zoneId: 'notify', kind: 'action', action: { event: 'notify', statusZone: 'notice' } },
  ],
  events: [
    { event: 'save', fields: [{ name: 'mode', type: 'text' }] },
    { event: 'notify', fields: [] },
    { event: 'save.rows', fields: [{ name: 'rows', type: 'rows' }] },
  ],
  texts: ['Contact: {0}'],
  extensions: { 'projection.slots@1': { template: 'asset:contacts.html', map: 'asset:contacts.slots.json' } },
};
const rowParts = [
  '<li data-key="', { h: 'key' }, '"><span>', { h: 'text', i: 0 },
  '</span><input value="', { h: 'value', i: 0 }, '"><select>', { h: 'options', i: 1 }, '</select></li>',
];

function writeFixture(dir, handwritten, viewManifest) {
  const write = (file, value) => writeFileSync(join(dir, file), typeof value === 'string' ? value : JSON.stringify(value));
  mkdirSync(join(dir, '.luxel'));
  write('contacts.html', '<p data-zone="summary" data-s="0"></p><select data-zone="choice" data-s="1"></select><ul data-zone="rows" data-s="2"></ul>');
  write('contacts.slots.json', { type: 'SlotMap', viewId, slots: [
    { slot: 0, zone: 'summary', kind: 'text', path: 'summary.text', escape: 'text' },
    { slot: 1, zone: 'choice', kind: 'select', path: 'choice.value' },
    { slot: 2, zone: 'rows', kind: 'collection', path: 'rows.items', maxItems: 4, item: { parts: rowParts } },
  ] });
  write('contacts.json', viewManifest);
  write('shell.html', '<!doctype html><html><head>{{luxel:styles}}</head><body>{{luxel:context}}{{luxel:runtime}}</body></html>');
  write('.luxel/events.json', { views: { [viewId]: { subject: 'none',
    lockScope: 'view', messages: { contact: 0 }, events: {
      save: { policy: { target: 'own', public: true }, fields: [{ name: 'mode', input: 'text' }] },
      notify: { policy: { target: 'own', public: true }, fields: [] },
      'save.rows': { policy: { target: 'own', public: true }, fields: [{ name: 'rows', type: 'rows', columns: [
        { name: 'note', input: 'text', maxLength: noteMaxLength, required: false },
        { name: 'chosen', input: 'select', maxLength: 32, required: false },
      ] }] },
    },
    zones: {
      summary: { kind: 'text', bind: 'displayName' }, detail: { kind: 'text', bind: 'detail' },
      choice: { kind: 'input', options: 'choices' },
      rows: { kind: 'collection', bind: 'rows', itemKey: 'id', row: {
        texts: [{ field: 'title' }], values: ['note', 'chosen'], numbers: [], enums: [], options: 'rowOptions',
      } },
    },
  } } });
  write('bindings.mjs', `
    import { createMemorySessionStore } from '@luxel-framework/gateway';
    import { createMemoryEventStore } from '@luxel-framework/server';
    export const sessionStore = createMemorySessionStore();
    export const data = { text: 'Good', count: 1, key: 'row', label: 'Good option', rowLabel: 'Good row option', note: 'Good note' };
    export const eventStore = createMemoryEventStore({ snapshot: () => {
      const count = data.count;
      return () => { data.count = count; };
    } });
    export const formatMoney = String;
    ${handwritten ? `export const views = [{
      viewId: 'contacts', public: true,
      load: async () => ({ stateVersion: data.count, zones: {
        summary: { text: data.text },
        rows: { items: [{ key: data.key, text: ['Row'], values: [data.note, 'ok'] }] },
      } }),
      handleEvent: (_session, event) => {
        const refusal = { ok: false, code: 'VALIDATION', message: [0, ...data.args], recovery: 'none' };
        if (event.screen(refusal)) throw new Error('Refusal held a credential');
        return refusal;
      },
    }];` : ''}
  `);
  write('events.mjs', `
    import { defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
    import { data } from './bindings.mjs';
    export default [
      defineLoad(viewRef('contacts'), (ctx) => ctx.snapshot(data.count, {
        displayName: data.text, detail: data.detail ?? 'Detail',
        choices: [{ key: 'ok', label: data.label }],
        rows: [{ id: data.key, title: 'Row', note: data.note, chosen: 'ok' }],
      }, { rowOptions: [{ key: 'ok', label: data.rowLabel }] })),
      defineEvent(eventRef('contacts', 'save'), ({ mode }, ctx) => {
        if (mode === 'refuse') return ctx.reject('VALIDATION', data.text);
        if (mode === 'refuse-message') return ctx.reject('VALIDATION', ctx.message('contact', ...data.args));
        data.count += 1;
        if (mode === 'bad-option') return ctx.set('choices', [{ key: 'INVALID-OPTION', label: 'Invalid' }]);
        if (mode === 'bad-item') return ctx.set('rows', [{ id: 'INVALID-ITEM', title: 'Row', note: data.note, chosen: 'ok' }]);
        if (mode === 'message') return ctx.set('displayName', ctx.message('contact', data.text));
        return ctx.set('displayName', data.text);
      }, { lock: () => data.count }),
      defineEvent(eventRef('contacts', 'notify'), (_input, ctx) => {
        data.count += 1;
        return ctx.success('contact', ...data.args);
      }, { lock: () => data.count }),
      defineEvent(eventRef('contacts', 'save.rows'), ({ rows }, ctx) => {
        data.count += 1;
        data.savedRows = rows;
        return ctx.set('rows', rows.map(({ key, ...fields }) => ({ id: key, title: 'Row', ...fields })));
      }, { lock: () => data.count }),
    ];
  `);
  write('luxel.config.json', {
    bindings: 'bindings.mjs', ...(!handwritten && { events: 'events.mjs' }), runtime: '@luxel-framework/runtime',
    assets: { 'contacts.html': 'contacts.html', 'contacts.slots.json': 'contacts.slots.json' },
    views: { [viewId]: { manifest: 'contacts.json', page: 'shell.html', public: true } },
    variants: { dom: { renderer: 'dom', projection: 'slots' } }, home: '/dom/contacts',
  });
}

// Use the real host and Node HTTP parser over paired streams, without opening a socket.
function send(server, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const endpoint = (sendChunk) => new Duplex({
      read() {},
      write(chunk, _encoding, done) { sendChunk(chunk); done(); },
      final(done) { sendChunk(null); done(); },
    });
    const client = endpoint((chunk) => peer.push(chunk));
    const peer = endpoint((chunk) => client.push(chunk));
    server.emit('connection', peer);
    const req = request({
      path, method: body === undefined ? 'GET' : 'POST', createConnection: () => client,
      headers: { Host: 'localhost', Connection: 'close', ...headers },
    }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject).end(body);
  });
}

async function fixture(t, { handwritten = false, template = manifest.texts[0] } = {}) {
  for (const [name, value] of Object.entries({ LUXEL_ENV: 'test', LUXEL_VIEW_KEYS: `p03:${Buffer.alloc(32, 3).toString('base64')}` })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const dir = mkdtempSync(join(import.meta.dirname, '.p03-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const viewManifest = { ...manifest, texts: [template] };
  writeFixture(dir, handwritten, viewManifest);
  let server;
  const listen = t.mock.method(Server.prototype, 'listen', function (_port, callback) {
    server = this;
    callback();
    return this;
  });
  try {
    const host = await startHost(join(dir, 'luxel.config.json'), 0);
    t.after(() => host.close());
  } finally {
    listen.mock.restore();
  }
  const { data, eventStore, sessionStore } = await import(join(dir, 'bindings.mjs'));
  const logs = [];
  const stderr = process.stderr.write;
  t.mock.method(process.stderr, 'write', function (chunk, ...args) {
    if (!String(chunk).startsWith('{"ts":')) return stderr.call(this, chunk, ...args);
    logs.push(JSON.parse(String(chunk)));
    return true;
  });
  async function viewer(userId) {
    const cookie = sessionSetCookie(await sessionStore.rotate(null, { userId })).split(';')[0];
    const api = { Cookie: cookie, Origin: 'http://localhost' };
    const emit = (loaded, event, payload, eventId = randomUUID()) => {
      const { stateVersion, viewToken } = JSON.parse(loaded.text);
      return send(server, '/_luxel/event', {
        headers: { ...api, Avt: viewToken, 'X-CSRF-Token': loaded.headers['x-luxel-csrf'], 'Content-Type': 'application/json' },
        body: encodeEventRequest(viewManifest, { event, eventId, stateVersion, payload }),
      });
    };
    return {
      page: () => send(server, '/dom/contacts', { headers: { Cookie: cookie } }),
      state: () => send(server, '/_luxel/view/contacts', { headers: api }),
      event: (loaded, mode, eventId) => emit(loaded, 'save', { mode }, eventId),
      emit,
    };
  }
  return { data, eventStore, logs, viewer, viewManifest };
}

function resume(page) {
  const block = page.text.match(/<script type="application\/json" id="luxel-resume">([^<]*)<\/script>/);
  assert.ok(block, 'the page has a resume block');
  return JSON.parse(block[1]);
}

function assertWarning(logs) {
  const replaced = logs.filter(({ msg, code }) => msg === 'luxel.text.replaced' || code === warning);
  assert.equal(replaced.length, 1);
  const [{ ts, reqId, ...fields }] = replaced;
  assert.ok(Number.isFinite(Date.parse(ts)));
  assert.match(reqId, /^r-[a-f0-9]{24}$/);
  assert.deepEqual(fields, { level: 'warn', msg: 'luxel.text.replaced', code: warning });
}

for (const [name, text] of [
  ['tags', '<b>x</b>'], ['closing tag', '</td>'], ['comment opener', '<!--'], ['partial tag', 'a<b'],
  ['bidi override', 'a\u202eb'], ['control', 'a\u0007b'], ['over-long text', 'x'.repeat(MAX_TEXT_LENGTH + 1)],
]) {
  test(`pages and state reads replace stored text containing ${name} for every viewer`, async (t) => {
    const { data, logs, viewer } = await fixture(t);
    data.text = text;
    for (const user of ['eve', 'bob']) {
      const client = await viewer(user);
      logs.length = 0;
      const page = await client.page();
      const pageLogs = logs.splice(0);
      const loaded = await client.state();
      assert.deepEqual([page.status, loaded.status], [200, 200]);
      assert.match(page.text, /<p data-zone="summary" data-s="0">�<\/p>/);
      assert.ok(!page.text.includes(text), 'the rejected value is absent from the document');
      assertWarning(pageLogs);
      assert.ok(!JSON.stringify(pageLogs).includes(text));
      assert.deepEqual(JSON.parse(loaded.text).zones.summary, { text: replacement });
      assertWarning(logs);
    }
  });
}

for (const [mode, text] of [['ordinary', replacement], ['message', `Contact: ${replacement}`]]) {
  test(`a write commits and returns valid text after an out-of-band change (${mode})`, async (t) => {
    const { data, eventStore, logs, viewer } = await fixture(t);
    const client = await viewer('eve');
    const loaded = await client.state();
    assert.equal(loaded.status, 200);
    data.text = '<b>x</b>';
    const answer = await client.event(loaded, mode);
    assert.equal(answer.status, 200);
    assert.equal(data.count, 2);
    assert.equal(data.text, '<b>x</b>', 'the stored value is preserved');
    assert.equal(eventStore.claims.size, 1);
    const checked = checkEventAnswer(wireView(manifest), JSON.parse(answer.text), '');
    assert.ok(checked.ok, JSON.stringify(checked));
    assert.deepEqual(checked.value.response.delta.ops, [{ op: 'set', zoneId: 'summary', state: { text } }]);
    assertWarning(logs);
  });
}

test('a message argument is replaced before composition and the resume data passes the lean check', async (t) => {
  const { data, logs, viewer } = await fixture(t);
  data.detail = { message: 'contact', args: ['<b>'] };
  const client = await viewer('eve');
  const page = await client.page();
  assert.equal(page.status, 200);
  assertWarning(logs);
  const block = resume(page);
  assert.deepEqual(block.z, { detail: { text: `Contact: ${replacement}` } });
  const loaded = await client.state();
  assert.equal(loaded.status, 200);
  const state = JSON.parse(loaded.text);
  // Match the runtime: merge properties from the resume block with the state read from the slots.
  const { detail, ...shown } = state.zones;
  assert.deepEqual(detail, block.z.detail);
  const checked = checkDynamicState({ ...state, stateVersion: block.v, viewToken: block.t, zones: { ...shown, ...block.z } });
  assert.ok(checked.ok, JSON.stringify(checked));
});

for (const [name, template, args, expected] of [
  ['before punctuation', 'Contact: {0}!', ['Ana <'], replacement],
  ['between adjacent arguments', '{0}{1}', ['a<', 'b'], replacement],
  ['without a following character', 'Contact: {0}', ['Ana <'], `Contact: ${replacement}`],
  ['over the composed text limit', '{0}'.repeat(5), ['a '.repeat(250)], replacement],
]) {
  test(`pages and state reads screen a stored message ${name}`, async (t) => {
    const { data, logs, viewer } = await fixture(t, { template });
    data.text = { message: 'contact', args };
    for (const user of ['eve', 'bob']) {
      const client = await viewer(user);
      const page = await client.page();
      const pageLogs = logs.splice(0);
      const loaded = await client.state();
      assert.deepEqual([page.status, loaded.status], [200, 200]);
      assert.ok(page.text.includes(`<p data-zone="summary" data-s="0">${expected}</p>`));
      assert.deepEqual(JSON.parse(loaded.text).zones.summary, { text: expected });
      assertWarning(pageLogs);
      assertWarning(logs.splice(0));
    }
  });
}

for (const event of ['save', 'notify']) {
  test(`a write commits and sends a whole replacement for composed markup in ${event}`, async (t) => {
    const { data, eventStore, logs, viewer, viewManifest } = await fixture(t, { template: 'Contact: {0}!' });
    const client = await viewer('eve');
    const loaded = await client.state();
    assert.equal(loaded.status, 200);
    data.args = ['Ana <'];
    data.text = data.args[0];
    const eventId = randomUUID();
    for (const replayed of [false, true]) {
      const answer = event === 'save' ? await client.event(loaded, 'message', eventId) : await client.emit(loaded, 'notify', {}, eventId);
      assert.equal(answer.status, 200);
      assert.equal(data.count, 2);
      assert.equal(data.text, 'Ana <');
      assert.equal(eventStore.claims.size, 1);
      const checked = checkEventAnswer(wireView(viewManifest), JSON.parse(answer.text), eventId);
      assert.ok(checked.ok, JSON.stringify(checked));
      assert.equal(checked.value.response.replayed === true, replayed);
      assert.deepEqual(checked.value.response.delta.ops, [event === 'save'
        ? { op: 'set', zoneId: 'summary', state: { text: replacement } }
        : { op: 'set', zoneId: 'notice', state: { status: 'success', text: replacement } }]);
      assertWarning(logs.splice(0));
    }
  });
}

for (const handwritten of [false, true]) {
  test(`a composed refusal retains its code and replaces the whole text (hand-written: ${handwritten})`, async (t) => {
    const { data, logs, viewer } = await fixture(t, { handwritten, template: 'Contact: {0}!' });
    const client = await viewer('eve');
    const loaded = await client.state();
    assert.equal(loaded.status, 200);
    data.args = ['Ana <'];
    const answer = await client.event(loaded, 'refuse-message');
    assert.equal(answer.status, 400);
    assert.deepEqual(JSON.parse(answer.text), { e: 'VALIDATION', m: replacement, r: 'none' });
    assertWarning(logs);
  });
}

for (const [name, note] of [['above the column limit', 'a'.repeat(noteMaxLength + 1)], ['ending in <', 'Ana <']]) {
  test(`a stored row prefill ${name} can be saved back as shown`, async (t) => {
    const { data, eventStore, logs, viewer } = await fixture(t);
    data.note = note;
    const client = await viewer('eve');
    const page = await client.page();
    const pageLogs = logs.splice(0);
    const loaded = await client.state();
    assert.deepEqual([page.status, loaded.status], [200, 200]);
    const loadLogs = logs.splice(0);
    const [{ key, values }] = JSON.parse(loaded.text).zones.rows.items;
    const answer = await client.emit(loaded, 'save.rows', { rows: [[key, ...values]] });
    assert.equal(answer.status, 200, answer.text);
    assert.ok(page.text.includes('<input value="�">'));
    assert.deepEqual(values, [replacement, 'ok']);
    assert.deepEqual(data.savedRows, [{ key: 'row', note: replacement, chosen: 'ok' }]);
    assert.equal(data.count, 2);
    assert.equal(eventStore.claims.size, 1);
    assertWarning(pageLogs);
    assertWarning(loadLogs);
  });
}

test('safe text controls are delivered literally', async (t) => {
  const { data, logs, viewer } = await fixture(t);
  const client = await viewer('eve');
  for (const [text, escaped] of [['x <', 'x &lt;'], ['&lt;', '&amp;lt;'], ['＜b＞', '＜b＞'], ['a&amp;b', 'a&amp;amp;b']]) {
    data.text = text;
    const page = await client.page();
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(`<p data-zone="summary" data-s="0">${escaped}</p>`));
    const loaded = await client.state();
    assert.equal(loaded.status, 200);
    assert.equal(JSON.parse(loaded.text).zones.summary.text, text);
  }
  assert.deepEqual(logs, []);
});

for (const [field, value, html] of [
  ['label', '<b>option</b>', '<option value="ok">�</option>'],
  ['rowLabel', '<b>row option</b>', '<option value="ok" selected>�</option>'],
  ['note', 'x'.repeat(MAX_INPUT_LENGTH + 1), '<input value="�">'],
]) {
  test(`the projector receives the replacement for ${field}`, async (t) => {
    const { data, logs, viewer } = await fixture(t);
    data[field] = value;
    const page = await (await viewer('eve')).page();
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(html));
    assert.ok(!page.text.includes(value));
    assertWarning(logs);
  });
}

test('a plain refusal with a control character is returned with the replacement', async (t) => {
  const { data, logs, viewer } = await fixture(t);
  const client = await viewer('eve');
  const loaded = await client.state();
  data.text = 'Invalid\u0007name';
  const answer = await client.event(loaded, 'refuse');
  assert.equal(answer.status, 400);
  assert.deepEqual(JSON.parse(answer.text), { e: 'VALIDATION', m: replacement, r: 'none' });
  assertWarning(logs);
});

for (const [mode, code] of [['bad-option', optionKeyCode], ['bad-item', itemKeyCode]]) {
  test(`${mode} produces a coded refusal and rolls back the write and claim`, async (t) => {
    const { data, eventStore, logs, viewer } = await fixture(t);
    const client = await viewer('eve');
    const loaded = await client.state();
    const id = randomUUID();
    const answer = await client.event(loaded, mode, id);
    assert.equal(answer.status, 500);
    assert.deepEqual(JSON.parse(answer.text), { e: 'INTERNAL', m: 'Error interno.', r: 'none' });
    assert.equal(data.count, 1);
    assert.equal(eventStore.claims.size, 0);
    assert.equal(logs.filter(({ msg, error }) => msg === 'luxel.failure' && error === code).length, 1);
    assert.doesNotMatch(JSON.stringify(logs), /INVALID-(OPTION|ITEM)/);
    assert.equal((await client.event(loaded, 'ordinary', id)).status, 200);
    assert.equal(data.count, 2);
  });
}

for (const handwritten of [false, true]) {
  test(`invalid collection keys are diagnosed on both load paths (hand-written: ${handwritten})`, async (t) => {
    const { data, logs, viewer } = await fixture(t, { handwritten });
    const client = await viewer('eve');
    data.key = 'INVALID-ITEM';
    assert.equal((await client.page()).status, 500);
    assert.equal((await client.state()).status, 500);
    assert.deepEqual(logs.map(({ msg, error }) => [msg, error]), [['luxel.page', itemKeyCode], ['luxel.failure', itemKeyCode]]);
    assert.doesNotMatch(JSON.stringify(logs), /INVALID-ITEM/);
  });
}

for (const [key, fill, code] of [
  ['INVALID', undefined, itemKeyCode],
  ['valid', { rows: { options: [{ key: 'INVALID', text: 'Invalid' }] } }, optionKeyCode],
]) {
  test(`the projector codes invalid keys that reach it directly (${code})`, () => {
    const projection = compileProjection('<ul data-zone="rows" data-s="0"></ul>', {
      viewId, slots: [{ i: 0, zone: 'rows', kind: 'collection', maxItems: 4, item: { parts: rowParts } }],
    });
    const state = { stateVersion: 1, viewToken: 'x'.repeat(20), zones: { rows: { items: [{ key }] } } };
    assert.throws(() => fillProjection(projection, state, '', 'resume', fill), { code });
  });
}
