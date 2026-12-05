// Sprint 13.5 (H-GATEWAY-ID, ADR-065): identity from a trusted gateway, end to end with a real Keycloak.
//
//   npm run test:identity:keycloak
//
// Needs: docker (the image quay.io/keycloak/keycloak:26.4, pulled if missing), the built packages
// (`npx tsc -b`, `npm run bundle -w @luxel-framework/runtime`) and the CLI built (`packages/cli/dist`).
// LUXEL_KEYCLOAK_IMAGE overrides the image. Nothing else: no browser, no network beyond the image pull.
//
// What runs, once per configurable token header (Authorization Bearer, X-Forwarded-Access-Token,
// Cf-Access-Jwt-Assertion):
//   - Keycloak in a container, with a test realm imported (two users with Keycloak's default roles, a
//     confidential client; access tokens live 8 s, so expiry is reached within the test; their `aud` is
//     "account" (the account client's roles), the client is in `azp`, as in the pilot);
//   - a gateway stand-in (tests/identity/oidc-proxy.mjs) that signs the user in with the OIDC code flow
//     and forwards the access token in the header under test (plus X-User-Id / X-Actor, as Envoy does);
//   - luxel-host with the fixture app, `identity.mode: "gateway-jwt"` against the realm's JWKS, and a
//     delegated session store whose backend is a test server (tests/security/hosts/identity-kit.mjs).
// The steps of the criterion:
//   1. a user signs in with no Luxel login (Keycloak's own page; Luxel's sign-in view is never used);
//   2. the delegated session is created in the test backend;
//   3. the session follows the token's subject and survives a renewal with the same subject (a refreshed
//      access token); another user's token with this session's cookie closes it;
//   4. the session closes when the token is missing or expired.
// What it does not establish (S1 review round 1): a browser's cookie handling (its HTTP client keeps the
// Secure `__Host-` cookie over plain http, which a browser would not), TLS termination in front of the
// host, and each real product's own header sanitation (Envoy Gateway, oauth2-proxy and Cloudflare Access
// are not run; the stand-in replaces the token, X-User-*, X-Actor and X-Forwarded-* headers as they do).
// API requests carry the public origin (the gateway's) as Origin, and the stand-in keeps the public Host.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { startMemorySessionBackend } from '../security/hosts/identity-kit.mjs';
import { startOidcProxy, userAgent } from './oidc-proxy.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-keycloak');
const IMAGE = process.env.LUXEL_KEYCLOAK_IMAGE ?? 'quay.io/keycloak/keycloak:26.4';
const HEADERS = ['authorization', 'x-forwarded-access-token', 'cf-access-jwt-assertion'];
const REALM = 'luxel-test';
const CLIENT = 'luxel-pilot';
const CLIENT_SECRET = randomBytes(24).toString('base64url');
const PASSWORDS = { ada: randomBytes(12).toString('base64url'), grace: randomBytes(12).toString('base64url') };
const SECRET = randomBytes(32).toString('base64url');
const LUXEL_COOKIE = '__Host-luxel_session';
const ACCESS_TOKEN_SECONDS = 8;

const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8' });
const container = `luxel-kc-${randomBytes(4).toString('hex')}`;
let keycloak;
let issuer;
let backend;
let app;
let manifest;
const proxies = new Map();
const hosts = [];
const env = {};
const logs = [];
const original = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
const capture = (stream) => (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  if (text.startsWith('{"ts":')) {
    logs.push(text);
    return true;
  }
  return original[stream](chunk, ...rest);
};

const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
// Stage S1-A: the bundled memory store (identity-kit, startMemorySessionBackend); a delegated one is refused (LUXEL-M002).
export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.preferred_username, roles: ['user'], displayName: String(claims.name ?? '') });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;

function realm(redirectUris) {
  const user = (username, firstName, lastName) => ({ username, enabled: true, email: `${username}@example.test`, emailVerified: true, firstName, lastName, credentials: [{ type: 'password', value: PASSWORDS[username], temporary: false }], realmRoles: [`default-roles-${REALM}`], clientRoles: { account: ['view-profile', 'manage-account'] } });
  return {
    realm: REALM,
    enabled: true,
    sslRequired: 'none',
    accessTokenLifespan: ACCESS_TOKEN_SECONDS,
    clients: [{ clientId: CLIENT, enabled: true, protocol: 'openid-connect', publicClient: false, clientAuthenticatorType: 'client-secret', secret: CLIENT_SECRET, standardFlowEnabled: true, directAccessGrantsEnabled: false, redirectUris, webOrigins: [] }],
    users: [user('ada', 'Ada', 'Lovelace'), user('grace', 'Grace', 'Hopper')],
  };
}

async function waitFor(url, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((d) => setTimeout(d, 1_000));
  }
  throw new Error(`Keycloak did not answer within ${ms} ms (docker logs ${container})`);
}

