import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Delta, type DynamicState, type ErrorResponse, type EventResponse, PROTOCOL_VERSION, type StaticManifest, validateStaticManifest } from '@luxel-framework/protocol';
import { selectRenderer } from '../src/core/capabilities.js';
import { Context } from '../src/core/context.js';
import { createRuntime } from '../src/core/runtime.js';
import { type OutgoingEvent, type Renderer, type RendererModule, type Transport, TransportError } from '../src/core/types.js';
import { ViewState } from '../src/core/view-state.js';
import { domRenderer } from '../src/renderers/dom.js';
import { createVisualRendererModule } from '../src/renderers/visual/index.js';
import { computeScale, hitTest, mergeRects, snap, toLayout, wrapText } from '../src/renderers/visual/geometry.js';
import { type StampContext, stampText } from '../src/renderers/visual/stamp.js';
import { createHttpTransport, DEFAULT_TIMEOUT_MS } from '../src/transport/http.js';

/* ── fixtures ─────────────────────────────────────────────────────── */

const TOKEN = 'v1.k1.eyJ2IjoidCJ9.c2lnbmF0dXJlLXBsYWNlaG9sZGVy';
const MANIFEST_SRI = `sha256-${'A'.repeat(43)}=`;

const manifest: StaticManifest = {
  vsa: '0.6.0',
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId: 'secure-transfer',
  title: 'T',
  requires: [{ name: 'zone.input', version: '^1.0.0' }],
  optional: [{ name: 'a11y.semantic-bridge', version: '^1.0.0' }],
  trustDomain: 'self',
  dataClass: 'confidential',
  zones: [
    { zoneId: 'balance', kind: 'money', label: 'Saldo' },
    { zoneId: 'amount', kind: 'input', label: 'Monto', input: { inputType: 'money', maxLength: 16, required: true } },
    { zoneId: 'go', kind: 'action', label: 'Pagar', action: { event: 'transfer.submit', statusZone: 'result', busyLabel: 'Pagando…' } },
    { zoneId: 'result', kind: 'status' },
  ],
  events: [{ event: 'transfer.submit', fields: [{ name: 'amount', type: 'text' }] }],
  fallbacks: [{ capability: 'render.canvas', use: 'render.dom' }],
  messages: { network: 'Sin red.' },
};

const state = (version: number, zones: DynamicState['zones'] = { balance: { text: '$15.00' } }): DynamicState => ({
  vsa: '0.6.0',
  type: 'DynamicState',
  viewId: 'secure-transfer',
  stateVersion: version,
  viewToken: TOKEN,
  zones,
});

const fakeRenderer = (log: string[][] = []): RendererModule => ({
  capability: { name: 'render.dom', version: '1.0.0' },
  available: () => true,
  create: (): Renderer => ({ mount: () => undefined, update: (ids) => void log.push([...ids]), unmount: () => undefined }),
});

/* ── view state: deltas ───────────────────────────────────────────── */

test('ViewState: applies in order, ignores duplicates, asks for resync otherwise', () => {
  const view = new ViewState('secure-transfer');
  view.replace(state(3));
  const known = new Set(['balance', 'result']);
  // VSA 0.7 (Sprint 7): the version is the server's, derived from the resources the view shows.
  // The view adopts the version of each answer; it never computes with it.
  const delta = (version: number, zoneId = 'balance') => ({
    vsa: '0.7.0',
    type: 'Delta' as const,
    viewId: 'secure-transfer',
    stateVersion: version,
    ops: [{ op: 'set' as const, zoneId, state: { text: `v${version}` } }],
  });
  assert.deepEqual(view.apply(delta(4), known), { kind: 'applied', zoneIds: ['balance'] });
  assert.equal(view.stateVersion, 4);
  assert.equal(view.zones.get('balance')?.text, 'v4');
  assert.deepEqual(view.apply(delta(9), known), { kind: 'applied', zoneIds: ['balance'] }, 'a version moved by a write elsewhere is adopted');
  assert.equal(view.stateVersion, 9);
  assert.deepEqual(view.apply(delta(10, 'ghost'), known), { kind: 'resync' }, 'unknown zone');
  assert.deepEqual(view.apply({ ...delta(10), viewId: 'other' }, known), { kind: 'resync' }, 'another view');
  assert.equal(view.stateVersion, 9, 'nothing applied by a refused delta');
});

