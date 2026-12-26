// ADR-072: a read's answer may arrive in parts. The read stays the one in flight until its last
// part, so the rules of ADR-071 apply to every part. The transport here answers, and gives each
// later part, only when the test says so.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type DynamicState, type ErrorResponse, type EventResponse, type SourceOp, type StaticManifest, validateStaticManifest } from '@luxel-framework/protocol';
import { Context } from '../src/core/context.js';
import { type Answer, type OutgoingEvent, type Renderer, type RendererModule, type Transport, TransportError } from '../src/core/types.js';
import { lines } from '../src/modules/late.js';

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
    { zoneId: 'count', kind: 'text' },
    { zoneId: 'facets', kind: 'collection', collection: { itemKind: 'text', maxItems: 5 } },
    { zoneId: 'query', kind: 'input', label: 'Query', input: { inputType: 'text', maxLength: 32, required: false } },
    { zoneId: 'search', kind: 'action', label: 'Search', action: { event: 'list.search', statusZone: 'note', busyLabel: 'Searching…', onSuccess: { clear: ['query'] } } },
    { zoneId: 'other', kind: 'action', label: 'Other', action: { event: 'list.other' } },
    { zoneId: 'save', kind: 'action', label: 'Save', action: { event: 'list.save', statusZone: 'saved' } },
    { zoneId: 'note', kind: 'status' },
    { zoneId: 'saved', kind: 'status' },
  ],
  events: [
    { event: 'list.search', read: true, fields: [{ name: 'query', type: 'text' }] },
    { event: 'list.other', read: true, fields: [] },
    { event: 'list.save', fields: [] },
  ],
  fallbacks: [],
  messages: { network: 'No network.', unexpected: 'Something failed.' },
};

const initial: DynamicState = {
  vsa: '0.9.0',
  type: 'DynamicState',
  viewId: VIEW,
  stateVersion: 1,
  viewToken: TOKEN,
  zones: { list: { text: 'start' }, count: { text: '7' }, facets: { items: [{ key: 'a', text: 'A' }] } },
};

const answer = (version: number, ops: SourceOp[]): EventResponse => ({
  vsa: '0.9.0',
  type: 'EventResponse',
  viewId: VIEW,
  eventId: 'unused',
  stateVersion: version,
  replayed: false,
  delta: { vsa: '0.9.0', type: 'Delta', viewId: VIEW, stateVersion: version, ops: ops as EventResponse['delta']['ops'] },
});
/** What the gateway sends for a pending zone (ADR-072 decision 3): `processing`, and emptied. */
const pending = (zoneId: string): SourceOp[] => [{ op: 'set', zoneId, state: zoneId === 'facets' ? { status: 'processing', items: [] } : { status: 'processing', text: '' } }];
/** What a late part carries for its zone: its state, no longer pending. */
const filled = (zoneId: string, text: string): SourceOp[] => [{ op: 'set', zoneId, state: { text, status: 'idle' } }];
const refusal = (code: ErrorResponse['code'], message: string): ErrorResponse => ({ vsa: '0.9.0', type: 'ErrorResponse', code, message, recovery: 'none' }) as ErrorResponse;

interface Part {
  give(next: EventResponse | ErrorResponse, last?: boolean): Part;
  fail(error: Error): void;
  asked: number;
}
interface Call {
  request: OutgoingEvent;
  signal: AbortSignal;
  /** Answers; `last: false` means more parts follow, and the returned handle gives the next one. */
  answer(response: EventResponse | ErrorResponse, last?: boolean): Part;
  fail(error: Error): void;
}

/** An answer whose `more` waits for the test; a request aborted meanwhile rejects, as fetch does. */
function chain(response: EventResponse | ErrorResponse, last: boolean, signal: AbortSignal): { value: Answer; part: Part } {
  const part = { asked: 0 } as Part;
  if (last) return { value: response, part };
  let resolve: (value: Answer) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const next = new Promise<Answer>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  next.catch(() => undefined);
  signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
  let after: Part = part;
  part.give = (following, isLast = true) => {
    const made = chain(following, isLast, signal);
    after = made.part;
    resolve(made.value);
    return after;
  };
  part.fail = (error) => reject(error);
  const value: Answer = {
    ...response,
    more: () => {
      part.asked += 1;
      return next;
    },
  };
  return { value, part };
}

