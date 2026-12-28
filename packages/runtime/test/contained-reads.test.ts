// ADR-075 (graded containment) together with the reads rule of 0.5.0 (ADR-071, amendment: a read of another zone
// waits for the read in flight). The runtime is unchanged by ADR-075; this file asserts what its queue of reads does
// when the answer that settles a request is the refusal CONTAINED (HTTP 403, recovery "retry"): a contained read, a
// contained write, and a contained view whose reads a page sends by itself (a poll). The transport here answers only
// when the test says so, so the order of answers is the test's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type DynamicState, type ErrorResponse, type EventResponse, type StaticManifest, validateStaticManifest } from '@luxel-framework/protocol';
import { Context } from '../src/core/context.js';
import type { OutgoingEvent, Renderer, RendererModule, Transport } from '../src/core/types.js';

const TOKEN = 'v1.k1.eyJ2IjoidCJ9.c2lnbmF0dXJlLXBsYWNlaG9sZGVy';
const VIEW = 'catalogue';
const TEXT = 'Esta acción no está disponible temporalmente.';
const CONTAINED: ErrorResponse = { vsa: '0.9.0', type: 'ErrorResponse', viewId: VIEW, code: 'CONTAINED', message: TEXT, recovery: 'retry' } as ErrorResponse;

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
    { zoneId: 'first', kind: 'action', label: 'First', action: { event: 'list.first', statusZone: 'first-note', busyLabel: 'Loading first…' } },
    { zoneId: 'second', kind: 'action', label: 'Second', action: { event: 'list.second', statusZone: 'second-note' } },
    { zoneId: 'refresh', kind: 'action', label: 'Refresh', action: { event: 'list.refresh', statusZone: 'refresh-note' } },
    { zoneId: 'save', kind: 'action', label: 'Save', action: { event: 'list.save', statusZone: 'saved', busyLabel: 'Saving…' } },
    { zoneId: 'first-note', kind: 'status' },
    { zoneId: 'second-note', kind: 'status' },
    { zoneId: 'refresh-note', kind: 'status' },
    { zoneId: 'saved', kind: 'status' },
  ],
  events: [
    { event: 'list.first', read: true, fields: [] },
    { event: 'list.second', read: true, fields: [] },
    { event: 'list.refresh', read: true, fields: [] },
    { event: 'list.save', fields: [] },
  ],
  fallbacks: [],
  messages: { network: 'No network.' },
};
const initial: DynamicState = { vsa: '0.9.0', type: 'DynamicState', viewId: VIEW, stateVersion: 1, viewToken: TOKEN, zones: { list: { text: 'start' } } };

/** An answer that shows `text` in the list at `version`. */
const shows = (text: string, version: number): EventResponse => ({
  vsa: '0.9.0',
  type: 'EventResponse',
  viewId: VIEW,
  eventId: 'unused',
  stateVersion: version,
  viewToken: TOKEN,
  replayed: false,
  delta: { vsa: '0.9.0', type: 'Delta', viewId: VIEW, stateVersion: version, ops: [{ op: 'set', zoneId: 'list', state: { text } }] },
});

interface Call {
  request: OutgoingEvent;
  signal: AbortSignal;
  answer(response: EventResponse | ErrorResponse): void;
  fail(error: Error): void;
}

/** One mounted context whose event requests wait for the test. */
async function page() {
  const calls: Call[] = [];
  let stateLoads = 0;
  const transport: Transport = {
    fetchManifest: async () => manifest,
    fetchState: async () => {
      stateLoads += 1;
      return { state: structuredClone(initial), csrfToken: 'csrf' };
    },
    sendEvent: (_manifest, request, _csrf, signal) =>
      new Promise((resolve, reject) => {
        calls.push({ request, signal, answer: resolve, fail: reject });
      }),
  };
  const renderer: RendererModule = { capability: { name: 'render.dom', version: '1.0.0' }, available: () => true, create: (): Renderer => ({ mount: () => undefined, update: () => undefined, unmount: () => undefined }) };
  let id = 0;
  const context = new Context(
    { id: 'c1', host: { textContent: '' } as unknown as HTMLElement, viewId: VIEW, manifestUrl: '/m.json', manifestIntegrity: `sha256-${'A'.repeat(43)}=`, gateway: '/_luxel', renderer: 'render.dom' },
    { transport, renderers: [renderer], navigate: () => undefined, randomId: () => `event-id-${String(++id).padStart(8, '0')}` },
  );
  const settled: string[] = [];
  context.on('event:settled', (detail) => settled.push((detail as { outcome: string }).outcome));
  await context.mount();
  assert.equal(context.phase, 'mounted');
  const call = (index: number): Call => {
    const found = calls[index];
    assert.ok(found, `request ${index} was not sent`);
    return found;
  };
  return { context, call, events: () => calls.map((c) => c.request.event), settled, stateLoads: () => stateLoads };
}

/** Lets the context run what follows an answer. */
const settle = () => new Promise((resolve) => setImmediate(resolve));
const aborted = () => new DOMException('The operation was aborted.', 'AbortError');
const busy = (context: Context) => manifest.zones.filter((z) => context.zone(z.zoneId).busy).map((z) => z.zoneId);

