// Sprint 13.5 (ADR-065): identity from a trusted gateway, at unit level: the configuration, the token
// header, the untrusted identity headers and the identity gate (session binding to the token's subject)
// over a memory session store, with tokens signed here and a key set served by a fake fetch.
import assert from 'node:assert/strict';
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { test } from 'node:test';
import { createGatewayIdentity, identityKey, parseIdentityConfig, readIdentityToken, untrustedIdentityHeaders } from '../src/identity.js';
import type { SessionOpen } from '../src/session-open.js';
import { createMemorySessionStore, type ResolveOptions, type SessionPrincipal, type SessionStore, SESSION_COOKIE } from '../src/session-store.js';
import { createRateLimiter, holdsProtected, holdsRequestSecret, sendDynamic, withLogSecrets, withRequest } from '../src/support.js';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ISS = 'https://sso.example.test/realms/acme';
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
function signJwt(header: Record<string, unknown>, payload: Record<string, unknown>, key: KeyObject): string {
  const input = `${b64(header)}.${b64(payload)}`;
  const signature = String(header['alg']).startsWith('ES') ? sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }) : sign('sha256', Buffer.from(input), key);
  return `${input}.${signature.toString('base64url')}`;
}

const VALID = { mode: 'gateway-jwt', issuer: ISS, audience: 'account', authorizedParty: 'luxel-app', jwksUrl: 'https://sso.example.test/realms/acme/protocol/openid-connect/certs' };

/* ── configuration ────────────────────────────────────────────────────────────────────────────── */

test('config: a valid configuration gets its defaults (RS256 + ES256, 30 s skew, Authorization header)', () => {
  const c = parseIdentityConfig(VALID, { production: true });
  assert.deepEqual([...c.algorithms], ['RS256', 'ES256']);
  assert.equal(c.clockSkewSeconds, 30);
  assert.equal(c.tokenHeader, 'authorization');
  assert.deepEqual([...c.audience], ['account']);
  assert.deepEqual([...c.authorizedParty], ['luxel-app']);
  assert.equal(c.jwksCacheSeconds, 600);
  assert.equal(c.jwksMinRefreshSeconds, 30);
  for (const header of ['authorization', 'x-forwarded-access-token', 'cf-access-jwt-assertion']) assert.equal(parseIdentityConfig({ ...VALID, tokenHeader: header }, { production: false }).tokenHeader, header);
  assert.deepEqual([...parseIdentityConfig({ ...VALID, audience: undefined }, { production: false }).audience], [], 'azp alone');
  assert.deepEqual([...parseIdentityConfig({ ...VALID, authorizedParty: undefined }, { production: false }).authorizedParty], [], 'aud alone');
});

test('config: every invalid configuration is refused with a message that names the field and never a value', () => {
  const SECRETISH = 'value-that-must-not-appear';
  const cases: [unknown, RegExp][] = [
    [null, /must be an object/],
    [{ ...VALID, mode: 'header' }, /"mode"/],
    [{ ...VALID, audience: undefined, authorizedParty: undefined }, /at least one of "audience" and "authorizedParty"/],
    [{ ...VALID, algorithms: ['none'] }, /never hold "none" or an HS\* algorithm/],
    [{ ...VALID, algorithms: ['RS256', 'HS256'] }, /never hold "none" or an HS\* algorithm/],
    [{ ...VALID, algorithms: [] }, /non-empty list/],
    [{ ...VALID, algorithms: [SECRETISH] }, /not one of RS256/],
    [{ ...VALID, issuer: '' }, /"issuer"/],
    [{ ...VALID, issuer: `with space ${SECRETISH}` }, /"issuer"/],
    [{ ...VALID, audience: [] }, /"audience"/],
    [{ ...VALID, authorizedParty: [42] }, /"authorizedParty"/],
    [{ ...VALID, jwksUrl: `ftp://${SECRETISH}/` }, /"jwksUrl" must be an http\(s\) URL/],
    [{ ...VALID, jwksUrl: `https://user:${SECRETISH}@sso.example.test/` }, /credentials/],
    [{ ...VALID, jwksUrl: `https://sso.example.test/#${SECRETISH}` }, /fragment/],
    [{ ...VALID, clockSkewSeconds: 301 }, /"clockSkewSeconds"/],
    [{ ...VALID, clockSkewSeconds: 1.5 }, /"clockSkewSeconds"/],
    [{ ...VALID, requiredClaims: ['ok', 'bad name'] }, /"requiredClaims"/],
    [{ ...VALID, tokenHeader: 'x-user-id' }, /"tokenHeader"/],
    [{ ...VALID, jwksCacheSeconds: 5 }, /"jwksCacheSeconds"/],
    [{ ...VALID, jwksMinRefreshSeconds: 0 }, /"jwksMinRefreshSeconds"/],
    [{ ...VALID, [SECRETISH.slice(0, 5)]: 1 }, /unknown field/],
  ];
  for (const [value, pattern] of cases) {
    assert.throws(() => parseIdentityConfig(value, { production: false }), (error: Error) => pattern.test(error.message) && !error.message.includes(SECRETISH), JSON.stringify(value));
  }
  // http for the key set: only outside production.
  assert.equal(parseIdentityConfig({ ...VALID, jwksUrl: 'http://keycloak:8080/certs' }, { production: false }).jwksUrl, 'http://keycloak:8080/certs');
  assert.throws(() => parseIdentityConfig({ ...VALID, jwksUrl: 'http://keycloak:8080/certs' }, { production: true }), /must be https in production/);
});

/* ── the request ──────────────────────────────────────────────────────────────────────────────── */

const req = (headers: Record<string, string | string[]>) => ({ headers }) as unknown as IncomingMessage;

test('token header: Bearer in Authorization (any case), the raw token in the other two; anything else is present but unusable', () => {
  assert.deepEqual(readIdentityToken(req({}), 'authorization'), { present: false });
  assert.deepEqual(readIdentityToken(req({ authorization: 'Bearer a.b.c' }), 'authorization'), { present: true, token: 'a.b.c' });
  assert.deepEqual(readIdentityToken(req({ authorization: 'bearer a.b.c' }), 'authorization'), { present: true, token: 'a.b.c' });
  assert.deepEqual(readIdentityToken(req({ authorization: 'Basic dXNlcjpwYXNz' }), 'authorization'), { present: true, token: null });
  assert.deepEqual(readIdentityToken(req({ authorization: 'Bearer ' }), 'authorization'), { present: true, token: null });
  assert.deepEqual(readIdentityToken(req({ authorization: 'Bearer a.b.c, Bearer d.e.f' }), 'authorization'), { present: true, token: null });
  assert.deepEqual(readIdentityToken(req({ 'x-forwarded-access-token': 'a.b.c' }), 'x-forwarded-access-token'), { present: true, token: 'a.b.c' });
  assert.deepEqual(readIdentityToken(req({ 'x-forwarded-access-token': 'a.b.c, d.e.f' }), 'x-forwarded-access-token'), { present: true, token: null }, 'two values joined');
  assert.deepEqual(readIdentityToken(req({ 'cf-access-jwt-assertion': 'a.b.c' }), 'cf-access-jwt-assertion'), { present: true, token: 'a.b.c' });
  // A token in a header that is not the configured one is not a token.
  assert.deepEqual(readIdentityToken(req({ 'x-forwarded-access-token': 'a.b.c' }), 'authorization'), { present: false });
});

test('untrusted identity headers: reported by family label, never by name as received and never by value', () => {
  const found = untrustedIdentityHeaders(req({ 'x-user-id': 'alice', 'x-user-email': 'a@x', 'x-actor': 'alice', 'x-forwarded-user': 'alice', 'x-auth-request-email': 'a@x', 'x-forwarded-access-token': 'a.b.c', 'x-user-zzzzsecret': 'v' }), 'authorization');
  assert.deepEqual(found, ['x-actor', 'x-auth-request-*', 'x-forwarded-access-token', 'x-forwarded-user', 'x-user-*']);
  assert.ok(!JSON.stringify(found).includes('alice') && !JSON.stringify(found).includes('zzzzsecret'));
  assert.deepEqual(untrustedIdentityHeaders(req({ 'x-forwarded-access-token': 'a.b.c', accept: '*/*' }), 'x-forwarded-access-token'), [], 'the configured header is not untrusted');
});

/* ── the gate ─────────────────────────────────────────────────────────────────────────────────── */

