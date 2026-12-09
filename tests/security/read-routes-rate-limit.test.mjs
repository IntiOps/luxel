import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { buildProject, formatText, writeBuild } from '@luxel-framework/compiler';
import { startHost } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { templateApp } from '../helpers/template-app.mjs';

const ENV = {
  LUXEL_ENV: 'development',
  LUXEL_GATEWAY_LOG: '0',
  LUXEL_TRUST_PROXY: '127.0.0.1',
  LUXEL_VIEW_KEYS: `k2:${Buffer.alloc(32, 42).toString('base64')}`,
};
const savedEnv = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]));
const META = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const READ_COUNT = 60;
// The default anonymous budget: a burst of 30 (gateway.ts DEFAULT capacity), so the first 429 comes at request 31.
const BUDGET = 30;
let app;
let host;
let origin;
let clientCount = 0;
const address = () => `198.51.100.${++clientCount}`;

before(async () => {
  Object.assign(process.env, ENV);
  app = templateApp({ build: false });
  const result = await buildProject({ root: app.dir });
  assert.ok(result.ok, formatText(result.diagnostics));
  writeBuild(result);
  host = await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1');
  origin = `http://127.0.0.1:${host.port}`;
});

after(async () => {
  try {
    await host?.close();
  } finally {
    app?.remove();
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

const get = (path, from, cookie) => fetch(`${origin}${path}`, {
  headers: { ...META, 'X-Forwarded-For': from, ...(cookie ? { Cookie: cookie } : {}) },
  redirect: 'manual',
});

async function status(path, from, cookie) {
  const response = await get(path, from, cookie);
  await response.arrayBuffer();
  return response.status;
}

async function assertLimited(path, from, expected, cookie) {
  assert.equal(await status(path, from, cookie), expected, `${path} request 1`);
  for (let request = 2; request <= BUDGET + 1; request += 1) {
    const actual = await status(path, from, cookie);
    if (actual === 429) return;
    assert.equal(actual, expected, `${path} request ${request}`);
  }
  assert.fail(`${path} returned ${expected} on all ${BUDGET} requests after the first; expected 429 at or before request ${BUDGET + 1}`);
}

// As in s13-5-anon-limit.test.mjs, hold the limiter's clock still so a slow runner cannot refill a bucket during the burst.
for (const [path, expected] of [['/', 302], ['/sign-in', 200], ['/_luxel/view/login', 200]]) {
  test(`K2: anonymous GET ${path} is rate limited per address`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const from = address();
    const other = address();
    await assertLimited(path, from, expected);
    assert.equal(await status(path, other), expected, 'a second address can still read');
    assert.equal(await status(path, from), 429, 'the first address is still limited');
  });
}

// Use the static form token and sign-in event, as in p4-stale-version.test.mjs.
async function signIn(from) {
  const form = await get('/_luxel/view/login', from);
  assert.equal(form.status, 200, 'the sign-in form state is available');
  const { viewToken, stateVersion } = await form.json();
  const manifest = JSON.parse(readFileSync(join(app.dir, 'manifests', 'login.json'), 'utf8'));
  const event = manifest.events.findIndex(({ event }) => event === 'sign.in');
  assert.notEqual(event, -1, 'the compiled form declares sign.in');
  const response = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...META, 'X-Forwarded-For': from, Origin: origin, 'Content-Type': 'application/json', Avt: viewToken },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', event, stateVersion, ['demo', 'demo-password']]),
  });
  const body = await response.text();
  assert.equal(response.status, 200, `sign-in failed: ${body}`);
  const [setCookie] = response.headers.getSetCookie();
  assert.ok(setCookie, 'successful sign-in sets a session cookie');
  return setCookie.split(';')[0];
}

for (const path of ['/', '/_luxel/view/contacts']) {
  test(`K2: signed-in GET ${path} is rate limited per session`, async (t) => {
    const from = address();
    const cookie = await signIn(from);
    const otherCookie = await signIn(from);
    assert.notEqual(otherCookie, cookie, 'the same user signed in to two sessions');
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    await assertLimited(path, from, 200, cookie);
    assert.equal(await status(path, address(), cookie), 429, 'the spent session is limited at a different address');
    assert.equal(await status(path, from, otherCookie), 200, 'a second session at the same address can still read');
    assert.equal(await status(path, from, cookie), 429, 'the first session is still limited');
  });
}

// Known limitation (recorded, not a guarantee): compiled manifests are build files served before any limiter;
// see beta1/redteam2/KNOWN-LIMITS.md row K2 and the production guide's read-route section.
test('K2: the compiled manifest answers all 60 anonymous reads from one address', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const from = address();
  const page = await get('/sign-in', from);
  assert.equal(page.status, 200, 'the compiled sign-in page is available');
  const html = await page.text();
  const path = /data-luxel-manifest="(\/_luxel\/m\/login\.[0-9a-f]{12}\.json)"/.exec(html)?.[1];
  assert.ok(path, 'the sign-in page links to its compiled manifest');
  for (let request = 1; request <= READ_COUNT; request += 1) {
    assert.equal(await status(path, from), 200, `compiled manifest request ${request}`);
  }
});