test('ViewState: item ops insert, remove and move by key; an op that does not fit asks for a resync', () => {
  const view = new ViewState('agencies');
  view.replace({ vsa: '0.7.0', type: 'DynamicState', viewId: 'agencies', stateVersion: 1, viewToken: TOKEN, zones: { rows: { items: [{ key: 'a', text: ['A'] }, { key: 'b', text: ['B'] }] } } });
  const known = new Set(['rows']);
  const apply = (ops: Delta['ops']) => view.apply({ vsa: '0.7.0', type: 'Delta', viewId: 'agencies', stateVersion: 2, ops }, known);
  const keys = () => view.zones.get('rows')?.items?.map((i) => i.key).join(',');
  assert.equal(apply([{ op: 'insert', zoneId: 'rows', key: 'c', state: { text: ['C'] }, after: 'a' }]).kind, 'applied');
  assert.equal(keys(), 'a,c,b');
  assert.equal(apply([{ op: 'insert', zoneId: 'rows', key: 'z', state: { text: ['Z'] }, after: '' }]).kind, 'applied');
  assert.equal(keys(), 'z,a,c,b');
  assert.equal(apply([{ op: 'move', zoneId: 'rows', key: 'z', after: 'b' }]).kind, 'applied');
  assert.equal(keys(), 'a,c,b,z');
  assert.equal(apply([{ op: 'remove', zoneId: 'rows', key: 'c' }]).kind, 'applied');
  assert.equal(keys(), 'a,b,z');
  assert.equal(apply([{ op: 'item', zoneId: 'rows', key: 'b', state: { text: ['B2'] } }]).kind, 'applied');
  assert.deepEqual(view.zones.get('rows')?.items?.[1], { key: 'b', text: ['B2'] });
  assert.equal(apply([{ op: 'insert', zoneId: 'rows', key: 'a', state: { text: ['dup'] }, after: '' }]).kind, 'resync', 'insert of a key already there');
  assert.equal(apply([{ op: 'remove', zoneId: 'rows', key: 'nope' }]).kind, 'resync', 'remove of a missing key');
  assert.equal(apply([{ op: 'move', zoneId: 'rows', key: 'a', after: 'a' }]).kind, 'resync', 'move after itself');
  assert.equal(apply([{ op: 'insert', zoneId: 'rows', key: 'q', state: { text: ['Q'] }, after: 'nope' }]).kind, 'resync', 'insert after a missing key');
  assert.equal(keys(), 'a,b,z', 'nothing applied by a refused delta');
});

test('ViewState: clear removes a zone; replace rejects another view', () => {
  const view = new ViewState('secure-transfer');
  view.replace(state(0, { result: { status: 'error', text: 'x' } }));
  view.apply({ vsa: '0.7.0', type: 'Delta', viewId: 'secure-transfer', stateVersion: 1, ops: [{ op: 'clear', zoneId: 'result' }] }, new Set(['result']));
  assert.equal(view.zones.has('result'), false);
  assert.throws(() => view.replace({ ...state(1), viewId: 'login' }));
});

/* ── capabilities ─────────────────────────────────────────────────── */

test('selectRenderer: requested, declared fallback, none (negotiation is the host\'s, ADR-016)', () => {
  const dom = fakeRenderer();
  const canvas: RendererModule = { capability: { name: 'render.canvas', version: '1.0.0' }, available: () => false, create: dom.create };
  const direct = selectRenderer(manifest, 'render.dom', [dom, canvas]);
  assert.ok(direct.ok && direct.selection.renderer === dom && !direct.selection.fallbackFrom);
  const fallback = selectRenderer(manifest, 'render.canvas', [dom, canvas]);
  assert.ok(fallback.ok && fallback.selection.renderer === dom && fallback.selection.fallbackFrom === 'render.canvas');
  const none = selectRenderer({ ...manifest, fallbacks: [] }, 'render.canvas', [dom, canvas]);
  assert.equal(none.ok, false);
  const unsupported = selectRenderer(manifest, 'render.dom', [{ ...dom, supports: () => false }]);
  assert.equal(unsupported.ok, false, 'a renderer that does not support the manifest is not used');
});