function gateSetup(options: { store?: SessionStore; principal?: (claims: Record<string, unknown>) => SessionPrincipal | null; tokenHeader?: string; limiter?: ReturnType<typeof createRateLimiter>; closeRetryMs?: number; closeWaitMs?: number } = {}) {
  const clock = { now: 1_900_000_000_000 };
  const jwks = { keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }, { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec-1' }] as unknown[], fail: false, fetches: 0, hold: null as Promise<void> | null };
  const fakeFetch = (async () => {
    jwks.fetches += 1;
    if (jwks.hold) await jwks.hold;
    if (jwks.fail) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ keys: jwks.keys }), { status: 200 });
  }) as typeof globalThis.fetch;
  const store = options.store ?? createMemorySessionStore({ map: new Map(), now: () => clock.now });
  const logs: unknown[] = [];
  const mapped: string[] = [];
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ ...VALID, ...(options.tokenHeader ? { tokenHeader: options.tokenHeader } : {}) }, { production: false }),
    store,
    principal: (claims) => {
      mapped.push(String(claims.sub));
      return options.principal ? options.principal(claims) : { userId: `u:${claims.sub}`, roles: ['user'] };
    },
    logger: (...line) => logs.push(line),
    fetch: fakeFetch,
    now: () => clock.now,
    establishLimiter: options.limiter ?? createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
    ...(options.closeRetryMs === undefined ? {} : { closeRetryMs: options.closeRetryMs }),
    ...(options.closeWaitMs === undefined ? {} : { closeWaitMs: options.closeWaitMs }),
  });
  const token = (sub: string, extra: Record<string, unknown> = {}, alg: 'RS256' | 'ES256' = 'RS256') =>
    signJwt({ alg, kid: alg === 'RS256' ? 'rsa-1' : 'ec-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-app', iat: clock.now / 1000 - 5, exp: clock.now / 1000 + 300, ...extra }, alg === 'RS256' ? rsa.privateKey : ec.privateKey);
  const request = (headers: Record<string, string>) => req(headers);
  const cookieOf = (setCookie: string | undefined) => (setCookie ? setCookie.split(';')[0] : undefined);
  /**
   * S1u (ADR-065 §24): what the response gate does before it writes the response that carries the cookie: the store
   * confirms the session. Until then the session is provisional, and no request but the one that opened it resolves it.
   */
  const delivered = async <T extends { ok: boolean; open?: SessionOpen }>(outcome: T): Promise<T> => {
    if (outcome.ok && outcome.open) assert.equal(await outcome.open.confirm(), 'confirmed');
    return outcome;
  };
  return { identity, store, logs, mapped, token, request, cookieOf, clock, jwks, delivered };
}

test('gate: a valid token opens a session bound to its subject; the same subject (renewed token) keeps it; the app maps claims once', async () => {
  const g = gateSetup();
  const first = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('alice')}` })));
  assert.ok(first.ok && first.session);
  assert.equal(first.session.userId, 'u:alice');
  assert.deepEqual(first.session.roles, ['user']);
  assert.match(String(first.setCookie), new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43}; Path=/; Max-Age=\\d+; HttpOnly; Secure; SameSite=Strict$`));
  const kept = await g.store.resolve(first.session.id);
  assert.equal(kept?.principal?.identityKey, identityKey(ISS, 'alice'));
  const cookie = g.cookieOf(first.setCookie) as string;
  // The same token again, then a renewed one (new iat/exp, same subject), then an ES256 one.
  for (const t of [g.token('alice'), g.token('alice', { iat: g.clock.now / 1000, exp: g.clock.now / 1000 + 600, jti: 'renewed' }), g.token('alice', {}, 'ES256')]) {
    const again = await g.identity.gate(g.request({ authorization: `Bearer ${t}`, cookie }));
    assert.ok(again.ok && again.session);
    assert.equal(again.session.id, first.session.id, 'the same session');
    assert.equal(again.setCookie, undefined, 'no new cookie');
  }
  assert.deepEqual(g.mapped, ['alice'], 'the mapping ran once, when the session was opened');
});

test('H1: verified JWTs screen dynamic responses for the token and signature while every segment remains protected', async (t) => {
  const g = gateSetup();
  const token = g.token('alice');
  const [header, payload, signature] = token.split('.');
  assert.ok(header && payload && signature);
  const request = g.request({ authorization: `Bearer ${token}` });

  // The gate also registers log protection for callers that manage their own request scope.
  await withRequest(async () => {
    assert.ok((await g.identity.gate(request, { establish: false })).ok, 'the JWT verified');
    for (const [name, contentType] of [['state', 'application/json'], ['page', 'text/html']] as const) {
      const send = (value: string, status: number) => {
        const body = contentType === 'application/json' ? JSON.stringify({ value }) : `<p>${value}</p>`;
        let written = 0;
        let output = '';
        const response = {
          req: request,
          writeHead(code: number) {
            written = code;
            return this;
          },
          end(data: Buffer) {
            output = data.toString();
          },
        } as unknown as ServerResponse;
        sendDynamic(response, 200, Buffer.from(body), contentType);
        assert.equal(written, status);
        if (status === 200) assert.equal(output, body);
        else assert.ok(!output.includes(value), 'the refusal has no credential');
      };
      send('plain response', 200);
      send(token, 500);
      send(signature, 500);
      for (const [segment, part] of [['header', header], ['payload', payload]] as const) {
        await t.test(`${name}: ${segment} is allowed`, () => send(part, 200));
      }
    }
    for (const part of [token, header, payload, signature]) assert.equal(holdsProtected(part), true);
  });
});

test('H1: caller-supplied credentials retain default segment screening', () => {
  const first = 'first-long-segment.second-long-segment';
  const nested = 'another-long-segment';
  withRequest(() => {
    assert.equal(holdsRequestSecret('plain response'), false);
    for (const part of first.split('.')) assert.equal(holdsRequestSecret(part), true);
    withLogSecrets([`${nested}.short`], () => {
      assert.equal(holdsRequestSecret(nested), true);
      assert.equal(holdsRequestSecret('short'), false);
    });
  }, { credentials: [first] });
});

test('gate: no token closes a signed-in session (the request goes on without one); an anonymous session is kept', async () => {
  const g = gateSetup();
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('alice')}` })));
  assert.ok(opened.ok && opened.session);
  const cookie = g.cookieOf(opened.setCookie) as string;
  const without = await g.identity.gate(g.request({ cookie }));
  assert.deepEqual({ ok: without.ok, session: without.ok ? without.session : 'x' }, { ok: true, session: null });
  assert.match(String(without.setCookie), /Max-Age=0/);
  assert.equal(await g.store.resolve(opened.session.id), null, 'ended in the store');
  const anonymous = await g.store.createAnonymous();
  const anon = await g.identity.gate(g.request({ cookie: `${SESSION_COOKIE}=${anonymous.id}` }));
  assert.ok(anon.ok && anon.session?.id === anonymous.id && anon.session.userId === null && anon.setCookie === undefined);
});

test('gate: an invalid or expired token closes the session and is refused (401); a token of another subject with the cookie too', async () => {
  const g = gateSetup();
  const open = async () => {
    const o = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('alice')}` })));
    assert.ok(o.ok && o.session);
    return { id: o.session.id, cookie: g.cookieOf(o.setCookie) as string };
  };
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const bad = {
    expired: g.token('alice', { exp: g.clock.now / 1000 - 3600, iat: g.clock.now / 1000 - 7200 }),
    'another key': signJwt({ alg: 'RS256', kid: 'rsa-1' }, { iss: ISS, sub: 'alice', aud: 'account', azp: 'luxel-app', exp: g.clock.now / 1000 + 300 }, other.privateKey),
    'wrong issuer': g.token('alice', { iss: 'https://evil.example.test' }),
    garbage: 'not-a-token',
    'another subject': g.token('bob'),
  };
  for (const [name, t] of Object.entries(bad)) {
    const s = await open();
    const refused = await g.identity.gate(g.request({ authorization: `Bearer ${t}`, cookie: s.cookie }));
    assert.equal(refused.ok, false, name);
    assert.equal(!refused.ok && refused.status, 401, name);
    assert.match(String(refused.setCookie), /Max-Age=0/, `${name}: the cookie is cleared`);
    assert.equal(await g.store.resolve(s.id), null, `${name}: the session ended`);
  }
  // Without a cookie, a bad token is refused and nothing is opened.
  const before = g.mapped.length;
  const refused = await g.identity.gate(g.request({ authorization: `Bearer ${bad.expired}` }));
  assert.ok(!refused.ok && refused.status === 401 && refused.setCookie === undefined);
  assert.equal(g.mapped.length, before);
  // A header that is present but holds no usable token is refused too.
  const basic = await g.identity.gate(g.request({ authorization: 'Basic dXNlcjpwYXNz' }));
  assert.ok(!basic.ok && basic.status === 401);
});

test('gate: the key set unreachable fails closed (503) and leaves every session as it was', async () => {
  const g = gateSetup();
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('alice')}` })));
  assert.ok(opened.ok && opened.session);
  const g2 = gateSetup({ store: g.store });
  g2.jwks.fail = true;
  const refused = await g2.identity.gate(g2.request({ authorization: `Bearer ${g2.token('alice')}`, cookie: g.cookieOf(opened.setCookie) as string }));
  assert.ok(!refused.ok && refused.status === 503 && refused.setCookie === undefined);
  assert.ok(await g.store.resolve(opened.session.id), 'the session is untouched');
});

test('gate: the app refuses an identity (null) → 403, no session; an invalid principal is an error', async () => {
  const g = gateSetup({ principal: (claims) => (claims['sub'] === 'blocked' ? null : claims['sub'] === 'broken' ? ({ userId: '' } as SessionPrincipal) : { userId: 'u' }) });
  const refused = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('blocked')}` }));
  assert.ok(!refused.ok && refused.status === 403 && refused.setCookie === undefined);
  await assert.rejects(g.identity.gate(g.request({ authorization: `Bearer ${g.token('broken')}` })), /identityPrincipal: the principal must be/);
});