before(async () => {
  const version = docker('version', '--format', '{{.Server.Version}}');
  assert.equal(version.status, 0, `H-GATEWAY-ID needs docker (Keycloak runs in a container): ${version.stderr || version.error}`);
  mkdirSync(TMP, { recursive: true });
  // The gateways first: their callback addresses go into the realm's client.
  for (const header of HEADERS) proxies.set(header, await startOidcProxy({ header, clientId: CLIENT, clientSecret: CLIENT_SECRET }));
  const realmFile = join(mkdtempSync(join(TMP, 'realm-')), `${REALM}.json`);
  writeFileSync(realmFile, JSON.stringify(realm([...proxies.values()].map((p) => p.callback))));
  // Readable by the image's own user (docker cp keeps the owner and the mode).
  chmodSync(dirname(realmFile), 0o755);
  chmodSync(realmFile, 0o644);
  if (docker('image', 'inspect', IMAGE).status !== 0) assert.equal(docker('pull', IMAGE).status, 0, `docker pull ${IMAGE}`);
  const created = docker('create', '--name', container, '-p', '127.0.0.1::8080', '-e', 'KC_BOOTSTRAP_ADMIN_USERNAME=admin', '-e', `KC_BOOTSTRAP_ADMIN_PASSWORD=${randomBytes(12).toString('base64url')}`, IMAGE, 'start-dev', '--import-realm', '--http-port=8080');
  assert.equal(created.status, 0, created.stderr);
  // The realm's directory becomes /opt/keycloak/data/import (which the image does not have yet).
  const copied = docker('cp', dirname(realmFile), `${container}:/opt/keycloak/data/import`);
  assert.equal(copied.status, 0, `docker cp realm: ${copied.stderr}`);
  const started = docker('start', container);
  assert.equal(started.status, 0, `docker start: ${started.stderr}`);
  const port = /:(\d+)\s*$/.exec(docker('port', container, '8080/tcp').stdout.trim().split('\n')[0])?.[1];
  assert.ok(port, 'the container port');
  keycloak = `http://127.0.0.1:${port}`;
  issuer = `${keycloak}/realms/${REALM}`;
  await waitFor(`${issuer}/.well-known/openid-configuration`, 240_000);
  for (const proxy of proxies.values()) proxy.control.issuer = issuer;

  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_TEST_SESSION_SECRET', 'LUXEL_ENV']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `kc:${randomBytes(32).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  delete process.env.LUXEL_ENV;
  backend = await startMemorySessionBackend();
  process.env.LUXEL_TEST_SESSION_BACKEND = backend.url;
  process.env.LUXEL_TEST_SESSION_SECRET = SECRET;
  app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: { mode: 'gateway-jwt', issuer: '${issuer}', audience: 'account', authorizedParty: '${CLIENT}', jwksUrl: '${issuer}/protocol/openid-connect/certs', clockSkewSeconds: 0 },`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const config = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  manifest = JSON.parse(readFileSync(join(app, config.views.contacts.manifest), 'utf8'));
  process.stdout.write = capture('out');
  process.stderr.write = capture('err');
  for (const header of HEADERS) {
    const file = join(app, `luxel.config.${header}.json`);
    writeFileSync(file, JSON.stringify({ ...config, identity: { ...config.identity, tokenHeader: header } }));
    const host = await startHost(file, 0);
    hosts.push(host);
    proxies.get(header).control.target = `http://127.0.0.1:${host.port}`;
  }
});

