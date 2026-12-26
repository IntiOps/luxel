// ADR-073 (VSA 0.10.0): the read "the load again", sent by a press of the generated action zone. The core is
// unchanged: these tests state what its existing paths do with that press, including the windows the
// ADR's amendment A2 leaves open (asserted as they are, so a change of them is noticed). Window (3), a person's
// read during the follow-up, is closed since 0.5.0 by the amendment of ADR-071: that read waits.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type DynamicState, type ErrorResponse, type EventResponse, LOAD_EVENT, LOAD_STATUS_ZONE, LOAD_ZONE, loadAgain, type SourceOp, type StaticManifest, validateStaticManifest } from '@luxel-framework/protocol';
import { Context } from '../src/core/context.js';
import { type Answer, type OutgoingEvent, type Renderer, type RendererModule, type Transport, TransportError } from '../src/core/types.js';

const VIEW = 'ledger';
const generated = loadAgain();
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
    { zoneId: 'line', kind: 'text' },
    { zoneId: 'total', kind: 'text' },
    { zoneId: 'quick', kind: 'action', label: 'Quick', action: { event: 'ledger.quick', statusZone: 'note' } },
    { zoneId: 'save', kind: 'action', label: 'Save', action: { event: 'ledger.save', statusZone: 'note' } },
    { zoneId: 'note', kind: 'status' },
    ...generated.zones,
  ],
  events: [{ event: 'ledger.quick', read: true, fields: [] }, { event: 'ledger.save', fields: [] }, ...generated.events],
  fallbacks: [],
  messages: { network: 'No network.', unexpected: 'Something failed.' },
};
// The document of a page with pending zones: the settled value, the pending zone empty and unmarked.
const initial: DynamicState = { vsa: '0.9.0', type: 'DynamicState', viewId: VIEW, stateVersion: 1, viewToken: 'v1.k1.eyJ2IjoidCJ9.c2lnbmF0dXJlLXBsYWNlaG9sZGVy', zones: { line: { text: 'settled' }, total: { text: '' } } };

const answer = (version: number, ops: SourceOp[]): EventResponse => ({
  vsa: '0.9.0',
  type: 'EventResponse',
  viewId: VIEW,
  eventId: 'unused',
  stateVersion: version,
  replayed: false,
  delta: { vsa: '0.9.0', type: 'Delta', viewId: VIEW, stateVersion: version, ops: ops as EventResponse['delta']['ops'] },
});
const firstLine = answer(1, [{ op: 'set', zoneId: 'line', state: { text: 'settled' } }, { op: 'set', zoneId: 'total', state: { status: 'processing', text: '' } }]);
const lastLine = answer(1, [{ op: 'set', zoneId: 'total', state: { text: '42', status: 'idle' } }]);