async function page(state: typeof initial = initial) {
  const calls: Call[] = [];
  const transport: Transport = {
    fetchManifest: async () => manifest,
    fetchState: async () => ({ state: structuredClone(state), csrfToken: 'csrf' }),
    sendEvent: (_manifest, request, _csrf, signal) =>
      new Promise((resolve, reject) => {
        calls.push({
          request,
          signal,
          answer: (response, last = true) => {
            const made = chain(response, last, signal);
            resolve(made.value);
            return made.part;
          },
          fail: reject,
        });
      }),
  };
  const updates: string[][] = [];
  const renderer: RendererModule = {
    capability: { name: 'render.dom', version: '1.0.0' },
    available: () => true,
    create: (): Renderer => ({ mount: () => undefined, update: (ids) => void updates.push([...ids]), unmount: () => undefined }),
  };
  let id = 0;
  const context = new Context(
    { id: 'c1', host: { textContent: '' } as unknown as HTMLElement, viewId: VIEW, manifestUrl: '/m.json', manifestIntegrity: `sha256-${'A'.repeat(43)}=`, gateway: '/_luxel', renderer: 'render.dom' },
    { transport, renderers: [renderer], navigate: () => undefined, randomId: () => `event-id-${String(++id).padStart(8, '0')}` },
  );
  const settled: { eventId: string; outcome: string }[] = [];
  context.on('event:settled', (detail) => settled.push(detail as { eventId: string; outcome: string }));
  await context.mount();
  const call = (index: number): Call => {
    const found = calls[index];
    assert.ok(found, `request ${index} was not sent`);
    return found;
  };
  return { context, calls, call, updates, settled, events: () => calls.map((c) => c.request.event) };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const first = (text: string, version = 2) => answer(version, [{ op: 'set', zoneId: 'list', state: { text } }, ...pending('count')]);

test('the fixture manifest is a valid manifest', () => {
  const checked = validateStaticManifest(manifest);
  assert.deepEqual(checked.ok ? [] : checked.errors, []);
});

test('ADR-072 parts: the first answer paints, the read stays in flight, each part is applied as it arrives', async () => {
  const { context, call, settled, updates } = await page();
  context.input('query', 'ab');
  const done = context.submit('search');
  await settle();
  const part = call(0).answer(answer(2, [{ op: 'set', zoneId: 'list', state: { text: 'rows' } }, ...pending('count'), ...pending('facets')]), false);
  await settle();
  assert.equal(context.zone('list').state.text, 'rows', 'the settled state is shown at once');
  assert.deepEqual(context.zone('count').state, { status: 'processing', text: '' }, 'a pending zone holds no value');
  assert.deepEqual(context.zone('facets').state, { status: 'processing', items: [] });
  assert.equal(context.zone('search').busy, true, 'the sender stays busy until the last part');
  assert.equal(context.zone('search').label, 'Searching…');
  assert.equal(context.zone('other').disabled, false, 'a read does not lock the view (ADR-071)');
  assert.equal(settled.length, 0, 'not settled before its last part');
  assert.equal(part.asked, 1, 'the next part is asked for once');
  const next = part.give(answer(2, [{ op: 'set', zoneId: 'facets', state: { items: [{ key: 'x', text: 'X' }], status: 'idle' } }]), false);
  await settle();
  assert.deepEqual(context.zone('facets').state, { items: [{ key: 'x', text: 'X' }], status: 'idle' }, 'parts arrive in the order they settle');
  assert.equal(context.zone('count').state.status, 'processing');
  assert.equal(context.zone('search').busy, true);
  updates.length = 0;
  next.give(answer(2, filled('count', '42')));
  await done;
  assert.deepEqual(context.zone('count').state, { text: '42', status: 'idle' });
  assert.equal(context.zone('search').busy, false);
  assert.ok(updates.flat().includes('count'), 'the late zone is painted');
  assert.deepEqual(settled.map((s) => s.outcome), ['applied'], 'settled once, after the last part');
  assert.equal(context.stateVersion, 2);
});

test('ADR-072 onSuccess: local transitions run once, with the first answer, never again for a part', async () => {
  const { context, call } = await page();
  context.input('query', 'ab');
  const done = context.submit('search');
  await settle();
  const part = call(0).answer(first('rows'), false);
  await settle();
  assert.equal(context.zone('query').value, '', 'cleared by the first answer');
  context.input('query', 'typed meanwhile');
  part.give(answer(2, filled('count', '42')));
  await done;
  assert.equal(context.zone('query').value, 'typed meanwhile', 'a part does not clear what the person typed since');
});

test('ADR-072 supersede by a read of the same zone: the response is closed, its later part is never applied, a zone it left pending is emptied', async () => {
  const { context, call, settled, events } = await page();
  const a = context.submit('search');
  await settle();
  const part = call(0).answer(first('rows of search'), false);
  await settle();
  // The same zone asks something else (changed inputs): the same line of intent, so it supersedes.
  context.input('query', 'newer');
  const b = context.submit('search');
  await settle();
  assert.equal(call(0).signal.aborted, true, 'the older response is closed');
  assert.deepEqual(events(), ['list.search', 'list.search']);
  // A transport that does not honour the abort still gives the part: it is not applied.
  part.give(answer(2, filled('count', 'stale')));
  await a;
  assert.deepEqual(context.zone('count').state, {}, 'the read is no longer in flight: its pending zone is emptied at once, not pending, no stale value');
  call(1).answer(answer(3, [{ op: 'set', zoneId: 'list', state: { text: 'other rows' } }]));
  await b;
  assert.equal(context.zone('list').state.text, 'other rows');
  assert.deepEqual(context.zone('count').state, {}, 'the newer answer did not carry it: emptied, not pending');
  assert.equal(context.zone('search').busy, false);
  assert.deepEqual(settled.map((s) => s.outcome), ['superseded', 'applied']);
});

test('ADR-072 supersede by a read of the same zone that carries the zone: the newer value stays', async () => {
  const { context, call } = await page();
  const a = context.submit('search');
  await settle();
  call(0).answer(first('rows'), false);
  await settle();
  // The same zone asks something else (changed inputs): the same line of intent, so it supersedes.
  context.input('query', 'newer');
  const b = context.submit('search');
  await settle();
  call(1).answer(answer(3, [{ op: 'set', zoneId: 'list', state: { text: 'other rows' } }, ...filled('count', '9')]));
  await Promise.all([a, b]);
  assert.deepEqual(context.zone('count').state, { text: '9', status: 'idle' });
});

test('ADR-071 amendment (0.5.0): a read of another zone waits for the last part; nothing is closed, emptied or lost', async () => {
  const { context, call, settled, events } = await page();
  const a = context.submit('search');
  await settle();
  const part = call(0).answer(first('rows of search'), false);
  await settle();
  const b = context.submit('other');
  await settle();
  assert.equal(call(0).signal.aborted, false, 'the response in parts stays open');
  assert.deepEqual(events(), ['list.search'], 'the other read is not sent yet');
  assert.equal(context.zone('count').state.status, 'processing', 'the pending zone is still pending');
  assert.equal(context.zone('search').busy, true);
  part.give(answer(2, filled('count', '12')));
  await a;
  await settle();
  assert.deepEqual(context.zone('count').state, { text: '12', status: 'idle' }, 'the late value arrived');
  assert.deepEqual(events(), ['list.search', 'list.other'], 'then the waiting read is sent');
  assert.equal(call(1).request.stateVersion, 2, 'with the version the first read left');
  call(1).answer(answer(3, [{ op: 'set', zoneId: 'list', state: { text: 'other rows' } }]));
  await b;
  await settle();
  assert.equal(context.zone('list').state.text, 'other rows');
  assert.deepEqual(context.zone('count').state, { text: '12', status: 'idle' }, 'and the late value is still there');
  assert.deepEqual(settled.map((s) => s.outcome), ['applied', 'applied']);
});

test('ADR-072 supersede by a newer read that sets the pending zone itself: its value is shown, not emptied, not pending', async () => {
  const { context, call } = await page();
  context.input('query', 'ab');
  const a = context.submit('search');
  await settle();
  call(0).answer(first('rows'), false);
  await settle();
  assert.equal(context.zone('count').state.status, 'processing');
  context.input('query', 'abc');
  const b = context.submit('search');
  await settle();
  // The newer answer is whole (no parts) and sets the zone the older read left pending: a `set` merges,
  // so the zone must not inherit "pending" (it would be emptied when nothing is in flight).
  call(1).answer(answer(2, [{ op: 'set', zoneId: 'count', state: { text: '7' } }]));
  await Promise.all([a, b]);
  await settle();
  assert.deepEqual(context.zone('count').state, { text: '7' });
});

test('ADR-072 supersede by a write: the write is sent at once, and the read is asked again after it (defect (a) of the prototype)', async () => {
  const { context, call, events, settled } = await page();
  context.input('query', 'ab');
  const a = context.submit('search');
  await settle();
  const part = call(0).answer(first('rows'), false);
  await settle();
  const w = context.submit('save');
  await settle();
  assert.deepEqual(events(), ['list.search', 'list.save'], 'the write does not wait for the parts');
  assert.equal(call(0).signal.aborted, true);
  part.give(answer(2, filled('count', 'stale')));
  await a;
  assert.notEqual(context.zone('count').state.status, 'processing', 'the read is no longer in flight: its late zone is emptied, not busy, while the write is in flight');
  assert.ok(!('text' in context.zone('count').state) || context.zone('count').state.text === '', 'and holds no stale value');
  context.input('query', 'abc');
  call(1).answer(answer(5, [{ op: 'set', zoneId: 'saved', state: { status: 'success', text: 'Saved.' } }]));
  await w;
  await settle();
  assert.deepEqual(events(), ['list.search', 'list.save', 'list.search'], 'the read is asked again, once');
  assert.equal(call(2).request.payload['query'], 'abc', 'with the inputs of that moment');
  assert.equal(call(2).request.stateVersion, 5, 'and the version the write left');
  const again = call(2).answer(first('rows again', 5), false);
  await settle();
  assert.equal(context.zone('count').state.status, 'processing');
  again.give(answer(5, filled('count', '43')));
  await settle();
  assert.deepEqual(context.zone('count').state, { text: '43', status: 'idle' }, 'the late zone is not left empty for good');
  assert.deepEqual(settled.map((s) => s.outcome), ['superseded', 'applied', 'applied']);
  assert.equal(context.zone('saved').state.text, 'Saved.');
});

test('ADR-071 decision 6 is unchanged: a write that supersedes a read that has not answered does not ask it again', async () => {
  const { context, call, events } = await page();
  const a = context.submit('search');
  await settle();
  const w = context.submit('save');
  await settle();
  call(0).fail(new DOMException('The operation was aborted.', 'AbortError'));
  call(1).answer(answer(5, []));
  await Promise.all([a, w]);
  await settle();
  assert.deepEqual(events(), ['list.search', 'list.save']);
});

test('ADR-072 dropped presses: the same read again and a poll press are dropped while parts are pending', async () => {
  const { context, call, events } = await page();
  const a = context.submit('search');
  await settle();
  const part = call(0).answer(first('rows'), false);
  await settle();
  await context.submit('search');
  await context.submit('other', undefined, undefined, '1');
  await settle();
  assert.deepEqual(events(), ['list.search'], 'neither the same read nor the poll press is sent');
  assert.equal(call(0).signal.aborted, false, 'and neither closes the response');
  part.give(answer(2, filled('count', '1')));
  await a;
});

test('ADR-072 unmount: the response is closed, nothing more is applied and nothing is settled', async () => {
  const { context, call, settled } = await page();
  const a = context.submit('search');
  await settle();
  const part = call(0).answer(first('rows'), false);
  await settle();
  context.unmount();
  assert.equal(call(0).signal.aborted, true);
  part.give(answer(2, filled('count', '42')));
  await a;
  assert.deepEqual(settled, []);
});

for (const [name, error, outcome, text] of [
  ['the timeout, or the network, in the middle of the parts', new TransportError('network', 'timeout'), 'network-error', 'No network.'],
  ['a part that cannot be read', new TransportError('protocol', 'answer (HTTP 200)', 200), 'protocol-error', 'Something failed.'],
] as const) {
  test(`ADR-072 ${name}: the message is shown, the pending zone is emptied and nothing stays busy`, async () => {
    const { context, call, settled } = await page();
    const a = context.submit('search');
    await settle();
    const part = call(0).answer(first('rows'), false);
    await settle();
    part.fail(error);
    await a;
    assert.equal(context.zone('list').state.text, 'rows', 'what the first answer painted stays');
    assert.deepEqual(context.zone('count').state, {}, 'emptied: never a stale value, never pending for good');
    assert.equal(context.zone('search').busy, false);
    assert.deepEqual(context.zone('note').state, { status: 'error', text });
    assert.deepEqual(settled.map((s) => s.outcome), [outcome]);
  });
}

test('ADR-072 refused part: a terminal refusal ends the answer with its message; no later part is asked for', async () => {
  const { context, call, settled } = await page();
  const a = context.submit('search');
  await settle();
  const part = call(0).answer(answer(2, [{ op: 'set', zoneId: 'list', state: { text: 'rows' } }, ...pending('count'), ...pending('facets')]), false);
  await settle();
  const after = part.give(refusal('UNAUTHENTICATED', 'Session not valid.'), false);
  await a;
  assert.equal(after.asked, 0, 'nothing follows a refusal');
  assert.deepEqual(context.zone('count').state, {});
  assert.deepEqual(context.zone('facets').state, {});
  assert.deepEqual(context.zone('note').state, { status: 'error', text: 'Session not valid.' });
  assert.equal(context.zone('search').busy, false);
  assert.deepEqual(settled.map((s) => s.outcome), ['UNAUTHENTICATED']);
});

test('ADR-072 a part that does not fit the state held: the response is closed and the state is read again', async () => {
  const { context, call, settled } = await page();
  const a = context.submit('search');
  await settle();
  const part = call(0).answer(first('rows'), false);
  await settle();
  part.give(answer(2, [{ op: 'item', zoneId: 'facets', key: 'nope', state: { text: 'x' } }]), false);
  await a;
  assert.equal(call(0).signal.aborted, true, 'no later part is read');
  assert.deepEqual(settled.map((s) => s.outcome), ['resync']);
  assert.equal(context.zone('count').state.text, '7', 'the state read is the whole truth again');
  assert.equal(context.zone('search').busy, false);
});

/* ── the module that reads the lines ── */

const body = (chunks: string[], end: 'close' | 'error' = 'close'): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        if (end === 'close') controller.close();
        else controller.error(new TypeError('network'));
      },
    }),
  );