test('renderer extensions: each renderer validates only its own, the core passes them untouched', () => {
  const canvasModule = { ...createVisualRendererModule(null), available: () => true };
  const domModule = { ...domRenderer, available: () => true };
  const withExtensions = (extensions: StaticManifest['extensions']): StaticManifest => ({
    ...manifest,
    optional: [{ name: 'render.dom', version: '^1.0.0' }, { name: 'render.canvas', version: '^1.0.0' }, { name: 'projection.slots', version: '^1.0.0' }],
    ...(extensions ? { extensions } : {}),
  });
  // Sprint 6 (ADR-017): Luxel DOM resumes a filled page or projects one (dynamic module), so it
  // needs no projection.slots@1; it refuses only an invalid render.dom@1 layout.
  const projection = { template: '/_luxel/a/v.000000000000.html', map: '/_luxel/a/v.slots.000000000000.json' };
  const canvasLayout = {
    template: '/_luxel/a/t.000000000000.svg',
    width: 400,
    height: 300,
    slots: { balance: { box: { x: 0, y: 0, w: 400, h: 40 }, labelFont: { size: 13, weight: 400 }, labelColor: 'muted' } },
  };
  // render.canvas@1 is required by Visual; Luxel DOM lays zones out in order without a layout.
  assert.equal(domModule.supports?.(withExtensions(undefined)), true);
  assert.equal(domModule.supports?.(withExtensions({ 'projection.slots@1': projection })), true);
  assert.equal(canvasModule.supports?.(withExtensions(undefined)), false);
  assert.equal(canvasModule.supports?.(withExtensions({ 'render.canvas@1': canvasLayout })), true);
  // A payload that passes the core's generic check but not the extension's grammar.
  const badCanvas = withExtensions({ 'render.canvas@1': { ...canvasLayout, template: 'https://cdn.example/t.svg' }, 'projection.slots@1': projection });
  assert.equal(validateStaticManifest(badCanvas).ok, true, 'the core does not know the canvas grammar');
  assert.equal(canvasModule.supports?.(badCanvas), false);
  const fellBack = selectRenderer(badCanvas, 'render.canvas', [domModule, canvasModule]);
  assert.ok(fellBack.ok && fellBack.selection.renderer === domModule && fellBack.selection.fallbackFrom === 'render.canvas');
  // The host validates render.dom@1 at start-up and the manifest arrives with its integrity
  // (ADR-016): Luxel DOM supports any manifest the host serves.
  assert.equal(domModule.supports?.(withExtensions({ 'render.dom@1': { root: { el: 'div', children: [] } } })), true);
  // Another renderer's extension is irrelevant to each one.
  assert.equal(domModule.supports?.(badCanvas), true);
});

/* ── transport ────────────────────────────────────────────────────── */

