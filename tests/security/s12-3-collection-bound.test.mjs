// Sprint 12.3 (C14): `maxItems` bounds a collection wherever its state leaves the server, for a list
// exempt from the page size exactly as for any other. The bound is the one the view was compiled with
// (the manifest's). One row over it is refused whole, never shortened:
//   - the filled page (GET /dom/<view>) and the state read (GET /_luxel/view/<view>): the load is refused;
//   - an event's answer: a list set whole (ctx.set, ctx.update), a list brought up to date (ctx.sync),
//     the inserts and removes of the answer applied to the list it gave, and, with no list given, an
//     insert counted on the list the view's load gives after the handler (ctx.insert);
//   - the refusal is a server error for that request (500, no partial answer) whose log line names the
//     collection, the count, the bound and the fix (LUXEL-E029);
//   - a write that answers over the bound is refused before its transaction ends: no claim is kept
//     for its event id, exactly as when the handler throws.
// Each refusal has its control at exactly the bound.
// One insert onto a list the answer does not give whole: the server does not hold the page's list, so
// the adapter runs the view's load again inside the event's transaction (it sees the handler's write)
// and counts. Over the bound the event fails before anything is committed. An answer without such an
// insert never pays that second load. The browser applies what the server answers: it decides nothing.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { startHost } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const MONTHS_APP = join(ROOT, 'tests', 'fixtures', 'months-app');
const TMP = join(import.meta.dirname, '.tmp-collection-bound');
// The fixture's events, in the order the view declares them (the wire names an event by its index).
const EVENT = { refresh: 0, sync: 1, add: 2, save: 3 };
const SCREEN_APP = join(ROOT, 'tests', 'fixtures', 'screen-app');
const VARS = ['YEAR_SCREEN_MONTHS', 'MONTHS_APP_THEN', 'MONTHS_APP_LIST', 'MONTHS_APP_DROP', 'MONTHS_APP_NOSTORE', 'MONTHS_APP_MONTHS', 'MONTHS_APP_AGENCIES', 'MONTHS_APP_SYNC', 'MONTHS_APP_INSERTS', 'MONTHS_APP_THROW'];
const KEPT = Object.fromEntries(['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', ...VARS].map((name) => [name, process.env[name]]));
const EID = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');

let host;
let origin;
let app;
let store;
/** The app's rows and the count of its load's runs (the fixture's bindings). */
let data;
/** Error lines luxel-host wrote (stderr), parsed. */
const logged = [];
const stderrWrite = process.stderr.write.bind(process.stderr);

before(async () => {
  mkdirSync(TMP, { recursive: true });
  const root = mkdtempSync(join(TMP, 'app-'));
  cpSync(MONTHS_APP, root, { recursive: true });
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, `luxel build failed:\n${run.stdout}${run.stderr}`);
  process.env.LUXEL_VIEW_KEYS = `c14:${Buffer.alloc(32, 14).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  // The host's log lines are read here instead of printed (they are part of what is tested).
  process.stderr.write = (chunk, ...rest) => {
    const text = String(chunk);
    if (!text.startsWith('{"ts":')) return stderrWrite(chunk, ...rest);
    for (const line of text.split('\n')) if (line) logged.push(JSON.parse(line));
    return true;
  };
  host = await startHost(join(root, 'luxel.config.json'), 0);
  origin = `http://127.0.0.1:${host.port}`;
  // The same module instances the host runs: what the handlers did, and the claims of the event store.
  app = await import(pathToFileURL(join(root, '.luxel', 'events.mjs')).href);
  const bindings = await import(pathToFileURL(join(root, 'server', 'bindings.mjs')).href);
  store = bindings.eventStore;
  data = bindings.data;
});

