import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { Server } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createGateway, loadViews, startHost, buildApp, readHostConfig, parseViewKeys, readSessionCookie } from '@luxel-framework/gateway';
import { checkSurface, projectSurface } from '@luxel-framework/check';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { Context } from '@luxel-framework/runtime';
import { sendHttp } from '../helpers/http-streams.mjs';
import { classicApp, CLI, ROOT, templateApp } from '../helpers/template-app.mjs';

const FIXTURE = join(ROOT, 'tests', 'fixtures', 'p02-stale-view');
const USER = 'u-demo';
const STALE = { e: 'STALE_VIEW', m: 'This page is out of date. Reload the page.', r: 'none' };
const origin = 'http://localhost';
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const key = `p02:${Buffer.alloc(32, 52).toString('base64')}`;
const newId = () => randomBytes(16).toString('base64url');

let app, host, server, data, cookie;
const configPath = () => join(app.dir, 'luxel.config.json');
const read = (dir, file) => readFileSync(join(dir, file), 'utf8');
function edit(dir, file, before, after) {
  const source = read(dir, file);
  assert.ok(source.includes(before), `fixture edit in ${file}: ${before}`);
  writeFileSync(join(dir, file), source.replace(before, after));
}
function cli(dir, command) {
  const result = spawnSync(process.execPath, [CLI, command], { cwd: dir, encoding: 'utf8' });
  assert.ifError(result.error);
  return { status: result.status, output: result.stdout + result.stderr };
}

function fixture({ surface = false } = {}) {
  const result = templateApp({ build: false });
  cpSync(join(FIXTURE, 'src'), join(result.dir, 'src'), { recursive: true });
  cpSync(join(FIXTURE, 'server'), join(result.dir, 'server'), { recursive: true });
  edit(result.dir, 'server/bindings.mjs', 'export const scopes = {', 'export const scopes = {\n  pick: async (_tx, session, ids) => ownedPicks(session.userId, ids),');
  const bindings = join(result.dir, 'server', 'bindings.mjs');
  const source = readFileSync(bindings, 'utf8');
  writeFileSync(bindings, `import { owned as ownedPicks } from './p02.mjs';\n${source}`);
  edit(result.dir, 'luxel.config.ts', 'defineConfig({', 'defineConfig({ views: { pollfill: { path: "/pollfill", loginView: "login", pollMs: 1000 } },');
  edit(result.dir, 'luxel.config.ts', '  server: {', '  server: { contract: "server/contract.ts", events: "server/events.ts",');
  if (surface) {
    edit(result.dir, 'luxel.config.ts', 'defineConfig({', 'defineConfig({ surfaces: { checked: { title: "Checked", contract: "surface-base", loginView: "login" } }, views: { "surface-base": { loginView: "login" } },');
    edit(result.dir, 'luxel.config.ts', '}, views: { pollfill:', ', pollfill:');
    edit(result.dir, 'luxel.config.ts', "allowedComponents: ['Text'", "allowedComponents: ['List', 'Text'");
    writeFileSync(bindings, `${readFileSync(bindings, 'utf8')}
      export const records = new Map();
      export const surfaceStore = {
        async put(entry, owner) { records.set(entry.viewId, { entry, owner }); },
        async get(id, owner) { const existing = records.get(id); return existing?.owner === owner ? existing.entry : null; },
      };
      export const surfaces = { async checked(_session, { params }) {
        const components = [{ type: 'List', id: 'rows', bind: 'rows', maxItems: 1, event: 'surface.mark', label: 'Mark' }];
        if (!params.has('without-status')) {
          components[0].status = 'result';
          components.push({ type: 'Status', id: 'result' });
        }
        return { surface: 'checked', contract: 'surface-base', title: 'Checked', dataClass: 'internal', components };
      } };
    `);
  }
  return result;
}
const manifest = (view) => JSON.parse(read(app.dir, `manifests/${view}.json`));
const eventIndex = (view, name) => manifest(view).events.findIndex((event) => event.event === name);
const request = (path, headers = {}, body) => sendHttp(server, path, { headers: { ...meta, ...headers }, body });