// Review finding 1: "processing" is a valid status of the 0.9 grammar that a server may give with no parts at
// all. Only the zones the first answer of a read in parts left pending are emptied; anything else is 0.2.3.
for (const which of ['search', 'other', 'save'] as const) {
  test(`no promise anywhere: a zone the server's state marks processing is kept through a whole-answer ${which}, as in 0.2.3`, async () => {
    const running = { ...structuredClone(initial), zones: { ...structuredClone(initial).zones, count: { status: 'processing', text: 'Import running' } } } as typeof initial;
    const { context, call } = await page(running);
    const sent = context.submit(which);
    await settle();
    assert.deepEqual(context.zone('count').state, { status: 'processing', text: 'Import running' }, 'while the event is in flight');
    call(0).answer(answer(2, [{ op: 'set', zoneId: 'list', state: { text: 'new' } }]));
    await sent;
    await settle();
    assert.deepEqual(context.zone('count').state, { status: 'processing', text: 'Import running' }, 'after it settled');
  });
}

test('a read in parts empties only the zones ITS first answer left pending, not a zone the server marks processing', async () => {
  const running = { ...structuredClone(initial), zones: { ...structuredClone(initial).zones, saved: { status: 'processing', text: 'Import running' } } } as typeof initial;
  const { context, call } = await page(running);
  const a = context.submit('search');
  await settle();
  const part = call(0).answer(first('rows'), false);
  await settle();
  assert.equal(context.zone('count').state.status, 'processing');
  part.give(refusal('INTERNAL', 'Failed.'));
  await a;
  await settle();
  assert.deepEqual(context.zone('count').state, {}, 'its own pending zone is emptied');
  assert.deepEqual(context.zone('saved').state, { status: 'processing', text: 'Import running' }, 'the server\'s own processing zone is untouched');
});


