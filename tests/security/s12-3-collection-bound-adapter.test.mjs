// Sprint 12.3 (C14): the bound of a collection holds for EVERY adapter, also one written by hand
// (`bindings.views`), which does not pass through @luxel-framework/server's adapter factory. The gateway checks
// what any adapter gives, against the view's manifest, before it leaves the server:
//   - a load: the state read (GET /_luxel/view/<view>) and the filled page;
//   - an event's answer: a list replaced whole (a `set` op with items), the inserts of one answer, and
//     one insert onto a list the answer does not give: the gateway loads the adapter's state after the
//     answer and counts (the adapter factory does that itself, inside its transaction).
// One item over the bound: HTTP 500, the generic body, one log line with the collection, the count and
// the bound. Each refusal has its control at exactly the bound.
// What this layer cannot do, and the adapter factory does for defineEvent/screen handlers: refuse
// before the handler's transaction ends. A hand-written adapter has returned (and committed whatever
// it writes) when the gateway sees its answer, exactly as for any other invalid answer it gives.
// The two layers agree: the last test gives both the same answers and compares the refusals.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { startHost } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const MONTHS_APP = join(ROOT, 'tests', 'fixtures', 'months-app');
const TMP = join(import.meta.dirname, '.tmp-collection-bound-adapter');
// The view's events, in the order it declares them (the wire names an event by its index).
const EVENT = { refresh: 0, sync: 1, add: 2, save: 3 };
const VARS = ['ADAPTER_MONTHS', 'ADAPTER_AGENCIES', 'ADAPTER_INSERTS', 'ADAPTER_STORE', 'ADAPTER_DROP', 'MONTHS_APP_NOSTORE', 'MONTHS_APP_DROP', 'MONTHS_APP_MONTHS', 'MONTHS_APP_AGENCIES', 'MONTHS_APP_INSERTS'];
const KEPT = Object.fromEntries(['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', ...VARS].map((name) => [name, process.env[name]]));
const EID = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');

// The app's bindings with a hand-written adapter for the view: it gives zone states and ops itself,
// as many items as the test asks for. No defineEvent handler, no adapter factory.
const BINDINGS = `
import { createMemorySessionStore } from '@luxel-framework/gateway';
export const sessionStore = createMemorySessionStore();
const count = (name, fallback) => Number(process.env[name] ?? fallback);
// Rows an insert stored (ADAPTER_STORE=1): this adapter has no transaction, what it writes is written.
export const stored = [];
export const gone = [];
export const counts = { loads: 0 };
const months = () => [...stored.map((key) => ({ key, text: ['Extra', '0.00'] })), ...Array.from({ length: count('ADAPTER_MONTHS', 12) }, (_, i) => ({ key: \`m\${i + 1}\`, text: [\`Month \${i + 1}\`, '0.00'] }))].filter((item) => !gone.includes(item.key));
// ADAPTER_DROP: a key the "add" event removes before it inserts (deleted only with ADAPTER_STORE=1).
const drops = () => (process.env.ADAPTER_DROP ? [process.env.ADAPTER_DROP] : []).map((key) => {
  if (process.env.ADAPTER_STORE === '1') gone.push(key);
  return { op: 'remove', zoneId: 'months', key };
});
const agencies = () => Array.from({ length: count('ADAPTER_AGENCIES', 10) }, (_, i) => ({ key: \`a\${i + 1}\`, text: [\`Agency \${i + 1}\`, '0.00'] }));
export const views = [
  {
    viewId: 'report',
    public: true,
    // A claim the framework does not take from an adapter object: only the adapters @luxel-framework/server
    // builds count inserts themselves, and it knows them by a registry of its own.
    countsInserts: true,
    load: async () => {
      counts.loads += 1;
      return { stateVersion: 1, zones: { months: { items: months() }, agencies: { items: agencies() } } };
    },
    handleEvent: async (_session, event) => ({
      ok: true,
      stateVersion: 1,
      replayed: false,
      ops:
        event.event === 'report.add'
          ? [...drops(), ...Array.from({ length: count('ADAPTER_INSERTS', 1) }, (_, i) => {
              if (process.env.ADAPTER_STORE === '1') stored.push(\`x\${i + 1}\`);
              return { op: 'insert', zoneId: 'months', key: \`x\${i + 1}\`, state: { text: ['Extra', '0.00'] }, after: '' };
            })]
          : [
              { op: 'set', zoneId: 'months', state: { items: months() } },
              { op: 'set', zoneId: 'agencies', state: { items: agencies() } },
            ],
    }),
  },
];
`;