async function signIn(listener = server, loginManifest = manifest('login')) {
  const send = (path, headers = {}, body) => sendHttp(listener, path, { headers: { ...meta, ...headers }, body });
  const initial = await send('/_luxel/view/login');
  assert.equal(initial.status, 200, initial.text);
  const form = JSON.parse(initial.text);
  const response = await send('/_luxel/event', { Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken },
    JSON.stringify([PROTOCOL_VERSION, 'login', loginManifest.events.findIndex((event) => event.event === 'sign.in'), form.stateVersion, ['demo', 'demo-password']]));
  assert.equal(response.status, 200, response.text);
  return [response.headers['set-cookie']].flat()[0].split(';')[0];
}
async function start(t, file) {
  let listener;
  const listen = t.mock.method(Server.prototype, 'listen', function (_port, ready) {
    listener = this;
    ready();
    return this;
  });
  try {
    return { host: await startHost(file, 0), server: listener };
  } finally {
    listen.mock.restore();
  }
}
test.before(async (t) => {
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = key;
  app = fixture();
  const built = cli(app.dir, 'build');
  assert.equal(built.status, 0, built.output);
  ({ host, server } = await start(t, configPath()));
  data = await import(pathToFileURL(join(app.dir, 'server', 'p02.mjs')).href);
  cookie = await signIn();
});
test.after(async () => {
  await host?.close();
  app?.remove();
});

const names = () => data.list(USER).map((record) => record.name);
const reset = () => data.scenario(USER, [['ca', 'Alpha'], ['cb', 'Bravo']]);
async function tab(view, session = cookie) {
  const response = await request(`/_luxel/view/${view}`, { Cookie: session });
  assert.equal(response.status, 200, response.text);
  return { ...JSON.parse(response.text), cookie: session, csrf: response.headers['x-luxel-csrf'] };
}
async function send(state, event, { param, eventId = newId(), seen = state.stateVersion } = {}) {
  const index = eventIndex(state.viewId, event);
  assert.ok(index >= 0, event);
  const eventInfo = manifest(state.viewId).events[index];
  const body = JSON.stringify([PROTOCOL_VERSION, state.viewId, index, ...(eventInfo.read ? [] : [eventId]), seen, [], ...(param === undefined ? [] : [param])]);
  const response = await request('/_luxel/event', {
    Origin: origin, Cookie: state.cookie, Avt: state.viewToken, 'X-CSRF-Token': state.csrf, 'Content-Type': 'application/json',
  }, body);
  return { ...response, json: JSON.parse(response.text), body };
}
async function open(param, picker = undefined) {
  const response = await send(picker ?? await tab('pick'), 'open', { param });
  assert.equal(response.status, 200, response.text);
  return response;
}
function stale(answer) {
  assert.equal(answer.status, 409, answer.text);
  assert.deepEqual(answer.json, STALE);
}

test('T1: same-session tabs keep their original keys at the same state version', async () => {
  reset();
  await open('ca');
  const alpha = await tab('detail');
  const keyOnAlpha = alpha.zones.rows.items[0].key;
  await open('cb');
  const bravo = await tab('detail');
  assert.equal(alpha.stateVersion, bravo.stateVersion);
  assert.equal(bravo.zones.rows.items[0].key, 'cb');
  stale(await send(alpha, 'mark', { param: keyOnAlpha }));
  assert.equal(data.counters.mark, 0);
  assert.deepEqual(names(), ['Alpha', 'Bravo']);
  assert.equal((await send(bravo, 'mark', { param: 'cb' })).status, 200);
  assert.deepEqual(names(), ['Alpha', 'Bravo [marked]']);
});