type Line = { a?: number; b?: number; c?: string };
const asObject = (text: string): Line => JSON.parse(text) as Line;

test('ADR-072 module late: whole lines, however the body was cut into chunks; each but the last has more', async () => {
  const decoded: string[] = [];
  const first = await lines(body(['{"a":', '1}\n{"b"', ':2}\n', '{"c":"é"}\n']), '2', TransportError, (text) => {
    decoded.push(text);
    return asObject(text);
  });
  assert.deepEqual({ ...first, more: undefined }, { a: 1, more: undefined });
  assert.deepEqual(decoded, ['{"a":1}'], 'a line is decoded when it is asked for, not before');
  const second = await first.more?.();
  assert.equal(second?.b, 2);
  const third = await second?.more?.();
  assert.equal(third?.c, 'é');
  assert.equal(third?.more, undefined, 'the last line has nothing after it');
});

test('ADR-072 module late: a body that ends before a whole line, or fails, rejects (a cut line is never decoded)', async () => {
  const network = (error: unknown) => error instanceof TransportError && error.kind === 'network';
  const decoded: string[] = [];
  const cut = await lines(body(['{"a":1}\n{"b"']), '1', TransportError, (text) => {
    decoded.push(text);
    return asObject(text);
  });
  await assert.rejects(cut.more?.() as Promise<unknown>, network);
  assert.deepEqual(decoded, ['{"a":1}']);
  // The body ends after a whole line while the header promised another: not a complete answer.
  const short = await lines(body(['{"a":1}\n']), '1', TransportError, asObject);
  await assert.rejects(short.more?.() as Promise<unknown>, network);
  await assert.rejects(async () => {
    const failed = await lines(body(['{"a":1}\n'], 'error'), '1', TransportError, asObject);
    await failed.more?.();
  }, network);
  await assert.rejects(lines(body([]), '1', TransportError, asObject), network);
});

test('ADR-072 module late: a malformed header, or bytes after the last line, is the core\'s protocol error, never another error', async () => {
  const protocol = (error: unknown) => error instanceof TransportError && error.kind === 'protocol';
  for (const header of ['', '0', 'abc', '-1', '1e9', '1.5', '100', ' 2', '2,2']) {
    await assert.rejects(lines(body(['{"a":1}\n{"b":2}\n']), header, TransportError, asObject), protocol, `header "${header}"`);
  }
  // The header promised one later line; a third line arrived with the second.
  const extra = await lines(body(['{"a":1}\n', '{"b":2}\n{"c":"x"}\n']), '1', TransportError, asObject);
  await assert.rejects(extra.more?.() as Promise<unknown>, protocol);
});
