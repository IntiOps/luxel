// Sprint 13.5 (owner's decisions of 2026-12-04 §1, "what the pilot needs from S1"): the configuration of a pilot
// behind Envoy Gateway's OIDC with Keycloak. Values are neutral placeholders of the same shape (a public https
// issuer, the key set fetched from an in-cluster http service address, `azp` = the client, `aud` = "account").
//   - the token header: Authorization (default) and the other configurable headers;
//   - issuer and JWKS URL set separately; an http JWKS URL in production only with `jwksHttpInCluster` and only
//     for a cluster service name;
//   - `azp` checked without any `aud` requirement (a token with aud "account" passes, another azp does not);
//   - the app reads sub, email and the raw token from the session (`session.identity`), and claims such as locale
//     and groups are given, not enforced.
import assert from 'node:assert/strict';
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { createGatewayIdentity, type IdentityClaims, parseIdentityConfig } from '../src/identity.js';
import { createMemorySessionStore } from '../src/session-store.js';
import { createRateLimiter } from '../src/support.js';

const ISSUER = 'https://idp.example.net/realms/development';
const JWKS = 'http://keycloak.oauth.svc.cluster.local:8080/realms/development/protocol/openid-connect/certs';
const CLIENT = 'app-frontend-dev';
const PILOT = { mode: 'gateway-jwt', issuer: ISSUER, authorizedParty: CLIENT, jwksUrl: JWKS, jwksHttpInCluster: true };

test('pilot config: issuer and an in-cluster http JWKS URL set separately; Authorization is the default header', () => {
  for (const production of [false, true]) {
    const config = parseIdentityConfig(PILOT, { production });
    assert.equal(config.issuer, ISSUER);
    assert.equal(config.jwksUrl, JWKS);
    assert.equal(config.tokenHeader, 'authorization');
    assert.deepEqual(config.audience, [], 'no audience required');
    assert.deepEqual(config.authorizedParty, [CLIENT]);
    assert.equal(config.jwksHttpInCluster, true);
  }
  for (const tokenHeader of ['authorization', 'x-forwarded-access-token', 'cf-access-jwt-assertion']) assert.equal(parseIdentityConfig({ ...PILOT, tokenHeader }, { production: true }).tokenHeader, tokenHeader);
});

test('pilot config: an http JWKS URL in production needs jwksHttpInCluster, and that is accepted only for an http cluster service name; control: outside production http works as before', () => {
  const { jwksHttpInCluster: _, ...plain } = PILOT;
  assert.throws(() => parseIdentityConfig(plain, { production: true }), /must be https in production.*jwksHttpInCluster/);
  assert.equal(parseIdentityConfig(plain, { production: false }).jwksUrl, JWKS, 'control: outside production');
  for (const jwksUrl of ['http://keycloak.example.net/certs', 'http://10.0.0.5:8080/certs', 'http://keycloak.svc.example.net/certs', 'https://keycloak.oauth.svc.cluster.local/certs', 'http://localhost:8080/certs']) {
    assert.throws(() => parseIdentityConfig({ ...PILOT, jwksUrl }, { production: false }), /"jwksHttpInCluster" is only for an http "jwksUrl"/, jwksUrl);
  }
  assert.equal(parseIdentityConfig({ ...PILOT, jwksUrl: 'http://keycloak.oauth.svc:8080/certs' }, { production: true }).jwksHttpInCluster, true, 'the short ".svc" name');
  assert.throws(() => parseIdentityConfig({ ...PILOT, jwksHttpInCluster: 'yes' }, { production: false }), /must be true or false/);
});

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const signed = (payload: Record<string, unknown>, key: KeyObject = rsa.privateKey) => {
  const input = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64(payload)}`;
  return `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`;
};

test('pilot gate: a Keycloak-shaped token (aud "account", azp the client, email, locale, groups) is admitted; the session carries sub, email, the raw token and the claims; another azp is refused', async () => {
  const NOW = 1_900_000_000_000;
  const fetched: string[] = [];
  const seen: IdentityClaims[] = [];
  const identity = createGatewayIdentity({
    config: parseIdentityConfig(PILOT, { production: true }),
    store: createMemorySessionStore({ map: new Map(), now: () => NOW }),
    principal: (claims) => {
      seen.push(claims);
      return { userId: `kc:${claims.sub}` };
    },
    logger: () => {},
    fetch: (async (url: string | URL) => {
      fetched.push(String(url));
      return new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'k1' }] }), { status: 200 });
    }) as typeof fetch,
    now: () => NOW,
    establishLimiter: createRateLimiter({ capacity: 100, refillPerSecond: 100 }),
  });
  const claims = { iss: ISSUER, sub: 'f3c1-sub', aud: 'account', azp: CLIENT, iat: NOW / 1000 - 5, exp: NOW / 1000 + 300, email: 'ada@example.test', locale: 'es', groups: ['/ops', '/billing'] };
  const token = signed(claims);
  const req = (t: string) => ({ headers: { authorization: `Bearer ${t}` }, rawHeaders: ['Authorization', `Bearer ${t}`] }) as unknown as IncomingMessage;
  const out = await identity.gate(req(token));
  assert.ok(out.ok && out.session, JSON.stringify(out));
  assert.deepEqual(fetched, [JWKS], 'the key set from the in-cluster address, not from the issuer');
  const id = out.session.identity;
  assert.ok(id);
  assert.equal(id.subject, 'f3c1-sub');
  assert.equal(id.email, 'ada@example.test');
  assert.equal(id.token, token, 'the raw token, to call the app\'s own backends');
  assert.equal(id.claims['locale'], 'es');
  assert.deepEqual(id.claims['groups'], ['/ops', '/billing'], 'groups given, not enforced');
  assert.ok(Object.isFrozen(id.claims) && Object.isFrozen(id.claims['groups']), 'read only');
  assert.ok(!JSON.stringify(out.session).includes(token), 'not enumerable: a serialized session never carries the token');
  assert.equal(seen[0]?.['email'], 'ada@example.test', 'the mapping sees the claims too');
  // The same subject with a renewed token: the session is kept and carries the NEW token. S1u (ADR-065 §24): the
  // session was delivered first (confirmed, as the response gate does before it writes the cookie).
  assert.equal(await out.open?.confirm(), 'confirmed');
  const cookie = `__Host-luxel_session=${out.session.id}`;
  const renewed = signed({ ...claims, iat: NOW / 1000, exp: NOW / 1000 + 600 });
  const again = await identity.gate({ headers: { authorization: `Bearer ${renewed}`, cookie }, rawHeaders: ['Authorization', `Bearer ${renewed}`, 'Cookie', cookie] } as unknown as IncomingMessage);
  assert.ok(again.ok && again.session?.id === out.session.id && again.session.identity?.token === renewed, 'the token of this request');
  // azp is what is checked: another client's token of the same realm is refused.
  const other = await identity.gate(req(signed({ ...claims, azp: 'another-client' })));
  assert.ok(!other.ok && other.status === 401);
  // A request without a token has no identity.
  const none = await identity.gate({ headers: {}, rawHeaders: [] } as unknown as IncomingMessage);
  assert.ok(none.ok && none.session === null);
});
