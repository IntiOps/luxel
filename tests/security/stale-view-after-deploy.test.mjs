// A page that is open while a new build is deployed, and whose view changed in that build.
//
// What the documents promise for a page of an older build: its view token stops verifying, the answer is
// TOKEN_INVALID with recovery "refresh", and the page reads its state again
// (specs/VSA-0001-core.md §7: `TOKEN_INVALID` 403 refresh, "version mismatch"; docs/adr/ADR-007-viewtoken-v2.md
// decision 2: "A redeploy with a new manifest invalidates the old tokens, which leads to TOKEN_INVALID and then a
// refresh"; docs/adr/ADR-048-provenance.md, Consequences: "Open pages reload their state once").
//
// The gateway reads a request's input against the manifest of the build that is running. Until 0.6.0 it did so
// before it looked at the token, so when the deploy changed the shape of the event the page sends, the old page's
// request was refused by the grammar: VALIDATION with recovery "none", and the page never learnt that it was
// stale. Since 0.6.0 a request whose token does not verify gets the token's answer, whatever its input is.
//
// The scenario, at the host level (the real luxel-host over paired streams, no socket, as p02-stale-view.test.mjs):
//   build A: the create-luxel template. A person signs in and opens the contacts page (state, view token, CSRF).
//   deploy:  host A is closed and host B starts from build B, with the same view keys and the same sessions
//            (one session map for both builds, as a PostgreSQL session store gives a real deployment).
//   event:   the page, still open, sends "add" encoded by the shipped encoder with ITS manifest (build A) and
//            ITS token (build A), as the runtime does (packages/runtime/src/transport/http.ts).
// Build B is a separate directory: every module of the new build is loaded fresh, as a new process would.
//
// The cases: the view changed in the deploy (its "add" form gained a field); the control, where the deploy
// changed another view only (the contacts manifest is byte-identical, the build digest is not); the sign-in
// form, which is a static view with a form token, changed in the deploy; and what did NOT change: a request with
// a token that verifies and an input the manifest refuses, one with no token, and one whose token is not a token.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Server } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { sendHttp } from '../helpers/http-streams.mjs';
import { CLI, templateApp } from '../helpers/template-app.mjs';

const origin = 'http://localhost';
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const CONTACTS = 'src/screens/contacts.screen.tsx';
const LOGIN = 'src/screens/login.screen.tsx';

function edit(dir, file, before, after) {
  const source = readFileSync(join(dir, file), 'utf8');
  assert.ok(source.includes(before), `fixture edit in ${file}: ${before}`);
  writeFileSync(join(dir, file), source.replace(before, after));
}