test('gate: a store that drops the binding cannot serve gateway identity: 503 and the session it opened is ended', async () => {
  const inner = createMemorySessionStore({ map: new Map() });
  const dropping: SessionStore = {
    ...inner,
    kind: 'dropping',
    async resolve(id, options) {
      const r = await inner.resolve(id, options);
      return r?.principal ? { ...r, principal: { userId: r.principal.userId } } : r;
    },
  };
  let rotated = '';
  // S1k (ADR-065 §16): the chosen id is passed through (a store that ignores it is refused before the binding check).
  const spying: SessionStore = { ...dropping, rotate: async (p, principal, options) => { const r = await inner.rotate(p, principal, options); rotated = r.id; return r; } };
  const g = gateSetup({ store: spying });
  const refused = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('alice')}` }));
  assert.ok(!refused.ok && refused.status === 503);
  assert.equal(await inner.resolve(rotated), null, 'the session it opened was ended');
  assert.ok(g.logs.some((l) => JSON.stringify(l).includes('identity-key-not-kept')));
});

test('gate: on the sign-out route (establish: false) a token without a session opens none', async () => {
  const g = gateSetup();
  const out = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('alice')}` }), { establish: false });
  assert.ok(out.ok && out.session === null && out.setCookie === undefined);
  assert.deepEqual(g.mapped, []);
});

test('gate: identity headers without a token are ignored and logged by family, never by value; nothing is ever logged with a token, a subject or a session id', async () => {
  const g = gateSetup();
  const out = await g.identity.gate(g.request({ 'x-user-id': 'alice-value', 'x-actor': 'actor-value', 'x-user-roles': 'admin' }));
  assert.ok(out.ok && out.session === null);
  const line = g.logs.find((l) => (l as unknown[])[1] === 'luxel.identity.untrusted-headers') as unknown[] | undefined;
  assert.ok(line, 'logged');
  assert.deepEqual(line[2], { headers: 'x-actor,x-user-*' });
  // A whole session's life, then a check of every log line.
  const t = g.token('alice-subject');
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${t}`, 'x-user-id': 'alice-value' })));
  assert.ok(opened.ok && opened.session);
  await g.identity.gate(g.request({ authorization: `Bearer ${g.token('bob-subject')}`, cookie: g.cookieOf(opened.setCookie) as string }));
  await g.identity.gate(g.request({ authorization: `Bearer ${t}x` }));
  const text = JSON.stringify(g.logs);
  for (const secret of [t, t.split('.')[2] as string, 'alice-subject', 'bob-subject', opened.session.id, 'alice-value', 'actor-value']) assert.ok(!text.includes(secret), `never logged: ${secret.slice(0, 12)}`);
  assert.equal(g.logs.filter((l) => (l as unknown[])[1] === 'luxel.identity.untrusted-headers').length, 1, 'with a verified token, the headers are ignored without a warning');
});

test('gate: new sessions per subject are limited (429), and the limit is per subject', async () => {
  const g = gateSetup({ limiter: createRateLimiter({ capacity: 2, refillPerSecond: 0.001 }) });
  for (let i = 0; i < 2; i++) assert.ok((await g.identity.gate(g.request({ authorization: `Bearer ${g.token('alice')}` }))).ok);
  const limited = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('alice')}` }));
  assert.ok(!limited.ok && limited.status === 429 && (limited.retryAfterMs ?? 0) > 0);
  assert.ok((await g.identity.gate(g.request({ authorization: `Bearer ${g.token('bob')}` }))).ok, 'another subject is not limited by it');
});

test('review round 2: recheck reads the store after the token — a session closed while the key set is fetched is refused; live() follows the store', async () => {
  const g = gateSetup();
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('alice')}` })));
  assert.ok(opened.ok && opened.session);
  const session = opened.session;
  assert.deepEqual(await g.identity.recheck(g.request({ authorization: `Bearer ${g.token('alice')}` }), session), { ok: true });
  assert.equal(await g.identity.live(g.request({ authorization: `Bearer ${g.token('alice')}` }), session), true, 'control: the open session is live');
  // A token under a kid the cached set does not have: verifying it waits for a fetch, held here.
  const rotated = generateKeyPairSync('rsa', { modulusLength: 2048 });
  g.jwks.keys.push({ ...rotated.publicKey.export({ format: 'jwk' }), kid: 'rsa-2' });
  g.clock.now += 31_000; // past the refresh cool-down
  const token = signJwt({ alg: 'RS256', kid: 'rsa-2' }, { iss: ISS, sub: 'alice', aud: 'account', azp: 'luxel-app', iat: g.clock.now / 1000 - 5, exp: g.clock.now / 1000 + 300 }, rotated.privateKey);
  let release = () => {};
  g.jwks.hold = new Promise((resolve) => {
    release = resolve;
  });
  const pending = g.identity.recheck(g.request({ authorization: `Bearer ${token}` }), session);
  await new Promise((resolve) => setImmediate(resolve));
  await g.store.logout(session.id); // closed by another request during the fetch
  release();
  const answer = await pending;
  assert.equal(answer.ok, false, 'the closed session is refused');
  assert.equal(!answer.ok && answer.status, 401);
  assert.equal(await g.identity.live(g.request({ authorization: `Bearer ${g.token('alice')}` }), session), false, 'live() sees the closed session');
});

test('review round 4: live() verifies again against the key set held now — false once the token expires, once its key is retired, or when no usable key set is held', async () => {
  const g = gateSetup();
  const token = g.token('bea');
  const req = g.request({ authorization: `Bearer ${token}` });
  const opened = await g.delivered(await g.identity.gate(req));
  assert.ok(opened.ok && opened.session);
  const session = opened.session;
  assert.equal(await g.identity.live(req, session), true, 'control: live');
  assert.equal(await g.identity.live(g.request({}), session), false, 'a signed-in session without its token');
  assert.equal(await g.identity.live(g.request({ authorization: `Bearer ${g.token('other')}` }), session), false, "another subject's token");
  g.clock.now += 300_000 + 30_000; // the token's exp (300 s) plus the 30 s skew
  assert.equal(await g.identity.live(req, session), false, 'the token expired');

  // The key that signed the token is retired by a successful refresh.
  const r = gateSetup();
  const rToken = r.token('cy');
  const rReq = r.request({ authorization: `Bearer ${rToken}` });
  const rOpened = await r.delivered(await r.identity.gate(rReq));
  assert.ok(rOpened.ok && rOpened.session);
  assert.equal(await r.identity.live(rReq, rOpened.session), true, 'control');
  const rotated = generateKeyPairSync('rsa', { modulusLength: 2048 });
  r.jwks.keys = [{ ...rotated.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }];
  r.clock.now += 31_000;
  const unknownKid = signJwt({ alg: 'RS256', kid: 'rsa-9' }, { iss: ISS, sub: 'cy', aud: 'account', azp: 'luxel-app', exp: r.clock.now / 1000 + 300 }, rotated.privateKey);
  await r.identity.gate(r.request({ authorization: `Bearer ${unknownKid}` })); // a fetch that works: the new set
  assert.equal(await r.identity.live(rReq, rOpened.session), false, 'the signing key is retired: not live');

  // A failed refresh of an expired set: nothing is live, a visitor's session and a static form (no session) included.
  const h = gateSetup();
  const hReq = h.request({ authorization: `Bearer ${h.token('dee', { exp: h.clock.now / 1000 + 900 })}` });
  const hOpened = await h.delivered(await h.identity.gate(hReq));
  assert.ok(hOpened.ok && hOpened.session);
  const visitor = await h.store.createAnonymous();
  const visitorSession = { id: visitor.id, userId: null, csrfToken: visitor.csrfToken };
  assert.equal(await h.identity.live(h.request({}), visitorSession), true, 'control: a visitor');
  assert.equal(await h.identity.live(h.request({}), null), true, 'control: a static form without a token');
  assert.equal(await h.identity.live(hReq, null), true, 'control: a static form with a valid token');
  h.jwks.fail = true;
  h.clock.now += 600_001;
  const nobody = signJwt({ alg: 'RS256', kid: 'nobody' }, { iss: ISS, sub: 'dee', aud: 'account', azp: 'luxel-app', exp: h.clock.now / 1000 + 300 }, rsa.privateKey);
  assert.equal((await h.identity.gate(h.request({ authorization: `Bearer ${nobody}` }))).ok, false, 'a fetch fails');
  assert.equal(await h.identity.live(hReq, hOpened.session), false, 'signed in');
  assert.equal(await h.identity.live(h.request({}), visitorSession), false, 'a visitor');
  assert.equal(await h.identity.live(h.request({}), null), false, 'a static form');
});

test('review round 4: the gate asks the token again after its last await — a token that expires while the store answers gets no session', async () => {
  const clock = { now: 0 };
  for (const branch of ['existing', 'new']) {
    const g = gateSetup();
    clock.now = g.clock.now;
    const req = g.request({ authorization: `Bearer ${g.token('fay')}` });
    const opened = await g.delivered(await g.identity.gate(req));
    assert.ok(opened.ok && opened.session);
    const cookie = g.cookieOf(opened.setCookie) as string;
    // The store's lookup takes past the token's exp plus the skew.
    const resolve = g.store.resolve.bind(g.store);
    g.store.resolve = async (id: string, options?: ResolveOptions) => {
      const found = await resolve(id, options);
      g.clock.now += 331_000;
      return found;
    };
    const answer = branch === 'existing' ? await g.identity.gate(g.request({ authorization: `Bearer ${g.token('fay')}`, cookie })) : await g.identity.gate(g.request({ authorization: `Bearer ${g.token('gil')}` }));
    assert.equal(answer.ok, false, `${branch}: refused`);
    assert.equal(!answer.ok && answer.status, 401, branch);
  }
});

test('review round 3: with the held key set past its age and the fetch failing, no token or a malformed one with a signed-in session gets 503 and keeps it', async () => {
  for (const headers of [{}, { authorization: 'Bearer not-a-token' }, { authorization: 'Basic dXNlcjpwYXNz' }]) {
    const g = gateSetup();
    const opened = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('dee')}` }));
    assert.ok(opened.ok && opened.session);
    // ADR-065 §24 (M-OPEN; S1u): the response gate confirmed the session before it wrote the response with its cookie
    // (a session that is not confirmed ends by itself, and no other request resolves it).
    assert.equal(await opened.open?.confirm(), 'confirmed');
    const cookie = g.cookieOf(opened.setCookie) as string;
    g.clock.now += 601_000; // past the key set's age (600 s); no fetch has failed yet
    g.jwks.fail = true;
    const answer = await g.identity.gate(g.request({ ...headers, cookie }));
    assert.deepEqual(answer, { ok: false, status: 503 }, JSON.stringify(headers));
    assert.ok(await g.store.resolve(opened.session.id), 'the session is kept');
    // Control: the provider back, the same request ends the session.
    g.jwks.fail = false;
    g.clock.now += 31_000;
    const ended = await g.identity.gate(g.request({ ...headers, cookie }));
    assert.ok(ended.setCookie && !(await g.store.resolve(opened.session.id)), `control ${JSON.stringify(headers)}`);
  }
});