test('HTTP transport validates every message and reads the CSRF header', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const respond = (body: unknown, headers: Record<string, string> = {}, status = 200) => new Response(JSON.stringify(body), { status, headers });
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith('.json')) return respond(manifest);
    if (url.includes('/view/')) return respond(state(2), { 'X-Luxel-CSRF': 'csrf-1' });
    return respond({ e: 'STATE_CONFLICT', m: 'x', r: 'refresh' }, {}, 409);
  }) as typeof fetch;
  const transport = createHttpTransport('/_luxel', { fetch: fetchImpl });
  const signal = new AbortController().signal;
  assert.equal((await transport.fetchManifest('/m.json', MANIFEST_SRI, signal)).viewId, 'secure-transfer');
  assert.equal(calls[0]?.init.integrity, MANIFEST_SRI, 'the manifest is fetched with its SRI (ADR-016)');
  await assert.rejects(transport.fetchManifest('/m.json', 'sha256-short', signal), (e: unknown) => e instanceof TransportError && e.kind === 'protocol');
  const { csrfToken } = await transport.fetchState('secure-transfer', signal);
  assert.equal(csrfToken, 'csrf-1');
  assert.equal(calls[1]?.init.cache, undefined, 'default cache mode: the server answers no-store (ADR-008)');
  assert.equal(calls[1]?.init.credentials, 'same-origin');
  const event: OutgoingEvent = { event: 'transfer.submit', eventId: 'event-id-00000001', stateVersion: 2, viewToken: TOKEN, payload: { amount: '1.00' } };
  const answer = await transport.sendEvent(manifest, event, 'csrf-1', signal);
  assert.equal(answer.type, 'ErrorResponse');
  const eventCall = calls[2];
  assert.ok(eventCall);
  assert.equal((eventCall.init.headers as Record<string, string>)['x-csrf-token'], 'csrf-1');
  // VSA 0.8 (Sprint 9, ADR-042): the page's context in headers, the body without the token.
  assert.equal((eventCall.init.headers as Record<string, string>)['avt'], TOKEN);
  assert.equal(eventCall.init.body, `["${PROTOCOL_VERSION}","secure-transfer",0,"event-id-00000001",2,["1.00"]]`, 'compact request (0.8)');
  assert.ok(!String(eventCall.init.body).includes(TOKEN) && !eventCall.url.includes(TOKEN), 'the token is neither in the body nor in the URL');
  // An answer in another format (a 0.5 error object) is a protocol error, never applied.
  const old = createHttpTransport('/_luxel', { fetch: (async () => respond({ vsa: '0.5.0', type: 'ErrorResponse', code: 'VALIDATION', message: 'x', recovery: 'none' }, {}, 400)) as unknown as typeof fetch });
  await assert.rejects(old.sendEvent(manifest, event, null, signal), (e: unknown) => e instanceof TransportError && e.kind === 'protocol');

  // Sprint 7: the runtime no longer re-checks the protocol version of a manifest. Its bytes are
  // pinned by SRI to the ones the host negotiated against these modules at start-up (ADR-016).
  const oldManifest = createHttpTransport('/_luxel', { fetch: (async () => respond({ ...manifest, vsa: '0.5.0' })) as unknown as typeof fetch });
  assert.equal((await oldManifest.fetchManifest('/m.json', MANIFEST_SRI, signal)).vsa, '0.5.0');
  const proto = createHttpTransport('/_luxel', { fetch: (async () => new Response('{"__proto__":{"x":1}}', { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch });
  await assert.rejects(proto.fetchState('secure-transfer', signal), (e: unknown) => e instanceof TransportError && e.kind === 'protocol', 'a __proto__ key is refused by the parser (SEC-S7)');
  const bad = createHttpTransport('/_luxel', { fetch: (async () => respond({ ...state(1), extra: true })) as unknown as typeof fetch });
  await assert.rejects(bad.fetchState('secure-transfer', signal), (e: unknown) => e instanceof TransportError && e.kind === 'protocol');
  const html = createHttpTransport('/_luxel', { fetch: (async () => new Response('<b>no</b>')) as unknown as typeof fetch });
  await assert.rejects(html.sendEvent(manifest, event, null, signal), (e: unknown) => e instanceof TransportError && e.kind === 'protocol');
  const offline = createHttpTransport('/_luxel', {
    fetch: (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch,
  });
  await assert.rejects(offline.sendEvent(manifest, event, null, signal), (e: unknown) => e instanceof TransportError && e.kind === 'network');
  assert.throws(() => createHttpTransport('https://evil.example/_luxel'));
});

test('transport: a request that hangs past timeoutMs is a network error; unmount still aborts', async () => {
  // A fetch that never answers on its own: it settles only when its signal aborts.
  const hanging = ((_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)))) as unknown as typeof fetch;
  const transport = createHttpTransport('/_luxel', { fetch: hanging, timeoutMs: 40 });
  const started = Date.now();
  await assert.rejects(
    transport.sendEvent(manifest, { event: 'transfer.submit', eventId: 'event-id-00000001', stateVersion: 0, viewToken: TOKEN, payload: {} }, null, new AbortController().signal),
    (e: unknown) => e instanceof TransportError && e.kind === 'network' && e.message === 'timeout',
  );
  assert.ok(Date.now() - started >= 35, 'not before the timeout');
  // The context's own abort (unmount) is not turned into a network error.
  const unmount = new AbortController();
  const pending = createHttpTransport('/_luxel', { fetch: hanging, timeoutMs: 60_000 }).fetchState('secure-transfer', unmount.signal);
  unmount.abort();
  await assert.rejects(pending, (e: unknown) => !(e instanceof TransportError));
  assert.throws(() => createHttpTransport('/_luxel', { timeoutMs: 0 }));
  assert.equal(DEFAULT_TIMEOUT_MS, 15_000);
});

/* ── context transitions ──────────────────────────────────────────── */

