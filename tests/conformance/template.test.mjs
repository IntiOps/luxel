// Sprint 12.3: the create-luxel template, written as screen files (ADR-061). What `npm create luxel`
// gives is built here as a user's build does it (`luxel build`, `luxel check`, `tsc`), then served by
// luxel-host and used over HTTP as a browser would: the static sign-in at /sign-in, the contacts at /,
// the server's validation, adding, paging and removing, and the sign-out form of <Logout>.
// The template's screen tests (tests/app.test.mjs, `luxel test`) are run here too.
// No browser runs here: the template's own Playwright spec (tests/app.spec.mjs in the template) is
// run by H-CREATE (examples/bench/create-luxel-check.mjs) in an app that create-luxel made.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { CLI, ROOT, TEMPLATE, templateApp } from '../helpers/template-app.mjs';

const ENV = { LUXEL_GATEWAY_LOG: process.env.LUXEL_GATEWAY_LOG, LUXEL_VIEW_KEYS: process.env.LUXEL_VIEW_KEYS };
const META = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
let app;
let host;
let origin;

before(async () => {
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = `tpl:${Buffer.alloc(32, 12).toString('base64')}`;
  app = templateApp();
  host = await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1');
  origin = `http://127.0.0.1:${host.port}`;
});
after(async () => {
  await host?.close();
  app?.remove();
  for (const [k, v] of Object.entries(ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const get = (path, cookie) => fetch(`${origin}${path}`, { headers: cookie ? { Cookie: cookie } : {}, redirect: 'manual' });
const manifestOf = (view) => JSON.parse(readFileSync(join(app.dir, 'manifests', `${view}.json`), 'utf8'));
const eventIndex = (view, name) => {
  const index = manifestOf(view).events.findIndex((e) => e.event === name);
  assert.notEqual(index, -1, `${view} has the event ${name}: ${manifestOf(view).events.map((e) => e.event).join(', ')}`);
  return index;
};

/** The state of a view as the runtime asks for it: the view token, the version and the CSRF token. */
async function stateOf(view, cookie) {
  const res = await fetch(`${origin}/_luxel/view/${view}`, { headers: { ...META, ...(cookie ? { Cookie: cookie } : {}) } });
  assert.equal(res.status, 200, `${view} state: ${res.status}`);
  return { ...(await res.json()), csrf: res.headers.get('x-luxel-csrf') };
}

/** One event of the contacts screen, sent as the runtime sends it (a write carries an event id). */
async function contactsEvent(cookie, name, { inputs = [], param, read = false } = {}) {
  const state = await stateOf('contacts', cookie);
  const body = [PROTOCOL_VERSION, 'contacts', eventIndex('contacts', name), ...(read ? [] : [randomBytes(16).toString('base64url')]), state.stateVersion, inputs, ...(param === undefined ? [] : [param])];
  const res = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...META, Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', Avt: state.viewToken, 'X-CSRF-Token': state.csrf },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

test('the template is written as screens: no view file, no hand-written contract, no handlers file', () => {
  assert.deepEqual(readdirSync(join(TEMPLATE, 'src', 'screens')).sort(), ['contacts.screen.tsx', 'login.screen.tsx']);
  assert.deepEqual(readdirSync(join(TEMPLATE, 'server')).sort(), ['bindings.mjs', 'contacts.mjs', 'users.mjs']);
  assert.equal(existsSync(join(TEMPLATE, 'src', 'views')), false);
  const config = readFileSync(join(TEMPLATE, 'luxel.config.ts'), 'utf8');
  assert.doesNotMatch(config, /\bcontract:|\bevents:|\bviews:|\bhome:/, 'the configuration names no contract, no handlers file, no view and no home');
  assert.match(config, /allowedComponents: \[[^\]]*'Logout'/, 'the policy allows <Logout>');
});

test('the build: luxel check passes, the app type-checks, and the route table is "/" and "/sign-in"', () => {
  const check = spawnSync(process.execPath, [CLI, 'check'], { cwd: app.dir, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stdout, /0 error\(s\), 0 warning\(s\)/);
  const tsc = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json'], { cwd: app.dir, encoding: 'utf8' });
  assert.equal(tsc.status, 0, tsc.stdout + tsc.stderr);
  const config = JSON.parse(readFileSync(join(app.dir, 'luxel.config.json'), 'utf8'));
  assert.deepEqual(config.routes, [
    { path: '/', view: 'contacts' },
    { path: '/sign-in', view: 'login' },
  ]);
  assert.equal(config.logout, '/dom/login', 'the sign-out destination is the sign-in view (its id address redirects to /sign-in)');
  assert.deepEqual(
    manifestOf('contacts').events.map((e) => e.event).sort(),
    ['add', 'luxel.load', 'page', 'remove'],
    'the sign-out is the form of <Logout>, not an event; the reserved read is the framework\'s (ADR-073)',
  );
  assert.deepEqual(manifestOf('login').events.map((e) => e.event), ['sign.in']);
});

test('the template\'s screen tests pass with luxel test, on the build, without a browser', () => {
  const run = spawnSync(process.execPath, [CLI, 'test'], { cwd: app.dir, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /ℹ pass 4\n/);
  assert.match(run.stdout, /ℹ fail 0\n/);
  const scripts = JSON.parse(readFileSync(join(TEMPLATE, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts.test, 'luxel build && luxel test');
  // Playwright runs the browser spec only: the screen tests are not its files.
  assert.match(readFileSync(join(TEMPLATE, 'playwright.config.mjs'), 'utf8'), /testMatch: '\*\*\/\*\.spec\.mjs'/);
});

test('the app over HTTP: static sign-in, validation, add, page, remove and sign-out', async () => {
  // The sign-in page is the same for everyone: no session cookie, cacheable as public.
  const login = await get('/sign-in');
  assert.equal(login.status, 200);
  assert.equal(login.headers.get('set-cookie'), null);
  assert.equal(login.headers.get('cache-control'), 'public, no-cache');
  assert.match(login.headers.get('content-security-policy'), /require-trusted-types-for 'script'/);
  // Without a session the home page sends the visitor to the sign-in screen, at its path; the id
  // address of each screen redirects to its path.
  const anonymous = await get('/');
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get('location'), '/sign-in');
  const idAddress = await get('/dom/login');
  assert.equal(idAddress.status, 302);
  assert.equal(idAddress.headers.get('location'), '/sign-in');
  assert.equal((await get('/dom/contacts')).headers.get('location'), '/');

  const signIn = async (password) => {
    const form = await stateOf('login');
    return fetch(`${origin}/_luxel/event`, {
      method: 'POST',
      headers: { ...META, Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken },
      body: JSON.stringify([PROTOCOL_VERSION, 'login', eventIndex('login', 'sign.in'), form.stateVersion, ['demo', password]]),
    });
  };
  const wrong = await signIn('wrong-password');
  assert.notEqual(wrong.status, 200);
  assert.deepEqual(wrong.headers.getSetCookie(), []);
  const right = await signIn('demo-password');
  assert.equal(right.status, 200, await right.clone().text());
  const cookie = right.headers.getSetCookie()[0].split(';')[0];
  assert.match(cookie, /^__Host-/);

  const page = async () => {
    const res = await get('/', cookie);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res.text();
  };
  assert.match(await page(), /No contacts yet\./);

  // The server validates; nothing is added.
  const invalid = await contactsEvent(cookie, 'add', { inputs: ['Ada Lovelace', 'not-an-email'] });
  assert.notEqual(invalid.status, 200, invalid.text);
  assert.match(await page(), /No contacts yet\./);

  for (let i = 1; i <= 6; i++) {
    const added = await contactsEvent(cookie, 'add', { inputs: [`Contact ${i}`, `contact${i}@example.com`] });
    assert.equal(added.status, 200, added.text);
  }
  const first = await page();
  assert.match(first, /6 contacts · page 1 of 2/);
  assert.match(first, />Contact 6</);
  assert.doesNotMatch(first, />Contact 1</, 'the oldest contact is on the second page');
  const second = await contactsEvent(cookie, 'page', { param: 'p2', read: true });
  assert.equal(second.status, 200, second.text);
  assert.match(second.text, /Contact 1/);
  assert.notEqual((await contactsEvent(cookie, 'page', { param: 'p9', read: true })).status, 200, 'a page that does not exist');

  // A contact id is one of the session's own (the scope function); an id that is not is refused.
  const id = /data-key="(c[0-9a-f]{12})"/.exec(first)?.[1];
  assert.ok(id, 'the page carries the key of a contact');
  assert.notEqual((await contactsEvent(cookie, 'remove', { param: 'c000000000000' })).status, 200, 'an id that is not this user\'s');
  const removed = await contactsEvent(cookie, 'remove', { param: id });
  assert.equal(removed.status, 200, removed.text);
  assert.match(await page(), /5 contacts · page 1 of 1/);

  // <Logout>: a form of its own posts to the framework's sign-out route; no event, no JavaScript.
  assert.match(first, /<form[^>]*method="post"[^>]*action="\/_luxel\/logout"/);
  // (node:http: fetch sets Sec-Fetch-Mode itself, and a form's post is a navigation.)
  const out = await new Promise((resolve, reject) => {
    const headers = { Origin: origin, Cookie: cookie, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-User': '?1', 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': 0 };
    const r = request({ host: '127.0.0.1', port: host.port, path: '/_luxel/logout', method: 'POST', headers }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location }));
    });
    r.on('error', reject);
    r.end();
  });
  assert.equal(out.status, 303);
  assert.equal(out.location, '/dom/login', 'the id address of the sign-in screen, which redirects to /sign-in');
  const after_ = await get('/', cookie);
  assert.equal(after_.status, 302, 'the session is over');
  assert.equal(after_.headers.get('location'), '/sign-in');
});
