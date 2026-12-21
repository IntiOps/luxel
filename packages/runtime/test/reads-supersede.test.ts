// ADR-071: a newer read supersedes the read in flight; a read does not lock the view; writes are
// as before. The transport here answers only when the test says so, so the order of answers is
// the test's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type DynamicState, type ErrorResponse, type EventResponse, type StaticManifest, type ZoneState, validateStaticManifest } from '@luxel-framework/protocol';
import { Context } from '../src/core/context.js';
import { type OutgoingEvent, type Renderer, type RendererModule, type Transport, TransportError } from '../src/core/types.js';
import { domRenderer } from '../src/renderers/dom.js';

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

test('ADR-071 busy scoping: a read marks only the action that sent it and disables nothing', async () => {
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
  const b = context.submit('pages', 'p2');
  await settle();
  for (const zoneId of zoneIds) {
    assert.equal(context.zone(zoneId).busy, false, `${zoneId}: busy`);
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
