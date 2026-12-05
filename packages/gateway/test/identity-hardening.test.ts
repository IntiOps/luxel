// Sprint 13.5, S1 review round 1 (ADR-065): the findings of the blind review of gateway identity, each
// with a test that failed before its fix. Unit level: the verifier, the key set cache, the token header,
// the identity gate and the in-memory rate limiter. Through the real host: tests/security/s13-5-gateway-id.test.mjs.
import assert from 'node:assert/strict';
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { createGatewayIdentity, parseIdentityConfig, readIdentityToken } from '../src/identity.js';
import { createJwksCache, createJwtVerifier } from '../src/jwt.js';
import { createMemorySessionStore, type SessionPrincipal } from '../src/session-store.js';
import { safeRecord } from '../src/log.js';
import { createRateLimiter } from '../src/support.js';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const NOW = 1_900_000_000_000;
const ISS = 'https://sso.example.test/realms/acme';
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const signJwt = (payload: Record<string, unknown>, kid = 'rsa-1', key: KeyObject = rsa.privateKey) => {
  const input = `${b64({ alg: 'RS256', kid })}.${b64(payload)}`;
  return `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`;
};
const claims = (extra: Record<string, unknown> = {}) => ({ iss: ISS, sub: 'subject-1', aud: 'account', azp: 'luxel-app', iat: NOW / 1000 - 10, exp: NOW / 1000 + 300, ...extra });
const KEYS = [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }];
const okFetch = (async () => new Response(JSON.stringify({ keys: KEYS }), { status: 200 })) as typeof globalThis.fetch;

function verifierWith(options: { requiredClaims?: string[]; fetch?: typeof globalThis.fetch; minRefreshMs?: number; clock?: { now: number } } = {}) {
  const clock = options.clock ?? { now: NOW };
  const jwks = createJwksCache({ url: 'https://sso.example.test/jwks', fetch: options.fetch ?? okFetch, now: () => clock.now, minRefreshMs: options.minRefreshMs ?? 30_000 });
  return { clock, jwks, verifier: createJwtVerifier({ issuer: ISS, audience: ['account'], algorithms: ['RS256'], clockSkewSeconds: 0, keys: jwks, now: () => clock.now, ...(options.requiredClaims ? { requiredClaims: options.requiredClaims } : {}) }) };
}

/* ── blocker: distinct subjects must never share a binding ───────────────────────────────────────── */

test('review B2: a subject that is not well-formed Unicode (a lone surrogate) is refused; two distinct lone-surrogate subjects never share a session', async () => {
  // JSON can carry a lone surrogate (\ud800); UTF-8 encoding would turn both into U+FFFD before hashing.
  const subA = 'user-\uD800';
  const subB = 'user-\uDC00';
  assert.notEqual(subA, subB);
  const { verifier } = verifierWith();
  assert.deepEqual(await verifier.verify(signJwt(claims({ sub: subA }))), { ok: false, reason: 'claims' });
  assert.deepEqual(await verifier.verify(signJwt(claims({ sub: subB }))), { ok: false, reason: 'claims' });
  // Through the gate: the first subject opens nothing, and the second, with whatever cookie, gets no session.
  const store = createMemorySessionStore({ map: new Map(), now: () => NOW });
  const identity = createGatewayIdentity({ config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS, audience: 'account', jwksUrl: 'https://sso.example.test/jwks' }, { production: false }), store, principal: (c) => ({ userId: `u:${String(c.sub).length}` }), logger: () => {}, fetch: okFetch, now: () => NOW });
  const first = await identity.gate({ headers: { authorization: `Bearer ${signJwt(claims({ sub: subA }))}` }, rawHeaders: [] } as unknown as IncomingMessage);
  assert.ok(!first.ok && first.status === 401 && first.setCookie === undefined, 'the first lone-surrogate subject is refused');
  // Control: a well-formed subject outside the BMP (a valid surrogate pair) is accepted.
  assert.ok((await verifier.verify(signJwt(claims({ sub: 'user-😀' })))).ok);
});

/* ── blocker: required claims are the token's own ────────────────────────────────────────────────── */

test('review B3: a required claim must be an own property of the payload ("toString" is not satisfied by Object.prototype)', async () => {
  const { verifier } = verifierWith({ requiredClaims: ['toString', 'hasOwnProperty'] });
  assert.deepEqual(await verifier.verify(signJwt(claims())), { ok: false, reason: 'claims' });
  // Control: the same claims present in the token.
  assert.ok((await verifier.verify(signJwt(claims({ toString: 'x', hasOwnProperty: 'y' })))).ok);
});