function fakeTransport(answers: (EventResponse | ErrorResponse | Error)[], staticManifest = manifest) {
  const sent: OutgoingEvent[] = [];
  let version = 0;
  const transport: Transport = {
    fetchManifest: async () => staticManifest,
    fetchState: async () => ({ state: state(version), csrfToken: 'csrf' }),
    sendEvent: async (_manifest, request) => {
      sent.push(request);
      const next = answers.shift();
      if (!next) throw new Error('no answer queued');
      if (next instanceof Error) throw next;
      if (next.type === 'EventResponse') version = next.stateVersion;
      return next;
    },
  };
  return { transport, sent };
}

const ok = (eventId: string, from: number, replayed = false): EventResponse => ({
  vsa: '0.7.0',
  type: 'EventResponse',
  viewId: 'secure-transfer',
  eventId,
  stateVersion: from + 1,
  viewToken: TOKEN,
  replayed,
  delta: {
    vsa: '0.7.0',
    type: 'Delta',
    viewId: 'secure-transfer',
    stateVersion: from + 1,
    ops: [
      { op: 'set', zoneId: 'balance', state: { text: '$5.00' } },
      { op: 'set', zoneId: 'amount', state: { value: '' } },
    ],
  },
});

function createContext(transport: Transport, host = { textContent: '' } as unknown as HTMLElement, renderer = fakeRenderer()) {
  let id = 0;
  const nextId = () => {
    id += 1;
    return `event-id-${String(id).padStart(8, '0')}`;
  };
  return new Context(
    { id: 'c1', host, viewId: 'secure-transfer', manifestUrl: '/m.json', manifestIntegrity: MANIFEST_SRI, gateway: '/_luxel', renderer: 'render.dom' },
    { transport, renderers: [renderer], navigate: () => undefined, randomId: nextId },
  );
}

async function mounted(answers: (EventResponse | ErrorResponse | Error)[], staticManifest = manifest) {
  const { transport, sent } = fakeTransport(answers, staticManifest);
  const updates: string[][] = [];
  const phases: unknown[] = [];
  const context = createContext(transport, undefined, fakeRenderer(updates));
  context.on('phase', (p) => phases.push(p));
  await context.mount();
  return { context, sent, updates, phases };
}

test('Context lifecycle: created → loading → mounted → unmounted; tokens dropped', async () => {
  const { context, phases } = await mounted([]);
  assert.deepEqual(phases, ['loading', 'mounted']);
  assert.equal(context.zone('balance').state.text, '$15.00');
  context.unmount();
  assert.equal(context.phase, 'unmounted');
});

test('Context submit: busy while in flight, delta applied, server clears the input', async () => {
  const { context, sent } = await mounted([ok('event-id-00000001', 0)]);
  context.input('amount', '10');
  const flight = context.submit('go');
  assert.equal(context.zone('go').busy, true);
  assert.equal(context.zone('go').label, 'Pagando…');
  assert.equal(context.zone('amount').disabled, true);
  await flight;
  assert.equal(sent[0]?.payload['amount'], '10');
  assert.equal(sent[0]?.stateVersion, 0);
  assert.equal(context.zone('balance').state.text, '$5.00');
  assert.equal(context.zone('amount').value, '', 'server-set value wins');
  assert.equal(context.zone('go').busy, false);
  assert.equal(context.stateVersion, 1);
});

test('Context: a double submit while busy sends one event', async () => {
  const { context, sent } = await mounted([ok('event-id-00000001', 0)]);
  context.input('amount', '10');
  await Promise.all([context.submit('go'), context.submit('go')]);
  assert.equal(sent.length, 1);
});

test('Context: duplicate intents queued before resume send one write', async () => {
  const answer = ok('event-id-00000001', 0);
  const { transport, sent } = fakeTransport([answer, ok('event-id-00000002', 1)], {
    ...manifest,
    zones: [
      ...manifest.zones,
      { zoneId: 'go-again', kind: 'action', action: { event: 'transfer.submit' } },
      { zoneId: 'other', kind: 'action', action: { event: 'transfer.other' } },
    ],
    events: [...manifest.events, { event: 'transfer.other', fields: [] }],
  });
  const host = {
    querySelector: () => ({ textContent: JSON.stringify({ v: 0, t: TOKEN, c: 'csrf-token-00001', z: {} }) }),
  } as unknown as HTMLElement;
  const renderer = fakeRenderer();
  const context = createContext(transport, host, {
    ...renderer,
    create: () => ({ ...renderer.create(), resume: async (_host, _view, actions) => {
      actions.input('amount', '10');
      return {};
    } }),
  });
  const mount = context.mount();
  assert.equal(context.phase, 'loading');
  await Promise.all([context.submit('go'), context.submit('go'), context.submit('go-again'), context.submit('other')]);
  await mount;
  await Promise.resolve();
  assert.equal(context.phase, 'mounted');
  assert.deepEqual(sent.map(({ event, payload }) => [event, payload]), [
    ['transfer.submit', { amount: '10' }], ['transfer.other', {}],
  ]);
});

