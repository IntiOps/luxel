// Sprint 12.3 (C15): <Logout> compiles to a same-origin form, `<form method="post" action="/_luxel/logout">`
// with one submit button, that a browser submits on its own (no JavaScript). The form carries no token:
// the template stays public. What the sign-out route accepts in place of the CSRF header, for a request
// that says it is a navigation, is the browser's own account of where the request comes from:
//   - `Sec-Fetch-Site: same-origin`, `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`, all present;
//   - `Origin` present: this origin, or `null` (what a browser writes when the page it leaves has
//     `Referrer-Policy: no-referrer`, as every page of luxel-host has); any other origin is refused.
// The answer is 303 to an address fixed by the build; nothing of the request is read to make it.
// Every refusal below has its control: the same request without the fault ends the session.
//   1. the gateway, in process: each header, the method, the redirect, the request without a session,
//      the script path (CSRF header) unchanged, a gateway without a redirect;
//   2. the markup check: the form's only address;
//   3. the compiler: the destination is fixed at build (LUXEL-E066, E011, E015);
//   4. luxel-host with the fixture app (tests/fixtures/screen-app): the public template, two sessions,
//      a cross-origin post, the form's post, the cookie afterwards, a host that cannot answer the form.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { checkProject, isGatewaySignOutPath } from '@luxel-framework/check';
import { checkMarkup, hasLogoutForm, LOGOUT_ACTION, logoutZones } from '@luxel-framework/check/markup';
import { buildProject } from '@luxel-framework/compiler';
import { buildApp, createGateway, parseViewKeys, readHostConfig, startHost } from '@luxel-framework/gateway';
import { logoutFormAllowed, logoutRedirectTarget } from '../../packages/gateway/dist/src/gateway.js';
import { createRateLimiter } from '../../packages/gateway/dist/src/support.js';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-logout');
mkdirSync(TMP, { recursive: true });
after(() => rmSync(TMP, { recursive: true, force: true }));

/** A request with exactly these headers (`null` removes one); no redirect is followed. */
function send(origin, path, { method = 'POST', headers = {}, body = '' } = {}) {
  const url = new URL(`${origin}${path}`);
  const clean = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== null));
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method, headers: { ...clean, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    r.end(body);
  });
}

/** What a browser sends when the form of a page of `origin` is submitted. */
const formHeaders = (origin) => ({
  Origin: origin,
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-User': '?1',
  'Content-Type': 'application/x-www-form-urlencoded',
});
/** What the runtime's fetch sends (the script path, with the CSRF header). */
const scriptHeaders = (origin) => ({ Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });

/* ── 1. the gateway, in process ─────────────────────────────────────────────────────────────────── */

