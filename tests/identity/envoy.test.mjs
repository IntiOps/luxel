// Sprint 13.5 (H-GATEWAY-ID, ADR-065; the criteria note of 2026-12-04: "H-GATEWAY-ID's proxy includes a real Envoy
// proxy in addition to the Node stand-in"): identity end to end with a REAL Envoy and a REAL Keycloak.
//
//   npm run test:identity:envoy        (also part of npm run test:identity:keycloak)
//
// Needs: docker with the images envoyproxy/envoy-distroless:v1.33-latest (the Envoy 1.33 release line; the
// distroless build because the local copy of envoyproxy/envoy:v1.33-latest had empty binaries on the measurement
// machine) and quay.io/keycloak/keycloak:26.4 (pulled if missing; LUXEL_ENVOY_IMAGE / LUXEL_KEYCLOAK_IMAGE override
// them), the built packages and CLI, as keycloak.test.mjs.
// Envoy runs with host networking and listens on 127.0.0.1 only; Keycloak's port is published on 127.0.0.1 only.
// Both containers are removed by name at the end.
//
// What runs:
//   - Keycloak in a container with a test realm (two users, a confidential client, access tokens of 8 s whose `aud`
//     is "account" and `azp` the client, as in the pilot);
//   - Envoy (the proxy itself, v1.33) with the envoy.filters.http.oauth2 filter, configured as a gateway's OIDC is:
//     the authorization code flow against Keycloak (the test's HTTP client follows the redirects and posts
//     Keycloak's login form), the tokens kept in Envoy's own HMAC-signed cookies, `use_refresh_token` (an expired
//     access token is renewed with the refresh token) and `forward_bearer_token` (every request it lets through
//     carries `Authorization: Bearer <access token>` upstream, whatever the client sent in that header);
//   - luxel-host with the fixture app, `identity.mode: "gateway-jwt"` (tokenHeader "authorization", azp checked,
//     aud "account"), the realm's JWKS, and the delegated session backend of tests/security/hosts/identity-kit.mjs;
//   - S1t: a second luxel-host behind a second listener of the same Envoy (the same OAuth2 filter), configured in
//     the pilot's shape and built from luxel.config.ts by `luxel build`: `authorizedParty` only (no `audience`), the
//     token in Authorization, the issuer on one host and the key set at an http address on a cluster service name
//     (`http://keycloak.oauth.svc.cluster.local:<port>/…` with `jwksHttpInCluster: true`). The name is resolved to
//     127.0.0.1 by a lookup stub in this process (test only); the key set really is fetched through it from the
//     real Keycloak. Its negative control is a real Keycloak token of ANOTHER client of the same realm (same issuer,
//     same keys, same user): refused by `azp` alone.
// The criterion's steps, as the stand-in run (keycloak.test.mjs) does them:
//   1. a user signs in with no Luxel login (Keycloak's page, reached through Envoy's redirect);
//   2. the delegated session is created in the test backend, and the user's event runs;
//   3. the session survives a renewal with the same subject (Envoy refreshes the expired access token itself) and
//      follows the subject: another user's Envoy session with this Luxel cookie closes it;
//   4. the session closes when the token is missing or expired.
// What it does NOT establish:
//   - Envoy Gateway (the Kubernetes control plane and its SecurityPolicy → filter translation): the filter config
//     here is written by hand; TLS termination; a browser's cookie handling (the client keeps Secure cookies over
//     plain http);
//   - step 4 through the OAuth2 filter: the filter never forwards a missing or an expired token (it redirects to the
//     provider, or refreshes). Step 4 uses a test-only route that the filter passes through untouched
//     (`pass_through_matcher` on a test header), standing for a misrouted request: there Envoy is a plain proxy that
//     forwards the client's own headers (no token; then the expired access token Envoy had issued to the client);
//   - the pilot's X-User-* headers (this Envoy config adds none; the stand-in run and SEC-GATEWAY-ID cover them);
//   - for the pilot's shape: a cluster's DNS and network (the service name is resolved by a stub in this process,
//     and Keycloak's port here is the published one, not 8080); the pilot's own names and realm; luxel-host started
//     with LUXEL_ENV=production (that needs a signed build and the allowed hosts; only the identity block is checked
//     against the production rule here, with the host's own parse function).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import dns from 'node:dns';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { parseIdentityConfig, startHost } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { startMemorySessionBackend } from '../security/hosts/identity-kit.mjs';
import { userAgent } from './oidc-proxy.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-envoy');
const KEYCLOAK_IMAGE = process.env.LUXEL_KEYCLOAK_IMAGE ?? 'quay.io/keycloak/keycloak:26.4';
const ENVOY_IMAGE = process.env.LUXEL_ENVOY_IMAGE ?? 'envoyproxy/envoy-distroless:v1.33-latest';
const REALM = 'luxel-test';
const CLIENT = 'luxel-pilot';
/** Another client of the same realm (S1t): its tokens have the same issuer and keys, and another `azp`. */
const OTHER_CLIENT = 'luxel-other';
/** The shape of the pilot's key set address: a Kubernetes service name, plain http (S1t). */
const CLUSTER_NAME = 'keycloak.oauth.svc.cluster.local';
const CLIENT_SECRET = randomBytes(24).toString('base64url');
const HMAC_SECRET = randomBytes(32).toString('base64url');
const PASSWORDS = { ada: randomBytes(12).toString('base64url'), grace: randomBytes(12).toString('base64url') };
const SECRET = randomBytes(32).toString('base64url');
const LUXEL_COOKIE = '__Host-luxel_session';
const BYPASS = 'x-luxel-test-bypass-gateway';
const ACCESS_TOKEN_SECONDS = 8;

