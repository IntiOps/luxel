// Owner decisions (a) and (1) of 2026-12-05: allowlist logging and protected values in error envelopes.
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { test } from 'node:test';
import { credentialShaped, errorRef, failureFields, LOG_EVENTS, type Logger, registerRoutes, safeLogger, safeRecord } from '../src/log.js';
import { hashSessionId, isSessionId } from '../src/session-store.js';
import { holdsProtected, holdsRequestSecret, markRoute, protectSession, requestScope, withRequest } from '../src/support.js';
import { handleTimingRequest } from '../src/timing.js';

const CANARY = 'CANARYsessionIdQ7xZ0123456789abcdefghijklmno';

test('a field a caller named is never written (its name nor its value); a value of the wrong kind is dropped and counted', () => {
  const record = safeRecord({ [`sid${CANARY}x`]: 1, status: 200, route: `/_luxel/view/${CANARY}`, reason: `quoted ${CANARY}`, ms: '12', code: 'INTERNAL' });
  assert.deepEqual(record, { status: 200, code: 'INTERNAL', dropped: 4 });
  assert.ok(!JSON.stringify(record).includes('CANARY'));
});

test('an app logger receives the filtered record only', () => {
  const got: unknown[] = [];
  const sink: Logger = (level, event, fields) => void got.push([level, event, fields]);
  safeLogger(sink)('warn', 'luxel.identity.refused', { reason: 'expired', [CANARY]: CANARY } as never);
  assert.deepEqual(got, [['warn', 'luxel.identity.refused', { reason: 'expired', dropped: 1 }]]);
  assert.ok(LOG_EVENTS.includes('luxel.access'));
});

test('clock diagnostics keep only known store kinds and numeric measurements', () => {
  assert.ok(LOG_EVENTS.includes('luxel.clock.skew'));
  assert.ok(LOG_EVENTS.includes('luxel.clock.unmeasured'));
  assert.ok(LOG_EVENTS.includes('luxel.clock.measured'));
  assert.deepEqual(safeRecord({ code: 'LUXEL-C001', store: 'postgres', skewMs: -60_000, skewLowMs: -60_001, skewHighMs: -59_999, marginMs: 5_000, roundTripMs: 2, reason: 'clock-skew' }), {
    code: 'LUXEL-C001', reason: 'clock-skew', store: 'postgres', skewMs: -60_000, skewLowMs: -60_001, skewHighMs: -59_999, marginMs: 5_000, roundTripMs: 2,
  });
  assert.deepEqual(safeRecord({ code: 'LUXEL-C002', store: CANARY, skewMs: Infinity, reason: CANARY, attempt: 1, retryMs: 1_000 }), {
    code: 'LUXEL-C002', attempt: 1, retryMs: 1_000, dropped: 3,
  });
});

test('the start log accepts only the three provenance labels', () => {
  assert.deepEqual(safeRecord({ provenance_level: CANARY }), { dropped: 1 });
  for (const provenance_level of ['strict', 'off', 'off (forced)']) {
    assert.deepEqual(safeRecord({ provenance_level }), { provenance_level });
  }
});

test('a failure is logged by its code and a random reference: never its message, name or stack', () => {
  const plain = failureFields(new Error(`store said no to ${CANARY}`));
  assert.equal(plain.error, 'uncoded');
  assert.match(plain.ref, /^e-[0-9a-f]{16}$/);
  const coded = Object.assign(new Error(CANARY), { code: 'LUXEL-M001' });
  assert.equal(failureFields(coded).error, 'LUXEL-M001');
  assert.equal(failureFields(Object.assign(new Error('x'), { code: CANARY })).error, 'uncoded', 'a code that is not of the form is not written');
  const hostile = {
    get code(): string {
      throw new Error(CANARY);
    },
  };
  assert.equal(failureFields(hostile).error, 'uncoded', 'a getter is never run');
  assert.notEqual(errorRef(), errorRef());
});