test('Context: network error keeps the eventId; an edited payload gets a new one', async () => {
  const { context, sent } = await mounted([
    new TransportError('network', 'offline'),
    ok('event-id-00000001', 0, true),
    new TransportError('network', 'offline'),
  ]);
  context.input('amount', '10');
  await context.submit('go');
  assert.equal(context.zone('result').state.text, 'Sin red.', 'manifest copy shown');
  await context.submit('go');
  assert.equal(sent[0]?.eventId, sent[1]?.eventId, 'retry reuses the id');
  context.input('amount', '20');
  await context.submit('go');
  assert.notEqual(sent[2]?.eventId, sent[1]?.eventId, 'new intent, new id');
});

test('Context: reads and polls preserve an unanswered write ID until the retry is answered', async () => {
  const refresh = ok('unused', 0);
  refresh.delta.ops = [];
  const readFailure = new TransportError('protocol', 'invalid read answer');
  const readRefusal: ErrorResponse = { vsa: '0.9.0', type: 'ErrorResponse', code: 'VALIDATION', message: 'Read refused.', recovery: 'none' };
  const { context, sent } = await mounted([
    new TransportError('network', 'answer lost'), refresh, readFailure, readRefusal,
    ok('event-id-00000001', 0, true), ok('new', 1),
  ], {
    ...manifest,
    zones: [...manifest.zones, { zoneId: 'refresh', kind: 'action', action: { event: 'transfer.refresh' } }],
    events: [...manifest.events, { event: 'transfer.refresh', read: true, fields: [] }],
  });
  context.input('amount', '10');
  await context.submit('go');
  // The poll module presses the same action button a person can press.
  await context.submit('refresh');
  await context.submit('refresh');
  await context.submit('refresh');
  assert.equal(context.stateVersion, 1, 'the read advanced the held version');
  await context.submit('go');
  context.input('amount', '10');
  await context.submit('go');
  assert.deepEqual(sent.map(({ event }) => event), [
    'transfer.submit', 'transfer.refresh', 'transfer.refresh', 'transfer.refresh', 'transfer.submit', 'transfer.submit',
  ]);
  // F3 review for 0.2.0 (2026-12-07). The server hashes the first version along with the write payload.
  assert.equal(sent[0]?.stateVersion, 0);
  assert.equal(sent[4]?.stateVersion, sent[0]?.stateVersion, 'retry resends the first write version');
  assert.equal(sent[4]?.eventId, sent[0]?.eventId, 'retry reuses the unanswered write ID');
  assert.deepEqual(sent[4]?.payload, sent[0]?.payload);
  assert.notEqual(sent[5]?.eventId, sent[4]?.eventId, 'the replay clears the ID for the next write');
});

test('Context: an undecodable write answer preserves the write ID until a decoded refusal', async () => {
  const refused: ErrorResponse = { vsa: '0.9.0', type: 'ErrorResponse', code: 'VALIDATION', message: 'Write refused.', recovery: 'none' };
  const { context, sent } = await mounted([
    new TransportError('protocol', 'answer (HTTP 502)', 502), refused, ok('new', 0),
  ]);
  context.input('amount', '10');
  await context.submit('go');
  assert.equal(context.zone('result').state.text, 'Unexpected error.');
  await context.submit('go');
  assert.equal(context.zone('result').state.text, refused.message);
  assert.equal(sent[1]?.eventId, sent[0]?.eventId);
  await context.submit('go');
  assert.notEqual(sent[2]?.eventId, sent[1]?.eventId);
});