const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8' });
const suffix = randomBytes(4).toString('hex');
const kcName = `luxel-envoy-kc-${suffix}`;
const envoyName = `luxel-envoy-${suffix}`;
let keycloak;
let issuer;
let backend;
let host;
let envoy;
let manifest;
/** S1t, the pilot's shape: the second listener of the same Envoy, its luxel-host, that host's config and backend. */
let envoyPilot;
let pilotHost;
let pilotConfig;
let pilotBackend;
/** The names this process was asked to resolve through the stub (the host's key set fetch). */
const lookups = [];
const lookup = dns.lookup;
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
    clients: [
      { clientId: CLIENT, enabled: true, protocol: 'openid-connect', publicClient: false, clientAuthenticatorType: 'client-secret', secret: CLIENT_SECRET, standardFlowEnabled: true, directAccessGrantsEnabled: false, redirectUris, webOrigins: [] },
      // S1t: a public client with the password grant, only so the test can get a real token whose `azp` is not the pilot's.
      { clientId: OTHER_CLIENT, enabled: true, protocol: 'openid-connect', publicClient: true, standardFlowEnabled: false, directAccessGrantsEnabled: true, redirectUris: [], webOrigins: [] },
    ],
    users: [user('ada', 'Ada', 'Lovelace'), user('grace', 'Grace', 'Hopper')],
  };
}

/**
 * The Envoy bootstrap: per luxel-host one listener on 127.0.0.1 with the OAuth2 filter and the router to that host
 * (`public` → the first host, `pilot` → the host in the pilot's shape).
 */