after(async () => {
  await host?.close();
  process.stderr.write = stderrWrite;
  for (const [name, value] of Object.entries(KEPT)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

/** What the handlers return from now on (rows per list, items synced or inserted, a failing write). */
function handlers(values = {}) {
  for (const name of VARS) delete process.env[name];
  for (const [name, value] of Object.entries(values)) process.env[`MONTHS_APP_${name}`] = String(value);
  // The rows the writes of an earlier case stored or deleted are not this case's.
  data.kept = { months: [], agencies: [] };
  data.gone = { months: [], agencies: [] };
}
/** A session with a page loaded within the bounds: its cookie, CSRF token and view token. */
async function session() {
  handlers();
  const page = await fetch(`${origin}/dom/report`);
  assert.equal(page.status, 200);
  const cookie = (page.headers.getSetCookie()[0] ?? '').split(';')[0];
  const view = await fetch(`${origin}/_luxel/view/report`, { headers: { Cookie: cookie } });
  assert.equal(view.status, 200);
  return { cookie, csrf: view.headers.get('x-luxel-csrf'), state: await view.json() };
}
async function send(s, index, { write = false } = {}) {
  const eventId = EID();
  // An anonymous session's events are limited per address (30, then one a second): a 429 is the
  // limiter's, before any handler runs; the same request is sent again when it says.
  for (;;) {
    const res = await fetch(`${origin}/_luxel/event`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: s.cookie, 'X-CSRF-Token': s.csrf, Avt: s.state.viewToken, 'Content-Type': 'application/json' },
      body: JSON.stringify([PROTOCOL_VERSION, 'report', index, ...(write ? [eventId] : []), s.state.stateVersion, []]),
    });
    const body = await res.text();
    // P4 (ADR-068): the page takes the version of each answer (an applied write moves it).
    if (res.status === 200) s.state.stateVersion = JSON.parse(body)[0];
    if (res.status !== 429) return { status: res.status, body, eventId };
    await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') ?? 1) * 1000));
  }
}
const rows = (html, key) => html.split(`data-key="${key}`).length - 1;
/** The one error the host logged since `from`, checked: it names the collection, the count, the bound and the fix. */
/** The log line of a refusal: a load is refused by the gateway (it knows the zone); an event's answer inside the adapter, which adds the state path. */
const refusalText = ({ view = 'report', zone, path, count, max }, where) =>
  `LUXEL-E029 (collection-without-limit): view ${view}: ${where === 'load' ? '' : `"${path}": `}collection "${zone}" has ${count} items; it allows at most ${max} (maxItems). ` +
  `Return at most ${max} items and paginate on the server, or raise the bound where it is declared: maxItems on <Collection>, or collection({ …, page: false, maxItems }) for a short, fixed list.`;
function refusalLogged(from, list, where = 'event') {
  const errors = logged.slice(from).filter((l) => l.level === 'error' && typeof l.error === 'string');
  assert.equal(errors.length, 1, JSON.stringify(logged.slice(from)));
  assert.equal(errors[0].error, 'LUXEL-E029', refusalText(list, where));
}
const MONTHS = { zone: 'months', path: 'report.months', max: 12 };
const AGENCIES = { zone: 'agencies', path: 'report.agencies', max: 10 };
/** A refused request: a server error with the generic body, nothing of the list in it. */
function refusedAnswer(answer, what) {
  assert.equal(answer.status, 500, what);
  assert.doesNotMatch(answer.body, /January|Agency|data-key/, `${what}: a partial answer`);
}

for (const [what, over, list] of [
  ['the exempt list (12 months)', { MONTHS: 13 }, { ...MONTHS, count: 13 }],
  ['the list that is not exempt (10 agencies)', { AGENCIES: 11 }, { ...AGENCIES, count: 11 }],
]) {
  test(`the filled page: one row over the bound is refused, for ${what}; at the bound it is filled (control)`, async () => {
    handlers();
    const control = await fetch(`${origin}/dom/report`);
    const html = await control.text();
    assert.deepEqual([control.status, rows(html, 'm'), rows(html, 'a')], [200, 12, 10]);
    handlers(over);
    const from = logged.length;
    const page = await fetch(`${origin}/dom/report`);
    refusedAnswer({ status: page.status, body: await page.text() }, 'page');
    refusalLogged(from, list, 'load');
  });

  test(`the state read (GET /_luxel/view): one row over the bound is refused, for ${what}; at the bound it is answered (control)`, async () => {
    const s = await session();
    assert.deepEqual([s.state.zones.months.items.length, s.state.zones.agencies.items.length], [12, 10]);
    handlers(over);
    const from = logged.length;
    const view = await fetch(`${origin}/_luxel/view/report`, { headers: { Cookie: s.cookie } });
    refusedAnswer({ status: view.status, body: await view.text() }, 'state read');
    refusalLogged(from, list, 'load');
  });

  test(`an event's answer that sets a list whole (ctx.set): one row over the bound is refused, for ${what}; at the bound it is answered (control)`, async () => {
    const s = await session();
    const control = await send(s, EVENT.refresh);
    assert.equal(control.status, 200, control.body);
    assert.equal(rows(control.body.replaceAll('"k":"', 'data-key="'), 'm'), 12);
    handlers(over);
    const from = logged.length;
    refusedAnswer(await send(s, EVENT.refresh), 'set');
    refusalLogged(from, list);
  });

  test(`a write whose answer is over the bound, for ${what}: refused before its transaction ends, as when the handler throws`, async () => {
    const s = await session();
    // Control: at the bound the write is answered and its event id is claimed (idempotency).
    const claims = () => [...store.claims.keys()];
    const ok = await send(s, EVENT.save, { write: true });
    assert.equal(ok.status, 200, ok.body);
    assert.ok(claims().some((id) => id.endsWith(`|${ok.eventId}`)), 'the control is claimed');
    // Over the bound: the handler ran (it is the handler that returned too much), and nothing is kept
    // for the event id: the work inside the transaction failed.
    handlers(over);
    const ran = app.saved.length;
    const from = logged.length;
    const refused = await send(s, EVENT.save, { write: true });
    refusedAnswer(refused, 'write');
    refusalLogged(from, list);
    assert.equal(app.saved.length, ran + 1);
    assert.ok(!claims().some((id) => id.endsWith(`|${refused.eventId}`)), 'a refused write keeps no claim');
    // The same as an error in the handler itself (the semantics the refusal keeps).
    handlers({ THROW: 1 });
    const thrown = await send(s, EVENT.save, { write: true });
    assert.equal(thrown.status, 500);
    assert.ok(!claims().some((id) => id.endsWith(`|${thrown.eventId}`)), 'a failed handler keeps no claim');
  });
}

test('ctx.sync: a list brought to 13 items is refused; to 12 (the bound) and to 11 it is answered (controls)', async () => {
  const s = await session();
  for (const size of [12, 11]) {
    handlers({ SYNC: size });
    const answer = await send(s, EVENT.sync);
    assert.equal(answer.status, 200, `${size}: ${answer.body}`);
  }
  handlers({ SYNC: 13 });
  const from = logged.length;
  refusedAnswer(await send(s, EVENT.sync), 'sync');
  refusalLogged(from, { ...MONTHS, count: 13 });
});

test('ctx.insert: 13 inserts in one answer are refused by the answer alone (no list holds them); 12 into an empty list are answered (control)', async () => {
  const s = await session();
  handlers({ MONTHS: 0, INSERTS: 12 });
  const control = await send(s, EVENT.add, { write: true });
  assert.equal(control.status, 200, control.body);
  handlers({ MONTHS: 0, INSERTS: 13 });
  const from = logged.length;
  const refused = await send(s, EVENT.add, { write: true });
  refusedAnswer(refused, 'insert');
  refusalLogged(from, { ...MONTHS, count: 13 });
  assert.ok(![...store.claims.keys()].some((id) => id.endsWith(`|${refused.eventId}`)), 'a refused write keeps no claim');
});

test('a list given whole and then changed in the same answer: the inserts and removes apply to the known list', async () => {
  const s = await session();
  for (const [what, event, env, expected] of [
    ['sync(12) + insert', EVENT.sync, { SYNC: 12, THEN: '+x1' }, 13],
    ['sync(12) + remove + insert', EVENT.sync, { SYNC: 12, THEN: '-m12,+x1' }, undefined],
    ['sync(12) + insert + remove (13 on the way)', EVENT.sync, { SYNC: 12, THEN: '+x1,-m12' }, 13],
    ['set(11) + insert + insert', EVENT.refresh, { MONTHS: 11, THEN: '+x1,+x2' }, 13],
    // Within the bound, a set and an item op of the same list in one answer are still no answer of the
    // protocol (an older rule, "item ops mixed"): refused as before, for that reason and not for the bound.
    ['set(11) + insert', EVENT.refresh, { MONTHS: 11, THEN: '+x1' }, 'mixed'],
  ]) {
    handlers(env);
    const from = logged.length;
    const answer = await send(s, event);
    if (expected === undefined) assert.equal(answer.status, 200, `${what}: ${answer.body} ${JSON.stringify(logged.slice(from))}`);
    else if (expected === 'mixed') {
      refusedAnswer(answer, what);
      assert.equal(logged.slice(from).find((l) => l.level === 'error')?.error, 'uncoded');
    } else {
      refusedAnswer(answer, what);
      refusalLogged(from, { ...MONTHS, count: expected });
    }
  }
});

/* ── one insert onto a list the answer does not give: counted by the view's load, in the transaction ── */

for (const [what, list, env, full, rowKey] of [
  ['the exempt list (12 months)', MONTHS, {}, { MONTHS: 12 }, 'months'],
  ['the list that is not exempt (10 agencies)', AGENCIES, { LIST: 'agencies' }, { AGENCIES: 10 }, 'agencies'],
]) {
  const below = Object.fromEntries(Object.entries(full).map(([name, value]) => [name, value - 1]));
  const count = async (s) => {
    const view = await fetch(`${origin}/_luxel/view/report`, { headers: { Cookie: s.cookie } });
    assert.equal(view.status, 200);
    return (await view.json()).zones[rowKey].items.length;
  };
  const claimed = (answer) => [...store.claims.keys()].some((id) => id.endsWith(`|${answer.eventId}`));

  test(`one insert onto a full list, ${what}: refused, nothing stored (the write rolled back), no claim; one below the bound it is stored (control)`, async () => {
    const s = await session();
    // Control: the list holds one less than its bound; the insert is stored and answered.
    handlers({ ...env, ...below });
    const ok = await send(s, EVENT.add, { write: true });
    assert.equal(ok.status, 200, ok.body);
    assert.equal(data.kept[rowKey].length, 1);
    assert.equal(await count(s), list.max);
    assert.ok(claimed(ok));
    // The list is full: the same insert is refused. The handler stored its row in the transaction;
    // the load, run again in that transaction, saw it (13 for 12), and the transaction did not commit.
    handlers({ ...env, ...full });
    const from = logged.length;
    const refused = await send(s, EVENT.add, { write: true });
    refusedAnswer(refused, 'insert onto a full list');
    refusalLogged(from, { ...list, count: list.max + 1 }, 'load');
    assert.deepEqual(data.kept[rowKey], [], 'nothing stored');
    assert.equal(await count(s), list.max, 'the next state read gives the list as it was');
    assert.ok(!claimed(refused), 'a refused write keeps no claim');
    assert.equal((await fetch(`${origin}/dom/report`)).status, 200, 'the next page is filled');
  });

  test(`a remove and an insert on a full list, ${what}: answered (the list is counted after the handler, not guessed from the answer)`, async () => {
    const s = await session();
    handlers({ ...env, ...full, DROP: `${rowKey[0]}1` });
    const answer = await send(s, EVENT.add, { write: true });
    assert.equal(answer.status, 200, answer.body);
    assert.equal(data.kept[rowKey].length, 1);
    assert.deepEqual(data.gone[rowKey], [`${rowKey[0]}1`]);
    assert.equal(await count(s), list.max);
  });
}

test('an answer that is not the state\'s: an insert the handler did not store, or a remove of a row the load still returns, is refused (the list is not over its bound)', async () => {
  const mismatch = (from) => {
    const errors = logged.slice(from).filter((l) => l.level === 'error' && typeof l.error === 'string');
    assert.equal(errors.length, 1, JSON.stringify(logged.slice(from)));
    return errors[0].error;
  };
  for (const [what, env, expected] of [
    // 12 rows shown; the answer inserts a 13th that is nowhere on the server: the browser would hold 13.
    ['an insert that was not stored, onto a full list', { NOSTORE: 1 }, [1, 0]],
    ['an insert that was not stored, onto a list with room', { MONTHS: 5, NOSTORE: 1 }, [1, 0]],
    ['a remove that was not stored, with an insert that was not either', { DROP: 'm12', NOSTORE: 1 }, [1, 1]],
  ]) {
    const s = await session();
    handlers(env);
    const from = logged.length;
    const answer = await send(s, EVENT.add, { write: true });
    refusedAnswer(answer, what);
    assert.equal(mismatch(from), 'LUXEL-E029', `${what} (${expected}): the code only, decision (1)`);
    assert.ok(![...store.claims.keys()].some((id) => id.endsWith(`|${answer.eventId}`)), 'a refused write keeps no claim');
  }
  // Controls: the same answers, stored, are the state's.
  for (const env of [{ MONTHS: 5 }, { DROP: 'm12' }]) {
    const s = await session();
    handlers(env);
    const answer = await send(s, EVENT.add, { write: true });
    assert.equal(answer.status, 200, answer.body);
  }
});

test('the second load is paid only by an answer that inserts into a list it did not give whole', async () => {
  const loadsOf = async (env, event, options) => {
    // A session per case (an anonymous session's events are rate limited).
    const s = await session();
    handlers(env);
    const before = data.loads;
    const answer = await send(s, event, options);
    assert.equal(answer.status, 200, answer.body);
    return data.loads - before;
  };
  // PENTEST-1 P4 (ADR-068): a write without `lock` (this app's) also runs the view's load once before its handler (the
  // stale-version check) and, when its handler sets no version, once after it for the version of its answer; the
  // load C14 makes for an insert is that second one. Reads are unchanged.
  // No insert at all: a set, a write that sets, a sync that changes nothing.
  assert.equal(await loadsOf({}, EVENT.refresh), 0, 'set');
  assert.equal(await loadsOf({}, EVENT.save, { write: true }), 2, 'a write that sets: no C14 load (P4: the check, then the version)');
  assert.equal(await loadsOf({ SYNC: 12 }, EVENT.sync), 0, 'sync');
  // Inserts after the list was given whole: counted on the list the answer gave.
  assert.equal(await loadsOf({ SYNC: 12, THEN: '-m12,+x1' }, EVENT.sync), 0, 'sync, then a remove and an insert');
  // An insert into a list not given: one load, in the event's transaction (P4: plus the check before the handler; the
  // C14 load also gives the answer's version).
  assert.equal(await loadsOf({ MONTHS: 11 }, EVENT.add, { write: true }), 2, 'insert');
  assert.equal(await loadsOf({ MONTHS: 12, DROP: 'm1' }, EVENT.add, { write: true }), 2, 'remove and insert');
});

/* ── the screen form: the same mapping behind ctx.snapshot / a returned state and ctx.update ── */

const YEAR_SCREEN = `
import { anyone, collection, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Stack, Status, Text, View } from '@luxel-framework/ui';
const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'Thirteenth'];
// Rows the "add" event stored (kept by the process; this app's event store has no transaction over them).
const extra: string[] = [];
const months = () => [...extra.map((id) => ({ id, month: 'Extra', total: '0.00' })), ...NAMES.slice(0, Number(process.env['YEAR_SCREEN_MONTHS'] ?? 12)).map((month, i) => ({ id: \`m\${i}\`, month, total: '0.00' }))];
const s = screen({ state: { months: collection({ key: 'id', fields: { month: text(), total: text() }, page: false, maxItems: 12 }) } });
export default s.define({ subject: 'none',
  lockScope: 'view',
  load: s.load(anyone(), async (ctx) => ctx.snapshot(1, { months: months() })),
  events: {
    refresh: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => ctx.update({ months: months() })),
    add: s.event({ target: 'own', policy: anyone() }, async (_input, ctx) => {
      const id = \`x\${extra.length}\`;
      extra.push(id);
      return ctx.insert(ctx.state.months, id, { month: 'Extra', total: '0.00' }, '');
    }),
  },
  view: ({ state, events }) => (
    <View title="Year" dataClass="public">
      <Action id="refresh" event={events.refresh} status="result">Refresh</Action>
      <Action id="add" event={events.add} status="result">Add</Action>
      <Status id="result" />
      <Stack as="table">
        <Collection bind={state.months} as="tbody" label="Months">
          {(m) => (
            <Stack as="tr">
              <Text as="td">{m.month}</Text>
              <Text as="td">{m.total}</Text>
            </Stack>
          )}
        </Collection>
      </Stack>
    </View>
  ),
});
`;

test('a screen (the bound left to the accessor): its load, ctx.update and one ctx.insert onto a full list refuse 13 items for the declared 12; 12 are answered (controls)', async () => {
  const root = mkdtempSync(join(TMP, 'screen-'));
  cpSync(SCREEN_APP, root, { recursive: true });
  writeFileSync(join(root, 'src', 'screens', 'year.screen.tsx'), YEAR_SCREEN);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, `luxel build failed:\n${run.stdout}${run.stderr}`);
  const screenHost = await startHost(join(root, 'luxel.config.json'), 0);
  const at = `http://127.0.0.1:${screenHost.port}`;
  const list = { view: 'year', zone: 'months', path: 'months', count: 13, max: 12 };
  const refusedHere = (from, where) => {
    const errors = logged.slice(from).filter((l) => l.level === 'error' && typeof l.error === 'string');
    assert.equal(errors.length, 1, JSON.stringify(logged.slice(from)));
    assert.equal(errors[0].error, 'LUXEL-E029', refusalText(list, where));
  };
  try {
    handlers();
    const mark = logged.length;
    const page = await fetch(`${at}/dom/year`);
    assert.equal(page.status, 200, JSON.stringify(logged.slice(mark)));
    assert.equal(rows(await page.text(), 'm'), 12);
    const cookie = (page.headers.getSetCookie()[0] ?? '').split(';')[0];
    const view = await fetch(`${at}/_luxel/view/year`, { headers: { Cookie: cookie } });
    const state = await view.json();
    assert.equal(state.zones.months.items.length, 12);
    const event = () =>
      fetch(`${at}/_luxel/event`, {
        method: 'POST',
        headers: { Origin: at, Cookie: cookie, 'X-CSRF-Token': view.headers.get('x-luxel-csrf'), Avt: state.viewToken, 'Content-Type': 'application/json' },
        body: JSON.stringify([PROTOCOL_VERSION, 'year', 0, state.stateVersion, []]),
      });
    const control = await event();
    assert.equal(control.status, 200, await control.text());
    // One insert (a write: the second event of the screen) onto 11 months is stored and answered; the
    // next one, onto the 12 the list now holds, is refused: the screen's load, run again inside the
    // event, counts 13.
    const add = () =>
      fetch(`${at}/_luxel/event`, {
        method: 'POST',
        headers: { Origin: at, Cookie: cookie, 'X-CSRF-Token': view.headers.get('x-luxel-csrf'), Avt: state.viewToken, 'Content-Type': 'application/json' },
        body: JSON.stringify([PROTOCOL_VERSION, 'year', 1, EID(), state.stateVersion, []]),
      });
    process.env.YEAR_SCREEN_MONTHS = '11';
    const added = await add();
    assert.equal(added.status, 200, await added.text());
    // P4 (ADR-068): the applied insert moved the view's version; the page reloads its state.
    state.stateVersion = (await (await fetch(`${at}/_luxel/view/year`, { headers: { Cookie: cookie } })).json()).stateVersion;
    const from = logged.length;
    const full = await add();
    refusedAnswer({ status: full.status, body: await full.text() }, 'ctx.insert onto a full list');
    refusedHere(from, 'load');
    // This app's store has no transaction over its rows: both rows are still there. 11 + 2 from now on.
    process.env.YEAR_SCREEN_MONTHS = '10';
    assert.equal((await fetch(`${at}/dom/year`)).status, 200);
    process.env.YEAR_SCREEN_MONTHS = '11';
    for (const [what, request, where] of [
      ['page', () => fetch(`${at}/dom/year`), 'load'],
      ['state read', () => fetch(`${at}/_luxel/view/year`, { headers: { Cookie: cookie } }), 'load'],
      ['ctx.update', event, 'event'],
    ]) {
      const from = logged.length;
      const res = await request();
      refusedAnswer({ status: res.status, body: await res.text() }, what);
      refusedHere(from, where);
    }
  } finally {
    await screenHost.close();
  }
});