after(async () => {
  process.stdout.write = original.out;
  process.stderr.write = original.err;
  for (const h of hosts) await h.close();
  for (const p of proxies.values()) await p.close();
  await backend?.close();
  docker('rm', '-f', container);
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

const revokes = () => backend.ops.filter((o) => o.op === 'revoke').length;
/** The identity log lines' reason codes so far (for a failure message; codes only, never a value). */
const reasons = () => logs.map((l) => /"msg":"(luxel\.identity\.[a-z.-]+)".*?"reason":"([^"]+)"/.exec(l)).filter(Boolean).map((m) => `${m[1]}:${m[2]}`).join(', ');

for (const header of HEADERS) {
  test(`H-GATEWAY-ID (${header}): sign-in with no Luxel login; delegated session; follows the subject and survives a renewal; closes without a token or with an expired one`, async () => {
    const proxy = proxies.get(header);
    proxy.control.forward = true;
    proxy.control.renew = true;

    // 1–2. Ada opens the app through the gateway: Keycloak's login page, then the private page itself.
    const ada = userAgent();
    const opensBefore = backend.opened().length;
    const pageAfterLogin = await ada.signIn(`${proxy.origin}/dom/contacts`, 'ada', PASSWORDS.ada);
    assert.equal(pageAfterLogin.status, 200, `${header}: the private page after Keycloak's sign-in (${reasons()})`);
    assert.ok(pageAfterLogin.url.endsWith('/dom/contacts'), 'never through the Luxel sign-in view');
    assert.match(pageAfterLogin.text, /data-luxel-view="contacts"/);
    const luxelCookie = ada.cookie(proxy.origin, LUXEL_COOKIE);
    assert.ok(luxelCookie, 'a Luxel session cookie');
    assert.equal(backend.opened().length, opensBefore + 1, 'one session created in the test backend');
    assert.equal(backend.opened().at(-1).userId, 'kc-ada', 'with the principal the app mapped from the claims');
    const gw = ada.cookie(proxy.origin, 'gw_session');
    const first = proxy.tokenOf(gw);
    const claims = JSON.parse(Buffer.from(first.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(claims.azp, CLIENT);
    assert.ok([claims.aud].flat().includes('account'), 'aud is "account", as the pilot sees');
    for (const t of [first]) assert.ok(!pageAfterLogin.text.includes(t), 'no token in the page');

    // The user acts: an event through the gateway (the handler runs as kc-ada).
    const state = await ada.request(`${proxy.origin}/_luxel/view/contacts`, { headers: { Origin: proxy.origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } });
    assert.equal(state.status, 200);
    const s = JSON.parse(state.text);
    const body = encodeEventRequest(manifest, { event: 'add', eventId: randomUUID(), stateVersion: s.stateVersion, payload: { name: `Ada-${header.slice(0, 4)}`, email: 'ada.contact@example.test' } });
    const added = await ada.request(`${proxy.origin}/_luxel/event`, { method: 'POST', body, headers: { Origin: proxy.origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', 'Content-Type': 'application/json', 'X-CSRF-Token': state.headers['x-luxel-csrf'], Avt: s.viewToken } });
    assert.equal(added.status, 200, `${header}: an event as the signed-in user`);

    // 3. A renewal (Keycloak's refresh grant): a new access token, the same subject, the same session.
    await proxy.renewNow(gw);
    const renewed = proxy.tokenOf(gw);
    assert.notEqual(renewed, first, 'a new access token');
    assert.equal(JSON.parse(Buffer.from(renewed.split('.')[1], 'base64url').toString('utf8')).sub, claims.sub, 'the same subject');
    const afterRenewal = await ada.request(`${proxy.origin}/dom/contacts`);
    assert.equal(afterRenewal.status, 200);
    assert.equal(afterRenewal.headers['set-cookie'], undefined, 'no new session');
    assert.equal(ada.cookie(proxy.origin, LUXEL_COOKIE), luxelCookie);
    assert.equal(backend.opened().length, opensBefore + 1, 'nothing opened on renewal');

    // 3. The session follows the subject: Grace's gateway session with Ada's Luxel cookie closes Ada's session.
    const grace = userAgent();
    assert.equal((await grace.signIn(`${proxy.origin}/dom/contacts`, 'grace', PASSWORDS.grace)).status, 200);
    assert.equal(backend.opened().at(-1).userId, 'kc-grace');
    grace.setCookie(proxy.origin, LUXEL_COOKIE, luxelCookie);
    const r0 = revokes();
    const crossed = await grace.request(`${proxy.origin}/dom/contacts`);
    assert.equal(crossed.status, 401, `${header}: another subject's token with Ada's session cookie`);
    assert.equal(revokes(), r0 + 1, "Ada's session ended in the backend");
    // Ada signs in again through the gateway (her gateway session is still there): a new Luxel session.
    const back = await ada.request(`${proxy.origin}/dom/contacts`);
    assert.equal(back.status, 200);
    assert.notEqual(ada.cookie(proxy.origin, LUXEL_COOKIE), luxelCookie);

    // 4a. The token missing (the gateway forwards none): the session closes.
    proxy.control.forward = false;
    const r1 = revokes();
    const missing = await ada.request(`${proxy.origin}/dom/contacts`);
    assert.equal(missing.status, 302, 'a visitor without a session is sent to the sign-in view');
    assert.equal(revokes(), r1 + 1, 'closed in the backend (token missing)');
    assert.equal(ada.cookie(proxy.origin, LUXEL_COOKIE), undefined, 'the cookie is cleared');
    proxy.control.forward = true;

    // 4b. The token expired (the gateway stops renewing it): the session closes and the request is refused.
    const fresh = await ada.request(`${proxy.origin}/dom/contacts`);
    assert.equal(fresh.status, 200);
    assert.ok(ada.cookie(proxy.origin, LUXEL_COOKIE), 'a new session');
    await proxy.renewNow(gw);
    proxy.control.renew = false;
    const expiresAt = JSON.parse(Buffer.from(proxy.tokenOf(gw).split('.')[1], 'base64url').toString('utf8')).exp * 1000;
    await new Promise((d) => setTimeout(d, Math.max(0, expiresAt - Date.now()) + 1_500));
    const r2 = revokes();
    const expired = await ada.request(`${proxy.origin}/dom/contacts`);
    assert.equal(expired.status, 401, `${header}: the expired token is refused`);
    assert.equal(revokes(), r2 + 1, 'closed in the backend (token expired)');
    assert.equal(ada.cookie(proxy.origin, LUXEL_COOKIE), undefined);
    proxy.control.renew = true;
  });
}

test('H-GATEWAY-ID: no access token appears in any log line luxel-host wrote', () => {
  assert.ok(logs.length > 10, `the host logged (${logs.length} lines)`);
  const text = logs.join('');
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}\.eyJ/.test(text), 'nothing shaped like a JWT');
  assert.ok(logs.some((l) => l.includes('"reason":"another-subject"')) && logs.some((l) => l.includes('"reason":"no-token"')) && logs.some((l) => l.includes('"reason":"token-expired"')));
});