test('decision (a): an envelope that holds a protected value (raw or JSON-escaped) is detected; the credential set is separate', () => {
  const cookie = 'odd"cookie\\value-1234';
  const req = { headers: { cookie: `a=${cookie}; __Host-luxel_session=${CANARY}`, authorization: 'Bearer eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXNpZ25hdHVyZQ' } } as unknown as IncomingMessage;
  assert.equal(holdsProtected(CANARY), false, 'outside a request nothing is protected');
  withRequest(
    () => {
      assert.match(requestScope()?.id ?? '', /^r-[0-9a-f]{24}$/);
      assert.equal(holdsProtected(`{"m":"${CANARY}"}`), true, 'a carried session cookie');
      assert.equal(holdsProtected(`{"m":"${hashSessionId(CANARY)}"}`), true, 'its store key');
      assert.equal(holdsProtected(JSON.stringify({ m: cookie })), true, 'a cookie value JSON escaped');
      assert.equal(holdsProtected('{"m":"c2lnbmF0dXJlLXNpZ25hdHVyZQ"}'), true, 'a bearer segment');
      assert.equal(holdsRequestSecret('c2lnbmF0dXJlLXNpZ25hdHVyZQ'), false, 'a bearer that did not verify is not the credential');
      const opened = 'OPENEDsessionIdabcdefghijklmnopqrstuvwxyz012';
      assert.equal(holdsProtected(opened), false);
      protectSession(opened);
      assert.equal(holdsProtected(`x${opened}x`), true, 'a session opened for the request');
      withRequest(() => assert.equal(holdsProtected(opened), true, 'a nested call keeps the request scope'));
      assert.equal(holdsProtected('{"m":"Sesión no válida."}'), false, 'control');
    },
    { req },
  );
});

test('review r1 (security major 2): codes from a closed list, no credential-shaped route label; any session id protected', () => {
  assert.equal(failureFields(Object.assign(new Error('x'), { code: 'LUXEL-Z999' })).error, 'uncoded', 'a code of the form that the framework does not own');
  assert.deepEqual(safeRecord({ code: 'LUXEL-Q123' }), { dropped: 1 });
  registerRoutes(['/dom/home', `/r/${CANARY}`]);
  assert.deepEqual(safeRecord({ route: `/r/${CANARY}` }), { dropped: 1 });
  assert.deepEqual(safeRecord({ route: '/dom/home' }), { route: '/dom/home' }, 'control');
  withRequest(() => {
    protectSession('k7');
    assert.equal(holdsProtected('no: k7') && holdsProtected(hashSessionId('k7')), true, 'a short id and its store key');
  });
});

test('cover fix NB2: a run with the bundled session-id or store-key grammar is credential-shaped whatever its letters; such a route key is logged as "unmatched"', () => {
  const lower = 'abcdefghijklmnopqrstuvwxyz_-abcdefghijklmno';
  assert.ok(isSessionId(lower), 'a valid bundled session id, with no digit and no capital');
  for (const text of [lower, `no: ${lower}.`, `sess_${lower}`, hashSessionId('k7').toLowerCase()]) assert.equal(credentialShaped(text), true, text);
  assert.equal(credentialShaped(lower.slice(0, 42)), false, 'control: 42 lowercase characters keep the existing rule');
  assert.equal(credentialShaped(`Saldo insuficiente: ${'a'.repeat(20)}`), false, 'control: an ordinary text');
  registerRoutes(['/dom/ok-route', `/r/${lower}`]);
  assert.deepEqual(safeRecord({ route: `/r/${lower}` }), { dropped: 1 }, 'never registered as a route label');
  withRequest(() => {
    markRoute(`/r/${lower}`);
    assert.equal(requestScope()?.route, 'unmatched', 'the matched key is logged as "unmatched"');
    markRoute('/dom/ok-route');
    assert.equal(requestScope()?.route, '/dom/ok-route', 'control: a registered key is its own label');
    markRoute('/_luxel/view/:viewId');
    assert.equal(requestScope()?.route, '/_luxel/view/:viewId', 'control: a framework route id');
  });
});

test('timing: the endpoint answers the closed span names and numbers only, whichever collector holds the symbol', () => {
  const key = Symbol.for('luxel.server-timing');
  const g = globalThis as unknown as Record<symbol, unknown>;
  const saved = g[key];
  g[key] = { enabled: true, request: (_res: unknown, fn: () => unknown) => fn(), span: (_n: string, fn: () => unknown) => fn(), dump: () => ({ count: 1, total: { p50: 2, mean: CANARY }, spans: { [`db.${CANARY}`]: { p50: 1, mean: 1 }, query: { p50: 1, mean: 1 } }, remainder: { p50: 1, mean: 1 }, extra: CANARY }) };
  try {
    let body = '';
    const res = {
      writeHead: () => ({
        end: (text: string) => {
          body = text;
        },
      }),
    } as unknown as ServerResponse;
    assert.equal(handleTimingRequest({ url: '/__luxel_timing' } as IncomingMessage, res), true);
    assert.ok(!body.includes('CANARY'));
    assert.deepEqual(JSON.parse(body), { count: 1, total: { p50: 2, mean: null }, spans: { query: { p50: 1, mean: 1 } }, remainder: { p50: 1, mean: 1 } });
  } finally {
    g[key] = saved;
  }
});