test('review round 3, then round 8: during an outage every request through the gate is refused, with or without a token, an event or a read', async () => {
  const g = gateSetup();
  assert.ok((await g.identity.gate(g.request({ authorization: `Bearer ${g.token('eve')}` }))).ok);
  g.jwks.fail = true;
  g.clock.now += 601_000;
  assert.deepEqual(await g.identity.gate(g.request({}), { establish: false, failClosed: true }), { ok: false, status: 503 });
  assert.deepEqual(await g.identity.gate(g.request({}), { establish: false }), { ok: false, status: 503 }, 'a visitor on a read (round 8: everything is denied)');
  g.jwks.fail = false;
  g.clock.now += 31_000;
  assert.deepEqual(await g.identity.gate(g.request({}), { establish: false }), { ok: true, session: null }, 'control: the provider back, a visitor goes on');
});

/** A store whose lookup waits for the test (once armed). */
function heldStore(g: ReturnType<typeof gateSetup>) {
  const resolve = g.store.resolve.bind(g.store);
  const state = { armed: false, entered: null as null | (() => void), release: null as null | (() => void) };
  g.store.resolve = async (id: string, options?: ResolveOptions) => {
    const found = await resolve(id, options);
    if (state.armed) {
      state.armed = false;
      await new Promise<void>((done) => {
        state.release = done;
        state.entered?.();
      });
    }
    return found;
  };
  const arm = () =>
    new Promise<void>((entered) => {
      state.armed = true;
      state.entered = entered;
    });
  return { arm, release: () => state.release?.() };
}

test('review round 5: a signing key retired by a successful refresh while the store answers: the gate refuses and ends the session; live() is false', async () => {
  for (const path of ['gate', 'live']) {
    const g = gateSetup();
    const token = g.token('hal');
    const req = g.request({ authorization: `Bearer ${token}` });
    const opened = await g.delivered(await g.identity.gate(req));
    assert.ok(opened.ok && opened.session);
    const cookie = g.cookieOf(opened.setCookie) as string;
    const held = heldStore(g);
    const entered = held.arm();
    const pending = path === 'gate' ? g.identity.gate(g.request({ authorization: `Bearer ${token}`, cookie })) : g.identity.live(req, opened.session);
    await entered;
    // Meanwhile: the provider replaces rsa-1, and a refresh (an unknown kid, past the cool-down) fetches it.
    const rotated = generateKeyPairSync('rsa', { modulusLength: 2048 });
    g.jwks.keys = [{ ...rotated.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }];
    g.clock.now += 31_000;
    await g.identity.gate(g.request({ authorization: `Bearer ${signJwt({ alg: 'RS256', kid: 'rsa-9' }, { iss: ISS, sub: 'x', aud: 'account', azp: 'luxel-app', exp: g.clock.now / 1000 + 300 }, rotated.privateKey)}` }));
    held.release();
    const answer = await pending;
    if (path === 'gate') {
      assert.equal(typeof answer === 'object' && answer.ok, false, 'gate: refused');
      assert.equal(typeof answer === 'object' && !answer.ok && answer.status, 401);
    } else assert.equal(answer, false, 'live: false');
    assert.equal(await g.store.resolve(opened.session.id), null, `${path}: the session ended`);
  }
});

test('review round 5: an expired set cannot be refreshed while a refusal waits for the store: 503, and the session is not ended', async () => {
  const g = gateSetup();
  const opened = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('ivy')}` }));
  assert.ok(opened.ok && opened.session);
  // ADR-065 §24 (M-OPEN; S1u): the response gate confirmed the session before it wrote the response with its cookie.
  assert.equal(await opened.open?.confirm(), 'confirmed');
  const cookie = g.cookieOf(opened.setCookie) as string;
  const held = heldStore(g);
  const entered = held.arm();
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const badSignature = signJwt({ alg: 'RS256', kid: 'rsa-1' }, { iss: ISS, sub: 'ivy', aud: 'account', azp: 'luxel-app', exp: g.clock.now / 1000 + 300 }, other.privateKey);
  const pending = g.identity.gate(g.request({ authorization: `Bearer ${badSignature}`, cookie }));
  await entered;
  g.jwks.fail = true;
  g.clock.now += 600_001;
  await g.identity.gate(g.request({ authorization: `Bearer ${signJwt({ alg: 'RS256', kid: 'rsa-9' }, { iss: ISS, sub: 'x', aud: 'account', azp: 'luxel-app', exp: g.clock.now / 1000 + 300 }, rsa.privateKey)}` }));
  held.release();
  assert.deepEqual(await pending, { ok: false, status: 503 });
  assert.ok(await g.store.resolve(opened.session.id), 'the session is kept');
});

test('review round 5: a token that expires while the store answers ends its session (401)', async () => {
  const g = gateSetup();
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('jo')}` })));
  assert.ok(opened.ok && opened.session);
  const cookie = g.cookieOf(opened.setCookie) as string;
  const resolve = g.store.resolve.bind(g.store);
  let slow = true;
  g.store.resolve = async (id: string, options?: ResolveOptions) => {
    const found = await resolve(id, options);
    if (slow) {
      slow = false;
      g.clock.now += 331_000;
    }
    return found;
  };
  const answer = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('jo')}`, cookie }));
  assert.equal(answer.ok, false);
  assert.ok(!answer.ok && answer.status === 401 && answer.setCookie, 'the session cookie is cleared');
  assert.equal(await resolve(opened.session.id), null, 'the session ended');
});

test('review round 6: an identity field given as null is refused at start; control: left out, its default applies', () => {
  for (const key of ['audience', 'algorithms', 'clockSkewSeconds', 'requiredClaims', 'tokenHeader', 'jwksCacheSeconds', 'jwksMinRefreshSeconds']) {
    assert.throws(() => parseIdentityConfig({ ...VALID, [key]: null }, { production: false }), new RegExp(`"${key}" is null`), key);
  }
  assert.equal(parseIdentityConfig({ ...VALID }, { production: false }).clockSkewSeconds, 30, 'control');
});

test('review round 6: the key set unusable while the mapping answers: no rotation (503), the previous session is kept', async () => {
  const g0 = gateSetup();
  const visitor = await g0.store.createAnonymous();
  let during: (() => void) | null = null;
  const g = gateSetup({
    store: g0.store,
    principal: (claims) => {
      during?.();
      return { userId: `u:${String(claims['sub'])}`, roles: ['user'] };
    },
  });
  assert.ok((await g.identity.gate(g.request({ authorization: `Bearer ${g.token('kim')}` }))).ok, 'warms the key set');
  during = () => {
    g.clock.now += 601_000; // the set passes its age while the app maps the claims
  };
  const answer = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('lou')}`, cookie: `${SESSION_COOKIE}=${visitor.id}` }));
  assert.deepEqual(answer, { ok: false, status: 503 });
  assert.ok(await g.store.resolve(visitor.id), 'the previous session was not dropped');
});