test('the fixture manifest is a valid manifest', () => {
  const checked = validateStaticManifest(manifest);
  assert.deepEqual(checked.ok ? [] : checked.errors, []);
});

test('a contained read (an `event` entry) and the reads rule: the read of another zone that waited is sent after the refusal and applied; the refused zone shows the fixed text and is not busy', async () => {
  const { context, call, events, settled, stateLoads } = await page();
  void context.submit('first');
  await settle();
  void context.submit('second');
  await settle();
  assert.deepEqual(events(), ['list.first'], 'the read of the other zone waits (amendment 0.5.0)');
  call(0).answer(CONTAINED);
  await settle();
  await settle();
  assert.deepEqual(events(), ['list.first', 'list.second'], 'the refusal settles the read in flight: the waiting read is sent');
  assert.deepEqual(context.zone('first-note').state, { status: 'error', text: TEXT }, 'the contained read\'s status zone holds the fixed text');
  assert.deepEqual(context.zone('second-note').state, { status: 'processing' }, 'the other read is now in flight: its status zone says so and does not hold the refusal');
  assert.equal(context.zone('first').busy, false);
  assert.equal(call(1).request.stateVersion, 1, 'sent with the version the page shows: the refusal changed none');
  call(1).answer(shows('second page', 2));
  await settle();
  assert.equal(context.zone('list').state.text, 'second page');
  assert.deepEqual(busy(context), []);
  assert.deepEqual(settled, ['CONTAINED', 'applied']);
  assert.equal(stateLoads(), 1, 'recovery "retry" asks for no state (only the mount did)');
  // The contained read can be pressed again: it is sent again (a read carries no event id), and refused again.
  void context.submit('first');
  await settle();
  assert.deepEqual(events(), ['list.first', 'list.second', 'list.first']);
  call(2).answer(CONTAINED);
  await settle();
  assert.deepEqual(busy(context), []);
});

test('read-only and the reads rule: a write refused with CONTAINED after it replaced a read; the read that was waiting is sent after the write, and the write keeps its event id', async () => {
  const { context, call, events, settled } = await page();
  void context.submit('first');
  await settle();
  void context.submit('second');
  const write = context.submit('save');
  await settle();
  assert.deepEqual(events(), ['list.first', 'list.save'], 'the write is sent at once and replaces the read in flight, as before');
  assert.equal(call(0).signal.aborted, true);
  call(0).fail(aborted());
  call(1).answer(CONTAINED);
  await write;
  await settle();
  assert.deepEqual(context.zone('saved').state, { status: 'error', text: TEXT }, 'the write\'s status zone holds the fixed text');
  assert.deepEqual(events(), ['list.first', 'list.save', 'list.second'], 'the read that was already waiting is sent after the refused write');
  assert.equal(call(2).request.stateVersion, 1);
  call(2).answer(shows('second page', 1));
  await settle();
  assert.equal(context.zone('list').state.text, 'second page', 'under read-only the read is answered and applied');
  assert.deepEqual(busy(context), []);
  assert.deepEqual(settled, ['superseded', 'CONTAINED', 'applied']);
  // The next identical send of the write carries the same event id: the refusal claimed nothing (decision 14).
  void context.submit('save');
  await settle();
  assert.equal(events().at(-1), 'list.save');
  assert.equal(typeof call(1).request.eventId, 'string');
  assert.equal(call(3).request.eventId, call(1).request.eventId);
});

test('a contained view and the reads a page sends by itself: a refused poll\'s read lets the waiting read through; the next poll is sent again and nothing piles up', async () => {
  const { context, call, events } = await page();
  // The poll module's press, as the DOM renderer passes it on.
  void context.submit('refresh', undefined, undefined, '5000');
  await settle();
  void context.submit('second');
  await settle();
  assert.deepEqual(events(), ['list.refresh'], 'a person\'s read waits for the poll\'s read');
  call(0).answer(CONTAINED);
  await settle();
  await settle();
  assert.deepEqual(events(), ['list.refresh', 'list.second']);
  // While the person's read is in flight the next poll is dropped, as always.
  await context.submit('refresh', undefined, undefined, '5000');
  assert.deepEqual(events(), ['list.refresh', 'list.second']);
  call(1).answer(CONTAINED);
  await settle();
  assert.deepEqual(context.zone('second-note').state, { status: 'error', text: TEXT });
  assert.deepEqual(busy(context), []);
  // The poll keeps asking at its interval and is refused each time (a limit recorded in GAPS.md): one request per
  // interval, never two.
  void context.submit('refresh', undefined, undefined, '5000');
  await settle();
  await context.submit('refresh', undefined, undefined, '5000');
  assert.deepEqual(events(), ['list.refresh', 'list.second', 'list.refresh']);
  call(2).answer(CONTAINED);
  await settle();
  assert.deepEqual(busy(context), []);
  assert.equal(context.zone('list').state.text, 'start', 'the page keeps what it showed');
});