test('Context: STATE_CONFLICT shows the message and refreshes the state', async () => {
  const conflict: ErrorResponse = { vsa: '0.6.0', type: 'ErrorResponse', code: 'STATE_CONFLICT', message: 'Cambió.', recovery: 'refresh' };
  const { context, sent } = await mounted([conflict, ok('event-id-00000002', 0)]);
  context.input('amount', '10');
  await context.submit('go');
  assert.equal(context.zone('result').state.text, 'Cambió.');
  await context.submit('go');
  assert.notEqual(sent[0]?.eventId, sent[1]?.eventId, 'a definitive answer ends the intent');
});

// VSA 0.7 (Sprint 7): the version is the server's (derived from the resources the view shows) and
// the context adopts it: an answer at v8 while holding v0 is applied. The case this test guarded
// (state the delta cannot be applied to) is now an op the held state cannot take.
test('Context: a version moved by a write elsewhere is adopted (0.7)', async () => {
  const { context } = await mounted([ok('event-id-00000001', 7)]);
  context.input('amount', '10');
  await context.submit('go');
  assert.equal(context.stateVersion, 8);
  assert.equal(context.zone('balance').state.text, '$5.00');
});

test('Context: an answer the held state cannot take triggers a resync, not a blind apply', async () => {
  const unfit = ok('event-id-00000001', 0);
  unfit.delta.ops = [{ op: 'item', zoneId: 'balance', key: 'nope', state: { text: 'x' } }];
  const { context } = await mounted([unfit]);
  context.input('amount', '10');
  await context.submit('go');
  assert.equal(context.zone('balance').state.text, '$15.00', 'item op for an item the view does not hold: state re-fetched');
});

test('createRuntime: no globals, duplicate ids rejected, dispose unmounts all', async () => {
  const before = Object.keys(globalThis).length;
  const runtime = createRuntime({ transport: () => fakeTransport([]).transport, renderers: [fakeRenderer()], randomId: () => 'x'.repeat(16), navigate: () => undefined });
  const host = { textContent: '' } as unknown as HTMLElement;
  const spec = { id: 'a', host, viewId: 'secure-transfer', manifestUrl: '/m.json', manifestIntegrity: MANIFEST_SRI, gateway: '/_luxel', renderer: 'render.dom' };
  const a = await runtime.mount(spec);
  await assert.rejects(runtime.mount(spec), /already mounted/);
  const b = await runtime.mount({ ...spec, id: 'b' });
  assert.equal(Object.keys(globalThis).length, before, 'nothing added to globalThis');
  await assert.rejects(runtime.mount({ ...spec, id: 'c', route: 'javascript:{view}' }), /invalid route/);
  runtime.dispose();
  assert.equal(a.phase, 'unmounted');
  assert.equal(b.phase, 'unmounted');
  await assert.rejects(runtime.mount({ ...spec, id: 'd' }), /disposed/);
});

/* ── Luxel Visual geometry ─────────────────────────────────────────── */

test('computeScale: fits the width, never upscales, honours DPR', () => {
  assert.deepEqual(computeScale(448, 508, 1000, 2), { cssWidth: 448, cssHeight: 508, scale: 1, dpr: 2, deviceWidth: 896, deviceHeight: 1016 });
  const small = computeScale(448, 508, 224, 3);
  assert.equal(small.scale, 0.5);
  assert.equal(small.cssHeight, 254);
  assert.equal(small.deviceWidth, 672);
  assert.equal(computeScale(448, 508, 448, Number.NaN).dpr, 1);
});

test('toLayout + hitTest: pointer to layout units, topmost target wins', () => {
  const p = toLayout(116, 230, { left: 100, top: 30 }, 0.5);
  assert.deepEqual(p, { x: 32, y: 400 });
  const targets: [string, { x: number; y: number; w: number; h: number }][] = [
    ['under', { x: 0, y: 0, w: 100, h: 100 }],
    ['over', { x: 50, y: 50, w: 100, h: 100 }],
  ];
  assert.equal(hitTest(targets, 75, 75), 'over');
  assert.equal(hitTest(targets, 10, 10), 'under');
  assert.equal(hitTest(targets, 150, 150), null, 'right/bottom edges are exclusive');
});

test('dirty rectangles: merged until disjoint, snapped to device pixels and clamped', () => {
  const merged = mergeRects([
    { x: 0, y: 0, w: 10, h: 10 },
    { x: 20, y: 0, w: 10, h: 10 },
    { x: 5, y: 0, w: 20, h: 5 },
    { x: 100, y: 100, w: 5, h: 5 },
  ]);
  assert.deepEqual(merged, [
    { x: 0, y: 0, w: 30, h: 10 },
    { x: 100, y: 100, w: 5, h: 5 },
  ]);
  assert.deepEqual(snap({ x: 1.3, y: -4, w: 10.1, h: 20 }, 448, 10, 0.5), { x: 1, y: 0, w: 10.5, h: 10 });
  assert.equal(snap({ x: 500, y: 0, w: 10, h: 10 }, 448, 508, 1), null);
});

