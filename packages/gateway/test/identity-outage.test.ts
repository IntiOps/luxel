// Sprint 13.5, S1 review round 2, major 4 (ADR-065): with no usable key set, no request may end
// a session until a fetch works again. Tokens that are refused before the
// key set is consulted (malformed, the header sent twice or holding no token, an algorithm not allowed)
// and requests without a token get the generic 503 and leave the session as it is. Controls: the same
// requests once the provider is back are refused (401) and end the session, as before.
import assert from 'node:assert/strict';
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import type { GatewaySession } from '../src/gateway.js';
import { createGatewayIdentity, parseIdentityConfig } from '../src/identity.js';
import { createJwksCache, createJwtVerifier } from '../src/jwt.js';
import { createMemorySessionStore, SESSION_COOKIE } from '../src/session-store.js';
import { createRateLimiter } from '../src/support.js';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const NOW = 1_900_000_000_000;
const ISS = 'https://sso.example.test/realms/acme';
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const signed = (header: Record<string, unknown>, payload: Record<string, unknown>, key: KeyObject | null = rsa.privateKey) => {
  const input = `${b64(header)}.${b64(payload)}`;
  return key === null ? `${input}.` : `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`;
};

function setup() {
  const clock = { now: NOW };
  const state = { fail: false };
  const fakeFetch = (async () => {
    if (state.fail) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }] }), { status: 200 });
  }) as typeof globalThis.fetch;
  const store = createMemorySessionStore({ map: new Map(), now: () => clock.now });
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS, audience: 'account', jwksUrl: 'https://sso.example.test/jwks', jwksMinRefreshSeconds: 1 }, { production: false }),
    store,
    principal: (c) => ({ userId: `u:${String(c.sub)}` }),
    logger: () => {},
    fetch: fakeFetch,
    now: () => clock.now,
    establishLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  });
  const claims = (extra: Record<string, unknown> = {}) => ({ iss: ISS, sub: 'alice', aud: 'account', iat: clock.now / 1000 - 5, exp: clock.now / 1000 + 300, ...extra });
  const token = (header: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, key: KeyObject | null = rsa.privateKey) => signed({ alg: 'RS256', kid: 'rsa-1', ...header }, claims(extra), key);
  const req = (headers: Record<string, string>, raw?: string[]) => ({ headers, rawHeaders: raw ?? Object.entries(headers).flat() }) as unknown as IncomingMessage;
  return { clock, state, store, identity, token, req };
}

/** A session signed in through the gate, then a failed fetch after advancing the clock. */
async function signedInThenOutage(s: ReturnType<typeof setup>, elapsed = 600_001) {
  const opened = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }));
  assert.ok(opened.ok && opened.session && opened.setCookie);
  // S1u (ADR-065 §24): the session was delivered before the outage: confirmed, as the response gate does before it
  // writes the response with the cookie. An unconfirmed session is resolved for no other request.
  assert.equal(await opened.open?.confirm(), 'confirmed');
  const cookie = `${SESSION_COOKIE}=${opened.session.id}`;
  s.state.fail = true;
  s.clock.now += elapsed;
  const trigger = await s.identity.gate(s.req({ authorization: `Bearer ${s.token({ kid: 'rotated' })}` }));
  assert.ok(!trigger.ok && trigger.status === 503, 'the failing fetch');
  return { session: opened.session, cookie };
}

/** Requests the gate refuses before the key set is consulted (and one without a token), each with the session's cookie. */
const beforeKeyLookup = (s: ReturnType<typeof setup>, cookie: string): [string, IncomingMessage][] => [
  ['malformed token', s.req({ authorization: 'Bearer not-a-token', cookie })],
  ['two parts only', s.req({ authorization: `Bearer ${s.token().split('.').slice(0, 2).join('.')}`, cookie })],
  ['another scheme (header present, no token)', s.req({ authorization: 'Basic dXNlcjpwYXNz', cookie })],
  ['the header sent twice', s.req({ authorization: `Bearer ${s.token()}`, cookie }, ['Authorization', `Bearer ${s.token()}`, 'Authorization', 'Bearer x.y.z', 'Cookie', cookie])],
  ['alg none', s.req({ authorization: `Bearer ${s.token({ alg: 'none' }, {}, null)}`, cookie })],
  ['alg RS512 (not allowed)', s.req({ authorization: `Bearer ${s.token({ alg: 'RS512' })}`, cookie })],
  ['no token', s.req({ cookie })],
];