interface Call {
  request: OutgoingEvent;
  signal: AbortSignal;
  /** Answers whole, or (with `later`) with one more line that `later` gives. */
  answer(response: EventResponse | ErrorResponse, later?: Promise<Answer>): void;
  fail(error: Error): void;
}
function page() {
  const calls: Call[] = [];
  const transport: Transport = {
    fetchManifest: async () => manifest,
    fetchState: async () => ({ state: structuredClone(initial), csrfToken: 'csrf' }),
    sendEvent: (_manifest, request, _csrf, signal) =>
      new Promise((resolve, reject) => {
        calls.push({
          request,
          signal,
          answer: (response, later) => {
            later?.catch(() => undefined);
            resolve(later ? { ...response, more: () => new Promise<Answer>((ok, no) => { signal.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError'))); later.then(ok, no); }) } : response);
          },
          fail: reject,
        });
      }),
  };
  const renderer: RendererModule = { capability: { name: 'render.dom', version: '1.0.0' }, available: () => true, create: (): Renderer => ({ mount: () => undefined, update: () => undefined, unmount: () => undefined }) };
  let id = 0;
  const context = new Context(
    { id: 'c1', host: { textContent: '' } as unknown as HTMLElement, viewId: VIEW, manifestUrl: '/m.json', manifestIntegrity: `sha256-${'A'.repeat(43)}=`, gateway: '/_luxel', renderer: 'render.dom' },
    { transport, renderers: [renderer], navigate: () => undefined, randomId: () => `event-id-${String(++id).padStart(8, '0')}` },
  );
  return { context, calls, events: () => calls.map((c) => c.request.event) };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const total = (context: Context) => context.zone('total').state as { text?: string; status?: string };
const status = (context: Context) => context.zone(LOAD_STATUS_ZONE).state as { text?: string; status?: string };

test('the manifest with the generated declarations is a valid manifest', () => {
  assert.equal(validateStaticManifest(manifest).ok, true);
});

test('ADR-073 the press of the module late, made while the view is loading, is queued and sent once the view is mounted: one read, no field', async () => {
  const { context, calls, events } = page();
  const mounting = context.mount();
  void context.submit(LOAD_ZONE); // what `button.click()` does through the renderer
  void context.submit(LOAD_ZONE); // a second press of the same intent while loading is not queued twice
  assert.deepEqual(events(), [], 'nothing leaves before the view is mounted');
  await mounting;
  await settle();
  assert.deepEqual(events(), [LOAD_EVENT]);
  assert.deepEqual(calls[0]?.request.payload, {});
  let give: (value: Answer) => void = () => undefined;
  calls[0]?.answer(firstLine, new Promise<Answer>((ok) => (give = ok)));
  await settle();
  assert.equal(total(context).status, 'processing', 'from line 1 the pending zone is busy (ADR-072)');
  assert.equal(context.zone('line').state.text, 'settled');
  give(lastLine);
  await settle();
  assert.deepEqual(total(context), { text: '42', status: 'idle' });
  assert.ok(!status(context).text, 'the status zone stays empty on success');
});

test('ADR-073 A2 (2): a press queued while loading goes behind what a person queued first, and is sent when that write has settled', async () => {
  const { context, calls, events } = page();
  const mounting = context.mount();
  void context.submit('save');
  void context.submit(LOAD_ZONE);
  await mounting;
  await settle();
  assert.deepEqual(events(), ['ledger.save'], 'the write first; the load again waits, it is not dropped');
  calls[0]?.answer(answer(2, [{ op: 'set', zoneId: 'note', state: { status: 'success', text: 'Saved.' } }]));
  await settle();
  assert.deepEqual(events(), ['ledger.save', LOAD_EVENT]);
  assert.equal(calls[1]?.request.stateVersion, 2, 'with the version the write left');
});

test('ADR-073 A2: a refused, failed or unreachable follow-up is an alert in the generated status zone; the settled values stay, nothing is busy', async () => {
  for (const [fail, text] of [
    [(call: Call) => call.answer({ vsa: '0.9.0', type: 'ErrorResponse', code: 'FORBIDDEN', message: 'Not allowed.', recovery: 'none' } as ErrorResponse), 'Not allowed.'],
    [(call: Call) => call.fail(new TransportError('network', 'down')), 'No network.'],
    [(call: Call) => call.answer(firstLine, Promise.reject(new TransportError('network', 'cut'))), 'No network.'],
  ] as const) {
    const { context, calls } = page();
    const mounting = context.mount();
    void context.submit(LOAD_ZONE);
    await mounting;
    await settle();
    fail(calls[0] as Call);
    await settle();
    await settle();
    assert.deepEqual(status(context), { status: 'error', text }, text);
    assert.equal(context.zone('line').state.text, 'settled');
    assert.notEqual(total(context).status, 'processing');
    assert.ok(!total(context).text, 'the pending zone is empty, never stale');
  }
});

test('ADR-073 A2 (1), open window: a write sent before the follow-up\'s first line supersedes it and it is not asked again; after the first line it is', async () => {
  const before = page();
  await Promise.all([before.context.mount(), before.context.submit(LOAD_ZONE)]);
  await settle();
  void before.context.submit('save');
  await settle();
  before.calls[1]?.answer(answer(2, []));
  await settle();
  assert.deepEqual(before.events(), [LOAD_EVENT, 'ledger.save'], 'not asked again: the pending zone stays empty');
  assert.ok(!total(before.context).text && total(before.context).status !== 'processing');
  assert.ok(!status(before.context).text, 'and no message: a superseded read is not a failed read');

  const after = page();
  await Promise.all([after.context.mount(), after.context.submit(LOAD_ZONE)]);
  await settle();
  after.calls[0]?.answer(firstLine, new Promise<Answer>(() => undefined));
  await settle();
  void after.context.submit('save');
  await settle();
  after.calls[1]?.answer(answer(2, []));
  await settle();
  assert.deepEqual(after.events(), [LOAD_EVENT, 'ledger.save', LOAD_EVENT], 'asked again, once');
});

test('ADR-073 A2 (3), closed in 0.5.0 (ADR-071 amendment): a person\'s read waits for the follow-up; the load\'s zones are filled, then the read is sent', async () => {
  let give: (line: Answer) => void = () => undefined;
  const { context, calls, events } = page();
  await Promise.all([context.mount(), context.submit(LOAD_ZONE)]);
  await settle();
  // Before the follow-up's first line, and again after it: the person's read does not replace it.
  void context.submit('quick');
  await settle();
  calls[0]?.answer(firstLine, new Promise<Answer>((ok) => { give = ok; }));
  await settle();
  void context.submit('quick');
  await settle();
  assert.deepEqual(events(), [LOAD_EVENT]);
  assert.equal(calls[0]?.signal.aborted, false);
  assert.equal(total(context).status, 'processing');
  give(lastLine);
  await settle();
  assert.equal(total(context).text, '42', 'the load\'s pending zone is filled');
  assert.deepEqual(events(), [LOAD_EVENT, 'ledger.quick'], 'the person\'s read is sent once, after the last line');
  calls[1]?.answer(answer(1, [{ op: 'set', zoneId: 'line', state: { text: 'quick' } }]));
  await settle();
  assert.equal(context.zone('line').state.text, 'quick');
  assert.equal(total(context).text, '42');
  assert.ok(!status(context).text);
});