test('review round 7: the key set unusable while the store rotates: 503, the previous session is kept and the new one is closed', async () => {
  const g = gateSetup();
  assert.ok((await g.identity.gate(g.request({ authorization: `Bearer ${g.token('max')}` }))).ok, 'warms the key set');
  const visitor = await g.store.createAnonymous();
  const rotate = g.store.rotate.bind(g.store);
  const opened: string[] = [];
  g.store.rotate = async (previous: string | null, principal) => {
    g.clock.now += 601_000; // the set passes its age while the store rotates (a delegated store revokes, then opens)
    const record = await rotate(previous, principal);
    opened.push(record.id);
    return record;
  };
  const answer = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('ned')}`, cookie: `${SESSION_COOKIE}=${visitor.id}` }));
  assert.deepEqual(answer, { ok: false, status: 503 });
  assert.ok(await g.store.resolve(visitor.id), 'the previous session is kept');
  assert.equal(opened.length, 1);
  assert.equal(await g.store.resolve(opened[0] as string), null, 'the session opened meanwhile is closed');
});

test('review round 7: URL-shaped identity values carry no credentials (nor the issuer a query or a fragment); control: plain values', () => {
  const secret = 'issuer-secret-value';
  for (const [field, value] of [
    ['issuer', `https://user:${secret}@sso.example.test/realms/acme`],
    ['issuer', `https://sso.example.test/realms/acme?k=${secret}`],
    ['issuer', `https://sso.example.test/realms/acme#${secret}`],
    ['audience', `https://user:${secret}@api.example.test/`],
    ['authorizedParty', `https://${secret}@client.example.test/`],
  ] as const) {
    assert.throws(
      () => parseIdentityConfig({ ...VALID, [field]: value }, { production: false }),
      (error: Error) => new RegExp(`"${field}" must not carry`).test(error.message) && !error.message.includes(secret),
      `${field}: ${value.slice(0, 30)}`,
    );
  }
  assert.ok(parseIdentityConfig({ ...VALID, audience: ['account', 'https://api.example.test/'] }, { production: false }), 'control');
});

test('review round 8: replacing a visitor session, nothing follows the last credential check (the visitor session is left; a returned session holds when returned)', async () => {
  const g = gateSetup();
  assert.ok((await g.identity.gate(g.request({ authorization: `Bearer ${g.token('pam')}` }))).ok, 'warms the key set');
  const visitor = await g.store.createAnonymous();
  const token = g.token('quin');
  const exp = g.clock.now + 300_000;
  const logout = g.store.logout.bind(g.store);
  g.store.logout = async (id: string) => {
    g.clock.now += 331_000; // a slow revocation outlives the token
    return logout(id);
  };
  const answer = await g.identity.gate(g.request({ authorization: `Bearer ${token}`, cookie: `${SESSION_COOKIE}=${visitor.id}` }));
  if (answer.ok && answer.session) assert.ok(g.clock.now < exp + 30_000, 'a session is returned only while its token holds');
  assert.ok(await g.store.resolve(visitor.id), "the visitor's session is left as it is");
});

test('review round 9: an unbound signed-in session whose revocation outlives the token: nothing is opened, refused', async () => {
  const g = gateSetup();
  assert.ok((await g.identity.gate(g.request({ authorization: `Bearer ${g.token('ray')}` }))).ok, 'warms the key set');
  const legacy = await g.store.rotate(null, { userId: 'u:legacy', roles: ['user'] }); // signed in, bound to no subject
  const logout = g.store.logout.bind(g.store);
  g.store.logout = async (id: string) => {
    g.clock.now += 331_000; // the revocation outlives the token
    return logout(id);
  };
  const rotate = g.store.rotate.bind(g.store);
  let opened = 0;
  g.store.rotate = async (previous: string | null, principal) => {
    opened += 1;
    return rotate(previous, principal);
  };
  const answer = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('sue')}`, cookie: `${SESSION_COOKIE}=${legacy.id}` }));
  assert.equal(answer.ok, false, 'refused');
  assert.equal(opened, 0, 'no session was opened');
});

test('review round 9: a URL-shaped audience or authorized party with a query or a fragment is refused at start', () => {
  for (const [field, value] of [
    ['audience', 'https://api.example.test/?key=aud-secret'],
    ['authorizedParty', 'https://client.example.test/#aud-secret'],
  ] as const) {
    assert.throws(() => parseIdentityConfig({ ...VALID, [field]: value }, { production: false }), (e: Error) => /must not carry credentials, a query or a fragment/.test(e.message) && !e.message.includes('aud-secret'), field);
  }
});

// S1u-4 (blind review round 21, ADR-065 §24, M-CONFIG): the delimiters of a query, a fragment or credentials are
// looked for in the value as it is WRITTEN: `new URL('https://idp.example/?').search` is '' and the build writes the
// value as given.
test('S1u: an empty query, fragment or credentials delimiter in jwksUrl, the issuer or a URL-shaped audience or authorized party is refused at start; control: the same values without it', () => {
  for (const [field, value, message] of [
    ['jwksUrl', 'https://sso.example.test/certs?', /"jwksUrl" must not have a query/],
    ['jwksUrl', 'https://sso.example.test?', /"jwksUrl" must not have a query/],
    ['jwksUrl', 'https://sso.example.test/certs#', /"jwksUrl" must not have a fragment/],
    ['jwksUrl', 'https://sso.example.test/certs?#', /"jwksUrl" must not have a (query|fragment)/],
    ['jwksUrl', 'https://@sso.example.test/certs', /"jwksUrl" must not carry credentials/],
    ['jwksUrl', 'https://:@sso.example.test/certs', /"jwksUrl" must not carry credentials/],
    ['issuer', 'https://sso.example.test/realms/acme?', /"issuer" must not carry/],
    ['issuer', 'https://sso.example.test/realms/acme#', /"issuer" must not carry/],
    ['issuer', 'https://@sso.example.test/realms/acme', /"issuer" must not carry/],
    ['audience', 'https://api.example.test/?', /"audience" must not carry/],
    ['audience', ['account', 'https://api.example.test/#'], /"audience" must not carry/],
    ['authorizedParty', 'https://@client.example.test/', /"authorizedParty" must not carry/],
  ] as const) {
    assert.throws(() => parseIdentityConfig({ ...VALID, [field]: value }, { production: false }), (error: Error) => message.test(error.message), `${field}: ${JSON.stringify(value)}`);
  }
  // Controls: the same values without the delimiter, and an "@" that is not in the authority.
  for (const [field, value] of [
    ['jwksUrl', 'https://sso.example.test/certs'],
    ['jwksUrl', 'https://sso.example.test/realms/a@b/certs'],
    ['issuer', 'https://sso.example.test/realms/acme'],
    ['audience', ['account', 'https://api.example.test/']],
    ['authorizedParty', 'https://client.example.test/'],
  ] as const) {
    assert.ok(parseIdentityConfig({ ...VALID, [field]: value }, { production: false }), `control: ${field}: ${JSON.stringify(value)}`);
  }
});

// S1u (blind review round 21, ADR-065 §24).
test('S1u: a provisional session is resolved for no request but the one that opened it: its cookie resolves nothing at the gate, recheck refuses it, and live() needs the opening request\'s own flag', async () => {
  const g = gateSetup();
  const token = g.token('uma');
  const req = g.request({ authorization: `Bearer ${token}` });
  const opened = await g.identity.gate(req);
  assert.ok(opened.ok && opened.session && opened.open);
  assert.equal(opened.open.state, 'held', 'opened provisional: not confirmed yet');
  const cookie = g.cookieOf(opened.setCookie) as string;
  // Another request that carries the cookie (it cannot have it before the response is written; if it did):
  assert.equal(await g.store.resolve(opened.session.id), null, 'the store resolves nothing for it');
  assert.equal(await g.identity.live(g.request({ authorization: `Bearer ${token}` }), opened.session), false, 'live(): not for another reader');
  const recheck = await g.identity.recheck(g.request({ authorization: `Bearer ${token}` }), opened.session);
  assert.equal(recheck.ok, false, 'recheck: refused');
  const visitor = await g.identity.gate(g.request({ cookie }), { establish: false });
  assert.deepEqual(visitor, { ok: true, session: null }, 'without a token: no session (and nothing is ended: there is nothing to end for this request)');
  const same = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('uma', { jti: 'renewed' })}`, cookie }), { establish: false });
  assert.deepEqual(same, { ok: true, session: null }, 'the same subject with a renewed token: the provisional session is not used');
  // The request that opened it: the response gate asks with `provisional`.
  assert.equal(await g.identity.live(req, opened.session, undefined, { provisional: true }), true, 'live() for the opening request');
  assert.ok(await g.store.resolve(opened.session.id, { provisional: true }), 'control: the provisional session exists');
  // Confirmed (the response gate, before it writes the response): an ordinary session from then on.
  assert.equal(await opened.open.confirm(), 'confirmed');
  const after = await g.identity.gate(g.request({ authorization: `Bearer ${token}`, cookie }));
  assert.ok(after.ok && after.session?.id === opened.session.id, 'control: once confirmed, its cookie resolves it');
  assert.equal(await g.identity.live(g.request({ authorization: `Bearer ${token}` }), opened.session), true);
});

