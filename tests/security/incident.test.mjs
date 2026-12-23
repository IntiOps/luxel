// Sprint 11 (docs/security/incident-response.md): the three moves of an incident, each tested.
//   1. Rotate the view keys: tokens signed with a dropped key are refused; the page reloads its
//      state with the same session (no one is signed out).
//   2. Revoke sessions: a user's sessions end everywhere (revokeUser); the next request is anonymous.
//   3. Invalidate a build: a revoked digest does not start; a build signed with a key that was
//      dropped from LUXEL_PROVENANCE_KEYS does not start either (rotation of the signing key).
// The live revocation of a running build on every node is in provenance.test.mjs.
import assert from 'node:assert/strict';
import { copyFileSync, cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { CLASSIC, ROOT, classicApp } from '../helpers/template-app.mjs';
import { CLI_PATH, command, installFixture, launchService, protect, serviceFixture, success, viewEnv } from './provenance-fixture.mjs';
import { SERVICE_HARNESS_SKIP } from '../helpers/service-harness.mjs';

const K1 = `k1:${Buffer.alloc(32, 21).toString('base64')}`;
const K2 = `k2:${Buffer.alloc(32, 22).toString('base64')}`;
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const results = {};
let app;

before(() => {
  app = classicApp();
  copyFileSync(join(ROOT, 'package-lock.json'), join(app.dir, 'package-lock.json'));
  process.env.LUXEL_GATEWAY_LOG = '0';
});
after(() => {
  app?.remove();
  writeFileSync(join(import.meta.dirname, '.results', 'incident.json'), `${JSON.stringify(results, null, 2)}\n`);
});

async function withHost(env, run) {
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const host = await startHost(join(app.dir, 'luxel.config.json'), 0);
  try {
    return await run(`http://127.0.0.1:${host.port}`);
  } finally {
    await host.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function signIn(origin) {
  const formRes = await fetch(`${origin}/_luxel/view/login`, { headers: meta });
  const formText = await formRes.text();
  assert.equal(formRes.status, 200, `form token: ${formRes.status} ${formText.slice(0, 80)}`);
  const form = JSON.parse(formText);
  const res = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'demo-password']]), // a read: no event id (VSA 0.9)
  });
  assert.equal(res.status, 200, await res.clone().text());
  return res.headers.getSetCookie()[0].split(';')[0];
}

async function contactsState(origin, cookie) {
  const res = await fetch(`${origin}/_luxel/view/contacts`, { headers: { ...meta, Cookie: cookie } });
  const text = await res.text();
  assert.ok(res.status !== 200 || text.startsWith('{'), `contacts state: ${res.status} ${text.slice(0, 80)}`);
  return { status: res.status, state: res.status === 200 ? JSON.parse(text) : null, csrf: res.headers.get('x-luxel-csrf') };
}

async function pageEvent(origin, cookie, s) {
  const res = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...meta, Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', Avt: s.state.viewToken, 'X-CSRF-Token': s.csrf },
    body: JSON.stringify([PROTOCOL_VERSION, 'contacts', 3, s.state.stateVersion, [], 'p1']), // a read: no event id
  });
  const text = await res.text();
  return { status: res.status, code: text.startsWith('{') ? JSON.parse(text).e : undefined };
}

test('incident 1: rotating the view keys refuses the dropped key and signs no one out', async () => {
  // The same process keeps the same in-memory session store across both hosts (one bindings module).
  const { cookie, held } = await withHost({ LUXEL_VIEW_KEYS: K1 }, async (origin) => {
    const cookie = await signIn(origin);
    const held = await contactsState(origin, cookie);
    assert.equal((await pageEvent(origin, cookie, held)).status, 200);
    return { cookie, held };
  });
  const during = await withHost({ LUXEL_VIEW_KEYS: `${K2},${K1}` }, async (origin) => pageEvent(origin, cookie, held));
  assert.equal(during.status, 200, 'k2,k1: a k1 token still verifies during the rotation');
  const outcome = await withHost({ LUXEL_VIEW_KEYS: K2 }, async (origin) => {
    const refused = await pageEvent(origin, cookie, held);
    const reloaded = await contactsState(origin, cookie);
    const again = await pageEvent(origin, cookie, reloaded);
    return { refused, reloaded: reloaded.status, kid: reloaded.state?.viewToken.split('.')[1], again: again.status };
  });
  results.rotation = { during: during.status, ...outcome };
  assert.equal(outcome.refused.code, 'TOKEN_INVALID', 'k2 only: the k1 token is refused');
  assert.equal(outcome.reloaded, 200, 'the same session reloads its state (not signed out)');
  assert.equal(outcome.kid, 'k2');
  assert.equal(outcome.again, 200);
});