test('wrapText: words, long words and paragraphs', () => {
  const measure = (s: string) => s.length * 10;
  assert.deepEqual(wrapText('Pago de $250.50 autorizado', 100, measure), ['Pago de', '$250.50', 'autorizado']);
  assert.deepEqual(wrapText('abcdefghijkl', 50, measure), ['abcde', 'fghij', 'kl']);
  assert.deepEqual(wrapText('a\nb', 100, measure), ['a', 'b']);
});

test('stampText: fillText only, aligned, centred, clipped to the lines that fit', () => {
  const calls: [string, number, number][] = [];
  const ctx: StampContext = {
    font: '',
    fillStyle: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    fillText: (t, x, y) => void calls.push([t, x, y]),
    measureText: (t) => ({ width: t.length * 8 }),
  };
  const lines = stampText(ctx, 'Autorizar Pago', { x: 32, y: 346, w: 384, h: 46 }, { size: 16, weight: 600, align: 'center', color: '#fff' });
  assert.deepEqual(lines, ['Autorizar Pago']);
  assert.deepEqual(calls, [['Autorizar Pago', 224, 369]]);
  assert.equal(ctx.textAlign, 'center');
  assert.match(ctx.font, /^600 16px /);
  calls.length = 0;
  const clipped = stampText(ctx, 'uno dos tres cuatro cinco seis', { x: 0, y: 0, w: 40, h: 25 }, { size: 10, weight: 400, align: 'left', color: '#000' });
  assert.equal(clipped.length, 1, 'only the lines that fit (25 / 13.5 → 1)');
  assert.equal(calls[0]?.[1], 0);
  assert.deepEqual(stampText(ctx, '', { x: 0, y: 0, w: 1, h: 1 }, { size: 10, weight: 400, align: 'left', color: '#000' }), []);
});

test('DOM renderer (Sprint 12.3, C15): only the form whose address is the sign-out route is left to the browser; every other form is sent as an event', () => {
  const listeners = new Map<string, (event: Event) => void>();
  const host = { addEventListener: (type: string, fn: (event: Event) => void) => void listeners.set(type, fn), removeEventListener: () => {} } as unknown as HTMLElement;
  const submitted: string[] = [];
  const renderer = domRenderer.create() as unknown as { listen(host: HTMLElement, actions: { submit(zone: string): void; input(): void }): void };
  renderer.listen(host, { submit: (zone) => void submitted.push(zone), input: () => {} });
  const submit = (attributes: Record<string, string>, zone: string) => {
    let prevented = false;
    const form = { getAttribute: (name: string) => attributes[name] ?? null, hasAttribute: (name: string) => name in attributes, querySelector: () => null };
    (listeners.get('submit') as (event: Event) => void)({ target: form, submitter: { dataset: { zone } }, preventDefault: () => {
      prevented = true;
    } } as unknown as Event);
    return prevented;
  };
  // The sign-out form of <Logout> (`<form method="post" action="/_luxel/logout">`): the browser submits it.
  assert.equal(submit({ method: 'post', action: '/_luxel/logout' }, 'logout'), false, 'the submission is not prevented');
  assert.deepEqual(submitted, [], 'and no event is sent for it');
  // Control: a form of fields (no address) never navigates; its button's zone is sent as an event.
  assert.equal(submit({ method: 'post', novalidate: '' }, 'pay'), true);
  assert.deepEqual(submitted, ['pay']);
  // A form with any other address is handled like a form of fields: it never navigates either.
  for (const action of ['', '/', '/_luxel/event', '/_luxel/logout/', '/_luxel/logout?x=1', ' /_luxel/logout', '/_LUXEL/logout', 'https://evil.example/_luxel/logout', '//evil.example/_luxel/logout']) {
    submitted.length = 0;
    assert.equal(submit({ method: 'post', action }, 'go'), true, JSON.stringify(action));
    assert.deepEqual(submitted, ['go'], JSON.stringify(action));
  }
});