function envoyConfig({ port, kcPort, hostPort, pilotPort, pilotHostPort }) {
  const realmBase = `http://127.0.0.1:${kcPort}/realms/${REALM}/protocol/openid-connect`;
  const cluster = (name, p) => ({ name, type: 'STATIC', connect_timeout: '5s', load_assignment: { cluster_name: name, endpoints: [{ lb_endpoints: [{ endpoint: { address: { socket_address: { address: '127.0.0.1', port_value: p } } } }] }] } });
  return {
    static_resources: {
      secrets: [
        { name: 'token', generic_secret: { secret: { inline_string: CLIENT_SECRET } } },
        { name: 'hmac', generic_secret: { secret: { inline_string: HMAC_SECRET } } },
      ],
      listeners: [
        ['public', port, 'luxel'],
        ['pilot', pilotPort, 'luxel_pilot'],
      ].map(([listener, listenerPort, target]) => ({
        name: listener,
        address: { socket_address: { address: '127.0.0.1', port_value: listenerPort } },
        filter_chains: [
          {
            filters: [
              {
                name: 'envoy.filters.network.http_connection_manager',
                typed_config: {
                  '@type': 'type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager',
                  stat_prefix: listener,
                  route_config: { virtual_hosts: [{ name: 'app', domains: ['*'], routes: [{ match: { prefix: '/' }, route: { cluster: target, timeout: '30s' } }] }] },
                  http_filters: [
                    {
                      name: 'envoy.filters.http.oauth2',
                      typed_config: {
                        '@type': 'type.googleapis.com/envoy.extensions.filters.http.oauth2.v3.OAuth2',
                        config: {
                          token_endpoint: { cluster: 'keycloak', uri: `${realmBase}/token`, timeout: '5s' },
                          authorization_endpoint: `${realmBase}/auth`,
                          redirect_uri: `http://127.0.0.1:${listenerPort}/oauth2/callback`,
                          redirect_path_matcher: { path: { exact: '/oauth2/callback' } },
                          signout_path: { path: { exact: '/oauth2/signout' } },
                          forward_bearer_token: true,
                          use_refresh_token: true,
                          // Test only (step 4): a request with this header is not touched by the filter.
                          pass_through_matcher: [{ name: BYPASS, string_match: { exact: '1' } }],
                          credentials: { client_id: CLIENT, token_secret: { name: 'token' }, hmac_secret: { name: 'hmac' } },
                          auth_scopes: ['openid'],
                        },
                      },
                    },
                    { name: 'envoy.filters.http.router', typed_config: { '@type': 'type.googleapis.com/envoy.extensions.filters.http.router.v3.Router' } },
                  ],
                },
              },
            ],
          },
        ],
      })),
      clusters: [cluster('keycloak', kcPort), cluster('luxel', hostPort), cluster('luxel_pilot', pilotHostPort)],
    },
  };
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function waitFor(check, ms, what) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      if (await check()) return;
    } catch {
      // not up yet
    }
    await new Promise((d) => setTimeout(d, 500));
  }
  throw new Error(`${what} did not answer within ${ms} ms`);
}