const SESSIONS = {
  alice: { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' },
  anon: { id: 'b'.repeat(43), userId: null, csrfToken: 'csrf-anon-0123456789' },
};
const REDIRECT = '/dom/login';
let gw;
let gwOrigin;
let ended = [];
let logs = [];

function gateway(extra = {}) {
  return createGateway({
    views: [],
    manifests: () => undefined,
    resolveSession: (cookie) => SESSIONS[/(?:^|;\s*)sid=([a-z]+)/.exec(cookie ?? '')?.[1]] ?? null,
    endSession: async (session) => {
      ended.push(session.userId);
      return 'sid=; Max-Age=0';
    },
    logoutRedirect: REDIRECT,
    viewKeys: parseViewKeys(`c15:${Buffer.alloc(32, 15).toString('base64')}`),
    rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
    logger: (...line) => logs.push(line),
    ...extra,
  });
}
async function listen(g) {
  const server = createServer((req, res) => {
    if (!g.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
const stop = (server) => {
  server.closeAllConnections();
  server.close();
};

before(async () => {
  gw = await listen(gateway());
  gwOrigin = gw.origin;
});
after(() => stop(gw.server));

const formPost = (headers = {}, options = {}) => send(gwOrigin, options.path ?? '/_luxel/logout', { method: options.method ?? 'POST', body: options.body ?? '', headers: { ...formHeaders(gwOrigin), Cookie: 'sid=alice', ...headers } });

/** The session was not ended, no cookie was cleared and nothing redirects. */
function assertRefused(name, answer, status = 403) {
  assert.equal(answer.status, status, `${name}: ${answer.text}`);
  assert.deepEqual(ended, [], `${name}: no session ended`);
  assert.equal(answer.headers['set-cookie'], undefined, `${name}: no cookie`);
  assert.equal(answer.headers.location, undefined, `${name}: no redirect`);
  assert.equal(answer.headers['cache-control'], 'no-store', name);
}
/** The session was ended once, its cookie cleared, and the browser is sent to the fixed address. */
function assertEnded(name, answer, who = 'u-alice') {
  assert.equal(answer.status, 303, `${name}: ${answer.text}`);
  assert.equal(answer.headers.location, REDIRECT, name);
  assert.deepEqual(answer.headers['set-cookie'], ['sid=; Max-Age=0'], name);
  assert.equal(answer.headers['clear-site-data'], '"cache"', name);
  assert.equal(answer.headers['cache-control'], 'no-store', name);
  assert.equal(answer.headers['x-content-type-options'], 'nosniff', name);
  assert.equal(answer.text, '', name);
  assert.deepEqual(ended, [who], `${name}: the session that asked, once`);
}

test('SEC-C15 gateway: the form of a page of this origin ends the session, clears the cookie and redirects (303) to the fixed address', async () => {
  ended = [];
  logs = [];
  assertEnded('the form', await formPost());
  const line = logs.find(([, msg]) => msg === 'luxel.logout');
  assert.ok(line, 'the sign-out is logged');
  assert.equal(line[2].status, 303);
  assert.ok(!JSON.stringify(logs).includes(SESSIONS.alice.id), 'never the session id');
  assert.ok(!JSON.stringify(logs).includes(SESSIONS.alice.csrfToken), 'never the CSRF token');
});

test('SEC-C15 gateway: a post that is not the form of a page of this origin ends nothing (each refusal with its control)', async () => {
  const refusals = {
    'from another site': { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' },
    'cross-site, claiming this origin': { 'Sec-Fetch-Site': 'cross-site' },
    'from a sibling subdomain (same-site)': { 'Sec-Fetch-Site': 'same-site' },
    'typed or bookmarked (none)': { 'Sec-Fetch-Site': 'none' },
    'Sec-Fetch-Site with another case': { 'Sec-Fetch-Site': 'Same-Origin' },
    'no Sec-Fetch-Site (no proof)': { 'Sec-Fetch-Site': null },
    'another Origin beside same-origin metadata': { Origin: 'https://evil.example' },
    'this host on another scheme': { Origin: gwOrigin.replace('http://', 'https://') },
    'this host on another port': { Origin: 'http://127.0.0.1:1' },
    'an Origin with a path': { Origin: `${gwOrigin}/` },
    'no Origin': { Origin: null },
    'an empty Origin': { Origin: '' },
    'Origin "Null" (another case)': { Origin: 'Null' },
    'Origin null from another site (a sandboxed frame)': { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' },
    'a frame, not the page (iframe)': { 'Sec-Fetch-Dest': 'iframe' },
    'a script destination (empty)': { 'Sec-Fetch-Dest': 'empty' },
    'no Sec-Fetch-Dest': { 'Sec-Fetch-Dest': null },
    'a no-cors request without the CSRF header': { 'Sec-Fetch-Mode': 'no-cors' },
    'a script request (cors) without the CSRF header': { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' },
    'no Fetch Metadata at all, no CSRF header (a client that is not a current browser)': { 'Sec-Fetch-Site': null, 'Sec-Fetch-Mode': null, 'Sec-Fetch-Dest': null, 'Sec-Fetch-User': null },
    'a navigation from another site with a CSRF header of this session': { 'Sec-Fetch-Site': 'cross-site', 'X-CSRF-Token': SESSIONS.alice.csrfToken },
  };
  for (const [name, headers] of Object.entries(refusals)) {
    ended = [];
    assertRefused(name, await formPost(headers));
  }
  // Controls: the same request without the fault, and with the one other Origin a browser writes.
  ended = [];
  assertEnded('control', await formPost());
  ended = [];
  assertEnded('Origin null beside same-origin metadata (a page with Referrer-Policy: no-referrer)', await formPost({ Origin: 'null' }));
  ended = [];
  assertEnded('without Sec-Fetch-User (the Enter key)', await formPost({ 'Sec-Fetch-User': null }));
});

test('SEC-C15: the proof of origin, as a function (every part required)', () => {
  const req = (headers) => ({ headers: { host: 'app.example', ...headers }, socket: { encrypted: true } });
  const ok = { origin: 'https://app.example', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  assert.equal(logoutFormAllowed(req(ok)), true);
  assert.equal(logoutFormAllowed(req({ ...ok, origin: 'null' })), true);
  for (const key of Object.keys(ok)) {
    const without = { ...ok };
    delete without[key];
    assert.equal(logoutFormAllowed(req(without)), false, `without ${key}`);
  }
  for (const [key, value] of [['origin', 'https://evil.example'], ['origin', 'https://app.example.evil.example'], ['origin', 'http://app.example'], ['sec-fetch-site', 'same-site'], ['sec-fetch-site', 'cross-site'], ['sec-fetch-site', 'none'], ['sec-fetch-mode', 'cors'], ['sec-fetch-mode', 'same-origin'], ['sec-fetch-dest', 'iframe'], ['sec-fetch-dest', 'embed'], ['sec-fetch-dest', 'object']]) {
    assert.equal(logoutFormAllowed(req({ ...ok, [key]: value })), false, `${key}: ${value}`);
  }
});

test('SEC-C15 gateway: GET never ends a session, with or without the form\'s headers', async () => {
  ended = [];
  for (const [name, headers] of Object.entries({ 'a navigation': {}, 'a link from another site': { 'Sec-Fetch-Site': 'cross-site', Origin: null }, 'a script': scriptHeaders(gwOrigin) })) {
    const answer = await formPost(headers, { method: 'GET' });
    assertRefused(name, answer, 405);
    assert.equal(answer.headers.allow, 'POST', name);
  }
  for (const method of ['HEAD', 'PUT', 'DELETE', 'OPTIONS']) assertRefused(method, await formPost({}, { method }), 405);
  assertEnded('control (POST)', await formPost());
});

test('SEC-C15 gateway: nothing of the request chooses where the answer redirects', async () => {
  const evil = 'https://evil.example/landing';
  const attempts = {
    'a query string': { path: `/_luxel/logout?next=${encodeURIComponent(evil)}&to=//evil.example&redirect=${encodeURIComponent(evil)}&returnTo=/dom/other` },
    'a body': { body: `next=${encodeURIComponent(evil)}&to=%2F%2Fevil.example&redirect_uri=${encodeURIComponent(evil)}&location=/dom/other` },
    'a Referer': { headers: { Referer: evil } },
    'forwarding headers': { headers: { 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'http', Forwarded: 'host=evil.example;proto=https', 'X-Forwarded-Prefix': '/evil', 'X-Original-URL': '/dom/other', 'X-Rewrite-URL': '/dom/other' } },
    'a Location, a Destination and a Return-To header': { headers: { Location: evil, Destination: evil, 'Return-To': evil, 'X-Redirect': evil } },
    'everything at once': { path: `/_luxel/logout?next=${encodeURIComponent(evil)}`, body: `next=${encodeURIComponent(evil)}`, headers: { Referer: evil, 'X-Forwarded-Host': 'evil.example' } },
  };
  for (const [name, { path, body, headers }] of Object.entries(attempts)) {
    ended = [];
    const answer = await formPost(headers ?? {}, { ...(path ? { path } : {}), ...(body ? { body } : {}) });
    assertEnded(name, answer);
    assert.ok(!JSON.stringify(answer.headers).includes('evil'), `${name}: nothing of the request in the answer`);
  }
  // A Host an attacker's client chooses (with the Origin that matches it) still gets the same path:
  // the address has no scheme and no host to rewrite.
  ended = [];
  const other = await send(gwOrigin, '/_luxel/logout', { headers: { ...formHeaders('http://localhost'), Host: 'localhost', Cookie: 'sid=alice' } });
  assertEnded('another Host', other);
});

test('SEC-C15 gateway: a post without a session (signed out already, an unknown cookie) changes nothing; an anonymous session is simply ended', async () => {
  for (const [name, cookie] of Object.entries({ 'no cookie': null, 'an unknown cookie': 'sid=nobody', 'a cookie of another name': 'other=alice' })) {
    ended = [];
    const answer = await formPost({ Cookie: cookie });
    assert.equal(answer.status, 303, name);
    assert.equal(answer.headers.location, REDIRECT, name);
    assert.equal(answer.headers['set-cookie'], undefined, `${name}: no cookie is set or cleared`);
    assert.deepEqual(ended, [], `${name}: nothing ended`);
  }
  // Without a session a request that is not the form is still refused before anything else.
  ended = [];
  assertRefused('no session, from another site', await formPost({ Cookie: null, 'Sec-Fetch-Site': 'cross-site' }));
  ended = [];
  assertEnded('an anonymous session', await formPost({ Cookie: 'sid=anon' }), null);
  // Twice in a row (a double click, the back button): the second finds no session and redirects the same.
  ended = [];
  assertEnded('first', await formPost());
});

test('SEC-C15 gateway: the script path keeps its checks (Origin, Fetch Metadata, the CSRF header) and its answer', async () => {
  const script = (headers = {}) => send(gwOrigin, '/_luxel/logout', { headers: { ...scriptHeaders(gwOrigin), Cookie: 'sid=alice', 'X-CSRF-Token': SESSIONS.alice.csrfToken, ...headers } });
  ended = [];
  for (const [name, headers, status] of [
    ['no CSRF header', { 'X-CSRF-Token': null }, 403],
    ['a wrong CSRF header', { 'X-CSRF-Token': 'csrf-alice-012345678X' }, 403],
    ['another origin', { Origin: 'https://evil.example' }, 403],
    ['Origin null (accepted from the form only)', { Origin: 'null' }, 403],
    ['no Origin', { Origin: null }, 403],
    ['cross-site', { 'Sec-Fetch-Site': 'cross-site' }, 403],
    ['no session', { Cookie: null }, 401],
  ]) {
    const answer = await script(headers);
    assertRefused(name, answer, status);
  }
  const done = await script();
  assert.equal(done.status, 204);
  assert.equal(done.headers.location, undefined, 'the script path does not redirect');
  assert.deepEqual(done.headers['set-cookie'], ['sid=; Max-Age=0']);
  assert.deepEqual(ended, ['u-alice']);
});

test('SEC-C15 gateway: without a fixed redirect the route accepts no form (as before <Logout>); without endSession it does not exist; the rate limit comes first', async () => {
  for (const [name, extra, status, control] of [
    ['no logoutRedirect', { logoutRedirect: undefined }, 403, 204],
    ['no endSession', { endSession: undefined }, 404, 404],
  ]) {
    const g = await listen(gateway(extra));
    try {
      ended = [];
      const answer = await send(g.origin, '/_luxel/logout', { headers: { ...formHeaders(g.origin), Cookie: 'sid=alice' } });
      assertRefused(name, answer, status);
      // Control: the script path of the same gateway answers as it always did.
      const script = await send(g.origin, '/_luxel/logout', { headers: { ...scriptHeaders(g.origin), Cookie: 'sid=alice', 'X-CSRF-Token': SESSIONS.alice.csrfToken } });
      assert.equal(script.status, control, name);
    } finally {
      stop(g.server);
    }
  }
  const limited = await listen(gateway({ rateLimiter: createRateLimiter({ capacity: 1, refillPerSecond: 0.5 }) }));
  try {
    ended = [];
    const first = await send(limited.origin, '/_luxel/logout', { headers: { ...formHeaders(limited.origin), Cookie: 'sid=alice' } });
    assert.equal(first.status, 303);
    ended = [];
    const second = await send(limited.origin, '/_luxel/logout', { headers: { ...formHeaders(limited.origin), Cookie: 'sid=alice' } });
    assertRefused('over the limit', second, 429);
    assert.equal(second.headers['retry-after'], '2');
  } finally {
    stop(limited.server);
  }
});

test('SEC-C15 gateway: createGateway refuses a redirect that is not "/<variant>/<view>" of this origin (the value goes into Location)', () => {
  const refused = {
    'another site': 'https://evil.example/',
    'another site, no path': 'https://evil.example',
    'protocol-relative': '//evil.example',
    'protocol-relative with a path': '//evil.example/dom/login',
    'a backslash host': '/\\evil',
    'a backslash host with a path': '/\\evil.example/dom/login',
    'a backslash in the path': '/dom\\login',
    'a query': '/dom/login?next=https://evil.example',
    'a fragment': '/dom/login#x',
    'a relative path': 'dom/login',
    'a relative path with a dot': './dom/login',
    'dot segments': '/dom/../login',
    'one segment': '/login',
    'three segments': '/dom/login/x',
    'a trailing slash': '/dom/login/',
    'the root': '/',
    'an empty string': '',
    'a space before': ' /dom/login',
    'a line break after (header splitting)': '/dom/login\r\nSet-Cookie: x=1',
    'a line feed at the end': '/dom/login\n',
    'an encoded slash': '/dom/login%2f..',
    'upper case': '/DOM/login',
    'a script address': 'javascript:alert(1)',
    'a number': 7,
    'null': null,
    'an object': { to: '/dom/login' },
  };
  for (const [name, logoutRedirect] of Object.entries(refused)) {
    assert.throws(() => gateway({ logoutRedirect }), /"logoutRedirect" must be "\/<variant>\/<view>"/, name);
    assert.equal(logoutRedirectTarget(logoutRedirect), null, name);
  }
  // Controls: the valid path is accepted, and so is a gateway with no redirect (no form path).
  assert.doesNotThrow(() => gateway({ logoutRedirect: '/dom/login' }));
  assert.doesNotThrow(() => gateway({ logoutRedirect: '/alt-2/sign-in' }));
  assert.doesNotThrow(() => gateway({ logoutRedirect: undefined }));
  assert.deepEqual(logoutRedirectTarget('/dom/login'), { variant: 'dom', view: 'login' });
});

// Sprint 12.6 E5 (item 19): under gateway identity the real sign-out is the gateway's. With `gatewaySignOut` (luxel-host:
// identity.signOutPath) the form's answer goes to that one fixed path of this origin, after the session ended.
test('E5 gateway: with gatewaySignOut the form ends the session, then 303s to the gateway\'s sign-out path; without a fixed redirect it still accepts no form', async () => {
  const g = await listen(gateway({ gatewaySignOut: '/oauth2/logout' }));
  try {
    ended = [];
    const answer = await send(g.origin, '/_luxel/logout', { headers: { ...formHeaders(g.origin), Cookie: 'sid=alice' } });
    assert.equal(answer.status, 303, answer.text);
    assert.equal(answer.headers.location, '/oauth2/logout');
    assert.deepEqual(answer.headers['set-cookie'], ['sid=; Max-Age=0']);
    assert.equal(answer.headers['clear-site-data'], '"cache"');
    assert.deepEqual(ended, ['u-alice'], 'the session ended before the answer');
    // The script path is unchanged: 204, no redirect.
    ended = [];
    const script = await send(g.origin, '/_luxel/logout', { headers: { ...scriptHeaders(g.origin), Cookie: 'sid=alice', 'X-CSRF-Token': SESSIONS.alice.csrfToken } });
    assert.equal(script.status, 204);
    assert.equal(script.headers.location, undefined);
  } finally {
    stop(g.server);
  }
  const noForm = await listen(gateway({ logoutRedirect: undefined, gatewaySignOut: '/oauth2/logout' }));
  try {
    ended = [];
    assertRefused('gatewaySignOut without logoutRedirect', await send(noForm.origin, '/_luxel/logout', { headers: { ...formHeaders(noForm.origin), Cookie: 'sid=alice' } }));
  } finally {
    stop(noForm.server);
  }
});

test('E5 gateway: createGateway refuses a gatewaySignOut that is not one plain path of this origin (the value goes into Location)', () => {
  const refused = {
    'another site': 'https://evil.example/logout',
    'protocol-relative': '//evil.example/logout',
    'a backslash host': '/\\evil.example/logout',
    'a query': '/oauth2/logout?rd=https://evil.example',
    'a fragment': '/oauth2/logout#x',
    'a relative path': 'oauth2/logout',
    'dot segments': '/oauth2/../logout',
    'a dot segment': '/./logout',
    'an empty segment': '/oauth2//logout',
    'the root': '/',
    'an empty string': '',
    'a line break after (header splitting)': '/logout\r\nSet-Cookie: x=1',
    'an encoded slash': '/logout%2f..',
    'a space': '/sign out',
    "the framework's own routes": '/_luxel/logout',
    'too long': `/${'a'.repeat(300)}`,
    'a number': 7,
    'null': null,
  };
  for (const [name, gatewaySignOut] of Object.entries(refused)) {
    assert.throws(() => gateway({ gatewaySignOut }), /"gatewaySignOut" must be/, name);
    assert.equal(isGatewaySignOutPath(gatewaySignOut), false, name);
  }
  for (const value of ['/logout', '/oauth2/sign_out', '/cdn-cgi/access/logout', '/oauth2/logout']) {
    assert.doesNotThrow(() => gateway({ gatewaySignOut: value }), value);
    assert.equal(isGatewaySignOutPath(value), true, value);
  }
  assert.doesNotThrow(() => gateway({ gatewaySignOut: undefined }));
});

/* ── 2. the markup check ────────────────────────────────────────────────────────────────────────── */

const FORM = '<form method="post" action="/_luxel/logout"><button class="button" type="submit" data-zone="logout">Sign out</button></form>';

test('SEC-C15 markup: a form posts to the sign-out route and nowhere else', () => {
  assert.equal(LOGOUT_ACTION, '/_luxel/logout');
  assert.equal(checkMarkup(FORM), null);
  assert.equal(hasLogoutForm(`<main><header>${FORM}</header></main>`), true);
  assert.equal(hasLogoutForm('<main><form novalidate method="post"><button type="submit" data-zone="go">Go</button></form></main>'), false);
  const bad = [
    'https://evil.example/',
    '//evil.example/_luxel/logout',
    'http://127.0.0.1/_luxel/logout',
    'javascript:alert(1)',
    'data:text/html,x',
    '/_luxel/logout?next=https://evil.example',
    '/_luxel/logout#x',
    '/_luxel/logout/',
    '/_luxel/logout/../event',
    '/_luxel/event',
    '_luxel/logout',
    './_luxel/logout',
    '/_LUXEL/logout',
    ' /_luxel/logout',
    '/_luxel/logout ',
    '/dom/login',
    'login',
    '',
  ];
  for (const action of bad) assert.match(checkMarkup(FORM.replace('/_luxel/logout', action)) ?? '', /of "action"/, JSON.stringify(action));
  // A character reference is decoded before the value is checked, in both directions.
  assert.equal(checkMarkup(FORM.replace('/_luxel/logout', '&#x2f;_luxel/logout')), null);
  assert.match(checkMarkup(FORM.replace('/_luxel/logout', '/_luxel/logout&#x3f;x')) ?? '', /of "action"/);
  // The method stays "post"; no other element takes an address; the form carries no hidden field.
  assert.match(checkMarkup(FORM.replace('method="post"', 'method="get"')) ?? '', /of "method"/);
  for (const markup of ['<button formaction="/_luxel/logout">x</button>', '<button action="/_luxel/logout">x</button>', '<div action="/_luxel/logout"></div>', '<a action="/_luxel/logout">x</a>', '<input formaction="/_luxel/logout">', FORM.replace('<button', '<input type="hidden" name="csrf" value="x"><button'), FORM.replace('<form', '<form target="_blank"'), FORM.replace('<form', '<form enctype="text/plain"'), FORM.replace('<button', '<button form="other"')]) {
    assert.match(checkMarkup(markup) ?? '', /./, markup);
  }
});

test('SEC-C15 markup: a form with an address is accepted in the exact shape the compiler writes, and in no other (each refusal with its control)', () => {
  const BUTTON = '<button class="button" type="submit" data-zone="logout">Sign out</button>';
  const OPEN = '<form method="post" action="/_luxel/logout">';
  // Controls: the compiler's output, with and without a class, alone and inside a page.
  for (const ok of [FORM, `${OPEN}<button type="submit" data-zone="logout">Sign out</button></form>`, `<main><header><h1 data-zone="t">Contacts</h1>${FORM}</header></main>`, `${FORM}<form novalidate method="post"><input data-zone="q" data-s="0" name="q" type="text"><button type="submit" data-zone="go" data-s="1" aria-busy="false">Go</button></form>`]) {
    assert.equal(checkMarkup(ok), null, ok);
  }
  const refused = {
    // A native submission without method="post" is a GET that writes the fields into the address.
    'action without method': FORM.replace(' method="post"', ''),
    'method="get"': FORM.replace('method="post"', 'method="get"'),
    'method="POST" (another case)': FORM.replace('method="post"', 'method="POST"'),
    'method="dialog"': FORM.replace('method="post"', 'method="dialog"'),
    'an empty method': FORM.replace('method="post"', 'method=""'),
    'method twice (the first wins: get)': FORM.replace('<form method="post"', '<form method="get" method="post"'),
    'another attribute on the form (novalidate)': FORM.replace('<form', '<form novalidate'),
    'a class on the form': FORM.replace('<form', '<form class="x"'),
    'a zone on the form': FORM.replace('<form', '<form data-zone="f"'),
    'a named text input inside': `${OPEN}<input name="secret" type="text" value="x">${BUTTON}</form>`,
    'a named text input after the button': `${OPEN}${BUTTON}<input name="secret" type="text"></form>`,
    'a filled input zone inside': `${OPEN}<input data-zone="q" data-s="0" name="q" type="text">${BUTTON}</form>`,
    'a password input inside': `${OPEN}<input name="password" type="password">${BUTTON}</form>`,
    'a hidden input inside': `${OPEN}<input type="hidden" name="csrf" value="x">${BUTTON}</form>`,
    'a select inside': `${OPEN}<select name="to"></select>${BUTTON}</form>`,
    'a textarea inside': `${OPEN}<textarea name="note"></textarea>${BUTTON}</form>`,
    'a second button': `${OPEN}${BUTTON}<button type="submit" data-zone="other">Other</button></form>`,
    'a second button of type button': `${OPEN}${BUTTON}<button type="button" data-zone="other">Other</button></form>`,
    'no button': `${OPEN}</form>`,
    'a button that is not a submit': FORM.replace('type="submit"', 'type="button"'),
    'a button without a type': FORM.replace(' type="submit"', ''),
    'a button with a name': FORM.replace('<button', '<button name="next"'),
    'a button with a value': FORM.replace('<button', '<button value="https://evil.example/"'),
    'a button with a name and a value': FORM.replace('<button', '<button name="next" value="x"'),
    'a button with formaction': FORM.replace('<button', '<button formaction="/_luxel/event"'),
    'a button with formmethod': FORM.replace('<button', '<button formmethod="get"'),
    'a button with formenctype': FORM.replace('<button', '<button formenctype="text/plain"'),
    'a button with formtarget': FORM.replace('<button', '<button formtarget="_blank"'),
    'a disabled button': FORM.replace('<button', '<button disabled'),
    'a button that is a slot': FORM.replace('<button', '<button data-s="0"'),
    'a polling button': FORM.replace('<button', '<button hidden data-luxel-poll="1000"'),
    'a button without text': `${OPEN}<button class="button" type="submit" data-zone="logout"></button></form>`,
    'a button with only spaces': `${OPEN}<button type="submit" data-zone="logout">  </button></form>`,
    'an element in the button': `${OPEN}<button type="submit" data-zone="logout"><span>Sign out</span></button></form>`,
    'a link inside the form': `${OPEN}${BUTTON}<a href="login">x</a></form>`,
    'a text beside the button': `${OPEN}Sign out ${BUTTON}</form>`,
    'a space beside the button': `${OPEN} ${BUTTON}</form>`,
    'a wrapper around the button': `${OPEN}<div>${BUTTON}</div></form>`,
    'a label inside': `${OPEN}<label for="x">x</label>${BUTTON}</form>`,
    'an output inside': `${OPEN}<output data-zone="o" data-s="0"></output>${BUTTON}</form>`,
    'a form inside the form': `${OPEN}${OPEN}${BUTTON}</form></form>`,
    'the form inside a form of fields': `<form novalidate method="post"><input name="q" type="text">${FORM}</form>`,
    // Nothing outside joins the form: no element takes a `form` attribute, and the form takes no id.
    'a button outside that names a form': `${FORM}<button type="submit" form="logout" data-zone="x">x</button>`,
    'an input outside that names a form': `${FORM}<input name="secret" type="text" form="logout">`,
    'a select outside that names a form': `${FORM}<select name="to" form="logout"></select>`,
    'an id on the form (a target for form=)': FORM.replace('<form', '<form id="logout"'),
    'a name on the form': FORM.replace('<form', '<form name="logout"'),
  };
  for (const [name, markup] of Object.entries(refused)) {
    assert.match(checkMarkup(markup) ?? '', /./, `${name}: ${markup}`);
    // Whatever the caller says about values: the shape of this form is always checked.
    assert.match(checkMarkup(markup, { values: false }) ?? '', /./, `${name} (values: false): ${markup}`);
    assert.match(checkMarkup(markup, { filled: true }) ?? '', /./, `${name} (filled): ${markup}`);
  }
  // The messages of the shape itself.
  assert.match(checkMarkup(refused['action without method']), /a form with "action" takes exactly method="post" and action="\/_luxel\/logout"/);
  assert.match(checkMarkup(refused['a named text input inside']), /holds exactly one submit button and nothing else/);
  assert.match(checkMarkup(refused['a disabled button']), /takes type="submit", a class and its zone, and nothing else/);
  assert.match(checkMarkup(refused['a button without text']), /holds a text and nothing else/);
  // No element of the allowlists takes `form`, `formaction`, `formmethod`, `formenctype`, `formtarget`, `name` on a button, or `value` on a button.
  for (const tag of ['button', 'input', 'select', 'output', 'label', 'div']) assert.match(checkMarkup(`<${tag} form="x">`) ?? '', /./, tag);
  // The reader of a template (luxel-host at start-up, luxel check) refuses to read an inexact form at all.
  assert.deepEqual(logoutZones(`<main>${FORM}</main>`), ['logout']);
  assert.deepEqual(logoutZones('<main><form novalidate method="post"><button type="submit" data-zone="go">Go</button></form></main>'), []);
  for (const name of ['action without method', 'method="get"', 'a named text input inside', 'a hidden input inside', 'a select inside', 'a second button', 'a button with a name and a value']) {
    assert.throws(() => logoutZones(refused[name]), /a form with "action"|the button of a form with "action"/, name);
    assert.throws(() => hasLogoutForm(refused[name]), /a form with "action"|the button of a form with "action"/, name);
  }
});

/* ── 3. the compiler ────────────────────────────────────────────────────────────────────────────── */

const probe = ({ body, route = 'route: { loginView: login },', imports = "import login from './login.screen.js';" }) => `
import { allow, collection, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Logout, Row, Stack, Text, View } from '@luxel-framework/ui';
${imports}
const s = screen({ state: { title: text(), rows: collection({ key: 'id', fields: { name: text() } }) } });
export default s.define({
  ${route}
  load: s.load(allow(['user']), async (ctx) => ctx.snapshot(1, { title: 'Probe', rows: [] })),
  events: {},
  view: ({ state }) => (
    <View title="Probe" dataClass="internal">
      <Text id="t" bind={state.title} />
      ${body}
    </View>
  ),
});
`;

/** The fixture app with these changes: extra screens by id, and an edit of luxel.config.ts. */
async function buildFixture({ screens = {}, config } = {}) {
  const root = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, root, { recursive: true });
  for (const [id, source] of Object.entries(screens)) writeFileSync(join(root, 'src', 'screens', `${id}.screen.tsx`), source);
  if (config) {
    const file = join(root, 'luxel.config.ts');
    const text = readFileSync(file, 'utf8');
    const changed = config(text);
    assert.notEqual(changed, text, 'the config changed');
    writeFileSync(file, changed);
  }
  return { root, result: await buildProject({ root }) };
}
const errors = (result) => result.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code}: ${d.message}`).join('\n');
const templateOf = (result, id) => {
  const name = [...result.files.keys()].find((f) => new RegExp(`^assets/${id}\\.[0-9a-f]{12}\\.html$`).test(f));
  assert.ok(name, `no template for ${id}: ${[...result.files.keys()].join(', ')}`);
  return result.files.get(name).toString('utf8');
};

test('SEC-C15 compile: <Logout> builds to the form, with nothing but the fixed address, and the build writes the one redirect', async () => {
  const { result } = await buildFixture({ screens: { probe: probe({ body: '<Logout to="login" id="out" className="button">Leave</Logout>' }) } });
  assert.equal(result.ok, true, errors(result));
  assert.match(templateOf(result, 'probe'), /<form method="post" action="\/_luxel\/logout"><button class="button" type="submit" data-zone="out">Leave<\/button><\/form>/);
  // The fixture's own screen names no destination: its loginView.
  assert.match(templateOf(result, 'contacts'), /<form method="post" action="\/_luxel\/logout"><button class="button button--ghost" type="submit" data-zone="logout">Sign out<\/button><\/form>/);
  const config = JSON.parse(result.files.get('luxel.config.json').toString('utf8'));
  assert.equal(config.logout, '/dom/login');
  // The destination is in the server's config only: no public output names it for the form.
  for (const id of ['probe', 'contacts']) assert.doesNotMatch(templateOf(result, id), /login|href|hidden|csrf|token/i, id);
  // A text zone: nothing in the manifest says where the form goes or that it signs out.
  const manifest = JSON.parse(result.files.get('manifests/probe.json').toString('utf8'));
  assert.deepEqual(manifest.zones.find((z) => z.zoneId === 'out'), { zoneId: 'out', kind: 'text', label: 'Leave' });
  // No event of the view: the only one is the read the compiler generates for a load's pending values (ADR-073).
  assert.deepEqual(manifest.events, [{ event: 'luxel.load', fields: [], read: true }]);
});

test('SEC-C15 compile: a destination the build cannot fix does not build (each with its control)', async () => {
  const other = probe({ body: '<Text id="x">Other</Text>' });
  const cases = [
    ['an URL (E011)', { probe: probe({ body: '<Logout to="https://evil.example">x</Logout>' }) }, 'LUXEL-E011', /is not a view id/],
    ['a protocol-relative address (E011)', { probe: probe({ body: '<Logout to="//evil.example">x</Logout>' }) }, 'LUXEL-E011', /is not a view id/],
    ['a path (E011)', { probe: probe({ body: '<Logout to="/dom/login">x</Logout>' }) }, 'LUXEL-E011', /is not a view id/],
    ['a script address (E011)', { probe: probe({ body: '<Logout to="javascript:alert(1)">x</Logout>' }) }, 'LUXEL-E011', /is not a view id/],
    ['an unknown view (E066)', { probe: probe({ body: '<Logout to="nowhere">x</Logout>' }) }, 'LUXEL-E066', /"nowhere" is not a view or page/],
    ['no destination and a loginView that does not exist (E066)', { probe: probe({ body: '<Logout>x</Logout>', route: "route: { loginView: 'nowhere' },", imports: '' }) }, 'LUXEL-E066', /to the view's loginView, "nowhere"/],
    ['two destinations in one app (E066)', { probe: probe({ body: '<Logout to="other">x</Logout>' }), other }, 'LUXEL-E066', /another <Logout> of this app goes to "login"/],
    ['inside a form (E066)', { probe: probe({ body: '<Stack as="form"><Logout to="login">x</Logout></Stack>' }) }, 'LUXEL-E066', /inside a form/],
    ['in an item template (E015)', { probe: probe({ body: '<Collection bind={state.rows} maxItems={5} as="tbody">{(r) => (<Stack as="tr"><Text as="td">{r.name}</Text><Logout to="login">x</Logout></Stack>)}</Collection>' }) }, 'LUXEL-E015', /not allowed in an item template/],
    ['no text (E012)', { probe: probe({ body: '<Logout to="login" />' }) }, 'LUXEL-E012', /needs its text/],
    ['an address attribute (E010)', { probe: probe({ body: '<Logout to="login" action="https://evil.example">x</Logout>' }) }, 'LUXEL-E010', /./],
    ['a function (E001)', { probe: probe({ body: '<Logout to="login" onClick={() => 1}>x</Logout>' }) }, 'LUXEL-E001', /./],
  ];
  for (const [name, screens, code, message] of cases) {
    const { result } = await buildFixture({ screens });
    assert.equal(result.ok, false, `${name}: it built`);
    const hit = result.diagnostics.find((d) => d.code === code && message.test(d.message));
    assert.ok(hit, `${name}: ${errors(result)}`);
    assert.equal(result.files.size, 0, name);
  }
  // A destination the signed-out visitor cannot open: a private view (the host would redirect it to
  // its loginView). Here it is the app's only <Logout> (the fixture's own screen is replaced). The
  // public control is the build below, whose destination is the public sign-in screen.
  const closed = await buildFixture({ screens: { contacts: probe({ body: '<Logout to="other">x</Logout>' }), other } });
  assert.equal(closed.result.ok, false, 'a private destination built');
  assert.ok(closed.result.diagnostics.some((d) => d.code === 'LUXEL-E066' && /<Logout to="other">: "other" is not public, so a visitor who has just signed out cannot open it/.test(d.message)), errors(closed.result));
  assert.equal(closed.result.files.size, 0);
  // Controls: the same screens with the app's one destination, and a second screen with the same one.
  const control = await buildFixture({ screens: { probe: probe({ body: '<Logout to="login">x</Logout>' }), other } });
  assert.equal(control.result.ok, true, errors(control.result));
});

test('SEC-C15 compile: the destination must be served where the answer redirects, and the view where the form exists (E066)', async () => {
  // A second variant that fills no template: a view served there has no form.
  const twoVariants = (c) => c.replace("dom: { renderer: 'dom', projection: 'slots' },", "dom: { renderer: 'dom', projection: 'slots' },\n    plain: { renderer: 'dom' },");
  const unfilled = await buildFixture({ config: twoVariants });
  assert.equal(unfilled.result.ok, false);
  assert.ok(unfilled.result.diagnostics.some((d) => d.code === 'LUXEL-E066' && /does not fill templates \(plain\)/.test(d.message)), errors(unfilled.result));
  // Two variants that fill templates: the answer redirects in the variant of `home` ("dom"), so a
  // destination served only in the other one is refused.
  const twoFilled = (c) => c.replace("dom: { renderer: 'dom', projection: 'slots' },", "dom: { renderer: 'dom', projection: 'slots' },\n    alt: { renderer: 'dom', projection: 'slots' },");
  const side = probe({ body: '<Text id="x">Side</Text>', route: "route: { loginView: login, variants: ['alt'] }," });
  const elsewhere = await buildFixture({ config: twoFilled, screens: { side, probe: probe({ body: '<Logout to="side">x</Logout>' }) } });
  assert.equal(elsewhere.result.ok, false);
  assert.ok(elsewhere.result.diagnostics.some((d) => d.code === 'LUXEL-E066' && /"side" is not served in the variant "dom" \(the variant of home\)/.test(d.message)), errors(elsewhere.result));
  // Control: the same app with the destination every variant serves.
  const control = await buildFixture({ config: twoFilled, screens: { side, probe: probe({ body: '<Logout to="login">x</Logout>' }) } });
  assert.equal(control.result.ok, true, errors(control.result));
  assert.equal(JSON.parse(control.result.files.get('luxel.config.json').toString('utf8')).logout, '/dom/login');
});

/* ── 4. luxel-host with the fixture app ─────────────────────────────────────────────────────────── */

let app;
let host;
let origin;
let store;
const COOKIE = '__Host-luxel_session';
const env = {};

function builtFixture() {
  const dir = mkdtempSync(join(TMP, 'host-'));
  cpSync(FIXTURE, dir, { recursive: true });
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  return dir;
}

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `c15:${Buffer.alloc(32, 15).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  app = builtFixture();
  host = await startHost(join(app, 'luxel.config.json'), 0);
  origin = `http://127.0.0.1:${host.port}`;
  ({ sessionStore: store } = await import(pathToFileURL(join(app, 'server', 'bindings.mjs')).href));
});
after(async () => {
  await host?.close();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** A signed-in session, opened in the store the host reads (as a sign-in does). */
async function signedIn(userId) {
  const record = await store.rotate(null, { userId, roles: ['user'] });
  return { id: record.id, csrf: record.csrfToken, cookie: `${COOKIE}=${record.id}` };
}
const pageOf = (session, view = 'contacts') => send(origin, `/dom/${view}`, { method: 'GET', headers: { Cookie: session.cookie } });
const hostForm = (session, headers = {}, options = {}) => send(origin, options.path ?? '/_luxel/logout', { method: options.method ?? 'POST', body: options.body ?? '', headers: { ...formHeaders(origin), ...(session ? { Cookie: session.cookie } : {}), ...headers } });
const formIn = (html) => /<form method="post" action="[^"]*">.*?<\/form>/.exec(html)?.[0];

test('SEC-C15 host: the template of a view with <Logout> is public, holds no session data and is the same for two users', async () => {
  const alice = await signedIn('u-alice');
  const bob = await signedIn('u-bob');
  const config = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  assert.equal(config.logout, '/dom/login');
  const name = readdirSync(join(app, 'assets')).find((f) => /^contacts\.[0-9a-f]{12}\.html$/.test(f));
  const template = readFileSync(join(app, 'assets', name), 'utf8');
  assert.equal(formIn(template), '<form method="post" action="/_luxel/logout"><button class="button button--ghost" type="submit" data-zone="logout">Sign out</button></form>');
  // The template was built before any session existed, and it is served as a public, immutable file.
  const servedAs = Object.entries(config.assets).find(([, file]) => file.endsWith(name))?.[0];
  assert.ok(servedAs, 'the template is a declared asset');
  // Each user's page: the same form, byte for byte, and nothing of either session inside it.
  const [a, b] = [await pageOf(alice), await pageOf(bob)];
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.headers['cache-control'], 'no-store');
  assert.match(String(a.headers.vary), /Cookie/);
  assert.equal(formIn(a.text), formIn(template));
  assert.equal(formIn(b.text), formIn(template));
  for (const secret of [alice.id, alice.csrf, bob.id, bob.csrf, 'u-alice', 'u-bob']) {
    assert.ok(!template.includes(secret), 'the template holds nothing of a session');
    assert.ok(!formIn(a.text).includes(secret) && !formIn(b.text).includes(secret), 'the form holds nothing of a session');
  }
  assert.ok(!a.text.includes(bob.csrf) && !b.text.includes(alice.csrf), 'no page holds the other session\'s token');
  assert.ok(!a.text.includes(alice.id) && !b.text.includes(bob.id), 'no page holds a session id');
  // The page's policy lets a form post to this origin only.
  assert.match(String(a.headers['content-security-policy']), /form-action 'self'/);
});

test('SEC-C15 host: a post from another origin, a post without the proof, and GET do not end the session; the form\'s post does', async () => {
  const alice = await signedIn('u-alice');
  const bob = await signedIn('u-bob');
  const refusals = [
    ['another site', () => hostForm(alice, { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }), 403],
    ['another site, claiming this origin', () => hostForm(alice, { 'Sec-Fetch-Site': 'cross-site' }), 403],
    ['another Origin beside same-origin metadata', () => hostForm(alice, { Origin: 'https://evil.example' }), 403],
    ['a sibling subdomain', () => hostForm(alice, { 'Sec-Fetch-Site': 'same-site' }), 403],
    ['no Fetch Metadata', () => hostForm(alice, { 'Sec-Fetch-Site': null, 'Sec-Fetch-Mode': null, 'Sec-Fetch-Dest': null, 'Sec-Fetch-User': null }), 403],
    ['no Origin', () => hostForm(alice, { Origin: null }), 403],
    ['a script without the CSRF header', () => send(origin, '/_luxel/logout', { headers: { ...scriptHeaders(origin), Cookie: alice.cookie } }), 403],
    ['a script with another session\'s CSRF header', () => send(origin, '/_luxel/logout', { headers: { ...scriptHeaders(origin), Cookie: alice.cookie, 'X-CSRF-Token': bob.csrf } }), 403],
    ['GET', () => hostForm(alice, {}, { method: 'GET' }), 405],
    ['GET from another site', () => hostForm(alice, { 'Sec-Fetch-Site': 'cross-site', Origin: null }, { method: 'GET' }), 405],
  ];
  for (const [name, run, status] of refusals) {
    const answer = await run();
    assert.equal(answer.status, status, `${name}: ${answer.text}`);
    assert.equal(answer.headers['set-cookie'], undefined, `${name}: no cookie`);
    assert.equal(answer.headers.location, undefined, `${name}: no redirect`);
    assert.equal((await pageOf(alice)).status, 200, `${name}: still signed in`);
    assert.ok(await store.resolve(alice.id), `${name}: the session is in the store`);
  }
  // The form's post, with an attacker's idea of where to go next in every place a request has.
  const evil = 'https://evil.example/';
  const done = await hostForm(alice, { Referer: evil, 'X-Forwarded-Host': 'evil.example' }, { path: `/_luxel/logout?next=${encodeURIComponent(evil)}`, body: `next=${encodeURIComponent(evil)}&to=%2F%2Fevil.example` });
  assert.equal(done.status, 303, done.text);
  assert.equal(done.headers.location, '/dom/login');
  assert.deepEqual(done.headers['set-cookie'], [`${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`]);
  assert.equal(done.headers['clear-site-data'], '"cache"');
  assert.equal(done.headers['cache-control'], 'no-store');
  assert.ok(!JSON.stringify(done.headers).includes('evil'));
  // Afterwards the cookie opens nothing: the page redirects to the sign-in, the state and the script
  // sign-out answer 401, and the store has no such session. The other user is still signed in.
  assert.equal(await store.resolve(alice.id), null);
  const after = await pageOf(alice);
  assert.equal(after.status, 302);
  assert.equal(after.headers.location, '/dom/login');
  assert.equal((await send(origin, '/_luxel/view/contacts', { method: 'GET', headers: { ...scriptHeaders(origin), Cookie: alice.cookie } })).status, 401);
  assert.equal((await send(origin, '/_luxel/logout', { headers: { ...scriptHeaders(origin), Cookie: alice.cookie, 'X-CSRF-Token': alice.csrf } })).status, 401);
  assert.equal((await pageOf(bob)).status, 200, 'another session is untouched');
  // The redirect's page is the sign-in view, served to someone with no session.
  assert.equal((await send(origin, done.headers.location, { method: 'GET' })).status, 200);
});

test('SEC-C15 host: a post from someone signed out or never signed in is harmless', async () => {
  const bob = await signedIn('u-bob');
  const anonymous = await store.createAnonymous();
  for (const [name, session] of Object.entries({ 'no cookie': null, 'an ended session': { cookie: `${COOKIE}=${'x'.repeat(43)}` } })) {
    const answer = await hostForm(session);
    assert.equal(answer.status, 303, name);
    assert.equal(answer.headers.location, '/dom/login', name);
    assert.equal(answer.headers['set-cookie'], undefined, `${name}: no cookie is set or cleared`);
  }
  // An anonymous session (a visitor of a public view) is ended like any other: nothing else changes.
  const answer = await hostForm({ cookie: `${COOKIE}=${anonymous.id}` });
  assert.equal(answer.status, 303);
  assert.equal(await store.resolve(anonymous.id), null);
  assert.equal((await pageOf(bob)).status, 200, 'a signed-in session is untouched by the others\' posts');
  assert.ok(await store.resolve(bob.id));
});

test('SEC-C15 host: a host that cannot answer the form as built does not start', async () => {
  const dir = builtFixture();
  const file = join(dir, 'luxel.config.json');
  const built = readFileSync(file, 'utf8');
  const config = JSON.parse(built);
  assert.equal(config.logout, '/dom/login');
  const startWith = async (change) => {
    const copy = structuredClone(config);
    change(copy);
    writeFileSync(file, JSON.stringify(copy));
    const started = await startHost(file, 0);
    await started.close();
  };
  // B1: the host refuses by code; readHostConfig and buildApp, which it runs, name the rule.
  const S011 = (error) => error.message === 'LUXEL-S011 (config-invalid)';
  for (const logout of ['https://evil.example/', '//evil.example/x', '/dom/nowhere', '/nowhere/login', '/dom/login?next=x', '/dom/login/', 'login', '/dom/../x', '', 7, null, { to: 'login' }]) {
    await assert.rejects(startWith((c) => {
      c.logout = logout;
    }), S011, JSON.stringify(logout));
    assert.throws(() => readHostConfig(file), /"logout" must be "\/<variant>\/<view>"/, JSON.stringify(logout));
  }
  // A view the host serves, but private: the visitor arrives without a session and could not open it.
  assert.equal(config.views.contacts.public, undefined);
  assert.equal(config.views.login.public, true, 'the control below goes to a public view');
  await assert.rejects(startWith((c) => {
    c.logout = '/dom/contacts';
  }), S011);
  assert.throws(() => readHostConfig(file), /"logout" goes to "contacts", which a visitor without a session cannot open/);
  // The template has the form, and the config lost its destination.
  await assert.rejects(startWith((c) => {
    delete c.logout;
  }), (error) => error.message === 'LUXEL-S022 (build-invalid)');
  assert.throws(() => buildApp(readHostConfig(file).config, dir), /view contacts: its template has a sign-out form, but the config declares no "logout" destination/);
  // Control: the config as built starts.
  await startWith(() => {});
});

test('SEC-C15 host: a built template whose sign-out form was changed (no method, a field inside) stops the host', async () => {
  const exact = '<form method="post" action="/_luxel/logout"><button class="button button--ghost" type="submit" data-zone="logout">Sign out</button></form>';
  for (const [name, changed] of Object.entries({
    'no method': exact.replace(' method="post"', ''),
    'a named input inside': exact.replace('<button', '<input name="secret" type="text"><button'),
    'a button with a value': exact.replace('<button', '<button name="next" value="x"'),
  })) {
    const dir = builtFixture();
    const assets = join(dir, 'assets');
    const template = readdirSync(assets).find((f) => /^contacts\.[0-9a-f]{12}\.html$/.test(f));
    const html = readFileSync(join(assets, template), 'utf8');
    assert.ok(html.includes(exact), 'the built template has the exact form');
    writeFileSync(join(assets, template), html.replace(exact, changed));
    // A host that starts by mistake is closed, so a failure here reports instead of hanging.
    const start = async () => {
      const started = await startHost(join(dir, 'luxel.config.json'), 0);
      await started.close();
    };
    await assert.rejects(start(), (error) => error.message === 'LUXEL-S022 (build-invalid)', name);
    // luxel check refuses the same build.
    assert.ok(checkProject({ dir }).diagnostics.some((d) => d.code === 'LUXEL-E022' && /structural markup check/.test(d.message)), name);
  }
});

test('SEC-C15 policy: <Logout> is its own component for policies.allowedComponents (LUXEL-E035): listed it is allowed, left out it is refused', () => {
  const dir = builtFixture();
  const file = join(dir, 'luxel.config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  const withPolicy = (allowedComponents) => {
    const copy = structuredClone(config);
    if (allowedComponents === undefined) delete copy.policies.allowedComponents;
    else copy.policies.allowedComponents = allowedComponents;
    writeFileSync(file, JSON.stringify(copy));
    return checkProject({ dir }).diagnostics.filter((d) => d.code === 'LUXEL-E035');
  };
  // As built: the fixture's policy lists Logout.
  assert.ok(config.policies.allowedComponents.includes('Logout'));
  assert.deepEqual(withPolicy(config.policies.allowedComponents), []);
  // A policy that allows Text (and everything else the app uses) but not Logout refuses the view that has one.
  const without = withPolicy(config.policies.allowedComponents.filter((c) => c !== 'Logout'));
  assert.equal(without.length, 1, JSON.stringify(without));
  assert.match(without[0].message, /View "contacts" uses Logout \(zone "logout"\), which the policy does not allow\./);
  // The sign-out zone is not counted as the Text its manifest zone is: a policy with Logout and without Text
  // refuses the texts and not the sign-out button.
  const noText = withPolicy(config.policies.allowedComponents.filter((c) => c !== 'Text'));
  assert.ok(noText.length > 0 && noText.every((d) => / uses Text /.test(d.message) && !/zone "logout"/.test(d.message)), JSON.stringify(noText.map((d) => d.message)));
  // Default: without allowedComponents every component is allowed, <Logout> included.
  assert.deepEqual(withPolicy(undefined), []);
});

test('S1 review round 6 (gateway identity): while sessions are frozen (a key set outage), a sign-out answers 503 and ends nothing; control: thawed, it ends the session', async () => {
  let frozen = true;
  const g = await listen(gateway({ sessionsFrozen: () => frozen }));
  try {
    ended = [];
    const viaForm = await send(g.origin, '/_luxel/logout', { headers: { ...formHeaders(g.origin), Cookie: 'sid=alice' } });
    assert.equal(viaForm.status, 503, `the form: ${viaForm.text}`);
    const viaScript = await send(g.origin, '/_luxel/logout', { headers: { ...scriptHeaders(g.origin), Cookie: 'sid=alice', 'X-CSRF-Token': SESSIONS.alice.csrfToken } });
    assert.equal(viaScript.status, 503, `the script: ${viaScript.text}`);
    assert.deepEqual(ended, [], 'no session ended');
    assert.equal(viaForm.headers['set-cookie'], undefined);
    assert.equal(viaScript.headers['set-cookie'], undefined);
    frozen = false;
    const thawed = await send(g.origin, '/_luxel/logout', { headers: { ...formHeaders(g.origin), Cookie: 'sid=alice' } });
    assert.equal(thawed.status, 303);
    assert.deepEqual(ended, ['u-alice'], 'control: ended once thawed');
  } finally {
    stop(g.server);
    ended = [];
  }
});

test('S1 review round 8 (gateway identity): a sign-out whose credential no longer holds (sessionLive false) answers 401 and ends nothing; control: it ends the session', async () => {
  let live = false;
  const g = await listen(gateway({ sessionLive: async () => live }));
  try {
    ended = [];
    const viaForm = await send(g.origin, '/_luxel/logout', { headers: { ...formHeaders(g.origin), Cookie: 'sid=alice' } });
    assert.equal(viaForm.status, 401, viaForm.text);
    const viaScript = await send(g.origin, '/_luxel/logout', { headers: { ...scriptHeaders(g.origin), Cookie: 'sid=alice', 'X-CSRF-Token': SESSIONS.alice.csrfToken } });
    assert.equal(viaScript.status, 401, viaScript.text);
    assert.deepEqual(ended, [], 'no session ended by this request');
    live = true;
    assert.equal((await send(g.origin, '/_luxel/logout', { headers: { ...formHeaders(g.origin), Cookie: 'sid=alice' } })).status, 303);
    assert.deepEqual(ended, ['u-alice'], 'control');
  } finally {
    stop(g.server);
    ended = [];
  }
});

test('S1 review round 9 (gateway identity): a visitor session whose open outlives the start of an outage is closed again and not handed out', async () => {
  let frozen = false;
  let openedId = '';
  const closed = [];
  const view = { viewId: 'pub', public: true, load: async () => ({ stateVersion: 0, zones: {} }), handleEvent: async () => ({ ok: false, code: 'VALIDATION', message: 'x', recovery: 'none' }) };
  const g = gateway({
    views: [view],
    sessionsFrozen: () => frozen,
    // S1l (ADR-065 §17): the session opens under the id the gateway chose (as luxel-host's starter does).
    startSession: async (options) => {
      frozen = true; // the outage begins while the store opens the session
      openedId = options?.id ?? 'n'.repeat(43);
      return { session: { id: openedId, userId: null, csrfToken: 'csrf-new-0123456789' }, setCookie: 'sid=new' };
    },
    endSession: async (session) => {
      closed.push(session.id);
      return 'sid=; Max-Age=0';
    },
    // ADR-065 §24 (M-OPEN): a visitor open under the identity hooks is provisional and confirmed when delivered.
    confirmSession: async () => true,
  });
  assert.deepEqual(await g.pageSession(undefined, ['pub'], null, '127.0.0.1'), { unavailable: true });
  assert.deepEqual(closed, [openedId], 'the session opened meanwhile is closed');
  frozen = false;
  // S1k (ADR-065 §16): the session opens under the id the gateway chose (as luxel-host's starter does).
  const g2 = gateway({ views: [view], sessionsFrozen: () => false, confirmSession: async () => true, startSession: async (options) => ({ session: { id: options?.id ?? 'm'.repeat(43), userId: null, csrfToken: 'c' }, setCookie: 'sid=ok' }) });
  const ok = await g2.pageSession(undefined, ['pub'], null, '127.0.0.1');
  assert.equal(ok?.setCookie, 'sid=ok', 'control: handed out when no outage began');
});