/* ── major: the key set is read within its bound ─────────────────────────────────────────────────── */

test('review M1: a key set without Content-Length is read only up to the bound (the stream is cancelled, not buffered whole)', async () => {
  let pulled = 0;
  let cancelled = false;
  const endless = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          if (pulled > 1000) controller.close();
          else controller.enqueue(new Uint8Array(1024).fill(0x20));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { status: 200 },
    )) as typeof globalThis.fetch;
  const errors: string[] = [];
  const jwks = createJwksCache({ url: 'https://sso.example.test/jwks', fetch: endless, maxBytes: 64 * 1024, onError: (r) => errors.push(r) });
  assert.equal(await jwks.refresh(), false);
  assert.deepEqual(errors, ['too-large']);
  assert.ok(pulled <= 64 + 4, `read about 64 KiB, not the whole 1 MB (${pulled} chunks of 1 KiB)`);
  assert.ok(cancelled, 'the rest of the body is cancelled');
  // Control: a small set without Content-Length is read.
  const small = (async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify({ keys: KEYS }))); c.close(); } }), { status: 200 })) as typeof globalThis.fetch;
  assert.equal(await createJwksCache({ url: 'https://sso.example.test/jwks', fetch: small }).refresh(), true);
});

/* ── major: when the key set cannot be fetched, everything is denied ─────────────────────────────── */

test('review M2: once a key set fetch fails, every token is denied (unavailable): a cached one, a known kid, an unknown kid during the cool-down; it recovers when a fetch works', async () => {
  const state = { fail: false };
  const flaky = (async () => {
    if (state.fail) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ keys: KEYS }), { status: 200 });
  }) as typeof globalThis.fetch;
  const { clock, verifier } = verifierWith({ fetch: flaky, minRefreshMs: 1_000 });
  const cached = signJwt(claims());
  assert.ok((await verifier.verify(cached)).ok, 'control: verified and cached');
  state.fail = true;
  clock.now += 1_001;
  assert.deepEqual(await verifier.verify(signJwt(claims(), 'rotated-kid')), { ok: false, reason: 'unavailable' }, 'an unknown kid triggers a fetch, which fails');
  assert.deepEqual(await verifier.verify(cached), { ok: false, reason: 'unavailable' }, 'a cached token is denied too');
  assert.deepEqual(await verifier.verify(signJwt(claims({ jti: 'new' }))), { ok: false, reason: 'unavailable' }, 'a new token with a known kid is denied');
  assert.deepEqual(await verifier.verify(signJwt(claims(), 'rotated-kid')), { ok: false, reason: 'unavailable' }, 'an unknown kid during the cool-down: unavailable (503), never "kid" (401, which ends the session)');
  // The provider is back: after the cool-down the next request fetches and everything verifies again.
  state.fail = false;
  clock.now += 1_001;
  assert.ok((await verifier.verify(cached)).ok, 'recovered');
  assert.deepEqual(await verifier.verify(signJwt(claims(), 'rotated-kid')), { ok: false, reason: 'kid' }, 'control: an unknown kid with a fresh set is "kid"');
});

/* ── major: duplicate token header fields ─────────────────────────────────────────────────────────── */

test('review M3: two physical fields of the token header (Node keeps only the first Authorization) are present-but-unusable', () => {
  const twoAuth = { headers: { authorization: 'Bearer a.b.c' }, rawHeaders: ['Authorization', 'Bearer a.b.c', 'authorization', 'Bearer d.e.f'] } as unknown as IncomingMessage;
  assert.deepEqual(readIdentityToken(twoAuth, 'authorization'), { present: true, token: null });
  const twoXfat = { headers: { 'x-forwarded-access-token': 'a.b.c' }, rawHeaders: ['X-Forwarded-Access-Token', 'a.b.c', 'x-forwarded-access-token', 'a.b.c'] } as unknown as IncomingMessage;
  assert.deepEqual(readIdentityToken(twoXfat, 'x-forwarded-access-token'), { present: true, token: null });
  // Control: one field.
  assert.deepEqual(readIdentityToken({ headers: { authorization: 'Bearer a.b.c' }, rawHeaders: ['Authorization', 'Bearer a.b.c'] } as unknown as IncomingMessage, 'authorization'), { present: true, token: 'a.b.c' });
});