// The owner's decision set 7 (2026-12-04), item 5: the close of a previous session is retried within a bound; when
// the store still does not acknowledge it, the request fails closed and the cookie is cleared.
/** A store whose logout fails `failures` times (Infinity: always), and whose abandon works or fails. */
function closingStore(failures: number, abandonWorks: boolean) {
  const inner = createMemorySessionStore({ map: new Map() });
  const calls: string[] = [];
  let left = failures;
  const store: SessionStore = {
    ...inner,
    kind: 'failing',
    logout: async (id) => {
      calls.push('logout');
      if (left > 0) {
        left -= 1;
        throw new Error(`revoke failed for ${id}`);
      }
      return inner.logout(id);
    },
    abandon: async (id) => {
      calls.push('abandon');
      if (!abandonWorks) throw new Error(`abandon failed for ${id}`);
      return (inner.abandon as (i: string) => Promise<void>)(id);
    },
  };
  return { inner, store, calls };
}
const REFUSALS = [
  ['another subject', (g: ReturnType<typeof gateSetup>) => ({ authorization: `Bearer ${g.token('mallory')}` })],
  ['no token', () => ({})],
  ['an expired token', (g: ReturnType<typeof gateSetup>) => ({ authorization: `Bearer ${g.token('vic', { exp: g.clock.now / 1000 - 3600, iat: g.clock.now / 1000 - 7200 })}` })],
] as const;

test('set 7, item 5: a refusal whose close of the carried session the store never acknowledges is retried (3 calls), the abandon is tried once, and the request fails closed: 503 and no session; the cookie is cleared when the session may still be in the store; the id is never logged', async () => {
  for (const abandonWorks of [true, false]) {
    for (const [name, headers] of REFUSALS) {
      const s = closingStore(Number.POSITIVE_INFINITY, abandonWorks);
      const g = gateSetup({ store: s.store, closeRetryMs: 5 });
      const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('vic')}` })));
      assert.ok(opened.ok && opened.session);
      const id = opened.session.id;
      assert.ok(await s.inner.resolve(id), `${name}: control, the session is live`);
      s.calls.length = 0;
      const refusedReq = g.request({ ...headers(g), cookie: g.cookieOf(opened.setCookie) as string });
      const refused = await g.identity.gate(refusedReq);
      assert.equal(refused.ok, false, `${name}: refused (fail closed)`);
      assert.equal(!refused.ok && refused.status, 503, `${name}: the generic 503`);
      assert.equal('session' in refused, false, `${name}: no session goes on`);
      assert.deepEqual(s.calls, ['logout', 'logout', 'logout', 'abandon'], `${name}: three calls of the close, then the abandon, once`);
      if (abandonWorks) {
        // The session is ended (abandoned): the failed close is all the answer says.
        assert.deepEqual(refused, { ok: false, status: 503 }, `${name}: no cookie of any kind`);
        assert.equal(g.identity.clearing(refusedReq), undefined, `${name}: nothing to clear`);
      } else {
        // Item 5: the session may still be in the store: the cookie is cleared.
        assert.match(String(!refused.ok && refused.setCookie), /^__Host-luxel_session=; .*Max-Age=0/, `${name}: the cookie is cleared`);
        assert.match(String(g.identity.clearing(refusedReq)), /Max-Age=0/, `${name}: the host is told to clear the cookie on a refusal of this request`);
      }
      assert.equal(g.identity.clearing(g.request({})), undefined, `${name}: control, not for another request`);
      // What is left in the store: nothing when the abandon was acknowledged; the session when it was not (GAPS).
      assert.equal(Boolean(await s.inner.resolve(id)), !abandonWorks, `${name}: the session ${abandonWorks ? 'was abandoned' : 'stays in the store (recorded as a gap)'}`);
      const lines = JSON.stringify(g.logs);
      assert.match(lines, /luxel\.identity\.session\.close",\{"reason":"[a-z-]+","calls":3,/, `${name}: said in the log`);
      assert.match(lines, /"reason":"close-failed"/, `${name}: and the refusal`);
      assert.ok(!lines.includes(id), `${name}: the session id is never logged (nor the store's error, which quotes it)`);
    }
  }
});

test('set 7, item 5: a close acknowledged at a retry is the ordinary refusal (401, the clearing cookie); control: acknowledged at once is one call and no abandon', async () => {
  for (const failures of [0, 1, 2]) {
    const s = closingStore(failures, true);
    const g = gateSetup({ store: s.store, closeRetryMs: 5 });
    const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('xan')}` })));
    assert.ok(opened.ok && opened.session);
    s.calls.length = 0;
    const refusedReq = g.request({ authorization: `Bearer ${g.token('mallory')}`, cookie: g.cookieOf(opened.setCookie) as string });
    const refused = await g.identity.gate(refusedReq);
    assert.ok(!refused.ok && refused.status === 401, `${failures} failures: 401`);
    assert.match(String(refused.setCookie), /Max-Age=0/);
    assert.deepEqual(s.calls, Array(failures + 1).fill('logout'), `${failures} failures: ${failures + 1} calls, no abandon`);
    assert.equal(await s.inner.resolve(opened.session.id), null, 'the session is closed');
    assert.equal(g.identity.clearing(refusedReq), undefined, 'nothing failed closed');
  }
});

test('set 7, item 5 (the owner\'s outage rule holds): a key set outage observed between two calls of a close stops it: nothing more is asked of the store, the session is kept; the close was asked and not acknowledged, so the 503 clears the cookie (item 5)', async () => {
  const inner = createMemorySessionStore({ map: new Map() });
  const calls: string[] = [];
  let outage: () => void = () => {};
  const failing: SessionStore = {
    ...inner,
    kind: 'failing',
    logout: async () => {
      calls.push('logout');
      // The key set held passes its age while the store refuses: nothing can be judged from now on.
      outage();
      throw new Error('revoke failed');
    },
    abandon: async () => {
      calls.push('abandon');
      throw new Error('abandon failed');
    },
  };
  const g = gateSetup({ store: failing, closeRetryMs: 5 });
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('wes')}` })));
  assert.ok(opened.ok && opened.session);
  outage = () => {
    g.jwks.fail = true;
    g.clock.now += 601_000;
  };
  const refusedReq = g.request({ authorization: `Bearer ${g.token('mallory')}`, cookie: g.cookieOf(opened.setCookie) as string });
  const refused = await g.identity.gate(refusedReq);
  assert.ok(!refused.ok && refused.status === 503, 'fails closed (503)');
  assert.deepEqual(calls, ['logout'], 'no store call that ends a session during the outage');
  // Clearing the cookie asks nothing of the store: the session may still be in it, so the browser drops its cookie.
  assert.match(String(!refused.ok && refused.setCookie), /Max-Age=0/, 'the 503 clears the cookie');
  assert.match(String(g.identity.clearing(refusedReq)), /Max-Age=0/, 'and any refusal of this request clears it');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(calls, ['logout']);
  assert.ok(await inner.resolve(opened.session.id), 'the session is not ended');
});

test('set 7, item 5 (live and recheck): a late close the store does not acknowledge answers the refusal, and the request is recorded so that its refusal clears the cookie', async () => {
  const s = closingStore(Number.POSITIVE_INFINITY, false);
  const g = gateSetup({ store: s.store, closeRetryMs: 5 });
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('yan')}` })));
  assert.ok(opened.ok && opened.session);
  // live(): the request's token belongs to another subject than the session it acts with.
  const liveReq = g.request({ authorization: `Bearer ${g.token('mallory')}` });
  s.calls.length = 0;
  assert.equal(await g.identity.live(liveReq, opened.session), false, 'live(): false');
  assert.deepEqual(s.calls, ['logout', 'logout', 'logout', 'abandon']);
  assert.match(String(g.identity.clearing(liveReq)), /Max-Age=0/, 'live(): the refusal of this request clears the cookie');
  // Inside an event's transaction nothing is closed (and nothing is recorded).
  const txReq = g.request({ authorization: `Bearer ${g.token('mallory')}` });
  s.calls.length = 0;
  assert.equal(await g.identity.live(txReq, opened.session, {}), false);
  assert.deepEqual(s.calls, [], 'no close through another connection inside a transaction');
  assert.equal(g.identity.clearing(txReq), undefined);
  // recheck(): the same refusal as the gate's.
  const recheckReq = g.request({ authorization: `Bearer ${g.token('mallory')}` });
  const again = await g.identity.recheck(recheckReq, opened.session);
  assert.ok(!again.ok && again.status === 503, 'recheck(): fails closed');
  assert.match(String(!again.ok && again.setCookie), /Max-Age=0/, 'recheck(): the cookie is cleared');
});

/** S1-A: a store whose logout and abandon answer `mode`: 'hang' (never), 'fail' or 'slow' (fail after `ms`). */
function stuckStore(mode: 'hang' | 'fail', abandon: 'hang' | 'fail' | 'works' = mode) {
  const inner = createMemorySessionStore({ map: new Map() });
  const calls: string[] = [];
  const answer = (op: string, id: string, works: () => Promise<void>, how: 'hang' | 'fail' | 'works') => {
    calls.push(op);
    if (how === 'hang') return new Promise<void>(() => {});
    if (how === 'fail') return Promise.reject(new Error(`${op} failed for ${id}`));
    return works();
  };
  const store: SessionStore = {
    ...inner,
    kind: 'stuck',
    logout: (id) => answer('logout', id, () => inner.logout(id), mode),
    abandon: (id) => answer('abandon', id, () => (inner.abandon as (i: string) => Promise<void>)(id), abandon),
  };
  return { inner, store, calls };
}
/** Settles with what `work` gives, or 'held' after `ms` (a request a store holds). */
const within = <T>(work: Promise<T>, ms: number): Promise<T | 'held'> => Promise.race([work, new Promise<'held'>((done) => setTimeout(() => done('held'), ms).unref())]);

test('S1-A (S1v major): the close of a previous session is bounded in time: a store whose logout and abandon never answer cannot hold the gate past the close\'s deadline (closeWaitMs); the request fails closed (503) with the clearing cookie; one logout call (it held the whole deadline), then the abandon', async () => {
  const WAIT = 150;
  for (const [name, headers] of REFUSALS) {
    const s = stuckStore('hang');
    const g = gateSetup({ store: s.store, closeRetryMs: 5, closeWaitMs: WAIT });
    const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('hal')}` })));
    assert.ok(opened.ok && opened.session);
    s.calls.length = 0;
    const refusedReq = g.request({ ...headers(g), cookie: g.cookieOf(opened.setCookie) as string });
    const started = performance.now();
    const refused = await within(g.identity.gate(refusedReq), 3_000);
    const ms = performance.now() - started;
    assert.ok(refused !== 'held', `${name}: the gate answered (a hanging store held it)`);
    assert.ok(ms < WAIT + 500, `${name}: within the deadline (${Math.round(ms)} ms, deadline ${WAIT} ms)`);
    assert.ok(!refused.ok && refused.status === 503, `${name}: fails closed (503)`);
    assert.match(String(!refused.ok && refused.setCookie), /^__Host-luxel_session=; .*Max-Age=0/, `${name}: the cookie is cleared`);
    assert.match(String(g.identity.clearing(refusedReq)), /Max-Age=0/, `${name}: and any refusal of this request clears it`);
    assert.deepEqual(s.calls, ['logout', 'abandon'], `${name}: no logout after the deadline; the abandon is sent once`);
    assert.match(JSON.stringify(g.logs), /"calls":1,"late":true,"outage":false,"abandoned":false/, `${name}: said in the log`);
  }
});