test('incident 2: revoking a user ends their sessions; the next request is anonymous', async () => {
  const bindings = await import(pathToFileURL(join(app.dir, 'server', 'bindings.mjs')).href);
  await withHost({ LUXEL_VIEW_KEYS: K1 }, async (origin) => {
    const a = await signIn(origin);
    const b = await signIn(origin);
    assert.equal((await contactsState(origin, a)).status, 200);
    const revoked = await bindings.sessionStore.revokeUser('u-demo');
    const pageA = await fetch(`${origin}/dom/contacts`, { headers: { Cookie: a }, redirect: 'manual' });
    const stateB = await contactsState(origin, b);
    results.sessions = { revoked, pageA: pageA.status, location: pageA.headers.get('location'), stateB: stateB.status };
    assert.ok(revoked >= 2, 'both sessions of the user ended');
    assert.equal(pageA.status, 302, 'the page sends the visitor to sign in');
    assert.notEqual(stateB.status, 200, 'the state of a revoked session is refused');
  });
});

test('incident 3: a revoked build, or one signed with a dropped key, does not start', { skip: SERVICE_HARNESS_SKIP }, async (t) => {
  const parent = serviceFixture(t);
  const dir = join(parent, 'app');
  const tools = join(parent, 'tools');
  const cli = join(tools, CLI_PATH);
  cpSync(CLASSIC, dir, { recursive: true });
  copyFileSync(join(ROOT, 'package-lock.json'), join(dir, 'package-lock.json'));
  await installFixture(tools, ['@luxel-framework/cli', '@luxel-framework/ui']);
  cpSync(join(tools, 'node_modules'), join(dir, 'node_modules'), { recursive: true, dereference: true });
  success(command([cli, 'build'], dir));
  const pair = (kid) => {
    const out = success(command([cli, 'keygen', '--kid', kid], dir));
    return { signing: /LUXEL_SIGNING_KEY=(\S+)/.exec(out)[1], provenance: /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(out)[1] };
  };
  const oldKey = pair('old');
  const newKey = pair('new');
  const sign = (k) => command([cli, 'sign'], dir, { LUXEL_SIGNING_KEY: k.signing });
  const verify = (keys) => command([cli, 'verify'], dir, { LUXEL_PROVENANCE_KEYS: keys });
  const start = (env) => launchService({ dir, env: { ...viewEnv, LUXEL_ENV: 'production', LUXEL_VIEW_KEYS: K1, ...env } });
  const prepared = command([cli, 'sign', '--prepare'], dir);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(sign(oldKey).status, 0);
  protect(dir);
  assert.match((await start({ LUXEL_PROVENANCE_KEYS: oldKey.provenance })).stdout, /luxel-host: serving/);
  const digest = /build digest ([0-9a-f]{64})/.exec(verify(oldKey.provenance).stdout)[1];
  const revoked = await start({ LUXEL_PROVENANCE_KEYS: oldKey.provenance, LUXEL_REVOKED_BUILDS: digest });
  assert.match(`${revoked.stdout}${revoked.stderr}`, /not starting: LUXEL-S064 \(build-revoked\); see /);
  // Rotation of the signing key: during it, hosts accept both; the build is signed again with the
  // new key; once the old key is dropped, a build still signed with it does not start.
  assert.equal(verify(`${newKey.provenance},${oldKey.provenance}`).status, 0, 'both keys accepted during the rotation');
  const dropped = await start({ LUXEL_PROVENANCE_KEYS: newKey.provenance });
  // B1: the host prints the code; luxel verify names the key.
  assert.match(`${dropped.stdout}${dropped.stderr}`, /not starting: LUXEL-S060 \(provenance-signature\); see /);
  assert.match(verify(newKey.provenance).stderr, /signed by key "old", which is not in LUXEL_PROVENANCE_KEYS/);
  assert.match((await start({ LUXEL_ENV: 'development' })).stdout, /luxel-host: serving/);
  assert.equal(sign(newKey).status, 0);
  protect(dir);
  const resigned = await start({ LUXEL_PROVENANCE_KEYS: newKey.provenance });
  assert.match(`${resigned.stdout}${resigned.stderr}`, /luxel-host: serving/);
  results.builds = { revokedDigest: digest.slice(0, 12), revokedRefused: true, droppedKeyRefused: true, resignedStarts: true };
});