/** The template with `changes` applied, built. Its sessions live in a map both builds share. */
function build(t, changes = []) {
  const app = templateApp({ build: false });
  t.after(() => app.remove());
  edit(app.dir, 'server/bindings.mjs', 'createMemorySessionStore()', 'createMemorySessionStore({ map: (globalThis.__staleViewAfterDeploySessions ??= new Map()) })');
  for (const [file, before, after] of changes) edit(app.dir, file, before, after);
  const result = spawnSync(process.execPath, [CLI, 'build'], { cwd: app.dir, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const file = (path) => readFileSync(join(app.dir, path), 'utf8');
  return { config: join(app.dir, 'luxel.config.json'), manifest: (view) => JSON.parse(file(`manifests/${view}.json`)), file };
}

async function start(t, config) {
  let server;
  const listen = t.mock.method(Server.prototype, 'listen', function (_port, ready) {
    server = this;
    ready();
    return this;
  });
  try {
    return { host: await startHost(config, 0), server };
  } finally {
    listen.mock.restore();
  }
}

const request = (server, path, headers = {}, body) => sendHttp(server, path, { headers: { ...meta, ...headers }, body });

/** Signs the demo user in on `server` and opens the contacts page: what the open page holds. */
async function openPage(server, manifests) {
  const form = await request(server, '/_luxel/view/login');
  assert.equal(form.status, 200, form.text);
  const { viewToken, stateVersion } = JSON.parse(form.text);
  const signedIn = await request(server, '/_luxel/event', { Origin: origin, 'Content-Type': 'application/json', Avt: viewToken },
    encodeEventRequest(manifests('login'), { event: 'sign.in', stateVersion, payload: { username: 'demo', password: 'demo-password' } }));
  assert.equal(signedIn.status, 200, signedIn.text);
  const cookie = [signedIn.headers['set-cookie']].flat()[0].split(';')[0];
  const state = await request(server, '/_luxel/view/contacts', { Cookie: cookie });
  assert.equal(state.status, 200, state.text);
  return { manifest: manifests('contacts'), state: JSON.parse(state.text), cookie, csrf: state.headers['x-luxel-csrf'] };
}

/**
 * The event the open page sends: its own manifest, its own token, the shipped encoder. `token` replaces the
 * token (null: the request carries no `Avt` header); the answer's text is returned too.
 */
async function pageSendsAdd(server, page, { token = page.state.viewToken, manifest = page.manifest, payload = { name: 'Ada Lovelace', email: 'ada@example.com' } } = {}) {
  const body = encodeEventRequest(manifest, {
    event: 'add',
    eventId: randomBytes(16).toString('base64url'),
    stateVersion: page.state.stateVersion,
    payload,
  });
  const response = await request(server, '/_luxel/event', {
    Origin: origin, Cookie: page.cookie, ...(token === null ? {} : { Avt: token }), 'X-CSRF-Token': page.csrf, 'Content-Type': 'application/json',
  }, body);
  const json = JSON.parse(response.text);
  return { status: response.status, code: json.e, recovery: json.r, text: json.m };
}
const answerOf = ({ status, code, recovery }) => ({ status, code, recovery });

async function deployWhileThePageIsOpen(t, changes) {
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = `deploy:${Buffer.alloc(32, 77).toString('base64')}`;
  const a = build(t);
  const b = build(t, changes);

  const first = await start(t, a.config);
  let closed = false;
  t.after(() => (closed ? undefined : first.host.close()));
  const page = await openPage(first.server, a.manifest);
  // Before the deploy the page works: its event is accepted by its own build.
  assert.deepEqual(answerOf(await pageSendsAdd(first.server, page)), { status: 200, code: undefined, recovery: undefined });

  // The deploy.
  await first.host.close();
  closed = true;
  const second = await start(t, b.config);
  t.after(() => second.host.close());

  const answer = answerOf(await pageSendsAdd(second.server, page));
  // The person's session survived the deploy (so the answer above is about the page, not about the session):
  // the refresh the page would do is served by the new build.
  const refreshed = await request(second.server, '/_luxel/view/contacts', { Cookie: page.cookie });
  assert.equal(refreshed.status, 200, refreshed.text);
  assert.equal(refreshed.headers['x-luxel-csrf'], page.csrf);
  const state = JSON.parse(refreshed.text);
  assert.notEqual(state.viewToken, page.state.viewToken);
  return { a, b, answer, server: second.server, page, refreshed: { ...page, state } };
}

const STALE_PAGE = { status: 403, code: 'TOKEN_INVALID', recovery: 'refresh' };

test('an open page whose view changed in a deploy is told TOKEN_INVALID with recovery refresh', async (t) => {
  const { a, b, answer } = await deployWhileThePageIsOpen(t, [
    // The deploy adds a field to the form of "add".
    [CONTACTS, 'email: input({ maxLength: 254, required: true }) }', 'email: input({ maxLength: 254, required: true }), phone: input({ maxLength: 30 }) }'],
    [CONTACTS, '<Field for={events.add.inputs.email} label="Email" autoComplete="off" />', '<Field for={events.add.inputs.email} label="Email" autoComplete="off" />\n          <Field for={events.add.inputs.phone} label="Phone" autoComplete="off" />'],
  ]);
  const fields = (app) => app.manifest('contacts').events.find((event) => event.event === 'add').fields.map((field) => field.name);
  assert.deepEqual(fields(a), ['name', 'email']);
  assert.deepEqual(fields(b), ['name', 'email', 'phone']);
  assert.deepEqual(answer, STALE_PAGE);
});

test('control: an open page whose view did not change in a deploy is told TOKEN_INVALID with recovery refresh', async (t) => {
  const { a, b, answer } = await deployWhileThePageIsOpen(t, [
    // The deploy changes one text of another view (as the other build of provenance.test.mjs).
    [LOGIN, '<Text id="title" as="h1">Sign in</Text>', '<Text id="title" as="h1">Log in</Text>'],
  ]);
  assert.equal(b.file('manifests/contacts.json'), a.file('manifests/contacts.json'));
  assert.notEqual(b.file('manifests/login.json'), a.file('manifests/login.json'));
  assert.deepEqual(answer, STALE_PAGE);
});

const FIELD_ADDED = [
  [CONTACTS, 'email: input({ maxLength: 254, required: true }) }', 'email: input({ maxLength: 254, required: true }), phone: input({ maxLength: 30 }) }'],
  [CONTACTS, '<Field for={events.add.inputs.email} label="Email" autoComplete="off" />', '<Field for={events.add.inputs.email} label="Email" autoComplete="off" />\n          <Field for={events.add.inputs.phone} label="Phone" autoComplete="off" />'],
];
const BAD_INPUT = { status: 400, code: 'VALIDATION', recovery: 'none', text: 'Mensaje inválido ($[5]).' };
const NO_TOKEN = { status: 400, code: 'VALIDATION', recovery: 'none', text: 'Mensaje inválido (Avt).' };

test('unchanged: a token that verifies and an input the new manifest refuses is VALIDATION with recovery none; so the page that read its state again and sends the old form is refused until it is loaded again', async (t) => {
  const { b, server, refreshed } = await deployWhileThePageIsOpen(t, FIELD_ADDED);
  // The page after its refresh: the new build's token, and still the manifest it was loaded with.
  assert.deepEqual(await pageSendsAdd(server, refreshed), BAD_INPUT);
  assert.deepEqual(await pageSendsAdd(server, refreshed), BAD_INPUT, 'and again: nothing about the token changed');
  // The same token with the new build's manifest (the page loaded again): accepted.
  assert.deepEqual(answerOf(await pageSendsAdd(server, refreshed, { manifest: b.manifest('contacts'), payload: { name: 'Ada Lovelace', email: 'ada@example.com', phone: '' } })), { status: 200, code: undefined, recovery: undefined });
});

test('unchanged: a request with no token, or with a value that is not a token, is VALIDATION about the token, with the old form and with the new one', async (t) => {
  const { b, server, refreshed } = await deployWhileThePageIsOpen(t, FIELD_ADDED);
  const current = { manifest: b.manifest('contacts'), payload: { name: 'Ada Lovelace', email: 'ada@example.com', phone: '' } };
  // Not a token for the wire: absent, empty, too short, a character outside the token alphabet, two values.
  for (const token of [null, '', 'v2.short', `${refreshed.state.viewToken}, ${refreshed.state.viewToken}`, 'not a token at all!']) {
    // The old form (an input the new manifest refuses) and the new form: the same answer, about the token only.
    assert.deepEqual(await pageSendsAdd(server, refreshed, { token }), NO_TOKEN, `the old form with ${JSON.stringify(token)}`);
    assert.deepEqual(await pageSendsAdd(server, refreshed, { token, ...current }), NO_TOKEN, `the new form with ${JSON.stringify(token)}`);
  }
  // Nothing above was accepted: the token the page holds after its refresh still works.
  assert.deepEqual(answerOf(await pageSendsAdd(server, refreshed, current)), { status: 200, code: undefined, recovery: undefined });
});

test('a token that does not verify is the token\'s answer, the same with the old form and with the new one', async (t) => {
  const { b, server, page, refreshed } = await deployWhileThePageIsOpen(t, FIELD_ADDED);
  const current = { manifest: b.manifest('contacts'), payload: { name: 'Ada Lovelace', email: 'ada@example.com', phone: '' } };
  const forged = `${page.state.viewToken.slice(0, -1)}${page.state.viewToken.endsWith('A') ? 'B' : 'A'}`;
  for (const token of [page.state.viewToken, forged, 'x'.repeat(40), `v2.nokey.${'a'.repeat(6)}.${'b'.repeat(6)}.${'C'.repeat(22)}`]) {
    assert.deepEqual(answerOf(await pageSendsAdd(server, refreshed, { token })), STALE_PAGE, `the old form with ${token.slice(0, 12)}…`);
    assert.deepEqual(answerOf(await pageSendsAdd(server, refreshed, { token, ...current })), STALE_PAGE, `the new form with ${token.slice(0, 12)}…`);
  }
  // Nothing above was accepted: the token the page holds after its refresh still works.
  assert.deepEqual(answerOf(await pageSendsAdd(server, refreshed, current)), { status: 200, code: undefined, recovery: undefined });
});

test('an open sign-in page whose form changed in a deploy is told TOKEN_INVALID with recovery refresh; its token was not spent on the build that issued it', async (t) => {
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = `deploy:${Buffer.alloc(32, 77).toString('base64')}`;
  const a = build(t);
  // The deploy adds a field to the sign-in form (a static view: its token is a form token, bound to no session).
  const b = build(t, [
    [LOGIN, "password: input({ type: 'password', maxLength: 128, required: true }) }", "password: input({ type: 'password', maxLength: 128, required: true }), code: input({ maxLength: 8 }) }"],
    [LOGIN, '<Field for={events.signIn.inputs.password} label="Password" autoComplete="current-password" />', '<Field for={events.signIn.inputs.password} label="Password" autoComplete="current-password" />\n          <Field for={events.signIn.inputs.code} label="Code" autoComplete="off" />'],
  ]);
  const fields = (app) => app.manifest('login').events.find((event) => event.event === 'sign.in').fields.map((field) => field.name);
  assert.deepEqual(fields(a), ['username', 'password']);
  assert.deepEqual(fields(b), ['username', 'password', 'code']);
  const signIn = async (server, manifest, token, payload) => {
    const response = await request(server, '/_luxel/event', { Origin: origin, 'Content-Type': 'application/json', ...(token === null ? {} : { Avt: token }) },
      encodeEventRequest(manifest, { event: 'sign.in', stateVersion: 0, payload }));
    const json = JSON.parse(response.text);
    return { status: response.status, code: json.e, recovery: json.r };
  };
  const old = { username: 'demo', password: 'demo-password' };

  const first = await start(t, a.config);
  let closed = false;
  t.after(() => (closed ? undefined : first.host.close()));
  // The sign-in page, open on build A.
  const form = JSON.parse((await request(first.server, '/_luxel/view/login')).text);
  await first.host.close();
  closed = true;
  const second = await start(t, b.config);
  t.after(() => second.host.close());

  assert.deepEqual(await signIn(second.server, a.manifest('login'), form.viewToken, old), STALE_PAGE);
  // Unchanged: a form token of the new build with the old form is the input's refusal, and it spends nothing:
  // the same token then signs in with the new form.
  const fresh = JSON.parse((await request(second.server, '/_luxel/view/login')).text).viewToken;
  assert.notEqual(fresh, form.viewToken);
  assert.deepEqual(await signIn(second.server, a.manifest('login'), fresh, old), { status: 400, code: 'VALIDATION', recovery: 'none' });
  // Unchanged: no token, or a value that is not one.
  for (const token of [null, '', 'f1.short']) assert.deepEqual(await signIn(second.server, a.manifest('login'), token, old), { status: 400, code: 'VALIDATION', recovery: 'none' }, JSON.stringify(token));
  assert.equal((await signIn(second.server, b.manifest('login'), fresh, { ...old, code: '' })).status, 200, 'the token refused with the old form was not spent');
});