test('S1-A (S1v major): a logout that fails fast is retried (3 calls) and an abandon that never answers is awaited only until the deadline: 503 with the clearing cookie; the retries count toward the same deadline', async () => {
  const WAIT = 200;
  const s = stuckStore('fail', 'hang');
  const g = gateSetup({ store: s.store, closeRetryMs: 5, closeWaitMs: WAIT });
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('ike')}` })));
  assert.ok(opened.ok && opened.session);
  s.calls.length = 0;
  const refusedReq = g.request({ authorization: `Bearer ${g.token('mallory')}`, cookie: g.cookieOf(opened.setCookie) as string });
  const started = performance.now();
  const refused = await within(g.identity.gate(refusedReq), 3_000);
  const ms = performance.now() - started;
  assert.ok(refused !== 'held' && !refused.ok && refused.status === 503 && /Max-Age=0/.test(String(refused.setCookie)), 'fails closed with the clearing cookie');
  assert.ok(ms < WAIT + 500, `within the deadline (${Math.round(ms)} ms)`);
  assert.deepEqual(s.calls, ['logout', 'logout', 'logout', 'abandon']);
  // A retry wait longer than what is left of the deadline is not waited: the close gives up at the deadline.
  const slow = stuckStore('fail');
  const h = gateSetup({ store: slow.store, closeRetryMs: 1_000, closeWaitMs: WAIT });
  const second = await h.delivered(await h.identity.gate(h.request({ authorization: `Bearer ${h.token('ike')}` })));
  assert.ok(second.ok && second.session);
  slow.calls.length = 0;
  const t0 = performance.now();
  const late = await within(h.identity.gate(h.request({ authorization: `Bearer ${h.token('mallory')}`, cookie: h.cookieOf(second.setCookie) as string })), 3_000);
  assert.ok(late !== 'held' && !late.ok && late.status === 503, 'fails closed');
  assert.ok(performance.now() - t0 < WAIT + 500, 'the 1 s wait before the second call was cut to the deadline');
  assert.deepEqual(slow.calls, ['logout', 'abandon'], 'no second logout past the deadline; the abandon once');
});

test('S1-A (final review, minor 2): a retry wait that wakes after the close\'s deadline (event-loop delay) sends no further logout: the deadline is checked again after the wait; the abandon once, then 503 with the clearing cookie', async () => {
  const WAIT = 50;
  const s = stuckStore('fail');
  const at: number[] = [];
  const stall = { armed: false };
  const logout = s.store.logout;
  // The first failing logout of the close schedules a 120 ms stall of the event loop that begins before the 5 ms retry
  // wait ends, so that wait wakes well past the 50 ms deadline (the check before the wait saw time left).
  s.store.logout = (id) => {
    at.push(performance.now());
    if (stall.armed) {
      stall.armed = false;
      setTimeout(() => {
        const end = performance.now() + 120;
        while (performance.now() < end) {
          // the stall
        }
      }, 0);
    }
    return logout(id);
  };
  const g = gateSetup({ store: s.store, closeRetryMs: 5, closeWaitMs: WAIT });
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('lou')}` })));
  assert.ok(opened.ok && opened.session);
  s.calls.length = 0;
  at.length = 0;
  stall.armed = true;
  const started = performance.now();
  const refused = await within(g.identity.gate(g.request({ authorization: `Bearer ${g.token('mallory')}`, cookie: g.cookieOf(opened.setCookie) as string })), 3_000);
  assert.ok(refused !== 'held' && !refused.ok && refused.status === 503 && /Max-Age=0/.test(String(refused.setCookie)), 'fails closed with the clearing cookie');
  const starts = at.map((t) => Math.round(t - started));
  assert.deepEqual(s.calls, ['logout', 'abandon'], `no logout started after the deadline (logout calls at ${starts.join(', ')} ms)`);
  for (const t of starts) assert.ok(t < WAIT, `every logout started before the deadline (${t} ms)`);
  assert.deepEqual(
    g.logs.filter((line) => (line as unknown[])[1] === 'luxel.identity.session.close'),
    [['error', 'luxel.identity.session.close', { reason: 'another-subject', calls: 1, late: true, outage: false, abandoned: false }]],
    'the deadline outcome is recorded with allowlisted fields',
  );
});

test('S1-A (set 7, item 5): end() (a user\'s own sign-out) takes the same bounded close: acknowledged → the clearing cookie; every call failing or hanging → rejects within the deadline with a fixed error, and the request\'s refusal clears the cookie; the abandon acknowledged → rejects, the session is ended, nothing to clear', async () => {
  const WAIT = 150;
  const cases: [string, 'hang' | 'fail', 'hang' | 'fail' | 'works'][] = [
    ['everything fails', 'fail', 'fail'],
    ['everything hangs', 'hang', 'hang'],
    ['the abandon works', 'fail', 'works'],
  ];
  for (const [name, mode, abandon] of cases) {
    const s = stuckStore(mode, abandon);
    const g = gateSetup({ store: s.store, closeRetryMs: 5, closeWaitMs: WAIT });
    const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('jo')}` })));
    assert.ok(opened.ok && opened.session);
    const id = opened.session.id;
    const ownReq = g.request({ authorization: `Bearer ${g.token('jo')}`, cookie: g.cookieOf(opened.setCookie) as string });
    const started = performance.now();
    const outcome = await within(
      g.identity.end(ownReq, opened.session).then(
        (cookie) => ({ cookie }),
        (error: Error) => ({ error }),
      ),
      3_000,
    );
    assert.ok(outcome !== 'held', `${name}: answered`);
    assert.ok(performance.now() - started < WAIT + 500, `${name}: within the deadline`);
    assert.ok('error' in outcome, `${name}: rejects`);
    assert.ok(!outcome.error.message.includes(id), `${name}: a fixed error (never the store's, which quotes the id)`);
    assert.equal(Boolean(g.identity.clearing(ownReq)), abandon !== 'works', `${name}: the refusal of this request ${abandon !== 'works' ? 'clears' : 'needs not clear'} the cookie`);
    assert.equal(Boolean(await s.inner.resolve(id)), abandon !== 'works', `${name}: the session ${abandon !== 'works' ? 'may stay in the store (GAPS)' : 'is ended'}`);
    assert.ok(!JSON.stringify(g.logs).includes(id), `${name}: the id is never logged`);
  }
  // Control: acknowledged at once.
  const g = gateSetup({ closeRetryMs: 5, closeWaitMs: WAIT });
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('kai')}` })));
  assert.ok(opened.ok && opened.session);
  const ownReq = g.request({ authorization: `Bearer ${g.token('kai')}` });
  assert.match(await g.identity.end(ownReq, opened.session), /^__Host-luxel_session=; .*Max-Age=0/);
  assert.equal(await g.store.resolve(opened.session.id), null, 'control: ended');
  assert.equal(g.identity.clearing(ownReq), undefined, 'control: nothing failed');
});

test('S1-A (set 7, item 3 holds): live() for the request\'s OWN provisional session (never delivered) whose close fails sets no clearing cookie: that refusal carries no cookie; control: the same failure for a delivered session does', async () => {
  const s = stuckStore('fail');
  const g = gateSetup({ store: s.store, closeRetryMs: 5, closeWaitMs: 150 });
  const opened = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('max')}` }));
  assert.ok(opened.ok && opened.session && opened.open, 'a provisional open');
  const ownReq = g.request({ authorization: `Bearer ${g.token('mallory')}` });
  assert.equal(await g.identity.live(ownReq, opened.session, undefined, { provisional: true }), false);
  assert.deepEqual(s.calls, ['logout', 'logout', 'logout', 'abandon'], 'the close was tried');
  assert.equal(g.identity.clearing(ownReq), undefined, 'no cookie for an undelivered session');
  await g.delivered(opened);
  s.calls.length = 0;
  const deliveredReq = g.request({ authorization: `Bearer ${g.token('mallory')}` });
  assert.equal(await g.identity.live(deliveredReq, opened.session), false);
  assert.match(String(g.identity.clearing(deliveredReq)), /Max-Age=0/, 'control: a delivered session\'s refusal clears the cookie');
});