/* ── major: a mapping that throws never puts a claim value in an error ───────────────────────────── */

test('review M4: identityPrincipal throwing with a claim value in its message: the error the gate raises holds no claim value', async () => {
  const store = createMemorySessionStore({ map: new Map(), now: () => NOW });
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS, audience: 'account', jwksUrl: 'https://sso.example.test/jwks' }, { production: false }),
    store,
    principal: (c): SessionPrincipal => {
      throw new Error(`no account for ${String(c.sub)} <${String(c['email'])}>`);
    },
    logger: () => {},
    fetch: okFetch,
    now: () => NOW,
  });
  const request = { headers: { authorization: `Bearer ${signJwt(claims({ sub: 'secret-subject', email: 'secret@example.test' }))}` }, rawHeaders: [] } as unknown as IncomingMessage;
  await assert.rejects(identity.gate(request), (error: Error) => !error.message.includes('secret-subject') && !error.message.includes('secret@example.test') && /identityPrincipal threw/.test(error.message));
});

/* ── major: the per-subject limiter's map is capped ──────────────────────────────────────────────── */

test('review M6: the in-memory rate limiter keeps at most maxKeys buckets (oldest out); without maxKeys it is unbounded as before', () => {
  // Typed through `Sized` so this file compiled before the option existed (the failing run of the review).
  type Sized = ReturnType<typeof createRateLimiter> & { size(): number };
  const make = createRateLimiter as (options: { capacity: number; refillPerSecond: number; maxKeys?: number }) => Sized;
  const capped = make({ capacity: 2, refillPerSecond: 0.001, maxKeys: 3 });
  for (let i = 0; i < 50; i++) capped.take(`k${i}`, NOW);
  assert.equal(capped.size(), 3);
  // The newest keys are the ones kept: k49 has spent one token.
  assert.deepEqual(capped.take('k49', NOW), { ok: true });
  assert.equal(capped.take('k49', NOW).ok, false);
  const open = make({ capacity: 2, refillPerSecond: 0.001 });
  for (let i = 0; i < 50; i++) open.take(`k${i}`, NOW);
  assert.equal(open.size(), 50, 'control: no cap given');
});

test('review M5 (host side): luxel-host refuses a jwksUrl with a query too, without printing it (credentials and fragment were refused already)', () => {
  const base = { mode: 'gateway-jwt', issuer: ISS, audience: 'account' };
  assert.throws(() => parseIdentityConfig({ ...base, jwksUrl: 'https://sso.example.test/certs?key=query-secret' }, { production: false }), (error: Error) => /"jwksUrl" must not have a query/.test(error.message) && !error.message.includes('query-secret'));
  // Control: without the query.
  assert.equal(parseIdentityConfig({ ...base, jwksUrl: 'https://sso.example.test/certs' }, { production: false }).jwksUrl, 'https://sso.example.test/certs');
});

test('review round 2: at maxKeys the limiter drops the bucket used least recently (a key in use keeps its spent bucket)', () => {
  const limiter = createRateLimiter({ capacity: 2, refillPerSecond: 0.001, maxKeys: 2 });
  const t = 1_000_000;
  assert.ok(limiter.take('a', t).ok && limiter.take('a', t).ok, 'a spends its two tokens');
  assert.ok(limiter.take('b', t).ok);
  assert.equal(limiter.take('a', t).ok, false, 'a is empty (and now the most recently used)');
  assert.ok(limiter.take('c', t).ok, 'c at capacity: b, the least recently used, goes');
  assert.equal(limiter.take('a', t).ok, false, 'a kept its empty bucket');
});

test('review round 3, decision (1): no path is ever logged; a route is logged only when it is a known template', () => {
  const jwt = `eyJhbGciOiJSUzI1NiJ9.${'a'.repeat(80)}.${'b'.repeat(342)}`;
  assert.deepEqual(safeRecord({ route: `/_luxel/view/${jwt}` }), { dropped: 1 });
  assert.deepEqual(safeRecord({ path: `/dom/${jwt}/x` }), { dropped: 1 });
  assert.deepEqual(safeRecord({ route: '/_luxel/view/:viewId' }), { route: '/_luxel/view/:viewId' }, 'control: a template is kept');
});