const hosts = {};
const logged = [];
const stderrWrite = process.stderr.write.bind(process.stderr);

before(async () => {
  mkdirSync(TMP, { recursive: true });
  process.env.LUXEL_VIEW_KEYS = `c14:${Buffer.alloc(32, 14).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  process.stderr.write = (chunk, ...rest) => {
    const text = String(chunk);
    if (!text.startsWith('{"ts":')) return stderrWrite(chunk, ...rest);
    for (const line of text.split('\n')) if (line) logged.push(JSON.parse(line));
    return true;
  };
  for (const kind of ['handwritten', 'defined']) {
    const root = mkdtempSync(join(TMP, `${kind}-`));
    cpSync(MONTHS_APP, root, { recursive: true });
    const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 0, `luxel build failed:\n${run.stdout}${run.stderr}`);
    if (kind === 'handwritten') {
      // The same build, served by the hand-written adapter instead of the compiled handlers.
      const file = join(root, 'luxel.config.json');
      const config = JSON.parse(readFileSync(file, 'utf8'));
      assert.equal(typeof config.events, 'string');
      delete config.events;
      writeFileSync(file, JSON.stringify(config));
      writeFileSync(join(root, 'server', 'bindings.mjs'), BINDINGS);
    }
    const host = await startHost(join(root, 'luxel.config.json'), 0);
    // The same module instance the host runs: the rows the adapter or the handlers stored.
    const bindings = await import(pathToFileURL(join(root, 'server', 'bindings.mjs')).href);
    hosts[kind] = { host, origin: `http://127.0.0.1:${host.port}`, bindings };
  }
});

