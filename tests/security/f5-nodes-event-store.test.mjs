import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPgEventStore } from '../../examples/shared/server/vsa/event-store.mjs';
import { productionRefusals } from '../../packages/gateway/dist/src/host.js';
import { createRateLimiter } from '../../packages/gateway/dist/src/index.js';
import { formatRefusal } from '../../packages/gateway/dist/src/start-codes.js';
import { createMemoryEventStore } from '../../packages/server/dist/src/index.js';

const key = Buffer.alloc(32, 7).toString('base64');
const production = { LUXEL_ENV: 'production', LUXEL_NODES: '2', LUXEL_VIEW_KEYS: `k1:${key}`, LUXEL_HOSTS: 'app.example.com', LUXEL_PROVENANCE_KEYS: `k1:${key}` };
const shared = { shared: true };
const stores = { sessions: { kind: 'postgres', ...shared }, rateLimiter: shared, loadRateLimiter: shared, staticViews: true, replayGuard: shared, publicRateLimiter: shared, revocations: shared };
const refusal = (binding) => ({ code: 'LUXEL-S004', params: { binding } });
const codes = (env, bindings) => productionRefusals(env, bindings).map(({ code, params }) => ({ code, params }));

test('F5: two production nodes refuse a memory event store', () => {
  const eventStore = createMemoryEventStore();
  assert.deepEqual(codes(production, { ...stores, eventStore: { ...eventStore, shared: true } }), []);
  assert.deepEqual(codes(production, { ...stores, eventStore }), [refusal('eventStore')]);
  const rateLimiter = createRateLimiter({ capacity: 1, refillPerSecond: 1 });
  assert.deepEqual(codes(production, { ...stores, rateLimiter, eventStore }), [refusal('rateLimiter'), refusal('eventStore')]);
});

test('F5: a bound event store must declare literal true', () => {
  const memory = createMemoryEventStore();
  const wrapper = { read: memory.read, write: memory.write };
  for (const [description, eventStore, expected] of [
    ['explicit true', { ...wrapper, shared: true }, []],
    ['missing declaration', wrapper, [refusal('eventStore')]],
    ['truthy non-boolean', { ...wrapper, shared: 'yes' }, [refusal('eventStore')]],
    ['spread of the memory store', { ...memory }, [refusal('eventStore')]],
  ]) assert.deepEqual(codes(production, { ...stores, eventStore }), expected, description);
});

test('F5: single-node production, development and hosts without an event store still pass', () => {
  const bindings = { ...stores, eventStore: createMemoryEventStore() };
  assert.deepEqual(codes({ ...production, LUXEL_NODES: '1' }, bindings), []);
  assert.deepEqual(codes({ ...production, LUXEL_ENV: 'development' }, bindings), []);
  assert.deepEqual(codes(production, stores), []);
});

test('F5: the formatted refusal names the eventStore binding', () => {
  assert.equal(formatRefusal(refusal('eventStore')), 'LUXEL-S004 (nodes-need-shared-binding) binding=eventStore');
});

test('F5: the memory event store declares that it is per process', () => {
  assert.equal(createMemoryEventStore().shared, false);
});

test('F5: the PostgreSQL lab event store declares that it is shared', () => {
  assert.equal(createPgEventStore({ connectionString: '', views: {} }).shared, true);
});

test('F5: the starter documents the event store in its several-nodes setup', () => {
  const bindings = readFileSync(new URL('../../packages/create-luxel/template/server/bindings.mjs', import.meta.url), 'utf8');
  assert.match(bindings, /Several nodes \(docs\/guide\/production\.md\)[\s\S]*LUXEL_NODES>1[^\n]*\beventStore\b/);
});
