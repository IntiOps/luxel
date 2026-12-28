// ADR-075 criterion C-21: what the runtime, unchanged, does with a 403 whose body is a refusal with the code
// CONTAINED. The real HTTP transport and the real context, with a simulated fetch; a renderer that records what it
// is given. What a renderer paints from that state is not asserted here (the e2e half of C-21).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DynamicState, StaticManifest } from '@luxel-framework/protocol';
import { validateStaticManifest } from '@luxel-framework/protocol';
import { Context } from '../src/core/context.js';
import type { Renderer, RendererModule } from '../src/core/types.js';
import { createHttpTransport } from '../src/transport/http.js';

const VIEW = 'ledger';
const TEXT = 'Esta acción no está disponible temporalmente.';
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
    { zoneId: 'save', kind: 'action', label: 'Save', action: { event: 'ledger.save', statusZone: 'note' } },
    { zoneId: 'bare', kind: 'action', label: 'Bare', action: { event: 'ledger.bare' } },
    { zoneId: 'note', kind: 'status' },
  ],
  events: [{ event: 'ledger.save', fields: [] }, { event: 'ledger.bare', fields: [] }],
  fallbacks: [],
  messages: { network: 'No network.', unexpected: 'Something failed.' },
};
const initial: DynamicState = { vsa: '0.9.0', type: 'DynamicState', viewId: VIEW, stateVersion: 1, viewToken: 'v1.k1.eyJ2IjoidCJ9.c2lnbmF0dXJlLXBsYWNlaG9sZGVy', zones: { line: { text: 'settled' } } };

function page(refusal: unknown, status = 403) {
  const sent: unknown[][] = [];
  let stateLoads = 0;
  const respond = (body: unknown, headers: Record<string, string> = {}, code = 200) => new Response(JSON.stringify(body), { status: code, headers });
  const fetchImpl = (async (url: string, init: RequestInit) => {
    if (url.endsWith('.json')) return respond(manifest);
    if (url.includes('/view/')) {
      stateLoads += 1;
      return respond(initial, { 'X-Luxel-CSRF': 'csrf-1' });
    }
    sent.push(JSON.parse(String(init.body)) as unknown[]);
    return respond(refusal, {}, status);
  }) as unknown as typeof fetch;
  let updates = 0;
  const renderer: RendererModule = { capability: { name: 'render.dom', version: '1.0.0' }, available: () => true, create: (): Renderer => ({ mount: () => undefined, update: () => {
      updates += 1;
    }, unmount: () => undefined }) as unknown as Renderer };
  let id = 0;
  const context = new Context(
    { id: 'c1', host: { textContent: '' } as unknown as HTMLElement, viewId: VIEW, manifestUrl: '/m.json', manifestIntegrity: `sha256-${'A'.repeat(43)}=`, gateway: '/_luxel', renderer: 'render.dom' },
    { transport: createHttpTransport('/_luxel', { fetch: fetchImpl }), renderers: [renderer], navigate: () => undefined, randomId: () => `event-id-${String(++id).padStart(8, '0')}` },
  );
  const settled: { eventId: string; outcome: string }[] = [];
  context.on('event:settled', (detail) => settled.push(detail as { eventId: string; outcome: string }));
  return { context, sent, settled, updates: () => updates, stateLoads: () => stateLoads };
}
const refusal = { e: 'CONTAINED', m: TEXT, r: 'retry' };

test('C-21 the test manifest is a valid manifest', () => {
  assert.equal(validateStaticManifest(manifest).ok, true);
});

test('C-21 a 403 CONTAINED answer: the fixed text is in the status zone as an error, the busy state ends, nothing is reloaded', async () => {
  const { context, sent, settled, updates, stateLoads } = page(refusal);
  await context.mount();
  const before = updates();
  await context.submit('save');
  assert.equal(sent.length, 1, 'one request left');
  assert.deepEqual(context.zone('note').state, { status: 'error', text: TEXT }, 'the status zone holds the refusal\'s own text');
  assert.equal(context.zone('save').busy, false, 'the action is no longer busy');
  assert.equal(context.zone('save').disabled, false, 'and it is not disabled: the control stays usable');
  assert.ok(updates() > before, 'the renderer was told');
  assert.deepEqual(settled.map((s) => s.outcome), ['CONTAINED'], 'the context reports the code it was given');
  assert.equal(stateLoads(), 1, 'recovery "retry" reloads no state (only the mount did)');
  assert.equal(context.zone('line').state.text, 'settled', 'the view\'s state is untouched');
});

test('C-21 recovery "retry": the next identical send carries the same event id', async () => {
  const { context, sent } = page(refusal);
  await context.mount();
  await context.submit('save');
  await context.submit('save');
  assert.equal(sent.length, 2);
  // The wire of a write: [vsa, viewId, event index, event id, state version, inputs].
  assert.equal(typeof sent[0]?.[3], 'string');
  assert.equal(sent[1]?.[3], sent[0]?.[3], 'the same event id: a refusal that claimed nothing can be sent again');
});

test('C-21 an action with no status zone: nothing is shown, the busy state ends (the limit recorded in GAPS.md)', async () => {
  const { context, settled } = page(refusal);
  await context.mount();
  await context.submit('bare');
  assert.deepEqual(context.zone('note').state, {}, 'no text anywhere');
  assert.equal(context.zone('bare').busy, false);
  assert.deepEqual(settled.map((s) => s.outcome), ['CONTAINED']);
});

test('C-21 the status does not matter to the runtime: the same body with 503 is read the same way', async () => {
  const { context } = page(refusal, 503);
  await context.mount();
  await context.submit('save');
  assert.deepEqual(context.zone('note').state, { status: 'error', text: TEXT });
});