after(async () => {
  for (const { host } of Object.values(hosts)) await host.close();
  process.stderr.write = stderrWrite;
  for (const [name, value] of Object.entries(KEPT)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

/** What both adapters return from now on: the same numbers for the hand-written one and the fixture's handlers. */
function give({ months, agencies, inserts, store, drop } = {}) {
  for (const name of VARS) delete process.env[name];
  // Rows stored by an earlier case are not this case's.
  hosts.handwritten.bindings.stored.length = 0;
  hosts.handwritten.bindings.gone.length = 0;
  hosts.defined.bindings.data.kept = { months: [], agencies: [] };
  hosts.defined.bindings.data.gone = { months: [], agencies: [] };
  // Both adapters store what they answer, or neither does.
  if (store) process.env.ADAPTER_STORE = '1';
  else process.env.MONTHS_APP_NOSTORE = '1';
  if (drop) for (const name of ['ADAPTER_DROP', 'MONTHS_APP_DROP']) process.env[name] = drop;
  for (const [value, names] of [
    [months, ['ADAPTER_MONTHS', 'MONTHS_APP_MONTHS']],
    [agencies, ['ADAPTER_AGENCIES', 'MONTHS_APP_AGENCIES']],
    [inserts, ['ADAPTER_INSERTS', 'MONTHS_APP_INSERTS']],
  ]) {
    if (value !== undefined) for (const name of names) process.env[name] = String(value);
  }
}
async function session(kind) {
  give();
  const { origin } = hosts[kind];
  const page = await fetch(`${origin}/dom/report`);
  assert.equal(page.status, 200, kind);
  const cookie = (page.headers.getSetCookie()[0] ?? '').split(';')[0];
  const view = await fetch(`${origin}/_luxel/view/report`, { headers: { Cookie: cookie } });
  assert.equal(view.status, 200, kind);
  return { origin, cookie, csrf: view.headers.get('x-luxel-csrf'), state: await view.json() };
}
async function send(s, index, write) {
  const eventId = EID();
  // A 429 is the per-address limit of anonymous events, before any adapter runs: sent again when it says.
  for (;;) {
    const res = await fetch(`${s.origin}/_luxel/event`, {
      method: 'POST',
      headers: { Origin: s.origin, Cookie: s.cookie, 'X-CSRF-Token': s.csrf, Avt: s.state.viewToken, 'Content-Type': 'application/json' },
      body: JSON.stringify([PROTOCOL_VERSION, 'report', index, ...(write ? [eventId] : []), s.state.stateVersion, []]),
    });
    const body = await res.text();
    if (res.status !== 429) return { status: res.status, body };
    await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') ?? 1) * 1000));
  }
}
const rows = (html, key) => html.split(`data-key="${key}`).length - 1;
/** The one error logged since `from`: its code, the collection, the count and the bound (the gateway's line has no state path). */
function refusal(from) {
  const errors = logged.slice(from).filter((l) => l.level === 'error' && typeof l.error === 'string');
  assert.equal(errors.length, 1, JSON.stringify(logged.slice(from)));
  const found = /^LUXEL-E029 \(collection-without-limit\): view report: (?:"[a-z.]+": )?collection "([a-z]+)" has (\d+) items; it allows at most (\d+) \(maxItems\)\. Return at most \d+ items and paginate on the server, or raise the bound where it is declared: /.exec(errors[0].error);
  assert.ok(found, errors[0].error);
  return { zone: found[1], count: Number(found[2]), max: Number(found[3]) };
}
function refused(answer, what) {
  assert.equal(answer.status, 500, what);
  assert.doesNotMatch(answer.body, /Month \d|Agency \d|data-key|"k":/, `${what}: a partial answer`);
}

/** Every exit, as [name, what the adapters give over the bound, the request, what the refusal names]. */
const EXITS = [
  ['the filled page, the exempt list', { months: 13 }, (s) => fetch(`${s.origin}/dom/report`).then(async (r) => ({ status: r.status, body: await r.text() })), { zone: 'months', count: 13, max: 12 }],
  ['the filled page, the other list', { agencies: 11 }, (s) => fetch(`${s.origin}/dom/report`).then(async (r) => ({ status: r.status, body: await r.text() })), { zone: 'agencies', count: 11, max: 10 }],
  ['the state read, the exempt list', { months: 13 }, (s) => fetch(`${s.origin}/_luxel/view/report`, { headers: { Cookie: s.cookie } }).then(async (r) => ({ status: r.status, body: await r.text() })), { zone: 'months', count: 13, max: 12 }],
  ['the state read, the other list', { agencies: 11 }, (s) => fetch(`${s.origin}/_luxel/view/report`, { headers: { Cookie: s.cookie } }).then(async (r) => ({ status: r.status, body: await r.text() })), { zone: 'agencies', count: 11, max: 10 }],
  ['a list replaced whole by an event (set), the exempt list', { months: 13 }, (s) => send(s, EVENT.refresh, false), { zone: 'months', count: 13, max: 12 }],
  ['a list replaced whole by an event (set), the other list', { agencies: 11 }, (s) => send(s, EVENT.refresh, false), { zone: 'agencies', count: 11, max: 10 }],
  // Into an empty list: 13 inserts are more than any list of 12 holds, whatever it held (the answer alone says so).
  ['the inserts of one answer', { months: 0, inserts: 13 }, (s) => send(s, EVENT.add, true), { zone: 'months', count: 13, max: 12 }, { months: 0, inserts: 12, store: true }],
  // One insert onto a list the answer does not give: counted on the state after the event.
  ['one insert onto a full list', { months: 12, inserts: 1, store: true }, (s) => send(s, EVENT.add, true), { zone: 'months', count: 13, max: 12 }, { months: 11, inserts: 1, store: true }],
];
/** The same exits at exactly the bound. */
const CONTROLS = { months: 12, agencies: 10, inserts: 12 };

for (const [what, over, request, names, at] of EXITS) {
  test(`a hand-written adapter: ${what}: one item over the bound is refused; at the bound it is answered (control)`, async () => {
    const s = await session('handwritten');
    give(at ?? CONTROLS);
    const control = await request(s);
    assert.equal(control.status, 200, control.body);
    if (control.body.includes('data-key')) assert.deepEqual([rows(control.body, 'm'), rows(control.body, 'a')], [12, 10]);
    give({ ...CONTROLS, ...over });
    const from = logged.length;
    refused(await request(s), what);
    assert.deepEqual(refusal(from), names);
  });
}

test('the two layers agree: the hand-written adapter (the gateway alone) and the compiled handlers (the adapter factory first) are refused and answered alike', async () => {
  const sessions = { handwritten: await session('handwritten'), defined: await session('defined') };
  for (const [what, over, request, names, at] of EXITS) {
    for (const [label, values, expected] of [
      ['at the bound', at ?? CONTROLS, undefined],
      ['over the bound', { ...CONTROLS, ...over }, names],
    ]) {
      const seen = {};
      for (const kind of ['handwritten', 'defined']) {
        give(values);
        const from = logged.length;
        const answer = await request(sessions[kind]);
        seen[kind] = { status: answer.status, refusal: answer.status === 500 ? refusal(from) : undefined };
      }
      assert.deepEqual(seen.handwritten, { status: expected ? 500 : 200, refusal: expected }, `${what}, ${label}`);
      assert.deepEqual(seen.defined, seen.handwritten, `${what}, ${label}`);
    }
  }
});

test('a hand-written adapter, one insert onto a full list: the gateway loads its state after the answer and refuses; what the adapter wrote stays written (it has no transaction the gateway can undo)', async () => {
  const s = await session('handwritten');
  const { stored, counts, views } = hosts.handwritten.bindings;
  // The adapter says it counts inserts itself (`countsInserts: true`): the gateway counts all the same.
  assert.equal(views[0].countsInserts, true);
  // An answer without an insert costs no load (control).
  give();
  let before = counts.loads;
  assert.equal((await send(s, EVENT.refresh, false)).status, 200);
  assert.equal(counts.loads, before, 'no load after an answer that gives its lists whole');
  // One insert onto 12: one load by the gateway, 13 counted, refused.
  give({ months: 12, inserts: 1, store: true });
  before = counts.loads;
  const from = logged.length;
  refused(await send(s, EVENT.add, true), 'insert onto a full list');
  assert.deepEqual(refusal(from), { zone: 'months', count: 13, max: 12 });
  assert.equal(counts.loads, before + 1);
  // The adapter's row is still there: its bug is shown by every later load, not hidden.
  assert.deepEqual(stored, ['x1']);
  const from2 = logged.length;
  const view = await fetch(`${s.origin}/_luxel/view/report`, { headers: { Cookie: s.cookie } });
  refused({ status: view.status, body: await view.text() }, 'the state read after it');
  assert.deepEqual(refusal(from2), { zone: 'months', count: 13, max: 12 });
  // The compiled handlers, given the same event: refused too, and nothing stored (their transaction).
  const d = await session('defined');
  give({ months: 12, inserts: 1, store: true });
  refused(await send(d, EVENT.add, true), 'the compiled handlers');
  assert.deepEqual(hosts.defined.bindings.data.kept.months, []);
  assert.equal((await fetch(`${d.origin}/_luxel/view/report`, { headers: { Cookie: d.cookie } })).status, 200);
});

test('an answer that is not the state\'s (an insert not stored, a remove not stored): refused for the hand-written adapter by the gateway and for the compiled handlers by the adapter, alike', async () => {
  const mismatch = (from) => {
    const errors = logged.slice(from).filter((l) => l.level === 'error' && typeof l.error === 'string');
    assert.equal(errors.length, 1, JSON.stringify(logged.slice(from)));
    const found = /^LUXEL-E029 \(collection-without-limit\): view report: the answer does not match collection "months" as the view's load gives it after the event: (\d+) item\(s\) it inserts are not in the list, (\d+) item\(s\) it removes are still in it\. /.exec(errors[0].error);
    assert.ok(found, errors[0].error);
    return [Number(found[1]), Number(found[2])];
  };
  for (const [what, values, expected] of [
    ['an insert not stored, onto a full list', { months: 12, inserts: 1 }, [1, 0]],
    ['an insert not stored, onto a list with room', { months: 5, inserts: 1 }, [1, 0]],
    ['a remove and an insert, neither stored', { months: 12, inserts: 1, drop: 'm12' }, [1, 1]],
    // Controls: stored, the same answers are the state's.
    ['an insert stored, onto a list with room', { months: 5, inserts: 1, store: true }, undefined],
    ['a remove and an insert, both stored', { months: 12, inserts: 1, drop: 'm12', store: true }, undefined],
  ]) {
    for (const kind of ['handwritten', 'defined']) {
      const s = await session(kind);
      give(values);
      const from = logged.length;
      const answer = await send(s, EVENT.add, true);
      if (expected) {
        refused(answer, `${kind}: ${what}`);
        assert.deepEqual(mismatch(from), expected, `${kind}: ${what}`);
      } else assert.equal(answer.status, 200, `${kind}: ${what}: ${answer.body}`);
    }
  }
});
