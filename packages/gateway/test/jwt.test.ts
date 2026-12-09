// Sprint 13.5 (ADR-065): the JWT verifier and the JWKS cache, at unit level. Keys are generated here
// (RSA 2048 for RS256, P-256 for ES256); no network. Every refusal has its control: the same token
// without the fault verifies.
import assert from 'node:assert/strict';
import { constants, createHmac, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { test } from 'node:test';
import { createJwksCache, createJwtVerifier, type JwtAlgorithm, type JwtVerifierOptions, type KeySource, parseJwt, tokenHash } from '../src/jwt.js';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const rsaOther = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ecOther = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const rsaSmall = generateKeyPairSync('rsa', { modulusLength: 1024 });

const jwk = (key: KeyObject, kid: string, extra: Record<string, unknown> = {}) => ({ ...key.export({ format: 'jwk' }), kid, ...extra });
const b64 = (value: unknown) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

function signJwt(header: Record<string, unknown>, payload: Record<string, unknown>, key: KeyObject | null): string {
  const input = `${b64(header)}.${b64(payload)}`;
  const alg = String(header['alg']);
  if (key === null) return `${input}.`;
  const hash = `sha${alg.slice(2)}`;
  const signature = alg.startsWith('ES')
    ? sign(hash, Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' })
    : alg.startsWith('PS')
      ? sign(hash, Buffer.from(input), { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST })
      : sign(hash, Buffer.from(input), key);
  return `${input}.${signature.toString('base64url')}`;
}

const NOW = 1_900_000_000_000;
const ISS = 'https://sso.example.test/realms/acme';
const base = (extra: Record<string, unknown> = {}) => ({ iss: ISS, sub: 'subject-1', aud: 'account', azp: 'luxel-app', iat: NOW / 1000 - 10, exp: NOW / 1000 + 300, ...extra });

/** A key set served by a fake fetch, with a count of fetches and a switch to fail. */
function keySet(keys: unknown[]) {
  const state = { keys, fetches: 0, fail: false as false | 'network' | 'status' | 'json' | 'big', lastInit: undefined as RequestInit | undefined };
  const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    state.fetches += 1;
    state.lastInit = init;
    if (state.fail === 'network') throw new TypeError('fetch failed');
    if (state.fail === 'status') return new Response('no', { status: 500 });
    if (state.fail === 'json') return new Response('{not json', { status: 200 });
    if (state.fail === 'big') return new Response(JSON.stringify({ keys: [], pad: 'x'.repeat(70_000) }), { status: 200 });
    return new Response(JSON.stringify({ keys: state.keys }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { state, fetch: fakeFetch };
}

function setup(options: { keys?: unknown[]; verifier?: Partial<JwtVerifierOptions>; minRefreshMs?: number; maxAgeMs?: number } = {}) {
  const clock = { now: NOW };
  const set = keySet(options.keys ?? [jwk(rsa.publicKey, 'rsa-1'), jwk(ec.publicKey, 'ec-1')]);
  const jwks = createJwksCache({ url: 'https://sso.example.test/jwks', fetch: set.fetch, now: () => clock.now, minRefreshMs: options.minRefreshMs ?? 30_000, maxAgeMs: options.maxAgeMs ?? 600_000 });
  const verifier = createJwtVerifier({ issuer: ISS, audience: ['account'], authorizedParty: ['luxel-app'], algorithms: ['RS256', 'ES256'], clockSkewSeconds: 30, keys: jwks, now: () => clock.now, ...options.verifier });
  return { clock, set, jwks, verifier };
}

const rs = (payload: Record<string, unknown> = base(), kid = 'rsa-1', key = rsa.privateKey) => signJwt({ alg: 'RS256', typ: 'JWT', kid }, payload, key);
const es = (payload: Record<string, unknown> = base(), kid = 'ec-1', key = ec.privateKey) => signJwt({ alg: 'ES256', typ: 'JWT', kid }, payload, key);

test('RS256 and ES256: a token signed by a key of the set verifies, with its claims', async () => {
  const { verifier } = setup();
  for (const token of [rs(), es()]) {
    const result = await verifier.verify(token);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.claims.sub, 'subject-1');
    assert.equal(result.claims.iss, ISS);
    assert.equal(result.expiresAt, (NOW / 1000 + 300) * 1000);
    assert.ok(Object.isFrozen(result.claims));
  }
});

test('algorithm: "none", HS256 with the public key as secret, and an algorithm not allowed are refused (control: RS256)', async () => {
  const { verifier } = setup();
  assert.equal((await verifier.verify(signJwt({ alg: 'none', kid: 'rsa-1' }, base(), null))).ok, false);
  assert.deepEqual(await verifier.verify(signJwt({ alg: 'none', kid: 'rsa-1' }, base(), null)), { ok: false, reason: 'algorithm' });
  // The classic confusion: an HMAC whose secret is the RSA public key (PEM and JWK text).
  for (const secret of [String(rsa.publicKey.export({ type: 'spki', format: 'pem' })), JSON.stringify(jwk(rsa.publicKey, 'rsa-1'))]) {
    const input = `${b64({ alg: 'HS256', kid: 'rsa-1' })}.${b64(base())}`;
    const forged = `${input}.${createHmac('sha256', secret).update(input).digest('base64url')}`;
    assert.deepEqual(await verifier.verify(forged), { ok: false, reason: 'algorithm' });
  }
  // RS512 with a valid key, but the configuration allows RS256 and ES256 only.
  assert.deepEqual(await verifier.verify(signJwt({ alg: 'RS512', kid: 'rsa-1' }, base(), rsa.privateKey)), { ok: false, reason: 'algorithm' });
  assert.deepEqual(await verifier.verify(signJwt({ alg: 'rs256', kid: 'rsa-1' }, base(), rsa.privateKey)), { ok: false, reason: 'algorithm' });
  assert.ok((await verifier.verify(rs())).ok, 'control');
});

test('algorithm: a key of another type or curve than the algorithm needs is refused (an ES256 token naming an RSA key)', async () => {
  const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' });
  const { verifier } = setup({ keys: [jwk(rsa.publicKey, 'rsa-1'), jwk(ec.publicKey, 'ec-1'), jwk(p384.publicKey, 'p384'), jwk(rsaOther.publicKey, 'rs-only', { alg: 'RS384' })], verifier: { algorithms: ['RS256', 'ES256', 'PS256'] } });
  assert.deepEqual(await verifier.verify(es(base(), 'rsa-1')), { ok: false, reason: 'algorithm' });
  assert.deepEqual(await verifier.verify(rs(base(), 'ec-1')), { ok: false, reason: 'algorithm' });
  assert.deepEqual(await verifier.verify(signJwt({ alg: 'ES256', kid: 'p384' }, base(), p384.privateKey)), { ok: false, reason: 'algorithm' });
  // The key says it is for RS384 only: an RS256 token naming it is refused.
  assert.deepEqual(await verifier.verify(rs(base(), 'rs-only', rsaOther.privateKey)), { ok: false, reason: 'algorithm' });
  // PS256 (allowed here) with an RSA key that names no algorithm verifies.
  assert.ok((await verifier.verify(signJwt({ alg: 'PS256', kid: 'rsa-1' }, base(), rsa.privateKey))).ok, 'control: PS256');
});

test('signature: another key under the same kid, and a changed payload, are refused (control: the right key)', async () => {
  const { verifier } = setup();
  assert.deepEqual(await verifier.verify(rs(base(), 'rsa-1', rsaOther.privateKey)), { ok: false, reason: 'signature' });
  assert.deepEqual(await verifier.verify(es(base(), 'ec-1', ecOther.privateKey)), { ok: false, reason: 'signature' });
  const [h, , s] = rs().split('.');
  assert.deepEqual(await verifier.verify(`${h}.${b64(base({ sub: 'subject-2' }))}.${s}`), { ok: false, reason: 'signature' });
  assert.deepEqual(await verifier.verify(`${h}.${b64(base())}.${'A'.repeat(342)}`), { ok: false, reason: 'signature' });
  assert.ok((await verifier.verify(rs())).ok, 'control');
});

test('kid: missing, unknown, of a key too short or symmetric, or listed twice, is refused (control: a known kid)', async () => {
  const { verifier } = setup({
    keys: [jwk(rsa.publicKey, 'rsa-1'), jwk(ec.publicKey, 'ec-1'), jwk(rsaSmall.publicKey, 'small'), { kty: 'oct', k: b64('secret-secret-secret-secret'), kid: 'oct' }, jwk(rsaOther.publicKey, 'twice'), jwk(rsa.publicKey, 'twice'), jwk(rsaOther.publicKey, 'enc', { use: 'enc' }), jwk(rsaOther.publicKey, 'wrap', { key_ops: ['wrapKey'] })],
  });
  assert.deepEqual(await verifier.verify(signJwt({ alg: 'RS256' }, base(), rsa.privateKey)), { ok: false, reason: 'kid' });
  assert.deepEqual(await verifier.verify(rs(base(), 'nobody')), { ok: false, reason: 'kid' });
  assert.deepEqual(await verifier.verify(rs(base(), 'small', rsaSmall.privateKey)), { ok: false, reason: 'kid' }, 'RSA under 2048 bits is not a key');
  assert.deepEqual(await verifier.verify(rs(base(), 'twice', rsa.privateKey)), { ok: false, reason: 'kid' }, 'two keys under one kid: neither');
  assert.deepEqual(await verifier.verify(rs(base(), 'enc', rsaOther.privateKey)), { ok: false, reason: 'kid' }, 'use: enc');
  assert.deepEqual(await verifier.verify(rs(base(), 'wrap', rsaOther.privateKey)), { ok: false, reason: 'kid' }, 'key_ops without verify');
  const input = `${b64({ alg: 'HS256', kid: 'oct' })}.${b64(base())}`;
  const hs = `${input}.${createHmac('sha256', 'secret-secret-secret-secret').update(input).digest('base64url')}`;
  assert.deepEqual(await verifier.verify(hs), { ok: false, reason: 'algorithm' }, 'an oct key is never used');
  assert.ok((await verifier.verify(rs())).ok, 'control');
});

test('claims: iss, aud, azp, exp, nbf, iat, sub and required claims (each with its control)', async () => {
  const { verifier, clock } = setup({ verifier: { requiredClaims: ['email'] } });
  const ok = async (payload: Record<string, unknown>) => verifier.verify(rs(payload));
  const withEmail = (extra: Record<string, unknown> = {}) => base({ email: 'a@example.test', ...extra });
  assert.ok((await ok(withEmail())).ok, 'control');
  assert.deepEqual(await ok(withEmail({ iss: `${ISS}/` })), { ok: false, reason: 'issuer' });
  assert.deepEqual(await ok(withEmail({ iss: undefined })), { ok: false, reason: 'issuer' });
  assert.deepEqual(await ok(withEmail({ aud: 'other' })), { ok: false, reason: 'audience' });
  assert.deepEqual(await ok(withEmail({ aud: undefined })), { ok: false, reason: 'audience' });
  assert.ok((await ok(withEmail({ aud: ['other', 'account'] }))).ok, 'aud as a list holding one of the audiences');
  assert.deepEqual(await ok(withEmail({ aud: ['other', 7] })), { ok: false, reason: 'audience' });
  assert.deepEqual(await ok(withEmail({ azp: 'another-client' })), { ok: false, reason: 'authorized-party' });
  assert.deepEqual(await ok(withEmail({ azp: undefined })), { ok: false, reason: 'authorized-party' });
  // Expiry with a 30 s skew.
  assert.ok((await ok(withEmail({ exp: NOW / 1000 - 29 }))).ok, 'within the skew');
  assert.deepEqual(await ok(withEmail({ exp: NOW / 1000 - 30 })), { ok: false, reason: 'expired' });
  assert.deepEqual(await ok(withEmail({ exp: undefined })), { ok: false, reason: 'claims' });
  assert.deepEqual(await ok(withEmail({ exp: '9999999999' })), { ok: false, reason: 'claims' });
  assert.deepEqual(await ok(withEmail({ nbf: NOW / 1000 + 31 })), { ok: false, reason: 'not-yet-valid' });
  assert.ok((await ok(withEmail({ nbf: NOW / 1000 + 29 }))).ok, 'nbf within the skew');
  assert.deepEqual(await ok(withEmail({ iat: NOW / 1000 + 31 })), { ok: false, reason: 'not-yet-valid' });
  assert.deepEqual(await ok(withEmail({ sub: '' })), { ok: false, reason: 'claims' });
  assert.deepEqual(await ok(withEmail({ sub: 42 })), { ok: false, reason: 'claims' });
  assert.deepEqual(await ok(base()), { ok: false, reason: 'claims' }, 'a required claim missing');
  assert.deepEqual(await ok(withEmail({ email: null })), { ok: false, reason: 'claims' });
  // A token that verified and is cached expires all the same.
  const token = rs(withEmail({ exp: NOW / 1000 + 60 }));
  assert.ok((await verifier.verify(token)).ok);
  clock.now = NOW + 90_000;
  assert.deepEqual(await verifier.verify(token), { ok: false, reason: 'expired' });
});

test('audience only, or authorized party only, is enough; neither is refused at creation', async () => {
  const keys: KeySource = { key: async () => ({ ok: true, key: rsa.publicKey, until: Number.MAX_SAFE_INTEGER }) };
  const common = { issuer: ISS, algorithms: ['RS256'] as JwtAlgorithm[], clockSkewSeconds: 0, keys, now: () => NOW };
  assert.ok((await createJwtVerifier({ ...common, audience: ['account'] }).verify(rs(base({ azp: 'anything' })))).ok);
  assert.ok((await createJwtVerifier({ ...common, authorizedParty: ['luxel-app'] }).verify(rs(base({ aud: 'anything' })))).ok);
  assert.throws(() => createJwtVerifier({ ...common }), /audience or an authorized party/);
  assert.throws(() => createJwtVerifier({ ...common, audience: ['a'], algorithms: ['HS256' as JwtAlgorithm] }), /never none, never HS/);
  assert.throws(() => createJwtVerifier({ ...common, audience: ['a'], algorithms: ['none' as JwtAlgorithm] }), /never none, never HS/);
});

test('malformed: shape, encoding, JSON, prototype keys, size and crit are refused before any key is looked up', async () => {
  let lookups = 0;
  const keys: KeySource = {
    key: async () => {
      lookups += 1;
      return { ok: true, key: rsa.publicKey, until: Number.MAX_SAFE_INTEGER };
    },
  };
  const verifier = createJwtVerifier({ issuer: ISS, audience: ['account'], algorithms: ['RS256'], clockSkewSeconds: 0, keys, now: () => NOW });
  const good = rs();
  const [h, p, s] = good.split('.') as [string, string, string];
  for (const bad of ['', 'abc', `${h}.${p}`, `${h}.${p}.${s}.x`, `${h}=.${p}.${s}`, `${h}.${p}.${s}=`, `${b64('not json')}.${p}.${s}`, `${b64([1, 2])}.${p}.${s}`, `${h}.${b64('{"__proto__":{"x":1},"iss":"a"}')}.${s}`, `${h}.${p}.${s}`.padEnd(16 * 1024 + 1, 'A'), signJwt({ alg: 'RS256', kid: 'rsa-1', crit: ['exp'] }, base(), rsa.privateKey)]) {
    assert.deepEqual(await verifier.verify(bad), { ok: false, reason: 'malformed' }, bad.slice(0, 40));
  }
  assert.equal(lookups, 0, 'no key lookup for a malformed token');
  assert.ok((await verifier.verify(good)).ok, 'control');
  assert.equal(parseJwt(good)?.header['kid'], 'rsa-1');
  assert.equal(parseJwt(42), null);
});

test('verification cache: a verified token is kept by its hash until it expires and never past its key set', async () => {
  let lookups = 0;
  const clock = { now: NOW };
  const keys: KeySource = {
    key: async () => {
      lookups += 1;
      return { ok: true, key: rsa.publicKey, until: clock.now + 120_000 };
    },
  };
  const verifier = createJwtVerifier({ issuer: ISS, audience: ['account'], algorithms: ['RS256'], clockSkewSeconds: 0, keys, now: () => clock.now, cacheMax: 2 });
  const token = rs(base({ exp: NOW / 1000 + 300 }));
  // A cached answer carries the very claims object the first verification froze; a new verification
  // freezes a new one. (S1 review round 1: a cache hit still asks the key source for the token's key, so
  // a key set that cannot be fetched denies cached tokens too; lookups are no longer a cache measure.)
  const first = await verifier.verify(token);
  const second = await verifier.verify(token);
  assert.ok(first.ok && second.ok);
  assert.equal(second.claims, first.claims, 'the second verification is the cached one');
  assert.equal(lookups, 2, 'a cache hit still asks the key source (fail closed)');
  clock.now = NOW + 121_000; // past the key set's age: verified again
  const third = await verifier.verify(token);
  assert.ok(third.ok);
  assert.notEqual(third.claims, first.claims, 'verified again past the key set');
  // Bounded: a third token evicts the oldest.
  const t2 = rs(base({ sub: 's2' }));
  const t3 = rs(base({ sub: 's3' }));
  await verifier.verify(t2);
  await verifier.verify(t3);
  const again = await verifier.verify(token);
  assert.ok(again.ok);
  assert.notEqual(again.claims, third.claims, 'the oldest entry was evicted');
  assert.match(tokenHash(token), /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!tokenHash(token).includes(token.slice(0, 20)));
});

test('verification cache: a cached token is refused once its kid names another key (S1 review round 2)', async () => {
  const current = { key: rsa.publicKey };
  const keys: KeySource = { key: async () => ({ ok: true, key: current.key, until: NOW + 600_000 }) };
  const verifier = createJwtVerifier({ issuer: ISS, audience: ['account'], algorithms: ['RS256'], clockSkewSeconds: 0, keys, now: () => NOW });
  const token = rs(base({ exp: NOW / 1000 + 300 }));
  const first = await verifier.verify(token);
  assert.ok(first.ok, 'the control: verified with the key that signed it');
  const again = await verifier.verify(token);
  assert.ok(again.ok && again.claims === first.claims, 'the control: a cache hit while the key is unchanged');
  current.key = rsaOther.publicKey; // the same kid now names another key
  const after = await verifier.verify(token);
  assert.equal(after.ok, false, 'a token signed by the retired key is refused, cached or not');
  assert.equal(!after.ok && after.reason, 'signature');
});

/* ── the JWKS cache ───────────────────────────────────────────────────────────────────────────── */

test('JWKS: rotation by kid — a token naming a new kid refreshes the set once, then verifies', async () => {
  const { verifier, set, clock } = setup({ keys: [jwk(rsa.publicKey, 'rsa-1')] });
  assert.ok((await verifier.verify(rs())).ok);
  assert.equal(set.state.fetches, 1);
  assert.equal(set.state.lastInit?.redirect, 'error', 'a redirect is never followed');
  // The provider rotates: the new key appears under a new kid, the old one is gone.
  const rotated = generateKeyPairSync('rsa', { modulusLength: 2048 });
  set.state.keys = [jwk(rotated.publicKey, 'rsa-2')];
  clock.now = NOW + 31_000;
  assert.ok((await verifier.verify(rs(base(), 'rsa-2', rotated.privateKey))).ok, 'the new key after one refresh');
  assert.equal(set.state.fetches, 2);
  // A token of the retired key, never verified before, is refused now (its kid is no longer listed).
  assert.deepEqual(await verifier.verify(rs(base({ sub: 'other' }))), { ok: false, reason: 'kid' });
});

test('JWKS: an unknown kid refreshes at most once per interval (tokens with made-up kids cannot hammer the provider)', async () => {
  const { verifier, set, clock } = setup({ minRefreshMs: 30_000 });
  assert.ok((await verifier.verify(rs())).ok);
  clock.now = NOW + 31_000;
  const results = await Promise.all(Array.from({ length: 50 }, (_, i) => verifier.verify(rs(base(), `made-up-${i}`))));
  assert.ok(results.every((r) => !r.ok && r.reason === 'kid'));
  assert.equal(set.state.fetches, 2, 'one refresh for fifty unknown kids');
  for (let i = 0; i < 20; i++) await verifier.verify(rs(base(), `again-${i}`));
  assert.equal(set.state.fetches, 2, 'none more within the interval');
  clock.now = NOW + 62_000;
  await verifier.verify(rs(base(), 'after-interval'));
  assert.equal(set.state.fetches, 3);
});

test('JWKS: unreachable, non-200, invalid or too large: every token is refused as unavailable (fail closed), and a failed fetch is not retried at once', async () => {
  for (const fail of ['network', 'status', 'json', 'big'] as const) {
    const { verifier, set, clock } = setup();
    set.state.fail = fail;
    assert.deepEqual(await verifier.verify(rs()), { ok: false, reason: 'unavailable' }, fail);
    assert.deepEqual(await verifier.verify(es()), { ok: false, reason: 'unavailable' }, fail);
    assert.equal(set.state.fetches, 1, `${fail}: no second fetch within the interval`);
    set.state.fail = false;
    clock.now = NOW + 31_000;
    assert.ok((await verifier.verify(rs(base({ exp: NOW / 1000 + 600 })))).ok, `${fail}: control, the provider is back`);
  }
});

test('JWKS: a set older than its age that cannot be refreshed denies everything, a key it held included', async () => {
  const { verifier, set, clock } = setup({ maxAgeMs: 60_000 });
  const token = rs(base({ exp: NOW / 1000 + 3600 }));
  assert.ok((await verifier.verify(token)).ok);
  set.state.fail = 'network';
  clock.now = NOW + 61_000;
  assert.deepEqual(await verifier.verify(token), { ok: false, reason: 'unavailable' }, 'the cached verification ended with the set');
  assert.deepEqual(await verifier.verify(es(base({ exp: NOW / 1000 + 3600 }))), { ok: false, reason: 'unavailable' });
});

test('RT3B-3: held lookups distinguish an unknown kid while stale from one in a healthy set, without fetching', async () => {
  const { jwks, set, clock } = setup();
  assert.equal(await jwks.refresh(), true);
  assert.deepEqual(jwks.heldKey('missing', 'RS256'), { ok: false, reason: 'kid' });
  assert.deepEqual(await jwks.keyNow('missing', 'RS256'), { ok: false, reason: 'kid' });
  clock.now = NOW + 30_000;
  set.state.fail = 'network';
  assert.equal(await jwks.refresh(), false);

  clock.now += 30_000;
  assert.deepEqual(jwks.heldKey('missing', 'RS256'), { ok: false, reason: 'unavailable' });
  assert.deepEqual(await jwks.keyNow('missing', 'RS256'), { ok: false, reason: 'unavailable' });
  assert.ok(jwks.heldKey('rsa-1', 'RS256').ok, 'the held set is still usable for its keys');
  assert.ok((await jwks.keyNow('rsa-1', 'RS256')).ok);
  assert.equal(set.state.fetches, 2, 'held lookups never fetch, even when retry is due');
});

test('JWKS: two lookups at once share one fetch', async () => {
  const { jwks, set } = setup();
  const [a, b] = await Promise.all([jwks.key('rsa-1', 'RS256'), jwks.key('ec-1', 'ES256')]);
  assert.ok(a.ok && b.ok);
  assert.equal(set.state.fetches, 1);
});

test('review round 2: a payload with malformed UTF-8 is refused, never read as U+FFFD (control: the same subject well formed)', async () => {
  const { verifier } = setup();
  const header = b64({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' });
  const json = JSON.stringify(base({ sub: 'user-XX' }));
  const raw = Buffer.from(json, 'utf8');
  const at = raw.indexOf('XX');
  raw[at] = 0xff; // not UTF-8
  raw[at + 1] = 0xfe;
  const input = `${header}.${raw.toString('base64url')}`;
  const token = `${input}.${sign('sha256', Buffer.from(input), rsa.privateKey).toString('base64url')}`;
  assert.deepEqual(await verifier.verify(token), { ok: false, reason: 'malformed' });
  assert.ok((await verifier.verify(rs(base({ sub: 'user-��' })))).ok, 'control: a literal U+FFFD is a valid subject');
});

test('review round 2: a kid named twice anywhere in the set is trusted for no key, and a set over maxKeys is refused whole', async () => {
  // The second entry under "rsa-1" is not a usable key; the kid is still ambiguous.
  const dup = setup({ keys: [jwk(rsa.publicKey, 'rsa-1'), { kid: 'rsa-1', kty: 'RSA', n: 'AQAB', e: 'AQAB' }, jwk(ec.publicKey, 'ec-1')] });
  assert.deepEqual(await dup.verifier.verify(rs()), { ok: false, reason: 'kid' });
  assert.ok((await dup.verifier.verify(es())).ok, 'control: the other kid');
  const filler = Array.from({ length: 32 }, (_, i) => jwk(ecOther.publicKey, `f-${i}`));
  const big = setup({ keys: [jwk(rsa.publicKey, 'rsa-1'), ...filler] });
  assert.deepEqual(await big.verifier.verify(rs()), { ok: false, reason: 'unavailable' }, '33 keys: the set is refused');
  const fits = setup({ keys: [jwk(rsa.publicKey, 'rsa-1'), ...filler.slice(0, 31)] });
  assert.ok((await fits.verifier.verify(rs())).ok, 'control: 32 keys');
});

test('review round 3: available() fetches a set past its age first: false when that fetch fails, true when it works', async () => {
  const { jwks, set, clock, verifier } = setup({ maxAgeMs: 600_000 });
  assert.ok((await verifier.verify(rs())).ok);
  assert.equal(await jwks.available(), true, 'a fresh set');
  assert.equal(jwks.usableNow(), true);
  clock.now += 601_000;
  assert.equal(jwks.usableNow(), false, 'past its age');
  set.state.fail = 'network';
  assert.equal(await jwks.available(), false, 'past its age and the fetch fails');
  set.state.fail = false;
  clock.now += 31_000;
  assert.equal(await jwks.available(), true, 'control: the fetch works again');
  assert.equal(jwks.usableNow(), true);
});

test('review round 3: the verification cache evicts at capacity (a token cached just before the pressure is verified again after it)', async () => {
  const keys: KeySource = { key: async () => ({ ok: true, key: rsa.publicKey, until: NOW + 600_000 }) };
  const verifier = createJwtVerifier({ issuer: ISS, audience: ['account'], algorithms: ['RS256'], clockSkewSeconds: 0, keys, now: () => NOW, cacheMax: 2 });
  const token = rs(base({ sub: 'evict-1' }));
  const first = await verifier.verify(token);
  const hit = await verifier.verify(token);
  assert.ok(first.ok && hit.ok && hit.claims === first.claims, 'cached just before the pressure');
  await verifier.verify(rs(base({ sub: 'evict-2' })));
  await verifier.verify(rs(base({ sub: 'evict-3' })));
  const after = await verifier.verify(token);
  assert.ok(after.ok && after.claims !== first.claims, 'evicted: verified again');
});

test('review round 6: a cache hit whose key lookup outlives the token is not returned (verified again: expired)', async () => {
  const clock = { now: NOW };
  let lookups = 0;
  const keys: KeySource = {
    key: async () => {
      lookups += 1;
      if (lookups === 2) clock.now += 301_000; // the cache hit's lookup waits past the token's exp
      return { ok: true, key: rsa.publicKey, until: NOW + 3_600_000 };
    },
  };
  const verifier = createJwtVerifier({ issuer: ISS, audience: ['account'], algorithms: ['RS256'], clockSkewSeconds: 0, keys, now: () => clock.now });
  const token = rs(base({ exp: NOW / 1000 + 300 }));
  assert.ok((await verifier.verify(token)).ok, 'control: verified, and cached');
  assert.deepEqual(await verifier.verify(token), { ok: false, reason: 'expired' });
});
