// Sprint 13.5, ninth owner set (stage S1-A, docs/guide/support-matrix.md): the rules of the support matrix that
// `luxel build` and luxel-host share. The host-level refusals are tests/security/s13-5-gateway-matrix.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUNDLED_SESSION_STORE_KINDS, identitySessionStoreRefusal, identityStreamRefusal, SUPPORT_MATRIX_CODES } from '../src/support-matrix.js';

const IDENTITY = { mode: 'gateway-jwt' };

test('the codes are stable: LUXEL-M001 (streamed pages, stage S1-B) and LUXEL-M002 (session backend, stage S1-C)', () => {
  assert.deepEqual({ ...SUPPORT_MATRIX_CODES }, { streamedPages: 'LUXEL-M001', sessionBackend: 'LUXEL-M002' });
  assert.ok(Object.isFrozen(SUPPORT_MATRIX_CODES));
  assert.deepEqual([...BUNDLED_SESSION_STORE_KINDS], ['memory', 'postgres']);
});

test('M001: gateway-jwt with streaming asked anywhere (the app, a view, a composite page, LUXEL_STREAM=1) is refused; with no stream asked, or without identity, nothing is', () => {
  const cases: [string, Parameters<typeof identityStreamRefusal>, RegExp][] = [
    ['the app', [IDENTITY, { stream: true }], /"stream": true for the app/],
    ['a view', [IDENTITY, { views: { contacts: { stream: true } } }], /"stream": true on view "contacts"/],
    ['a composite page', [IDENTITY, { pages: { combined: { stream: true } } }], /"stream": true on page "combined"/],
    ['LUXEL_STREAM=1', [IDENTITY, {}, { LUXEL_STREAM: '1' }], /LUXEL_STREAM=1/],
    ['the app with LUXEL_STREAM=0 (the configuration is what ships)', [IDENTITY, { stream: true }, { LUXEL_STREAM: '0' }], /"stream": true for the app/],
    // Any identity value: its fields are checked elsewhere; the matrix only needs to know it is on.
    ['an identity that is not valid yet', [{}, { stream: true }], /for the app/],
  ];
  for (const [name, args, where] of cases) {
    const refusal = identityStreamRefusal(...args);
    assert.ok(refusal, `${name}: refused`);
    assert.equal(refusal.code, 'LUXEL-M001', name);
    assert.match(refusal.message, /^LUXEL-M001: identity\.mode "gateway-jwt" with streamed pages/, name);
    assert.match(refusal.message, where, `${name}: where the configuration asks for it`);
    assert.match(refusal.message, /not supported in stage S1-A; streaming under gateway identity comes with stage S1-B/, name);
    assert.match(refusal.message, /docs\/guide\/support-matrix\.md/, name);
  }
  for (const [name, args] of [
    ['no stream', [IDENTITY, {}]],
    ['stream: false everywhere', [IDENTITY, { stream: false, views: { a: { stream: false }, b: {} }, pages: { c: { stream: false }, d: {} } }]],
    ['LUXEL_STREAM=0', [IDENTITY, {}, { LUXEL_STREAM: '0' }]],
    ['a non-boolean stream (refused by its own rule elsewhere)', [IDENTITY, { stream: 'yes', views: { a: { stream: 1 } } }]],
    ['no identity, streamed', [undefined, { stream: true, views: { a: { stream: true } }, pages: { c: { stream: true } } }, { LUXEL_STREAM: '1' }]],
  ] as [string, Parameters<typeof identityStreamRefusal>][]) {
    assert.equal(identityStreamRefusal(...args), null, name);
  }
  const many = identityStreamRefusal(IDENTITY, { views: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((id) => [id, { stream: true }])) });
  assert.match(many?.message ?? '', /on view "c" and 2 more/, 'a long list is cut');
});

test('M002: only a store a bundled factory made passes; a store that merely says "memory" or "postgres" is refused (the kind names it, never admits it), a delegated one named as such', () => {
  for (const kind of ['memory', 'postgres']) assert.equal(identitySessionStoreRefusal(kind, kind), null, `${kind}, made by its factory`);
  // A watched store keeps its kind; the maker decides, whatever the kind says.
  assert.equal(identitySessionStoreRefusal('anything', 'memory'), null, 'made by createMemorySessionStore');
  for (const [kind, factory] of [['memory', 'createMemorySessionStore'], ['postgres', 'createPgSessionStore']]) {
    const relabelled = identitySessionStoreRefusal(kind, null);
    assert.equal(relabelled?.code, 'LUXEL-M002', `"${kind}" not made by ${factory}`);
    assert.match(relabelled?.message ?? '', new RegExp(`with a third-party session backend \\(a session store that says "${kind}" but was not made by ${factory}\\)`), kind);
  }
  for (const madeBy of ['delegated', 'redis', '']) assert.equal(identitySessionStoreRefusal('memory', madeBy)?.code, 'LUXEL-M002', `made by "${madeBy}"`);
  const delegated = identitySessionStoreRefusal('delegated', null);
  assert.equal(delegated?.code, 'LUXEL-M002');
  assert.match(delegated?.message ?? '', /^LUXEL-M002: identity\.mode "gateway-jwt" with a delegated session backend \(the "delegated" session store\) is not supported in stage S1-A; delegated and third-party session backends come with stage S1-C/);
  for (const kind of ['redis', 'Memory', 'postgres ', '', 42, undefined, null, { toString: () => 'memory' }]) {
    const refusal = identitySessionStoreRefusal(kind, null);
    assert.equal(refusal?.code, 'LUXEL-M002', String(kind));
    assert.match(refusal?.message ?? '', /with a third-party session backend/, String(kind));
    assert.match(refusal?.message ?? '', /stage S1-C/, String(kind));
  }
  const odd = identitySessionStoreRefusal('postgres://user:secret@db/sessions', null);
  assert.doesNotMatch(odd?.message ?? '', /secret/, 'a kind that is not a plain name is not printed');
  assert.match(odd?.message ?? '', /a session store with no recognized kind/);
});

test('cover fix NB3: the M002 refusal never prints the store\'s own kind (fixed texts of the code, chosen by the framework\'s own words)', () => {
  const sessionId = 'abcdefghijklmnopqrstuvwxyz_-abcdefghijklmno';
  for (const kind of [sessionId, 'redis-sessions', 'Postgres', 'my.store:v2']) {
    const refusal = identitySessionStoreRefusal(kind, null);
    assert.equal(refusal?.code, 'LUXEL-M002', kind);
    assert.ok(!refusal?.message.includes(kind), `${kind} is not printed: ${refusal?.message}`);
    assert.match(refusal?.message ?? '', /with a third-party session backend \(a session store with no recognized kind\) is not supported in stage S1-A/, kind);
  }
  // Controls: the framework's own words still choose their fixed texts.
  assert.match(identitySessionStoreRefusal('memory', null)?.message ?? '', /says "memory" but was not made by createMemorySessionStore/);
  assert.match(identitySessionStoreRefusal('delegated', null)?.message ?? '', /with a delegated session backend \(the "delegated" session store\)/);
});