test('review S1b major 4: when an expired key set cannot be refreshed, requests refused before the key lookup (and without a token) get 503 and the session is kept; once the provider is back they end it (401)', async () => {
  const s = setup();
  const { session, cookie } = await signedInThenOutage(s);
  for (const [name, request] of beforeKeyLookup(s, cookie)) {
    const out = await s.identity.gate(request);
    assert.ok(!out.ok && out.status === 503, `${name}: 503 (${JSON.stringify(out)})`);
    assert.equal(out.setCookie, undefined, `${name}: no cookie change`);
    assert.ok(await s.store.resolve(session.id), `${name}: the session is kept`);
  }
  // Control: the provider is back (after the cool-down); the same requests are refused and end the session.
  s.state.fail = false;
  s.clock.now += 1_001;
  for (const [name, request] of beforeKeyLookup(s, cookie).slice(0, 6)) {
    const fresh = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }));
    assert.ok(fresh.ok && fresh.session);
    // S1u: delivered (confirmed), so that "the session ended" below is about a session another request can use.
    assert.equal(await fresh.open?.confirm(), 'confirmed');
    assert.ok(await s.store.resolve(fresh.session.id), `control ${name}: the session is live before the refusal`);
    const freshCookie = `${SESSION_COOKIE}=${fresh.session.id}`;
    const withFresh = { ...request, headers: { ...request.headers, cookie: freshCookie }, rawHeaders: (request.rawHeaders as string[]).map((v, i, a) => (i % 2 === 1 && a[i - 1] === 'Cookie' ? freshCookie : v)) } as unknown as IncomingMessage;
    const out = await s.identity.gate(withFresh);
    assert.ok(!out.ok && out.status === 401, `control ${name}: 401`);
    assert.equal(await s.store.resolve(fresh.session.id), null, `control ${name}: the session ended`);
  }
});

test('review S1b major 4: the event re-check after a failed fetch answers 503 and keeps the session (malformed token, no token)', async () => {
  const s = setup();
  const { session } = await signedInThenOutage(s);
  const gs = { id: session.id, userId: session.userId, csrfToken: session.csrfToken } as GatewaySession;
  for (const headers of [{ authorization: 'Bearer not-a-token' }, { authorization: `Bearer ${s.token({ alg: 'none' }, {}, null)}` }, {}] as Record<string, string>[]) {
    const out = await s.identity.recheck(s.req(headers), gs);
    assert.ok(!out.ok && out.status === 503 && out.setCookie === undefined, JSON.stringify({ headers: Object.keys(headers), out }));
    assert.ok(await s.store.resolve(session.id), 'kept');
  }
  // Control: the provider back, a malformed token in the re-check ends the session.
  s.state.fail = false;
  s.clock.now += 1_001;
  const out = await s.identity.recheck(s.req({ authorization: 'Bearer not-a-token' }), gs);
  assert.ok(!out.ok && out.status === 401);
  assert.equal(await s.store.resolve(session.id), null);
});

for (const [name, headers] of [
  ['a malformed token', { authorization: 'Bearer not-a-token' }],
  ['no token', {}],
] as const) {
  test(`RT3B-3: the event re-check ends a signed-in session with ${name} while cached keys still hold`, async () => {
    const s = setup();
    const { session } = await signedInThenOutage(s, 1_000);
    assert.ok(await s.store.resolve(session.id), 'session is live before the re-check');
    const outcome = await s.identity.recheck(s.req(headers), session);
    assert.ok(!outcome.ok);
    assert.equal(outcome.status, 401);
    assert.match(outcome.setCookie ?? '', /^__Host-luxel_session=;/);
    assert.equal(await s.store.resolve(session.id), null, 'session ended');
  });
}

test('review S1b major 4: the verifier itself answers "unavailable" for a malformed token or a disallowed algorithm while the key set cannot be fetched', async () => {
  const clock = { now: NOW };
  const state = { fail: false };
  const jwks = createJwksCache({
    url: 'https://sso.example.test/jwks',
    now: () => clock.now,
    minRefreshMs: 1_000,
    fetch: (async () => {
      if (state.fail) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }] }), { status: 200 });
    }) as typeof globalThis.fetch,
  });
  const verifier = createJwtVerifier({ issuer: ISS, audience: ['account'], algorithms: ['RS256'], clockSkewSeconds: 0, keys: jwks, now: () => clock.now });
  assert.equal(await jwks.refresh(), true);
  state.fail = true;
  clock.now += 600_001;
  assert.equal(await jwks.refresh(), false, 'the fetch fails');
  const none = signed({ alg: 'none', kid: 'rsa-1' }, { iss: ISS, sub: 's', aud: 'account', exp: clock.now / 1000 + 60 }, null);
  for (const t of ['garbage', none]) assert.deepEqual(await verifier.verify(t), { ok: false, reason: 'unavailable' });
  state.fail = false;
  clock.now += 1_001;
  assert.deepEqual(await verifier.verify('garbage'), { ok: false, reason: 'malformed' }, 'control: the provider back');
  assert.deepEqual(await verifier.verify(none), { ok: false, reason: 'algorithm' });
});