test('T2: stale target takes precedence; a matching target still checks the version', async () => {
  reset();
  await open('ca');
  const old = await tab('detail');
  await open('cb');
  data.advanceVersion(USER);
  const current = await tab('detail');
  assert.notEqual(current.stateVersion, old.stateVersion);
  stale(await send(old, 'mark', { param: 'ca' }));
  const conflict = await send(old, 'mark', { param: 'cb' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.e, 'STATE_CONFLICT');
  assert.equal(conflict.json.r, 'refresh');
  assert.deepEqual(names(), ['Alpha', 'Bravo']);
  assert.equal((await send(current, 'mark', { param: 'cb' })).status, 200);
});

test('T4: a stale selection does not redirect an absolute select', async () => {
  reset();
  data.select(USER, 'ca');
  const picker = await tab('pick');
  // A different view can change the selection without touching the picker's resource version.
  data.select(USER, 'cb');
  await open('ca', picker);
  const alpha = await tab('detail');
  assert.equal(alpha.zones.rows.items[0].key, 'ca');
  assert.equal((await send(alpha, 'mark', { param: 'ca' })).status, 200);
  assert.deepEqual(names(), ['Alpha [marked]', 'Bravo']);
});

const detailFile = 'src/screens/detail.screen.tsx';
const detailSubject = "  subject: { kind: 'pick', resolve: resolveSelection },\n";
const checkedSpec = "target: 'subject', param: ref('pick')";
for (const [label, file, before, after, code] of [
  ['missing screen subject', detailFile, detailSubject, '', 'E076'],
  ['missing legacy subject', 'server/contract.ts', "    subject: { kind: 'pick' },\n", '', 'E076'],
  ['missing resolver on screen', detailFile, 'resolve: resolveSelection', 'resolve: undefined', 'E076'],
  ['missing write target', detailFile, "target: 'subject', ", '', 'E075'],
  ['wrong ref kind', detailFile, checkedSpec, "target: 'subject', param: ref('other')", 'E075'],
  ['wrong legacy ref kind', 'server/contract.ts', "'poll.mark': allow(['user'], { target: 'subject', refs: { param: 'pick' } })", "'poll.mark': allow(['user'], { target: 'subject', refs: { param: 'other' } })", 'E075'],
  ['local ref', detailFile, checkedSpec, "target: 'subject', param: ref('local')", 'E075'],
  ['missing item status', detailFile, 'param={contact.id} status="result"', 'param={contact.id}', 'E074'],
  ['polling write', 'server/contract.ts', "'poll.look': allow(['user'], { effect: 'read' })", "'poll.look': allow(['user'], { target: 'own' })", 'E075'],
]) {
  test(`T5: ${label}`, (t) => {
    const project = fixture();
    t.after(project.remove);
    edit(project.dir, file, before, after);
    const built = cli(project.dir, 'build');
    assert.notEqual(built.status, 0, built.output);
    assert.match(built.output, new RegExp(`LUXEL-${code}`));
  });
}
for (const [mode, dispatch] of [
  ['ordinary form (including Enter)', '<Stack as="form"><Action id="mark" event={events.mark} status="result">Mark</Action></Stack>'],
  ['poll', '<Action id="mark" event={events.mark} poll>Mark</Action>'],
]) {
  test(`T5: ${mode} cannot dispatch a subject write`, (t) => {
    const project = fixture();
    t.after(project.remove);
    const file = join(project.dir, detailFile);
    const source = readFileSync(file, 'utf8')
      .replace(checkedSpec, "target: 'subject'")
      .replace(/<Collection bind=\{state.rows\}[\s\S]*?<\/Collection>/, dispatch)
      .replace("path: '/detail', loginView: login", "path: '/detail', loginView: login, pollMs: 1000");
    writeFileSync(file, source);
    const built = cli(project.dir, 'build');
    assert.notEqual(built.status, 0, built.output);
    assert.match(built.output, /LUXEL-E075/);
  });
}

test('T5: the static form path cannot be used for a checked write', (t) => {
  const project = fixture();
  t.after(project.remove);
  const file = 'src/screens/static-probe.screen.tsx';
  writeFileSync(join(project.dir, file), `
    import { anyone, screen } from '@luxel-framework/server/screen';
    import { Action, Stack, Status, View } from '@luxel-framework/ui';
    const s = screen({ state: {} });
    export default s.define({
      route: { path: '/static-probe' }, load: s.staticLoad(), subject: 'none', lockScope: 'view',
      events: { save: s.event({ policy: anyone(), target: 'subject' }, async (_input, ctx) => ctx.version(1)) },
      view: ({ events }) => <View title="Static form" dataClass="public">
        <Stack as="form"><Action id="save" event={events.save} status="result">Save</Action></Stack>
        <Status id="result" />
      </View>,
    });
  `);
  let built = cli(project.dir, 'build');
  assert.notEqual(built.status, 0, built.output);
  assert.match(built.output, /LUXEL-E075/);
  edit(project.dir, file, "target: 'subject'", "target: 'own'");
  built = cli(project.dir, 'build');
  assert.equal(built.status, 0, built.output);
});

test('T5: a static form that can carry a session must declare selection independence for writes', (t) => {
  const project = fixture();
  t.after(project.remove);
  const file = 'src/screens/static-own.screen.tsx';
  writeFileSync(join(project.dir, file), `
    import { anyone, screen } from '@luxel-framework/server/screen';
    import { Action, Stack, View } from '@luxel-framework/ui';
    const s = screen({ state: {} });
    export default s.define({
      route: { path: '/static-own' }, load: s.staticLoad(), lockScope: 'view',
      events: { save: s.event({ policy: anyone(), target: 'own' }, async (_input, ctx) => ctx.version(1)) },
      view: ({ events }) => <View title="Static form" dataClass="public">
        <Stack as="form"><Action id="save" event={events.save}>Save</Action></Stack>
      </View>,
    });
  `);
  const built = cli(project.dir, 'build');
  assert.notEqual(built.status, 0, built.output);
  assert.match(built.output, /LUXEL-E076/);
});

test('T5: luxel check validates the compiled subject and detects a missing declaration', (t) => {
  const project = fixture();
  t.after(project.remove);
  const built = cli(project.dir, 'build');
  assert.equal(built.status, 0, built.output);
  const file = '.luxel/events.json';
  const contract = JSON.parse(read(project.dir, file));
  delete contract.views.detail.subject;
  writeFileSync(join(project.dir, file), JSON.stringify(contract));
  const checked = cli(project.dir, 'check');
  assert.notEqual(checked.status, 0, checked.output);
  assert.match(checked.output, /LUXEL-E076/);
});

test('T5: a declared kind without a callable legacy resolver fails host startup', async (t) => {
  const project = fixture();
  t.after(project.remove);
  edit(project.dir, 'server/events.ts', "view: 'pollfill', resource: 'pick', resolve: resolveSelection", "view: 'pollfill', resource: 'pick', resolve: undefined");
  const built = cli(project.dir, 'build');
  assert.equal(built.status, 0, built.output);
  const { config, dir } = readHostConfig(join(project.dir, 'luxel.config.json'));
  await assert.rejects(loadViews(config, dir, buildApp(config, dir)), /LUXEL-E076.*callable resolver/);
});

const adapter = (viewId) => ({
  viewId,
  load: async () => ({ stateVersion: 0, zones: {} }),
  handleEvent: async () => { assert.fail('hand-written subject handler must never run'); },
});
const gateway = (views = []) => createGateway({
  views, manifests: manifest, resolveSession: async () => null, viewKeys: parseViewKeys(key),
  subjectWrites: (viewId) => ['detail', 'detail-alias'].includes(viewId) ? { scopeView: 'detail', events: ['mark'] } : undefined,
});
test('T6: initial hand-written adapter for a checked contract alias is refused', () => {
  assert.throws(() => gateway([adapter('detail-alias')]), /subject writes require the framework adapter/);
});
test('T6: dynamic hand-written adapter for a checked base contract is refused', () => {
  const http = gateway();
  assert.throws(() => http.register(adapter('dynamic-detail'), { ...manifest('detail'), viewId: 'dynamic-detail' }, 'detail'), /subject writes require the framework adapter/);
});
test('T6: scope refusal comes before the resolver and remains generic', async () => {
  reset();
  await open('ca');
  const current = await tab('detail');
  const answer = await send(current, 'mark', { param: 'out-of-scope' });
  assert.equal(answer.status, 400);
  assert.deepEqual(answer.json, { e: 'VALIDATION', m: 'Check the data you entered.', r: 'none' });
  assert.equal(data.counters.resolve, 0);
  assert.deepEqual(names(), ['Alpha', 'Bravo']);
});

test('T7: exact committed retry replays the acknowledgement after the subject switch', async () => {
  reset();
  await open('ca');
  const alpha = await tab('detail');
  const options = { eventId: newId(), param: 'ca' };
  const first = await send(alpha, 'mark', options);
  assert.equal(first.status, 200, first.text);
  assert.ok(first.json[2]?.n, 'the acknowledgement navigates');
  await open('cb');
  const replay = await send(alpha, 'mark', options);
  assert.equal(replay.body, first.body, 'original event id, version and key');
  assert.equal(replay.status, 200, replay.text);
  assert.deepEqual(replay.json.slice(0, 2), first.json.slice(0, 2));
  assert.equal(replay.json[2]?.r, 1);
  assert.equal(replay.json[2]?.n, first.json[2]?.n);
  assert.equal(data.counters.mark, 1);
  stale(await send(alpha, 'mark', { param: 'ca', seen: replay.json[0] }));
  const landed = await tab('detail');
  assert.equal(landed.zones.rows.items[0].key, 'cb');
  assert.equal((await send(landed, 'mark', { param: 'cb' })).status, 200);
  assert.deepEqual(names(), ['Alpha [marked]', 'Bravo [marked]']);
});

test('T7: a stored refusal replays verbatim after its key matches again', async () => {
  reset();
  await open('ca');
  const alpha = await tab('detail');
  await open('cb');
  const options = { eventId: newId(), param: 'ca' };
  const first = await send(alpha, 'mark', options);
  stale(first);
  await open('ca');
  const replay = await send(alpha, 'mark', options);
  assert.equal(replay.body, first.body);
  stale(replay);
  assert.equal(data.counters.mark, 0);
  assert.equal((await send(alpha, 'mark', { param: 'ca' })).status, 200);
});

test('T7: inherited toJSON cannot alter a fresh or decoded stale refusal', async (t) => {
  const { eventStore } = await import(pathToFileURL(join(app.dir, 'server', 'bindings.mjs')).href);
  const write = eventStore.write;
  const stored = new Map();
  t.mock.method(eventStore, 'write', async (scope, work, options) => {
    if (scope.viewId !== 'detail') return write(scope, work, options);
    const outcome = await write(scope, async (tx) => {
      const result = await work(tx);
      // Match the PostgreSQL store's serialization boundary.
      stored.set(scope.eventId, JSON.stringify(result));
      return result;
    }, options);
    return outcome.kind === 'done' && outcome.replayed
      ? { ...outcome, result: JSON.parse(stored.get(scope.eventId)) }
      : outcome;
  });
  const credential = readSessionCookie(cookie);
  assert.ok(credential);
  const marker = { ok: false, code: 'STALE_VIEW' };
  const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
  async function withInheritedToJSON(run) {
    Object.defineProperty(Object.prototype, 'toJSON', {
      configurable: true,
      value() {
        return this.ok === false && this.code === 'STALE_VIEW' && !Object.hasOwn(this, 'message') ? credential : this;
      },
    });
    try {
      return await run();
    } finally {
      if (previous) Object.defineProperty(Object.prototype, 'toJSON', previous);
      else delete Object.prototype.toJSON;
    }
  }

  reset();
  await open('ca');
  const alpha = await tab('detail');
  await open('cb');
  await t.test('fresh refusal passes credential screening and persists the marker', async () => {
    const options = { eventId: newId(), param: 'ca' };
    stale(await withInheritedToJSON(() => send(alpha, 'mark', options)));
    assert.deepEqual(JSON.parse(stored.get(options.eventId)), marker);
  });
  await t.test('exact retry screens the decoded marker and repeats the 409', async () => {
    const options = { eventId: newId(), param: 'ca' };
    const first = await send(alpha, 'mark', options);
    stale(first);
    assert.deepEqual(JSON.parse(stored.get(options.eventId)), marker);
    await open('ca');
    const replay = await withInheritedToJSON(() => send(alpha, 'mark', options));
    assert.equal(replay.body, first.body);
    stale(replay);
    assert.equal(data.counters.mark, 0);
  });
});

test('T8: status is required on dynamic proposals for a base checked write', () => {
  const base = JSON.parse(read(app.dir, '.luxel/events.json')).views.detail;
  const proposal = {
    surface: 'contact', contract: 'detail', title: 'Contact', dataClass: 'internal',
    components: [{ type: 'List', id: 'rows', bind: 'rows', maxItems: 1, event: 'mark', label: 'Mark' }],
  };
  const context = { contract: { detail: base }, manifest };
  assert.ok(checkSurface(proposal, context).diagnostics.some((problem) => problem.code === 'LUXEL-E074'));
  proposal.components[0].status = 'result';
  proposal.components.push({ type: 'Status', id: 'result' });
  const checked = checkSurface(proposal, context);
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
});

test('T8: a genuine read poll repaints the legacy action key before the next write', async () => {
  reset();
  await open('ca');
  const alpha = await tab('pollfill');
  assert.equal(alpha.zones.rows.items[0].key, 'ca');
  await open('cb');
  const poll = await send(alpha, 'poll.look');
  assert.equal(poll.status, 200, poll.text);
  assert.equal(data.counters.mark, 0);
  const [, ops] = poll.json;
  const newKey = ops.find((op) => Array.isArray(op[1]?.l))?.[1].l[0].k;
  assert.equal(newKey, 'cb', poll.text);
  assert.equal((await send(alpha, 'poll.mark', { param: newKey })).status, 200);
  assert.deepEqual(names(), ['Alpha', 'Bravo [marked]']);
});

test('T8: sign-out in a mixed view is independent of the changed selection', async () => {
  reset();
  const session = await signIn();
  data.select(USER, 'ca');
  const previous = await tab('detail', session);
  data.select(USER, 'cb');
  const answer = await send(previous, 'sign.out');
  assert.equal(answer.status, 200, answer.text);
  assert.equal((await request('/_luxel/view/detail', { Cookie: session })).status, 401);
  assert.equal(data.counters.mark, 0);
});

test('T8: the classic starter fixture still builds and checks', (t) => {
  const project = classicApp({ build: false });
  t.after(project.remove);
  const built = cli(project.dir, 'build');
  assert.equal(built.status, 0, built.output);
  const checked = cli(project.dir, 'check');
  assert.equal(checked.status, 0, checked.output);
});

test('T5: every keyed row change needs changeStatus, even when an item action has a status', (t) => {
  const project = fixture();
  t.after(project.remove);
  edit(project.dir, 'server/contract.ts', "defineContract, text", "defineContract, text, value");
  edit(project.dir, 'server/contract.ts', "{ label: text() } }) },\n    events: {\n      'poll.look'", "{ label: text(), note: value() } }) },\n    events: {\n      'poll.look'");
  edit(project.dir, 'server/contract.ts',
    "'poll.mark': allow(['user'], { target: 'subject', refs: { param: 'pick' } }),",
    "'poll.mark': allow(['user'], { target: 'subject', refs: { param: 'pick' } }),\n      'poll.change': allow(['user'], { target: 'subject', refs: { param: 'pick' } }),");
  edit(project.dir, 'src/views/pollfill.view.tsx', 'Action, Collection, Status, View', 'Action, Collection, Field, Row, Status, View');
  edit(project.dir, 'src/views/pollfill.view.tsx', 'maxItems={1}>', 'maxItems={1} changeEvent="poll.change">');
  edit(project.dir, 'src/views/pollfill.view.tsx',
    '<Action event="poll.mark" param={contact.id} status="result">{contact.label}</Action>',
    '<Row><Field name="note" label="Note" /><Action event="poll.mark" param={contact.id} status="result">{contact.label}</Action></Row>');
  let built = cli(project.dir, 'build');
  assert.notEqual(built.status, 0, built.output);
  assert.match(built.output, /LUXEL-E074.*poll\.change/);
  edit(project.dir, 'src/views/pollfill.view.tsx', 'changeEvent="poll.change"', 'changeEvent="poll.change" changeStatus="result"');
  built = cli(project.dir, 'build');
  assert.equal(built.status, 0, built.output);
});

test('T8: checked proposals and restored surfaces require a real status and inherit the target check', async (t) => {
  const project = fixture({ surface: true });
  t.after(project.remove);
  const built = cli(project.dir, 'build');
  assert.equal(built.status, 0, built.output);
  const file = join(project.dir, 'luxel.config.json');
  const first = await start(t, file);
  t.after(() => first.host.close());
  const readManifest = (id) => JSON.parse(read(project.dir, `manifests/${id}.json`));
  const session = await signIn(first.server, readManifest('login'));
  const load = (listener, path) => sendHttp(listener, path, { headers: { ...meta, Cookie: session } });
  const storage = await import(pathToFileURL(join(project.dir, 'server', 'bindings.mjs')).href);
  const records = await import(pathToFileURL(join(project.dir, 'server', 'p02.mjs')).href);
  records.scenario(USER, [['ca', 'Alpha'], ['cb', 'Bravo']]);
  records.select(USER, 'ca');
  const refused = await load(first.server, '/dom/checked?without-status');
  const page = await load(first.server, '/dom/checked');
  assert.equal(page.status, 200, page.text);
  const [{ entry, owner }] = [...storage.records.values()];
  const initial = await load(first.server, `/_luxel/view/${entry.viewId}`);
  assert.equal(initial.status, 200, initial.text);
  assert.equal(JSON.parse(initial.text).zones.rows.items[0].key, 'ca');

  const contract = JSON.parse(read(project.dir, '.luxel/events.json')).views['surface-base'];
  const proposal = await storage.surfaces.checked(null, { params: new URLSearchParams('without-status') });
  const invalid = projectSurface(proposal, { contract: { 'surface-base': contract }, manifest: readManifest });
  const body = JSON.stringify(invalid.manifest);
  const url = `/_luxel/m/${invalid.viewId}.${createHash('sha256').update(body).digest('hex').slice(0, 12)}.json`;
  storage.records.set(invalid.viewId, { owner, entry: { ...invalid, url, body, surfaceId: 'checked', contractView: 'surface-base', proposal: JSON.stringify(proposal) } });

  const restored = await start(t, file);
  t.after(() => restored.host.close());
  assert.equal((await load(restored.server, entry.url)).status, 200);
  const tampered = await load(restored.server, url);
  assert.equal(refused.status, 422, refused.text);
  assert.equal(tampered.status, 404, tampered.text);

  records.select(USER, 'cb');
  const state = JSON.parse(initial.text);
  const refusedWrite = await sendHttp(restored.server, '/_luxel/event', {
    headers: { ...meta, Cookie: session, Origin: origin, 'Content-Type': 'application/json', Avt: state.viewToken, 'X-CSRF-Token': initial.headers['x-luxel-csrf'] },
    body: JSON.stringify([PROTOCOL_VERSION, entry.viewId, 0, newId(), state.stateVersion, [], 'ca']),
  });
  stale({ ...refusedWrite, json: JSON.parse(refusedWrite.text) });
});

for (const nextKey of ['ca', 'cb']) {
  test(`T8: a queued row change ${nextKey === 'ca' ? 'keeps its key and displays the refusal' : 'is dropped when its key departs'}`, async (t) => {
    const wait = Promise.withResolvers();
    const requests = [];
    const nav = t.mock.fn();
    const viewId = 'contact';
    const zonesFor = (key) => ({ rows: { items: [{ key, values: ['name'] }] } });
    const specification = {
      viewId, requires: [], optional: [],
      zones: [
        { zoneId: 'read', kind: 'action', action: { event: 'look' } },
        { zoneId: 'rows', kind: 'collection', collection: { row: { change: { event: 'edit', statusZone: 'result' } } } },
        { zoneId: 'result', kind: 'status' },
      ],
      events: [{ event: 'look', fields: [], read: true }, { event: 'edit', fields: [], param: { collection: 'rows' } }],
    };
    const ctx = new Context({
      viewId, renderer: 'dom', manifestUrl: '/manifest', manifestIntegrity: '',
      host: { querySelector: () => ({ textContent: JSON.stringify({ v: 1, t: 't'.repeat(32), c: 'c'.repeat(43), z: {} }) }) },
    }, {
      transport: {
        fetchManifest: async () => specification,
        fetchState: async () => assert.fail('recovery none does not fetch state'),
        async sendEvent(_manifest, event) {
          requests.push(event);
          if (event.event === 'look') {
            await wait.promise;
            return { type: 'EventResponse', delta: { viewId, stateVersion: 1, ops: [{ op: 'set', zoneId: 'rows', state: zonesFor(nextKey).rows }] } };
          }
          return { type: 'ErrorResponse', code: STALE.e, message: STALE.m, recovery: STALE.r };
        },
      },
      renderers: [{ capability: { name: 'dom', version: '1.0.0' }, available: () => true, create: () => ({
        resume: () => zonesFor('ca'), update() {}, unmount() {},
      }) }],
      randomId: newId, navigate: nav,
    });
    t.after(() => ctx.unmount());
    await ctx.mount();
    assert.equal(ctx.phase, 'mounted', ctx.failure);
    const pending = ctx.submit('read');
    await ctx.submit('rows', 'ca', 'c');
    wait.resolve();
    await pending;
    if (nextKey === 'ca') {
      assert.deepEqual(requests.map((r) => [r.event, r.param]), [['look', undefined], ['edit', 'ca']]);
      assert.equal(ctx.zone('result').state.text, STALE.m);
    } else {
      assert.deepEqual(requests.map((r) => r.event), ['look']);
      assert.equal(ctx.zone('result').state.text, undefined);
    }
    assert.equal(nav.mock.callCount(), 0);
  });
}

test('T7: failure before commit releases the event id and exact retry checks the current selection', async () => {
  const { createAdapterFactory, createMemoryEventStore, defineEvent, eventRef } = await import('@luxel-framework/server');
  let selection = 'ca';
  let marks = 0;
  let resolveCalls = 0;
  const store = createMemoryEventStore({ snapshot: () => {
    const before = marks;
    return () => { marks = before; };
  } });
  const [detail] = createAdapterFactory({
    store, formatMoney: String, manifest: () => ({ viewId: 'late', zones: [], events: [{ event: 'mark', fields: [] }] }),
    scopes: { pick: async (_tx, _session, ids) => ids },
    contract: { late: { subject: { kind: 'pick' }, lockScope: 'user', zones: {},
      events: { mark: { fields: [], param: { collection: 'rows' }, policy: { roles: ['user'], refs: { param: 'pick' }, target: 'subject' } } },
    } },
    definitions: [
      { kind: 'subject', view: 'late', resource: 'pick', resolve: async () => {
        resolveCalls += 1;
        return selection;
      } },
      defineEvent(eventRef('late', 'mark'), async (_input, ctx) => {
        assert.equal(ctx.target ?? ctx.param, 'ca');
        marks += 1;
        // Simulate an independent selection change. The snapshot rolls back only the write.
        selection = 'cb';
        return ctx.version(2);
      }, { lock: async () => 1 }),
    ],
  }).adapters;
  const event = { event: 'mark', param: 'ca', stateVersion: 1, eventId: newId(), payload: {} };
  const session = { id: 'session', userId: 'user', roles: ['user'], csrfToken: 'csrf' };
  const expectation = { ok: false, code: STALE.e, message: STALE.m, recovery: STALE.r };
  assert.deepEqual(await detail.handleEvent(session, event), expectation);
  assert.equal(marks, 0);
  assert.equal(store.claims.size, 0);
  assert.equal(resolveCalls, 2);
  assert.deepEqual(await detail.handleEvent(session, event), expectation);
  assert.equal(resolveCalls, 3);
  assert.equal(marks, 0);
  assert.equal(store.claims.size, 1);
});