before(async () => {
  const version = docker('version', '--format', '{{.Server.Version}}');
  assert.equal(version.status, 0, `the Envoy run needs docker: ${version.stderr || version.error}`);
  mkdirSync(TMP, { recursive: true });
  const envoyPort = await freePort();
  envoy = `http://127.0.0.1:${envoyPort}`;
  const envoyPilotPort = await freePort();
  envoyPilot = `http://127.0.0.1:${envoyPilotPort}`;
  const realmFile = join(mkdtempSync(join(TMP, 'realm-')), `${REALM}.json`);
  writeFileSync(realmFile, JSON.stringify(realm([`${envoy}/oauth2/callback`, `${envoyPilot}/oauth2/callback`])));
  chmodSync(dirname(realmFile), 0o755);
  chmodSync(realmFile, 0o644);
  for (const image of [KEYCLOAK_IMAGE, ENVOY_IMAGE]) if (docker('image', 'inspect', image).status !== 0) assert.equal(docker('pull', image).status, 0, `docker pull ${image}`);
  const created = docker('create', '--name', kcName, '-p', '127.0.0.1::8080', '-e', 'KC_BOOTSTRAP_ADMIN_USERNAME=admin', '-e', `KC_BOOTSTRAP_ADMIN_PASSWORD=${randomBytes(12).toString('base64url')}`, KEYCLOAK_IMAGE, 'start-dev', '--import-realm', '--http-port=8080');
  assert.equal(created.status, 0, created.stderr);
  assert.equal(docker('cp', dirname(realmFile), `${kcName}:/opt/keycloak/data/import`).status, 0, 'docker cp realm');
  assert.equal(docker('start', kcName).status, 0, 'docker start keycloak');
  const kcPort = Number(/:(\d+)\s*$/.exec(docker('port', kcName, '8080/tcp').stdout.trim().split('\n')[0])?.[1]);
  assert.ok(kcPort, 'the Keycloak port');
  keycloak = `http://127.0.0.1:${kcPort}`;
  issuer = `${keycloak}/realms/${REALM}`;
  await waitFor(async () => (await fetch(`${issuer}/.well-known/openid-configuration`)).ok, 240_000, `Keycloak (docker logs ${kcName})`);

  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_TEST_SESSION_SECRET', 'LUXEL_ENV']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `ev:${randomBytes(32).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  delete process.env.LUXEL_ENV;
  backend = await startMemorySessionBackend();
  process.env.LUXEL_TEST_SESSION_BACKEND = backend.url;
  process.env.LUXEL_TEST_SESSION_SECRET = SECRET;
  /** The fixture app with `identity` in its luxel.config.ts, built by the CLI: the directory and the config it wrote. */
  const build = (identity) => {
    const app = mkdtempSync(join(TMP, 'app-'));
    cpSync(FIXTURE, app, { recursive: true });
    const configTs = join(app, 'luxel.config.ts');
    writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: ${identity},`));
    writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
    const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    return { app, config: JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8')) };
  };
  const { app, config } = build(`{ mode: 'gateway-jwt', issuer: '${issuer}', audience: 'account', authorizedParty: '${CLIENT}', jwksUrl: '${issuer}/protocol/openid-connect/certs', tokenHeader: 'authorization', clockSkewSeconds: 0 }`);
  manifest = JSON.parse(readFileSync(join(app, config.views.contacts.manifest), 'utf8'));
  // S1t, the pilot's shape: no audience; the key set at an http address on a cluster service name.
  const pilot = build(`{ mode: 'gateway-jwt', issuer: '${issuer}', authorizedParty: '${CLIENT}', jwksUrl: 'http://${CLUSTER_NAME}:${kcPort}/realms/${REALM}/protocol/openid-connect/certs', jwksHttpInCluster: true, tokenHeader: 'authorization', clockSkewSeconds: 0 }`);
  pilotConfig = pilot.config;
  // Test only: this process resolves the service name to 127.0.0.1, where Keycloak's port is published.
  dns.lookup = (hostname, options, callback) => {
    const done = typeof options === 'function' ? options : callback;
    const wanted = typeof options === 'function' ? {} : typeof options === 'number' ? { family: options } : (options ?? {});
    if (hostname !== CLUSTER_NAME) return lookup(hostname, options, callback);
    lookups.push(hostname);
    return process.nextTick(() => (wanted.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)));
  };
  process.stdout.write = capture('out');
  process.stderr.write = capture('err');
  host = await startHost(join(app, 'luxel.config.json'), 0);
  // Its own copy of the bindings (another module) with its own session backend.
  pilotBackend = await startMemorySessionBackend();
  process.env.LUXEL_TEST_SESSION_BACKEND = pilotBackend.url;
  pilotHost = await startHost(join(pilot.app, 'luxel.config.json'), 0);
  process.env.LUXEL_TEST_SESSION_BACKEND = backend.url;

  const envoyDir = mkdtempSync(join(TMP, 'envoy-'));
  writeFileSync(join(envoyDir, 'envoy.json'), JSON.stringify(envoyConfig({ port: envoyPort, kcPort, hostPort: host.port, pilotPort: envoyPilotPort, pilotHostPort: pilotHost.port })));
  chmodSync(envoyDir, 0o755);
  chmodSync(join(envoyDir, 'envoy.json'), 0o644);
  const started = docker('run', '-d', '--name', envoyName, '--network', 'host', '-v', `${envoyDir}:/etc/luxel-envoy:ro`, ENVOY_IMAGE, '-c', '/etc/luxel-envoy/envoy.json', '--log-level', 'warn');
  assert.equal(started.status, 0, `docker run envoy: ${started.stderr}`);
  await waitFor(async () => {
    const r = await fetch(`${envoy}/healthz`, { redirect: 'manual' });
    return r.status > 0 && (await fetch(`${envoyPilot}/healthz`, { redirect: 'manual' })).status > 0;
  }, 60_000, `Envoy (docker logs ${envoyName})`);
});

after(async () => {
  process.stdout.write = original.out;
  process.stderr.write = original.err;
  if (process.env.LUXEL_KEEP_ENVOY_LOGS === '1') original.err(docker('logs', envoyName).stderr ?? '');
  docker('rm', '-f', envoyName);
  dns.lookup = lookup;
  await host?.close();
  await pilotHost?.close();
  await backend?.close();
  await pilotBackend?.close();
  docker('rm', '-f', kcName);
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

const revokes = () => backend.ops.filter((o) => o.op === 'revoke').length;
const claimsOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
const reasons = () => logs.map((l) => /"msg":"(luxel\.identity\.[a-z.-]+)".*?"reason":"([^"]+)"/.exec(l)).filter(Boolean).map((m) => `${m[1]}:${m[2]}`).join(', ');
const api = () => ({ Origin: envoy, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
const luxelCookieSet = (response) => [response.headers['set-cookie'] ?? []].flat().some((c) => c.startsWith(`${LUXEL_COOKIE}=`));
const sleepUntil = (ms) => new Promise((d) => setTimeout(d, Math.max(0, ms - Date.now())));

test('H-GATEWAY-ID through a real Envoy (OAuth2 filter, forward_bearer_token) and Keycloak: sign-in with no Luxel login; delegated session; survives Envoy\'s own refresh; follows the subject; closes without a token or with an expired one', async () => {
  // 1–2. Ada opens the app through Envoy: Envoy redirects to Keycloak's login page, then back to the private page.
  const ada = userAgent();
  const opensBefore = backend.opened().length;
  const pageAfterLogin = await ada.signIn(`${envoy}/dom/contacts`, 'ada', PASSWORDS.ada);
  assert.equal(pageAfterLogin.status, 200, `the private page after Keycloak's sign-in through Envoy (${reasons()})`);
  assert.ok(pageAfterLogin.url.endsWith('/dom/contacts'), 'never through the Luxel sign-in view');
  assert.match(pageAfterLogin.text, /data-luxel-view="contacts"/);
  const luxelCookie = ada.cookie(envoy, LUXEL_COOKIE);
  assert.ok(luxelCookie, 'a Luxel session cookie');
  assert.equal(backend.opened().length, opensBefore + 1, 'one session created in the test backend');
  assert.equal(backend.opened().at(-1).userId, 'kc-ada', 'with the principal the app mapped from the claims');
  const first = ada.cookie(envoy, 'BearerToken');
  assert.ok(first, 'Envoy keeps the access token in its own cookie');
  const claims = claimsOf(first);
  assert.equal(claims.azp, CLIENT);
  assert.ok([claims.aud].flat().includes('account'), 'aud is "account", as the pilot sees');
  assert.equal(claims.iss, issuer);
  assert.ok(!pageAfterLogin.text.includes(first), 'no token in the page');

  // The user acts: a state read and an event through Envoy (the handler runs as kc-ada).
  const state = await ada.request(`${envoy}/_luxel/view/contacts`, { headers: api() });
  assert.equal(state.status, 200, `state through Envoy (${reasons()})`);
  const s = JSON.parse(state.text);
  const body = encodeEventRequest(manifest, { event: 'add', eventId: randomUUID(), stateVersion: s.stateVersion, payload: { name: 'Ada-Envoy', email: 'ada.contact@example.test' } });
  const added = await ada.request(`${envoy}/_luxel/event`, { method: 'POST', body, headers: { ...api(), 'Content-Type': 'application/json', 'X-CSRF-Token': state.headers['x-luxel-csrf'], Avt: s.viewToken } });
  assert.equal(added.status, 200, `an event as the signed-in user through Envoy (${added.text.slice(0, 120)})`);

  // A client-sent Authorization header does not reach luxel-host: Envoy forwards its own token (Ada's).
  const graceProbe = await ada.request(`${envoy}/dom/contacts`, { headers: { Authorization: 'Bearer forged.token.value' } });
  assert.equal(graceProbe.status, 200, 'Envoy replaced the client\'s Authorization header with the session\'s token');
  assert.equal(luxelCookieSet(graceProbe), false, 'the same Luxel session');

  // 3. A renewal: once the access token has expired, Envoy refreshes it itself (use_refresh_token) and forwards the
  // new one; the same subject keeps the same Luxel session.
  await sleepUntil(claims.exp * 1000 + 1_500);
  const afterRenewal = await ada.request(`${envoy}/dom/contacts`);
  assert.equal(afterRenewal.status, 200, `after Envoy's refresh (${reasons()})`);
  const renewed = ada.cookie(envoy, 'BearerToken');
  assert.notEqual(renewed, first, 'Envoy refreshed the access token');
  assert.equal(claimsOf(renewed).sub, claims.sub, 'the same subject');
  assert.equal(luxelCookieSet(afterRenewal), false, 'no new Luxel session');
  assert.equal(ada.cookie(envoy, LUXEL_COOKIE), luxelCookie);
  assert.equal(backend.opened().length, opensBefore + 1, 'nothing opened on renewal');

  // 3. The session follows the subject: Grace's Envoy session with Ada's Luxel cookie closes Ada's session.
  const grace = userAgent();
  assert.equal((await grace.signIn(`${envoy}/dom/contacts`, 'grace', PASSWORDS.grace)).status, 200);
  assert.equal(backend.opened().at(-1).userId, 'kc-grace');
  grace.setCookie(envoy, LUXEL_COOKIE, luxelCookie);
  const r0 = revokes();
  const crossed = await grace.request(`${envoy}/dom/contacts`);
  assert.equal(crossed.status, 401, "another subject's token (forwarded by Envoy) with Ada's session cookie");
  assert.equal(revokes(), r0 + 1, "Ada's session ended in the backend");
  const back = await ada.request(`${envoy}/dom/contacts`);
  assert.equal(back.status, 200, 'Ada through Envoy again: a new Luxel session');
  assert.notEqual(ada.cookie(envoy, LUXEL_COOKIE), luxelCookie);

  // 4a. The token missing: the test-only pass-through route (Envoy as a plain proxy, no token): the session closes.
  const r1 = revokes();
  const missing = await ada.request(`${envoy}/dom/contacts`, { headers: { [BYPASS]: '1' } });
  assert.equal(missing.status, 302, 'a visitor without a session is sent to the sign-in view');
  assert.equal(revokes(), r1 + 1, 'closed in the backend (token missing)');
  assert.equal(ada.cookie(envoy, LUXEL_COOKIE), undefined, 'the cookie is cleared');

  // 4b. The token expired: a new session through the filter, then Envoy's (now expired) access token sent through
  // the pass-through route: refused, and the session closes.
  const fresh = await ada.request(`${envoy}/dom/contacts`);
  assert.equal(fresh.status, 200);
  assert.ok(ada.cookie(envoy, LUXEL_COOKIE), 'a new session');
  const current = ada.cookie(envoy, 'BearerToken');
  await sleepUntil(claimsOf(current).exp * 1000 + 1_500);
  const r2 = revokes();
  const expired = await ada.request(`${envoy}/dom/contacts`, { headers: { [BYPASS]: '1', Authorization: `Bearer ${current}` } });
  assert.equal(expired.status, 401, 'the expired token is refused');
  assert.equal(revokes(), r2 + 1, 'closed in the backend (token expired)');
  assert.equal(ada.cookie(envoy, LUXEL_COOKIE), undefined);

  // Control: through the filter again, Envoy refreshes and Ada is served in a new session.
  const control = await ada.request(`${envoy}/dom/contacts`);
  assert.equal(control.status, 200, 'control: through the OAuth2 filter Ada is served again');
});

test('H-GATEWAY-ID through a real Envoy, the pilot\'s shape (S1t): authorizedParty only (no audience), the token in Authorization, the issuer on one host and the key set at an in-cluster http address; another client\'s token of the same realm is refused by azp alone', async () => {
  // The configuration the host runs with is the one `luxel build` wrote from luxel.config.ts.
  const identity = pilotConfig.identity;
  assert.deepEqual(identity, { mode: 'gateway-jwt', issuer, authorizedParty: CLIENT, jwksUrl: `http://${CLUSTER_NAME}:${new URL(keycloak).port}/realms/${REALM}/protocol/openid-connect/certs`, jwksHttpInCluster: true, tokenHeader: 'authorization', clockSkewSeconds: 0 });
  assert.equal('audience' in identity, false, 'no audience: the authorized party is the only client check');
  assert.notEqual(new URL(identity.issuer).hostname, new URL(identity.jwksUrl).hostname, 'the issuer and the key set are on different hosts');
  assert.equal(new URL(identity.jwksUrl).protocol, 'http:');
  // The same block against the rule luxel-host applies in production (the host here was not started in that mode).
  assert.doesNotThrow(() => parseIdentityConfig(identity, { production: true }), 'an in-cluster http key set address passes the production rule');
  assert.throws(() => parseIdentityConfig({ ...identity, jwksHttpInCluster: false }, { production: true }), /"jwksUrl" must be https in production/, 'control: without jwksHttpInCluster it does not');

  // Ada signs in through the pilot listener (Keycloak's page; no Luxel login) and is served by the pilot-shaped host.
  const ada = userAgent();
  const opensBefore = pilotBackend.opened().length;
  const firstHostOpens = backend.opened().length;
  const page = await ada.signIn(`${envoyPilot}/dom/contacts`, 'ada', PASSWORDS.ada);
  assert.equal(page.status, 200, `the private page through the pilot listener (${reasons()})`);
  assert.match(page.text, /data-luxel-view="contacts"/);
  assert.ok(ada.cookie(envoyPilot, LUXEL_COOKIE), 'a Luxel session cookie');
  assert.equal(pilotBackend.opened().length, opensBefore + 1, 'one session created in the pilot host\'s backend');
  assert.equal(pilotBackend.opened().at(-1).userId, 'kc-ada');
  assert.equal(backend.opened().length, firstHostOpens, 'control: nothing went to the first host');
  assert.ok(lookups.includes(CLUSTER_NAME), 'the host fetched the key set through the service name');
  const bearer = ada.cookie(envoyPilot, 'BearerToken');
  assert.ok(bearer, 'Envoy keeps the access token in its own cookie');
  const claims = claimsOf(bearer);
  assert.equal(claims.azp, CLIENT, 'azp is the pilot\'s client');
  assert.equal(claims.iss, issuer);

  // The user acts: a state read and an event (the handler runs as kc-ada).
  const pilotApi = { Origin: envoyPilot, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
  const state = await ada.request(`${envoyPilot}/_luxel/view/contacts`, { headers: pilotApi });
  assert.equal(state.status, 200, `state through the pilot listener (${reasons()})`);
  const s = JSON.parse(state.text);
  const body = encodeEventRequest(manifest, { event: 'add', eventId: randomUUID(), stateVersion: s.stateVersion, payload: { name: 'Ada-Pilot', email: 'ada.pilot@example.test' } });
  const added = await ada.request(`${envoyPilot}/_luxel/event`, { method: 'POST', body, headers: { ...pilotApi, 'Content-Type': 'application/json', 'X-CSRF-Token': state.headers['x-luxel-csrf'], Avt: s.viewToken } });
  assert.equal(added.status, 200, `an event as the signed-in user (${added.text.slice(0, 120)})`);

  // Another client of the same realm: a real Keycloak token for the same user, same issuer, same keys, another azp.
  const grant = await fetch(`${issuer}/protocol/openid-connect/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'password', client_id: OTHER_CLIENT, username: 'ada', password: PASSWORDS.ada, scope: 'openid' }) });
  assert.equal(grant.status, 200, 'Keycloak issued a token to the other client');
  const other = (await grant.json()).access_token;
  const otherClaims = claimsOf(other);
  assert.equal(otherClaims.iss, issuer, 'the same issuer');
  assert.equal(otherClaims.azp, OTHER_CLIENT, 'another authorized party');
  assert.equal(otherClaims.sub, claims.sub, 'the same user');
  const stranger = userAgent();
  const anyBefore = pilotBackend.openedAny().length;
  // Through the test-only route the filter does not touch (Envoy as a plain proxy that forwards the client's header).
  const refused = await stranger.request(`${envoyPilot}/dom/contacts`, { headers: { [BYPASS]: '1', Authorization: `Bearer ${other}` } });
  assert.equal(refused.status, 401, `the other client's token is refused (${refused.status})`);
  assert.equal([refused.headers['set-cookie'] ?? []].flat().some((c) => c.startsWith(`${LUXEL_COOKIE}=`) && !c.startsWith(`${LUXEL_COOKIE}=;`)), false, 'no session cookie');
  assert.equal(pilotBackend.openedAny().length, anyBefore, 'no session of any kind was opened');
  assert.ok(!refused.text.includes('data-luxel-view="contacts"'), 'no page');
  // Control: the same route with a token whose azp is the pilot's client (Envoy's own, renewed if it had expired).
  assert.equal((await ada.request(`${envoyPilot}/dom/contacts`)).status, 200);
  let current = ada.cookie(envoyPilot, 'BearerToken');
  if (claimsOf(current).exp * 1000 - Date.now() < 3_000) {
    // About to expire (access tokens last 8 s): wait for Envoy's own refresh, so the control uses a token that holds.
    await sleepUntil(claimsOf(current).exp * 1000 + 1_500);
    assert.equal((await ada.request(`${envoyPilot}/dom/contacts`)).status, 200);
    current = ada.cookie(envoyPilot, 'BearerToken');
  }
  assert.equal(claimsOf(current).azp, CLIENT);
  const direct = userAgent();
  const accepted = await direct.request(`${envoyPilot}/dom/contacts`, { headers: { [BYPASS]: '1', Authorization: `Bearer ${current}` } });
  assert.equal(accepted.status, 200, `control: the pilot client's token through the same route is served (${reasons()})`);
  assert.equal(luxelCookieSet(accepted), true, 'control: with a session');
});

test('H-GATEWAY-ID (Envoy): no access token appears in any log line luxel-host wrote', () => {
  assert.ok(logs.length > 5, `the host logged (${logs.length} lines)`);
  const text = logs.join('');
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}\.eyJ/.test(text), 'nothing shaped like a JWT');
  assert.ok(logs.some((l) => l.includes('"reason":"another-subject"')) && logs.some((l) => l.includes('"reason":"no-token"')) && logs.some((l) => l.includes('"reason":"token-expired"')), reasons());
});
