// ADR-071: a newer read supersedes the read in flight; a read does not lock the view; writes are
// as before. The transport here answers only when the test says so, so the order of answers is
// the test's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type DynamicState, type ErrorResponse, type EventResponse, type StaticManifest, type ZoneState, validateStaticManifest } from '@luxel-framework/protocol';
import { Context } from '../src/core/context.js';
import { type OutgoingEvent, type Renderer, type RendererModule, type Transport, TransportError } from '../src/core/types.js';
import { paint } from '../src/modules/collection.js';
import { domRenderer } from '../src/renderers/dom.js';
import { createSemanticBridge } from '../src/renderers/visual/bridge.js';

const TOKEN = 'v1.k1.eyJ2IjoidCJ9.c2lnbmF0dXJlLXBsYWNlaG9sZGVy';
const VIEW = 'catalogue';

const manifest: StaticManifest = {
  vsa: '0.9.0',
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId: VIEW,
  title: 'T',
  requires: [{ name: 'zone.action', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'self',
  dataClass: 'internal',
  zones: [
    { zoneId: 'list', kind: 'text' },
    { zoneId: 'query', kind: 'input', label: 'Query', input: { inputType: 'text', maxLength: 32, required: false } },
    { zoneId: 'first', kind: 'action', label: 'First', action: { event: 'list.first', busyLabel: 'Loading first…' } },
    { zoneId: 'second', kind: 'action', label: 'Second', action: { event: 'list.second', busyLabel: 'Loading second…' } },
    { zoneId: 'search', kind: 'action', label: 'Search', action: { event: 'list.search', statusZone: 'note', busyLabel: 'Searching…' } },
    { zoneId: 'refresh', kind: 'action', label: 'Refresh', action: { event: 'list.refresh' } },
    { zoneId: 'save', kind: 'action', label: 'Save', action: { event: 'list.save', statusZone: 'saved', busyLabel: 'Saving…' } },
    { zoneId: 'pages', kind: 'collection', collection: { itemKind: 'action', maxItems: 5, action: { event: 'list.page' } } },
    { zoneId: 'note', kind: 'status' },
    { zoneId: 'saved', kind: 'status' },
  ],
  events: [
    { event: 'list.first', read: true, fields: [] },
    { event: 'list.second', read: true, fields: [] },
    { event: 'list.search', read: true, fields: [{ name: 'query', type: 'text' }] },
    { event: 'list.refresh', read: true, fields: [] },
    { event: 'list.page', read: true, fields: [], param: { type: 'key', collection: 'pages' } },
    { event: 'list.save', fields: [{ name: 'query', type: 'text' }] },
  ],
  fallbacks: [],
  messages: { network: 'No network.' },
};

const initial: DynamicState = {
  vsa: '0.9.0',
  type: 'DynamicState',
  viewId: VIEW,
  stateVersion: 1,
  viewToken: TOKEN,
  zones: { list: { text: 'start' }, pages: { items: [{ key: 'p1', text: '1' }, { key: 'p2', text: '2' }] }, note: { status: 'success', text: 'Found 3.' } },
};

/** An answer that shows `text` in the list at `version`. */
const shows = (text: string, version: number, more: Record<string, ZoneState> = {}): EventResponse => ({
  vsa: '0.9.0',
  type: 'EventResponse',
  viewId: VIEW,
  eventId: 'unused',
  stateVersion: version,
  viewToken: TOKEN,
  replayed: false,
  delta: {
    vsa: '0.9.0',
    type: 'Delta',
    viewId: VIEW,
    stateVersion: version,
    ops: [{ op: 'set', zoneId: 'list', state: { text } }, ...Object.entries(more).map(([zoneId, state]) => ({ op: 'set' as const, zoneId, state }))],
  },
});

interface Call {
  request: OutgoingEvent;
  signal: AbortSignal;
  answer(response: EventResponse | ErrorResponse): void;
  fail(error: Error): void;
}

/** One mounted context whose requests wait for the test. After `holdState()`, so do its state requests. */
async function page() {
  const calls: Call[] = [];
  const gets: { answer(state: DynamicState): void }[] = [];
  let held = false;
  const transport: Transport = {
    fetchManifest: async () => manifest,
    fetchState: async () =>
      held
        ? new Promise((resolve) => {
            gets.push({ answer: (state) => resolve({ state, csrfToken: 'csrf' }) });
          })
        : { state: structuredClone(initial), csrfToken: 'csrf' },
    sendEvent: (_manifest, request, _csrf, signal) =>
      new Promise((resolve, reject) => {
        calls.push({ request, signal, answer: resolve, fail: reject });
      }),
  };
  const updates: string[][] = [];
  const renderer: RendererModule = {
    capability: { name: 'render.dom', version: '1.0.0' },
    available: () => true,
    create: (): Renderer => ({ mount: () => undefined, update: (ids) => void updates.push([...ids]), unmount: () => undefined }),
  };
  let id = 0;
  const randomId = () => {
    id += 1;
    return `event-id-${String(id).padStart(8, '0')}`;
  };
  const context = new Context(
    { id: 'c1', host: { textContent: '' } as unknown as HTMLElement, viewId: VIEW, manifestUrl: '/m.json', manifestIntegrity: `sha256-${'A'.repeat(43)}=`, gateway: '/_luxel', renderer: 'render.dom' },
    { transport, renderers: [renderer], navigate: () => undefined, randomId },
  );
  const settled: { eventId: string; outcome: string }[] = [];
  const sent: { eventId: string; event: string }[] = [];
  context.on('event:settled', (detail) => settled.push(detail as { eventId: string; outcome: string }));
  context.on('event:sent', (detail) => sent.push(detail as { eventId: string; event: string }));
  await context.mount();
  assert.equal(context.phase, 'mounted');
  const call = (index: number): Call => {
    const found = calls[index];
    assert.ok(found, `request ${index} was not sent`);
    return found;
  };
  /** The sent events, by name, in order. */
  const events = () => calls.map((c) => c.request.event);
  const holdState = () => {
    held = true;
  };
  return { context, calls, call, events, updates, settled, sent, gets, holdState };
}

/** Lets the context run what follows an answer. */
const settle = () => new Promise((resolve) => setImmediate(resolve));
const aborted = () => new DOMException('The operation was aborted.', 'AbortError');
const zoneIds = manifest.zones.map((z) => z.zoneId);

test('the fixture manifest is a valid manifest', () => {
  const checked = validateStaticManifest(manifest);
  assert.deepEqual(checked.ok ? [] : checked.errors, []);
});

test('ADR-071 supersede: a newer read aborts the read in flight and only its answer is applied', async () => {
  const { context, call, events, settled, sent } = await page();
  const a = context.submit('first');
  await settle();
  assert.equal(call(0).signal.aborted, false);
  const b = context.submit('second');
  await settle();
  assert.deepEqual(events(), ['list.first', 'list.second'], 'the second press is sent at once, not dropped');
  assert.equal(call(0).signal.aborted, true, 'the older request is aborted');
  assert.equal(call(1).signal.aborted, false);
  assert.notEqual(call(0).signal, call(1).signal, 'each read has its own signal');
  assert.equal(call(1).request.stateVersion, 1, 'the newer read carries the version the page shows');
  // The transport rejects an aborted request, as fetch does.
  call(0).fail(aborted());
  await a;
  assert.equal(context.zone('second').busy, true, 'the newer read is still in flight');
  assert.equal(context.zone('list').state.text, 'start');
  call(1).answer(shows('second page', 3));
  await b;
  assert.equal(context.zone('list').state.text, 'second page');
  assert.equal(context.stateVersion, 3);
  assert.equal(context.zone('second').busy, false);
  assert.deepEqual(settled.map((s) => s.outcome), ['superseded', 'applied']);
  assert.deepEqual(settled.map((s) => s.eventId), sent.map((s) => s.eventId), 'every event sent is settled once, under its own id');
});

test('ADR-071 late answer: the answer of a superseded read is discarded, before or after the newer answer', async () => {
  // Before the newer answer: a transport that does not honour the abort delivers the old answer.
  {
    const { context, call, updates } = await page();
    const a = context.submit('first');
    await settle();
    const b = context.submit('second');
    await settle();
    updates.length = 0;
    call(0).answer(shows('first page', 2, { query: { value: 'set by the old answer' } }));
    await a;
    assert.equal(context.zone('list').state.text, 'start', 'nothing of the old answer is shown');
    assert.equal(context.stateVersion, 1, 'nor its version adopted');
    assert.equal(context.zone('query').value, '', 'nor its input value');
    assert.equal(context.zone('second').busy, true, 'and the newer read stays in flight');
    assert.deepEqual(updates, [], 'the renderer is not called for it');
    call(1).answer(shows('second page', 3));
    await b;
    assert.equal(context.zone('list').state.text, 'second page');
    assert.equal(context.stateVersion, 3);
  }
  // After the newer answer, with a higher version than the one applied.
  {
    const { context, call } = await page();
    const a = context.submit('first');
    await settle();
    const b = context.submit('second');
    await settle();
    call(1).answer(shows('second page', 3));
    await b;
    call(0).answer(shows('first page', 9));
    await a;
    assert.equal(context.zone('list').state.text, 'second page');
    assert.equal(context.stateVersion, 3);
    assert.equal(context.zone('first').busy, false);
  }
  // A refusal or a network error of a superseded read shows no message and asks for no refresh.
  for (const late of [
    (c: Call) => c.fail(new TransportError('network', 'offline')),
    (c: Call) => c.answer({ vsa: '0.9.0', type: 'ErrorResponse', code: 'STATE_CONFLICT', message: 'Changed.', recovery: 'refresh' }),
  ]) {
    const { context, call, settled } = await page();
    const a = context.submit('search');
    await settle();
    const b = context.submit('second');
    await settle();
    late(call(0));
    await a;
    assert.deepEqual(context.zone('note').state, { status: 'success', text: 'Found 3.' }, 'the status zone shows the server\'s state');
    assert.equal(context.zone('second').busy, true);
    assert.deepEqual(settled.map((s) => s.outcome), ['superseded']);
    call(1).answer(shows('second page', 3));
    await b;
    assert.equal(context.zone('list').state.text, 'second page');
  }
});

test('ADR-071 supersede: three reads in a row leave only the last; the status zone of a superseded read shows the server\'s state again', async () => {
  const { context, call, events } = await page();
  context.input('query', 'a');
  const a = context.submit('search');
  await settle();
  assert.equal(context.zone('note').state.status, 'processing', 'in flight: the status zone shows no message of an earlier event');
  const b = context.submit('first');
  await settle();
  assert.deepEqual(context.zone('note').state, { status: 'success', text: 'Found 3.' }, 'superseded: the server\'s state again');
  const c = context.submit('pages', 'p2');
  await settle();
  assert.deepEqual(events(), ['list.search', 'list.first', 'list.page']);
  assert.deepEqual([call(0).signal.aborted, call(1).signal.aborted, call(2).signal.aborted], [true, true, false]);
  assert.equal(call(2).request.param, 'p2');
  call(0).fail(aborted());
  call(1).fail(aborted());
  call(2).answer(shows('page 2', 4));
  await Promise.all([a, b, c]);
  assert.equal(context.zone('list').state.text, 'page 2');
  assert.equal(context.stateVersion, 4);
  for (const zoneId of zoneIds) assert.equal(context.zone(zoneId).busy, false, zoneId);
});

test('ADR-071 the same read again: dropped while it is in flight; changed inputs supersede it', async () => {
  const { context, call, events } = await page();
  context.input('query', 'ab');
  const a = context.submit('search');
  await settle();
  await context.submit('search');
  assert.deepEqual(events(), ['list.search'], 'the same event with the same inputs asks nothing new');
  assert.equal(call(0).signal.aborted, false, 'and the request in flight is kept');
  context.input('query', 'abc');
  const b = context.submit('search');
  await settle();
  assert.deepEqual(events(), ['list.search', 'list.search']);
  assert.equal(call(0).signal.aborted, true);
  assert.equal(call(1).request.payload['query'], 'abc');
  call(0).fail(aborted());
  call(1).answer(shows('abc', 2));
  await Promise.all([a, b]);
  assert.equal(context.zone('list').state.text, 'abc');
  // An item of a collection: the same key is the same read, another key is another.
  const c = context.submit('pages', 'p1');
  await settle();
  await context.submit('pages', 'p1');
  assert.equal(events().length, 3);
  const d = context.submit('pages', 'p2');
  await settle();
  assert.equal(events().length, 4);
  assert.equal(call(2).signal.aborted, true);
  call(2).fail(aborted());
  call(3).answer(shows('page 2', 3));
  await Promise.all([c, d]);
  assert.equal(context.zone('list').state.text, 'page 2');
});

test('ADR-071 busy scoping: a read marks only the zone that sent it and disables nothing', async () => {
  const { context, call, updates } = await page();
  const before = Object.fromEntries(zoneIds.map((zoneId) => [zoneId, context.zone(zoneId)]));
  const a = context.submit('first');
  await settle();
  for (const zoneId of zoneIds) {
    const zone = context.zone(zoneId);
    assert.equal(zone.busy, zoneId === 'first', `${zoneId}: busy`);
    assert.equal(zone.disabled, false, `${zoneId}: disabled`);
    if (zoneId !== 'first') assert.deepEqual(zone, before[zoneId], `${zoneId}: as before the read`);
  }
  assert.equal(context.zone('first').label, 'Loading first…', 'the sender shows its busyLabel');
  assert.equal(context.zone('second').label, 'Second');
  assert.equal(context.zone('save').label, 'Save');
  // What the person types during a read is kept and sent by the next event.
  context.input('query', 'typed during the read');
  assert.equal(context.zone('query').value, 'typed during the read');
  // Superseded by a read of a collection: no action is busy, and the collection's items stay enabled.
  // Decision 11 (0.2.3): the collection that sent the read is busy, as an action is.
  const b = context.submit('pages', 'p2');
  await settle();
  for (const zoneId of zoneIds) {
    assert.equal(context.zone(zoneId).busy, zoneId === 'pages', `${zoneId}: busy`);
    assert.equal(context.zone(zoneId).disabled, false, `${zoneId}: disabled`);
  }
  assert.equal(context.zone('first').label, 'First');
  call(0).fail(aborted());
  call(1).answer(shows('page 2', 2));
  await Promise.all([a, b]);
  assert.equal(context.zone('query').value, 'typed during the read');
  // The renderer was told to repaint the sender each time its busy state changed.
  assert.ok(updates.every((ids) => ids.includes('first')));
});

test('ADR-071 writes unchanged: a write locks the view, drops every press and is never aborted', async () => {
  const { context, call, events, settled } = await page();
  context.input('query', 'x');
  const write = context.submit('save');
  await settle();
  for (const zoneId of zoneIds) {
    const kind = context.zone(zoneId).decl.kind;
    const locks = kind === 'action' || kind === 'input' || kind === 'collection';
    assert.equal(context.zone(zoneId).busy, locks, `${zoneId}: busy`);
    assert.equal(context.zone(zoneId).disabled, locks, `${zoneId}: disabled`);
  }
  assert.equal(context.zone('save').label, 'Saving…');
  assert.equal(context.zone('first').label, 'Loading first…', 'as before: every action shows its busy label during a write');
  // A read, a read of a collection, another write, the same write, a poll's press: all dropped.
  await context.submit('first');
  await context.submit('pages', 'p2');
  await context.submit('save');
  context.input('query', 'y');
  await context.submit('save');
  await context.submit('refresh', undefined, undefined, '5000');
  assert.deepEqual(events(), ['list.save']);
  assert.equal(call(0).signal.aborted, false, 'the write is not aborted');
  assert.match(call(0).request.eventId, /^event-id-/);
  assert.equal(call(0).request.payload['query'], 'x');
  call(0).answer(shows('saved', 2));
  await write;
  assert.equal(context.zone('list').state.text, 'saved');
  assert.equal(context.stateVersion, 2);
  assert.deepEqual(settled.map((s) => s.outcome), ['applied']);
  for (const zoneId of zoneIds) assert.equal(context.zone(zoneId).disabled, false, zoneId);
});

test('ADR-071 writes unchanged: a lost answer keeps the event id and the version through reads that supersede each other', async () => {
  const { context, call, events } = await page();
  context.input('query', 'x');
  const lost = context.submit('save');
  await settle();
  call(0).fail(new TransportError('network', 'answer lost'));
  await lost;
  assert.equal(context.zone('saved').state.text, 'No network.');
  const a = context.submit('first');
  await settle();
  const b = context.submit('second');
  await settle();
  call(1).fail(aborted());
  call(2).answer(shows('second page', 5));
  await Promise.all([a, b]);
  assert.equal(context.stateVersion, 5);
  const retry = context.submit('save');
  await settle();
  assert.deepEqual(events(), ['list.save', 'list.first', 'list.second', 'list.save']);
  assert.equal(call(3).request.eventId, call(0).request.eventId, 'the retry reuses the unanswered write\'s id');
  assert.equal(call(3).request.stateVersion, call(0).request.stateVersion, 'and its first version');
  call(3).answer({ ...shows('saved', 6), replayed: true });
  await retry;
  assert.equal(context.zone('list').state.text, 'saved');
});

test('ADR-071 a write while a read is pending: the read is superseded and the write is sent at once with what the person saw', async () => {
  const { context, call, events, settled } = await page();
  const read = context.submit('second');
  await settle();
  context.input('query', 'keep');
  const write = context.submit('save');
  await settle();
  assert.deepEqual(events(), ['list.second', 'list.save'], 'the write does not wait for the read');
  assert.equal(call(0).signal.aborted, true, 'the read is aborted');
  assert.equal(call(1).signal.aborted, false);
  assert.equal(call(1).request.stateVersion, 1, 'the version the person saw, not one a read would have brought');
  assert.equal(call(1).request.payload['query'], 'keep');
  assert.match(call(1).request.eventId, /^event-id-/);
  assert.equal(context.zone('second').label, 'Loading second…');
  for (const zoneId of ['first', 'second', 'search', 'save', 'query', 'pages']) assert.equal(context.zone(zoneId).disabled, true, `${zoneId}: a write locks the view`);
  // The read's answer arrives while the write is in flight: discarded, and the write goes on.
  call(0).answer(shows('second page', 7));
  await read;
  assert.equal(context.zone('list').state.text, 'start');
  assert.equal(context.stateVersion, 1);
  assert.equal(context.zone('save').busy, true);
  // Nothing can supersede the write.
  await context.submit('first');
  assert.deepEqual(events(), ['list.second', 'list.save']);
  assert.equal(call(1).signal.aborted, false);
  call(1).answer(shows('saved', 2));
  await write;
  assert.equal(context.zone('list').state.text, 'saved');
  assert.equal(context.stateVersion, 2);
  assert.deepEqual(settled.map((s) => s.outcome), ['superseded', 'applied']);
  for (const zoneId of zoneIds) assert.equal(context.zone(zoneId).busy, false, zoneId);
});

test('ADR-071 poll: a poll\'s press never supersedes; a person\'s read supersedes a poll\'s read', async () => {
  const { context, call, events } = await page();
  const a = context.submit('first');
  await settle();
  // The poll module's press, as the DOM renderer passes it on.
  await context.submit('refresh', undefined, undefined, '5000');
  assert.deepEqual(events(), ['list.first'], 'dropped, as before');
  assert.equal(call(0).signal.aborted, false, 'the person\'s read goes on');
  call(0).answer(shows('first page', 2));
  await a;
  assert.equal(context.zone('list').state.text, 'first page');
  // Nothing in flight: the poll's press is sent.
  const poll = context.submit('refresh', undefined, undefined, '5000');
  await settle();
  // A second interval while the first poll is unanswered: dropped, so a slow poll is never starved.
  await context.submit('refresh', undefined, undefined, '5000');
  assert.deepEqual(events(), ['list.first', 'list.refresh']);
  assert.equal(call(1).signal.aborted, false);
  const b = context.submit('second');
  await settle();
  assert.equal(call(1).signal.aborted, true, 'a person\'s read supersedes the poll\'s');
  call(1).fail(aborted());
  call(2).answer(shows('second page', 3));
  await Promise.all([poll, b]);
  assert.equal(context.zone('list').state.text, 'second page');
});

test('ADR-071 unmount: the read in flight is aborted and its answer is not applied', async () => {
  const { context, call, settled } = await page();
  const a = context.submit('first');
  await settle();
  context.unmount();
  assert.equal(call(0).signal.aborted, true);
  call(0).answer(shows('first page', 2));
  await a;
  assert.equal(context.phase, 'unmounted');
  assert.deepEqual(settled, [], 'an unmounted context tells no listener');
});

test('ADR-071 unmount: as before, nothing is settled afterwards, for a write or a read, whatever its request does', async () => {
  const ends: ((c: Call) => void)[] = [
    (c) => c.answer(shows('late', 2)),
    (c) => c.answer({ vsa: '0.9.0', type: 'ErrorResponse', code: 'STATE_CONFLICT', message: 'Changed.', recovery: 'refresh' }),
    (c) => c.fail(aborted()),
    (c) => c.fail(new TransportError('network', 'down')),
  ];
  for (const zoneId of ['save', 'first']) {
    for (const end of ends) {
      const { context, call } = await page();
      context.input('query', 'x');
      const sent = context.submit(zoneId);
      await settle();
      context.unmount();
      assert.equal(call(0).signal.aborted, true, zoneId);
      // Unmounting clears the listeners. One added afterwards would hear an event emitted late.
      const late: unknown[] = [];
      context.on('event:settled', (detail) => late.push(detail));
      end(call(0));
      await sent;
      assert.deepEqual(late, [], `${zoneId}: nothing is settled after unmount`);
      assert.equal(context.zone('list').state.text, 'start', 'and nothing is applied');
    }
  }
});

// Not changed by ADR-071, and the same in 0.2.0: the view is not busy while it asks for its state again, so an
// event can be sent and answered meanwhile. The state that then arrives replaces the whole view, the newer
// answer included. Recorded here as a known gap (ADR-071, "What this does not do"); this test changes with it.
test('known gap, as in 0.2.0: a read answered while the view asks for its state again is replaced by that state', async () => {
  const again: ((c: Call) => void)[] = [
    // An answer the view cannot apply (a zone it does not know).
    (c) => c.answer(shows('first page', 2, { unknown: { text: 'x' } })),
    // A refusal that asks for a refresh.
    (c) => c.answer({ vsa: '0.9.0', type: 'ErrorResponse', code: 'STATE_CONFLICT', message: 'Changed.', recovery: 'refresh' }),
  ];
  for (const answer of again) {
    const { context, call, gets, holdState } = await page();
    holdState();
    const a = context.submit('first');
    await settle();
    answer(call(0));
    await settle();
    assert.equal(gets.length, 1, 'the state is asked for again');
    assert.equal(context.zone('second').busy, false, 'and nothing is busy meanwhile');
    const b = context.submit('second');
    await settle();
    call(1).answer(shows('second page', 3));
    await b;
    assert.equal(context.zone('list').state.text, 'second page');
    assert.equal(context.stateVersion, 3);
    // The state request was sent before the second read and answers after it.
    (gets[0] as { answer(state: DynamicState): void }).answer({ ...structuredClone(initial), stateVersion: 2 });
    await a;
    assert.equal(context.zone('list').state.text, 'start', 'the older state replaced the newer read');
    assert.equal(context.stateVersion, 2);
  }
});

test('ADR-071 DOM renderer: a click passes the poll mark of the button on, and nothing for any other button', () => {
  const listeners = new Map<string, (event: Event) => void>();
  const host = { addEventListener: (type: string, fn: (event: Event) => void) => void listeners.set(type, fn), removeEventListener: () => {}, contains: () => true } as unknown as HTMLElement;
  const pressed: unknown[][] = [];
  const renderer = domRenderer.create() as unknown as { listen(host: HTMLElement, actions: { submit(...args: unknown[]): void; input(): void }): void };
  renderer.listen(host, { submit: (...args) => void pressed.push(args), input: () => {} });
  const click = (dataset: Record<string, string>) => {
    const button = { type: 'button', dataset, closest: (selector: string) => (selector === 'button' ? button : null) };
    (listeners.get('click') as (event: Event) => void)({ target: button } as unknown as Event);
  };
  click({ zone: 'refresh', luxelPoll: '5000' });
  click({ zone: 'first' });
  assert.deepEqual(pressed, [['refresh', undefined, undefined, '5000'], ['first', undefined, undefined, undefined]]);
});

/* ── ADR-071 decision 11 (0.2.3): the collection that sent a read is busy, never disabled ── */

/** The collection's busy and disabled, and whether the renderer's last call painted it. */
const pagesNow = (context: Context, updates: string[][]) => ({
  busy: context.zone('pages').busy,
  disabled: context.zone('pages').disabled,
  painted: (updates.at(-1) ?? []).includes('pages'),
});
const refusal = (recovery: ErrorResponse['recovery']): ErrorResponse => ({ vsa: '0.9.0', type: 'ErrorResponse', viewId: VIEW, code: 'RATE_LIMITED', message: 'Too many requests.', recovery });

test('decision 11: a read sent by a collection marks it busy, disables nothing, and the renderer is told to paint it', async () => {
  const { context, call, updates } = await page();
  assert.deepEqual(pagesNow(context, updates), { busy: false, disabled: false, painted: false });
  const read = context.submit('pages', 'p2');
  await settle();
  assert.deepEqual(pagesNow(context, updates), { busy: true, disabled: false, painted: true });
  for (const zoneId of zoneIds) {
    assert.equal(context.zone(zoneId).busy, zoneId === 'pages', `${zoneId}: busy`);
    assert.equal(context.zone(zoneId).disabled, false, `${zoneId}: disabled`);
  }
  // Cleared by the answer, whether or not the answer names the collection.
  call(0).answer(shows('page 2', 2));
  await read;
  assert.deepEqual(pagesNow(context, updates), { busy: false, disabled: false, painted: true });
});

test('decision 11: the mark is cleared by a refusal, with or without a refresh', async () => {
  for (const recovery of ['none', 'refresh'] as const) {
    const { context, call, updates, settled } = await page();
    const read = context.submit('pages', 'p2');
    await settle();
    const before = updates.length;
    call(0).answer(refusal(recovery));
    await read;
    assert.equal(context.zone('pages').busy, false, recovery);
    assert.equal(context.zone('pages').disabled, false, recovery);
    assert.ok(updates.slice(before).some((ids) => ids.includes('pages')), `${recovery}: the collection is painted when the refusal arrives`);
    assert.deepEqual(settled.map((s) => s.outcome), ['RATE_LIMITED']);
  }
});

test('decision 11: the mark is cleared by a network error and by an answer that cannot be decoded', async () => {
  for (const [error, outcome] of [[new TransportError('network', 'offline'), 'network-error'], [new Error('not an answer'), 'protocol-error']] as const) {
    const { context, call, updates, settled } = await page();
    const read = context.submit('pages', 'p2');
    await settle();
    call(0).fail(error);
    await read;
    assert.deepEqual(pagesNow(context, updates), { busy: false, disabled: false, painted: true }, outcome);
    assert.deepEqual(settled.map((s) => s.outcome), [outcome]);
  }
});

test('decision 11: the mark is cleared by an answer the view cannot apply, before the state it asks for arrives', async () => {
  const { context, call, updates, settled, gets, holdState } = await page();
  const read = context.submit('pages', 'p2');
  await settle();
  const before = updates.length;
  holdState();
  // A delta that names a zone the view does not have: not applied, the view asks for its state.
  call(0).answer(shows('page 2', 2, { unknown: { text: 'x' } }));
  await settle();
  assert.equal(gets.length, 1, 'the state is asked again');
  assert.equal(context.zone('pages').busy, false);
  assert.ok(updates.slice(before).some((ids) => ids.includes('pages')), 'painted when the answer arrives, not only with the state');
  (gets[0] as { answer(state: DynamicState): void }).answer(structuredClone(initial));
  await read;
  assert.deepEqual(settled.map((s) => s.outcome), ['resync']);
  assert.equal(context.zone('pages').busy, false);
});

test('decision 11: superseded by a read of another zone, the collection is no longer busy; by its own next item, it stays busy', async () => {
  const { context, call, updates } = await page();
  const a = context.submit('pages', 'p2');
  await settle();
  // Another item of the same collection: a second press supersedes, and the collection is still busy.
  const b = context.submit('pages', 'p1');
  await settle();
  assert.equal(call(0).signal.aborted, true);
  assert.deepEqual(pagesNow(context, updates), { busy: true, disabled: false, painted: true });
  // A read of an action: the collection's mark goes, the action's comes.
  const c = context.submit('first');
  await settle();
  assert.equal(call(1).signal.aborted, true);
  assert.deepEqual(pagesNow(context, updates), { busy: false, disabled: false, painted: true });
  assert.equal(context.zone('first').busy, true);
  // What the superseded requests still bring changes nothing.
  call(0).fail(aborted());
  call(1).answer(shows('page 1', 2));
  await Promise.all([a, b]);
  assert.equal(context.zone('pages').busy, false);
  assert.equal(context.zone('first').busy, true);
  assert.equal(context.zone('list').state.text, 'start');
  call(2).answer(shows('first page', 2));
  await c;
  assert.equal(context.zone('first').busy, false);
});

test('decision 11: superseded by a write, the collection waits like every zone, and is not busy when the write ends', async () => {
  const { context, call, updates, settled } = await page();
  const read = context.submit('pages', 'p2');
  await settle();
  const write = context.submit('save');
  await settle();
  assert.equal(call(0).signal.aborted, true);
  // As for any write: the zone waits (busy and disabled). The page shows no read mark for it
  // (`busy && !disabled`, see the collection module's test below).
  assert.deepEqual(pagesNow(context, updates), { busy: true, disabled: true, painted: true });
  call(0).fail(aborted());
  await read;
  call(1).answer(shows('saved', 2));
  await write;
  assert.equal(context.zone('pages').busy, false);
  assert.equal(context.zone('pages').disabled, false);
  assert.deepEqual(settled.map((s) => s.outcome), ['superseded', 'applied']);
});

test('decision 11: unmount clears the mark', async () => {
  const { context, call } = await page();
  const read = context.submit('pages', 'p2');
  await settle();
  assert.equal(context.zone('pages').busy, true);
  context.unmount();
  assert.equal(call(0).signal.aborted, true);
  assert.equal(context.zone('pages').busy, false);
  call(0).answer(shows('page 2', 2));
  await read;
  assert.equal(context.zone('pages').busy, false);
});

test('decision 11, writes as before: a write sent by an action marks no collection as the sender of a read', async () => {
  const { context, call, updates } = await page();
  const write = context.submit('save');
  await settle();
  // The zone waits, as before (busy and disabled together), and the renderer is not asked to paint it.
  assert.deepEqual(pagesNow(context, updates), { busy: true, disabled: true, painted: false });
  call(0).answer(shows('saved', 2));
  await write;
  assert.deepEqual(pagesNow(context, updates), { busy: false, disabled: false, painted: false });
});

/** The least of a list element the collection module's `paint` uses. */
function fakeList(keys: string[]) {
  class Button {
    disabled = false;
    dataset: Record<string, string> = {};
    textContent = '';
    nextSibling: Button | null = null;
    querySelectorAll = () => [];
  }
  const saved = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
  (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = Button;
  const attributes = new Map<string, string>();
  const items = new Map<string, HTMLElement>();
  const buttons = keys.map((key) => {
    const button = new Button();
    button.dataset = { key, f: 't0' };
    items.set(key, button as unknown as HTMLElement);
    return button;
  });
  buttons.forEach((button, i) => {
    button.nextSibling = buttons[i + 1] ?? null;
  });
  const template = { nextSibling: buttons[0] ?? null };
  const list = {
    querySelector: () => template,
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    insertBefore: () => assert.fail('the items are already in order'),
    firstChild: template,
  } as unknown as HTMLElement;
  const restore = () => {
    (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = saved;
  };
  return { list, items, buttons, attributes, restore };
}

test('decision 11, collection module: busy is aria-busy on the list; disabled is only what the server says of an item', () => {
  const { list, items, buttons, attributes, restore } = fakeList(['p1', 'p2', 'p3']);
  try {
    const decl = manifest.zones.find((z) => z.zoneId === 'pages') as StaticManifest['zones'][number];
    const state: ZoneState = { items: [{ key: 'p1', text: '1', disabled: true }, { key: 'p2', text: '2' }, { key: 'p3', text: '3' }] };
    const zone = (busy: boolean, disabled: boolean) => ({ decl, state, value: '', busy, disabled, label: '' });
    const shown = () => ({ busy: attributes.get('aria-busy'), disabled: buttons.map((b) => b.disabled) });
    // Its own read is pending: marked, and every item the server left enabled can be pressed.
    paint(list, items, zone(true, false));
    assert.deepEqual(shown(), { busy: 'true', disabled: [true, false, false] });
    // The read ended.
    paint(list, items, zone(false, false));
    assert.deepEqual(shown(), { busy: 'false', disabled: [true, false, false] });
    // A write is pending (the zone waits): no read mark, and the list is as when nothing is pending,
    // so it needs no paint when the write ends.
    paint(list, items, zone(true, true));
    assert.deepEqual(shown(), { busy: 'false', disabled: [true, false, false] });
  } finally {
    restore();
  }
});

/* ── decision 11 on the semantic bridge (Luxel Visual, accessible profile) ── */

/** The least of the DOM the semantic bridge uses for a collection of actions. */
class BridgeNode {
  readonly children: BridgeNode[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style = { setProperty() {} };
  readonly attributes = new Map<string, string>();
  parentNode: BridgeNode | null = null;
  textContent = '';
  disabled = false;
  type = '';
  constructor(readonly tag: string) {}
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  addEventListener() {}
  append(node: BridgeNode) {
    this.insertBefore(node, null);
  }
  insertBefore(node: BridgeNode, before: BridgeNode | null) {
    node.remove();
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node);
    node.parentNode = this;
  }
  remove() {
    const parent = this.parentNode;
    if (!parent) return;
    parent.children.splice(parent.children.indexOf(this), 1);
    this.parentNode = null;
  }
  replaceChildren() {
    for (const child of [...this.children]) child.remove();
  }
  get firstChild(): BridgeNode | null {
    return this.children[0] ?? null;
  }
  get nextSibling(): BridgeNode | null {
    const parent = this.parentNode;
    return parent?.children[parent.children.indexOf(this) + 1] ?? null;
  }
}
class BridgeButton extends BridgeNode {
  constructor() {
    super('button');
  }
}

test('decision 11, semantic bridge: a write that supersedes a collection\'s read leaves its items enabled and its busy mark cleared when the write ends', async (t) => {
  const globals = { document: { createElement: (tag: string) => (tag === 'button' ? new BridgeButton() : new BridgeNode(tag)) }, HTMLButtonElement: BridgeButton };
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const labelled: StaticManifest = { ...manifest, zones: manifest.zones.map((z) => (z.zoneId === 'pages' ? { ...z, label: 'Pages' } : z)) };
  const calls: Call[] = [];
  const transport: Transport = {
    fetchManifest: async () => labelled,
    fetchState: async () => ({ state: structuredClone(initial), csrfToken: 'csrf' }),
    sendEvent: (_manifest, request, _csrf, signal) =>
      new Promise((resolve, reject) => {
        calls.push({ request, signal, answer: resolve, fail: reject });
      }),
  };
  // A renderer that is only the bridge: the context's own busy changes and paints drive it.
  const target = new BridgeNode('div');
  const bridge = createSemanticBridge();
  const cell = { x: 0, y: 0, w: 10, h: 10 };
  const layout = { template: '/t.svg', width: 100, height: 100, slots: { pages: { box: cell, grid: { columns: 2, itemW: 10, itemH: 10, gapX: 0, gapY: 0 } }, save: { box: cell } } };
  const renderer: RendererModule = {
    capability: { name: 'render.dom', version: '1.0.0' },
    available: () => true,
    create: (): Renderer => ({
      mount: (_host, view, actions) => bridge.mount(target as unknown as HTMLElement, view, layout as never, actions, { hover: () => {}, focus: () => {} }),
      update: (ids) => bridge.update(ids),
      unmount: () => bridge.unmount(),
    }),
  };
  let id = 0;
  const context = new Context(
    { id: 'c1', host: { textContent: '' } as unknown as HTMLElement, viewId: VIEW, manifestUrl: '/m.json', manifestIntegrity: `sha256-${'A'.repeat(43)}=`, gateway: '/_luxel', renderer: 'render.dom' },
    { transport, renderers: [renderer], navigate: () => undefined, randomId: () => { id += 1; return `event-id-${String(id).padStart(8, '0')}`; } },
  );
  await context.mount();
  const layer = target.children.find((child) => child.attributes.get('aria-label') === 'Pages');
  assert.ok(layer, 'the collection layer carries the label as its name');
  assert.equal(layer.attributes.get('role'), 'group');
  const shown = () => ({ busy: layer.attributes.get('aria-busy'), disabled: layer.children.map((b) => b.disabled) });
  assert.deepEqual(shown(), { busy: 'false', disabled: [false, false] });
  // A read from the collection: busy, nothing disabled.
  const read = context.submit('pages', 'p2');
  await settle();
  assert.deepEqual(shown(), { busy: 'true', disabled: [false, false] });
  // A write from an action supersedes it: the mark goes, and the items are not disabled.
  context.input('query', 'x');
  const write = context.submit('save');
  await settle();
  assert.equal((calls[0] as Call).signal.aborted, true);
  assert.equal(context.zone('pages').disabled, true, 'the context still makes the collection wait');
  assert.deepEqual(shown(), { busy: 'false', disabled: [false, false] });
  (calls[0] as Call).fail(aborted());
  await read;
  // The write ends with an answer that does not name the collection: nothing is left disabled or busy.
  (calls[1] as Call).answer(shows('saved', 2));
  await write;
  assert.equal(context.zone('pages').disabled, false);
  assert.deepEqual(shown(), { busy: 'false', disabled: [false, false] });
  const save = target.children.find((child) => child.dataset['zone'] === 'save');
  assert.equal(save?.disabled, false, 'and the action that sent the write is enabled again');
});
