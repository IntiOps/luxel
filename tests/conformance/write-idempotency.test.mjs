import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { decodeEventRequest, encodeErrorResponse, encodeEventResponse, PROTOCOL_VERSION, readRequestHead } from '@luxel-framework/protocol';
import { Context, createHttpTransport } from '@luxel-framework/runtime';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';

const viewId = 'records';
const token = 'v1.k1.eyJ2IjoidCJ9.c2lnbmF0dXJlLXBsYWNlaG9sZGVy';
const session = { id: 'session', userId: 'user', csrfToken: 'csrf', roles: ['user'] };
const policy = { roles: ['user'] };
const manifest = {
  vsa: PROTOCOL_VERSION, type: 'StaticManifest', viewId,
  requires: [], optional: [],
  zones: [
    { zoneId: 'count', kind: 'text' },
    { zoneId: 'name', kind: 'input', input: { inputType: 'text', maxLength: 20, required: true } },
    { zoneId: 'add', kind: 'action', action: { event: 'record.add' } },
    { zoneId: 'refresh', kind: 'action', action: { event: 'record.refresh' } },
  ],
  events: [
    { event: 'record.add', fields: [{ name: 'name', type: 'text' }] },
    { event: 'record.refresh', read: true, fields: [] },
  ],
};

for (const [failure, loseAnswer] of [
  ['network failure', () => { throw new TypeError('Connection closed'); }],
  ['HTML 502', () => new Response('<h1>Bad Gateway</h1>', { status: 502 })],
  ['empty 504', () => new Response(null, { status: 504 })],
]) {
  test(`an exact retry after ${failure} and a read replays through the real adapter`, async () => {
    let runs = 0;
    let rows = [];
    const version = () => 7 + rows.length;
    const count = () => String(rows.length);
    const store = createMemoryEventStore({ snapshot() {
      const previous = rows.slice();
      return () => { rows = previous; };
    } });
    const { adapters: [adapter] } = createAdapterFactory({
      store, manifest: () => manifest, formatMoney: String,
      contract: { [viewId]: {
        subject: 'none',
        lockScope: 'user',
        zones: { count: { kind: 'text', bind: 'book.count' } },
        events: {
          'record.add': { fields: [{ name: 'name', type: 'text', input: 'text', maxLength: 20, required: true }], policy: { ...policy, target: 'own' } },
          'record.refresh': { fields: [], policy: { ...policy, effect: 'read' } },
        },
        messages: {},
      } },
      definitions: [
        defineLoad(viewRef(viewId), async (ctx) => ctx.snapshot(version(), { 'book.count': count() })),
        defineEvent(eventRef(viewId, 'record.add'), async ({ name }, ctx) => {
          runs += 1;
          rows.push(name);
          return ctx.set('book.count', count()).version(version());
        }),
        defineEvent(eventRef(viewId, 'record.refresh'), async (_input, ctx) =>
          ctx.set('book.count', count()).version(version())),
      ],
    });

    const writes = [];
    // Use the runtime's HTTP codec and the real adapter's hash and store without a listen socket.
    const transport = createHttpTransport('/_luxel', { async fetch(url, init) {
      if (url === '/manifest.json') return Response.json(manifest);
      if (url === `/_luxel/view/${viewId}`) {
        const loaded = await adapter.load(session);
        return Response.json({ vsa: PROTOCOL_VERSION, type: 'DynamicState', viewId, viewToken: token, ...loaded },
          { headers: { 'x-luxel-csrf': session.csrfToken } });
      }
      const head = readRequestHead(JSON.parse(init.body));
      if (!head.ok) throw new Error(JSON.stringify(head.errors));
      const decoded = decodeEventRequest(head.value, manifest, init.headers.avt);
      if (!decoded.ok) throw new Error(JSON.stringify(decoded.errors));
      const request = decoded.value;
      const answer = await adapter.handleEvent(session, request);
      if (request.eventId) {
        writes.push({ request, answer });
        if (writes.length === 1) return loseAnswer();
      }
      return answer.ok ? new Response(encodeEventResponse(answer)) : new Response(encodeErrorResponse(answer), { status: 409 });
    } });
    const context = new Context({ id: 'test', viewId, host: {}, manifestUrl: '/manifest.json',
      manifestIntegrity: `sha256-${'A'.repeat(43)}=`, gateway: '/_luxel', renderer: 'render.dom' }, {
      transport, randomId: randomUUID, navigate() {},
      renderers: [{ capability: { name: 'render.dom', version: '1.0.0' }, available: () => true,
        create: () => ({ mount() {}, update() {}, unmount() {} }) }],
    });
    const settled = [];
    context.on('event:settled', (event) => settled.push(event));
    await context.mount();
    assert.equal(context.phase, 'mounted');
    context.input('name', 'Ada');
    await context.submit('add');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].answer.ok, true);
    assert.equal(context.stateVersion, 7);
    await context.submit('refresh');
    const refreshed = context.stateVersion;
    assert.equal(refreshed, 8);
    await context.submit('add');

    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1].answer, { ...writes[0].answer, replayed: true });
    assert.deepEqual(writes[1].request, writes[0].request);
    assert.equal(settled.at(-1).replayed, true);
    const advanced = await adapter.handleEvent(session, { ...writes[0].request, stateVersion: refreshed });
    assert.equal(advanced.ok, false);
    assert.equal(advanced.code, 'IDEMPOTENCY_MISMATCH');
    assert.equal(advanced.recovery, 'none');
    assert.equal(runs, 1);
    assert.deepEqual(rows, ['Ada']);
  });
}