/**
 * S1-A (round 1 blocker): a store whose every logout and abandon fail; the key set becomes unusable while the store
 * answers the `outageAt`-th logout call (0: never).
 */
function outageStore(outageAt: number) {
  const inner = createMemorySessionStore({ map: new Map() });
  const calls: string[] = [];
  const box = { outage: () => {} };
  const store: SessionStore = {
    ...inner,
    kind: 'failing',
    logout: async (id) => {
      calls.push('logout');
      if (calls.filter((c) => c === 'logout').length === outageAt) box.outage();
      throw new Error(`revoke failed for ${id}`);
    },
    abandon: async (id) => {
      calls.push('abandon');
      throw new Error(`abandon failed for ${id}`);
    },
  };
  return { inner, store, calls, box };
}
const outageOf = (g: ReturnType<typeof gateSetup>) => () => {
  g.jwks.fail = true;
  g.clock.now += 601_000;
};

test('S1-A (round 1 blocker, set 7 item 5): end() (a user\'s own sign-out) whose close was asked and not acknowledged when a key set outage begins (at the first, second or FINAL call) stops asking the store and rejects with a fixed error, AND the request\'s refusal clears the cookie (the session may still be in the store); control: an outage before any call asks nothing and clears nothing', async () => {
  for (const at of [1, 2, 3]) {
    const s = outageStore(at);
    const g = gateSetup({ store: s.store, closeRetryMs: 5 });
    const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('lee')}` })));
    assert.ok(opened.ok && opened.session);
    const id = opened.session.id;
    s.box.outage = outageOf(g);
    s.calls.length = 0;
    const ownReq = g.request({ authorization: `Bearer ${g.token('lee')}`, cookie: g.cookieOf(opened.setCookie) as string });
    const error = await g.identity.end(ownReq, opened.session).then(
      () => null,
      (failure: Error) => failure,
    );
    assert.ok(error, `outage at call ${at}: rejects`);
    assert.ok(!error.message.includes(id), `outage at call ${at}: a fixed error`);
    assert.deepEqual(s.calls, Array(at).fill('logout'), `outage at call ${at}: nothing more is asked of the store during the outage (no abandon)`);
    assert.match(String(g.identity.clearing(ownReq)), /^__Host-luxel_session=; .*Max-Age=0/, `outage at call ${at}: the refusal of this request clears the cookie`);
    assert.ok(await s.inner.resolve(id), `outage at call ${at}: the session may stay in the store (GAPS)`);
    const lines = JSON.stringify(g.logs);
    assert.match(lines, /"outage":true/, `outage at call ${at}: said in the log`);
    assert.ok(!lines.includes(id), `outage at call ${at}: the id is never logged`);
  }
  // Control: the outage began before the close: nothing was asked, nothing may be live because of this request.
  const s = outageStore(0);
  const g = gateSetup({ store: s.store, closeRetryMs: 5 });
  const opened = await g.delivered(await g.identity.gate(g.request({ authorization: `Bearer ${g.token('lee')}` })));
  assert.ok(opened.ok && opened.session);
  s.calls.length = 0;
  outageOf(g)();
  const ownReq = g.request({ authorization: `Bearer ${g.token('lee')}` });
  await assert.rejects(g.identity.end(ownReq, opened.session));
  assert.deepEqual(s.calls, [], 'control: no store call during the outage');
  assert.equal(g.identity.clearing(ownReq), undefined, 'control: no cookie is cleared');
});

test('S1-A (round 1 blocker, set 7 item 5): live() and recheck() whose close was asked and not acknowledged when a key set outage begins at the final call fail closed with the cookie cleared; live() for the request\'s own provisional session still clears nothing (item 3)', async () => {
  for (const kind of ['live', 'recheck', 'provisional'] as const) {
    const s = outageStore(3);
    const g = gateSetup({ store: s.store, closeRetryMs: 5 });
    const first = await g.identity.gate(g.request({ authorization: `Bearer ${g.token('mo')}` }));
    assert.ok(first.ok && first.session);
    const opened = kind === 'provisional' ? first : await g.delivered(first);
    assert.ok(opened.ok && opened.session);
    s.box.outage = outageOf(g);
    s.calls.length = 0;
    const req = g.request({ authorization: `Bearer ${g.token('mallory')}` });
    if (kind === 'recheck') {
      const again = await g.identity.recheck(req, opened.session);
      assert.ok(!again.ok && again.status === 503, 'recheck(): fails closed');
      assert.match(String(!again.ok && again.setCookie), /Max-Age=0/, 'recheck(): the cookie is cleared');
    } else assert.equal(await g.identity.live(req, opened.session, undefined, kind === 'provisional' ? { provisional: true } : undefined), false, `${kind}: false`);
    assert.deepEqual(s.calls, ['logout', 'logout', 'logout'], `${kind}: no abandon during the outage`);
    if (kind === 'provisional') assert.equal(g.identity.clearing(req), undefined, 'provisional: no cookie for an undelivered session');
    else assert.match(String(g.identity.clearing(req)), /Max-Age=0/, `${kind}: the refusal of this request clears the cookie`);
  }
});

test('set 7, item 4: a HEAD request never opens a session at the gate, whatever `establish` says: with a valid token and no session it goes on with none, and a visitor\'s session is not replaced; control: the same requests as GET open one', async () => {
  const inner = createMemorySessionStore({ map: new Map() });
  const opens: string[] = [];
  const spying: SessionStore = {
    ...inner,
    rotate: async (previous, principal, options) => {
      opens.push('rotate');
      return inner.rotate(previous, principal, options);
    },
    createAnonymous: async (options) => {
      opens.push('anonymous');
      return inner.createAnonymous(options);
    },
  };
  const g = gateSetup({ store: spying });
  const head = (headers: Record<string, string>) => Object.assign(g.request(headers), { method: 'HEAD' });
  const get = (headers: Record<string, string>) => Object.assign(g.request(headers), { method: 'GET' });
  const token = g.token('zoe');
  const nothing = await g.identity.gate(head({ authorization: `Bearer ${token}` }), { establish: true });
  assert.deepEqual(nothing, { ok: true, session: null }, 'HEAD: no session, no cookie, no open');
  assert.deepEqual(await g.identity.gate(head({ authorization: `Bearer ${token}` })), { ok: true, session: null }, 'HEAD with the default (establish): the same');
  // A visitor's cookie with a valid token: a GET replaces it with a signed-in session (an open); a HEAD does not.
  const visitor = await inner.createAnonymous();
  const cookie = `__Host-luxel_session=${visitor.id}`;
  const kept = await g.identity.gate(head({ authorization: `Bearer ${token}`, cookie }), { establish: true });
  assert.ok(kept.ok && kept.session?.id === visitor.id && kept.session.userId === null && kept.setCookie === undefined && kept.open === undefined, 'HEAD: the visitor session it carries, nothing opened');
  assert.deepEqual(opens, [], 'HEAD: the store was asked to open nothing');
  assert.ok(!JSON.stringify(g.logs).includes('luxel.identity.session.opened'));
  // Controls.
  const opened = await g.identity.gate(get({ authorization: `Bearer ${token}` }), { establish: true });
  assert.ok(opened.ok && opened.session?.userId === 'u:zoe' && opened.setCookie && opened.open, 'control: GET opens a session');
  const replaced = await g.identity.gate(get({ authorization: `Bearer ${token}`, cookie }), { establish: true });
  assert.ok(replaced.ok && replaced.session?.userId === 'u:zoe' && replaced.session.id !== visitor.id && replaced.open, 'control: GET replaces the visitor session');
  assert.deepEqual(opens, ['rotate', 'rotate']);
  // A HEAD with a delivered session is served with it (nothing is opened).
  await g.delivered(opened);
  const withSession = await g.identity.gate(head({ authorization: `Bearer ${token}`, cookie: g.cookieOf(opened.setCookie) as string }), { establish: true });
  assert.ok(withSession.ok && withSession.session?.id === opened.session?.id && withSession.open === undefined, 'HEAD with its session: that session');
  assert.deepEqual(opens, ['rotate', 'rotate']);
});
