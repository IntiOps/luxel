// `luxel test` (Sprint 12.3, ADR-061 §5): the page model's parts, without a host. The served page is
// read from a parsed tree with the DOM renderer's own rules; the build is compared with its sources;
// the command refuses what it must. The whole path (real host, real events) is exercised by
// tests/conformance/luxel-test.test.mjs on the fixture app.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import type { StaticManifest, ZoneState } from '@luxel-framework/protocol';
import type { RenderView } from '@luxel-framework/runtime';
import { buildProblem, findBuild, refuseProduction, ScreenTestError } from '../src/test/app.js';
import { attribute, descendants, readPage, templateContent, textOf } from '../src/test/document.js';
import { modelHost, PageModel } from '../src/test/model.js';
import { manifestWithout, removeFromPage, resumeWithout } from '../src/test/mutate.js';
import { boundZones, groupAlive, groupGone, parseStat, procProblem, readerFor, type ProcReader, processAlive, procReader, runSuite, testFiles, verdict } from '../src/test/run.js';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.js');
const TMP = mkdtempSync(join(tmpdir(), 'luxel-screen-test-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

/* ── a served page, as the projector writes one ───────────────────── */

const zones: StaticManifest['zones'] = [
  { zoneId: 'title', kind: 'text', label: 'Orders' },
  { zoneId: 'query', kind: 'input', label: 'Search', input: { inputType: 'text', maxLength: 40, required: false } },
  { zoneId: 'state', kind: 'input', label: 'State', input: { inputType: 'select', maxLength: 20, required: false, maxOptions: 5 } },
  { zoneId: 'go', kind: 'action', label: 'Search', action: { event: 'search', statusZone: 'result' } },
  { zoneId: 'result', kind: 'status' },
  { zoneId: 'total', kind: 'text' },
  { zoneId: 'rows', kind: 'collection', label: 'Orders', collection: { itemKind: 'row', maxItems: 5, row: { texts: 2, inputs: [], numbers: [], enums: [], actions: [{ event: 'open' }, { event: 'cancel' }] } } },
  { zoneId: 'pages', kind: 'collection', label: 'Pages', collection: { itemKind: 'action', maxItems: 5, action: { event: 'page' } } },
];
const manifest = { viewId: 'orders', zones, events: [], addresses: ['query', 'state', 'go', 'result', 'total', 'rows', 'pages'] } as unknown as StaticManifest;

const ROW = (key: string, a: string, b: string) =>
  `<tr data-zone="rows" data-key="${key}"><td data-f="t0">${a}</td><td data-f="t1">${b}</td><td><button type="button" data-a="0">Open</button><button type="button" data-a="1">Cancel order</button></td></tr>`;
const body = (options: { status?: string; rows?: string; slots?: (html: string) => string } = {}) => {
  const view =
    '<main><h1 data-zone="title">Orders</h1><form>' +
    '<label for="orders-query">Search for</label><input id="orders-query" name="query" data-zone="query" data-s="0" value="lamp &amp; shade">' +
    '<select id="orders-state" data-zone="state" data-s="1" disabled><option value="any">Any</option><option value="open" selected>Open</option></select>' +
    '<button type="submit" data-zone="go" data-s="2" aria-busy="false">Search</button></form>' +
    `<div aria-live="polite" data-zone="result" data-s="3">${options.status ?? ''}</div>` +
    '<p data-zone="total" data-s="4">2 orders &lt; 10</p>' +
    `<table><tbody data-zone="rows" data-s="5"><template>${ROW('', '', '')}</template>${options.rows ?? ROW('o1', 'Lamp', '€ 20.00') + ROW('o2', 'Shade', '€ 5.50')}</tbody></table>` +
    '<div data-zone="pages" data-s="6"><template><button type="button" data-zone="pages" data-f="t0" data-key=""></button></template>' +
    '<button type="button" data-zone="pages" data-f="t0" data-key="p1" disabled>1</button><button type="button" data-zone="pages" data-f="t0" data-key="p2">2</button></div></main>';
  return (options.slots ?? ((html) => html))(view);
};
const page = (view: string) =>
  `<!doctype html><html lang="en"><head><title>Orders · Shop</title></head><body><div data-luxel-context data-luxel-view="orders" data-luxel-manifest="/_luxel/m/orders.json">${view}<script type="application/json" id="luxel-resume">{"v":7,"t":"tok","c":"csrf"}</script></div></body></html>`;

async function resume(html: string, without?: string): Promise<{ model: PageModel; state: Record<string, ZoneState>; typed: Record<string, string> }> {
  const context = readPage(html).contexts[0];
  assert.ok(context);
  // `without`: the view as --mutate-bindings gives it to the page model (page and manifest without the zone).
  if (without !== undefined) removeFromPage(context, without);
  const mounted = without === undefined ? manifest : manifestWithout(manifest, without);
  const model = new PageModel();
  const typed: Record<string, string> = {};
  const view = { manifest: mounted, zoneIds: mounted.zones.map((z) => z.zoneId), profile: undefined } as unknown as RenderView;
  const state = await model.resume(modelHost(context, without), view, {
    input: (zone, value) => {
      typed[zone] = value;
    },
    submit: () => undefined,
  });
  return { model, state, typed };
}

test('the served page: title, context element and resume block are read from the parsed tree', () => {
  const served = readPage(page(body()));
  assert.equal(served.title, 'Orders · Shop');
  assert.equal(served.contexts.length, 1);
  const context = served.contexts[0];
  assert.ok(context);
  assert.equal(attribute(context, 'data-luxel-view'), 'orders');
  assert.equal(attribute(context, 'data-luxel-profile'), undefined);
  // The core's lookup of the resume block: the context's own (a direct child), as text.
  assert.equal(modelHost(context).querySelector(':scope > script')?.textContent, '{"v":7,"t":"tok","c":"csrf"}');
  // A template's content is not part of the document: only the two filled rows are found.
  assert.equal(descendants(context).filter((e) => e.tagName === 'tr').length, 2);
  const template = descendants(context).find((e) => e.tagName === 'template');
  assert.ok(template);
  assert.equal(templateContent(template)[0]?.tagName, 'tr');
  const total = descendants(context).find((e) => attribute(e, 'data-zone') === 'total');
  assert.ok(total);
  assert.equal(textOf(total), '2 orders < 10');
});

test('a context without a resume block has none (a script nested deeper is not the context\'s)', () => {
  const html = '<div data-luxel-context data-luxel-view="orders"><main><script type="application/json" id="luxel-resume">{}</script></main></div>';
  const context = readPage(html).contexts[0];
  assert.ok(context);
  assert.equal(modelHost(context).querySelector(':scope > script'), null);
});

test('the page model resumes the slots the server filled: texts, disabled, values, items', async () => {
  const { model, state, typed } = await resume(page(body()));
  assert.deepEqual(state['total'], { text: '2 orders < 10' });
  assert.deepEqual(state['query'], { disabled: false });
  assert.deepEqual(state['state'], { disabled: true });
  assert.deepEqual(state['go'], { disabled: false });
  // An idle status slot shows nothing.
  assert.deepEqual(state['result'], {});
  assert.deepEqual(state['rows']?.items, [
    { key: 'o1', text: ['Lamp', '€ 20.00'] },
    { key: 'o2', text: ['Shade', '€ 5.50'] },
  ]);
  // A plain item is its own text slot; a button item carries its disabled state.
  assert.deepEqual(state['pages']?.items, [
    { key: 'p1', text: '1', disabled: true },
    { key: 'p2', text: '2', disabled: false },
  ]);
  // A zone without a slot (a static text) has an element and no state.
  assert.equal(state['title'], undefined);
  assert.ok(model.elements.has('title'));
  // What the inputs already hold: the value attribute (decoded), the chosen option.
  assert.deepEqual(typed, { query: 'lamp & shade', state: 'open' });
  // A field's label is the page's <label>, not the manifest's.
  assert.equal(model.names.get('query'), 'Search for');
  assert.equal(model.names.get('state'), undefined);
});

test('the labels of a row\'s buttons come from the collection\'s item template, also when the list is empty', async () => {
  const filled = await resume(page(body()));
  assert.deepEqual(filled.model.rowActions.get('rows'), ['Open', 'Cancel order']);
  assert.deepEqual(filled.model.rowActions.get('pages'), []);
  const empty = await resume(page(body({ rows: '' })));
  assert.deepEqual(empty.state['rows']?.items, []);
  assert.deepEqual(empty.model.rowActions.get('rows'), ['Open', 'Cancel order']);
});

test('a row\'s buttons are the ones that row has in the served page, not the template\'s; a row that arrives later is a clone of the template', async () => {
  // The second served row has lost its "Cancel order" button; the template and the manifest still have it.
  const o2 = ROW('o2', 'Shade', '€ 5.50').replace('<button type="button" data-a="1">Cancel order</button>', '');
  const html = page(body({ rows: ROW('o1', 'Lamp', '€ 20.00') + o2 }));
  const context = readPage(html).contexts[0];
  assert.ok(context);
  const model = new PageModel();
  let items = [{ key: 'o1' }, { key: 'o2' }];
  const view = { manifest, zoneIds: zones.map((z) => z.zoneId), profile: undefined, zone: () => ({ state: { items } }) } as unknown as RenderView;
  await model.resume(modelHost(context), view, { input: () => undefined, submit: () => undefined });
  assert.deepEqual(model.rowButtons('rows', 'o1'), ['Open', 'Cancel order']);
  assert.deepEqual(model.rowButtons('rows', 'o2'), ['Open']);
  assert.deepEqual(model.rowActions.get('rows'), ['Open', 'Cancel order']);
  // A key the page does not show has no buttons.
  assert.deepEqual(model.rowButtons('rows', 'o9'), []);
  // An answer: o1 is dropped, o3 arrives. The kept row keeps its own element; the new one is the template's clone.
  items = [{ key: 'o2' }, { key: 'o3' }];
  model.update(['rows']);
  assert.deepEqual(model.rowButtons('rows', 'o1'), []);
  assert.deepEqual(model.rowButtons('rows', 'o2'), ['Open']);
  assert.deepEqual(model.rowButtons('rows', 'o3'), ['Open', 'Cancel order']);
  // A row dropped and sent again is a new element: the template's clone.
  items = [{ key: 'o3' }];
  model.update(['rows']);
  items = [{ key: 'o3' }, { key: 'o2' }];
  model.update(['rows']);
  assert.deepEqual(model.rowButtons('rows', 'o2'), ['Open', 'Cancel order']);
});

test('a status slot: role="alert" is an error, anything else a success, and the text is the message\'s', async () => {
  const error = await resume(page(body({ status: '<p class="notice" role="alert">Not found &amp; gone.</p>' })));
  assert.deepEqual(error.state['result'], { status: 'error', text: 'Not found & gone.' });
  const success = await resume(page(body({ status: '<p class="notice">Saved.</p>' })));
  assert.deepEqual(success.state['result'], { status: 'success', text: 'Saved.' });
});

test('slots that are not dense, not in order or not on the zone of the address table are refused (control: the same page untouched resumes)', async () => {
  await resume(page(body()));
  // A slot index skipped.
  await assert.rejects(resume(page(body({ slots: (html) => html.replace('data-s="4"', 'data-s="9"') }))), /slots/);
  // Two slots swapped: the index no longer names the zone the manifest gives it.
  await assert.rejects(resume(page(body({ slots: (html) => html.replace('data-zone="total" data-s="4"', 'data-zone="title" data-s="4"') }))), /slots/);
  // A slot on a zone the manifest does not declare.
  await assert.rejects(resume(page(body({ slots: (html) => html.replace('data-zone="total" data-s="4"', 'data-zone="other" data-s="4"') }))), /slots/);
});

test('names come from the served page: an action\'s own text, a field\'s <label> or aria-label; never from the manifest', async () => {
  const served = await resume(page(body()));
  assert.equal(served.model.served.get('go'), 'Search');
  // The manifest says "Search" for the field; the page's label says "Search for".
  assert.equal(served.model.names.get('query'), 'Search for');
  const changed = await resume(page(body({ slots: (html) => html.replace('aria-busy="false">Search</button>', 'aria-busy="false">Find</button>') })));
  assert.equal(changed.model.served.get('go'), 'Find');
  const emptied = await resume(page(body({ slots: (html) => html.replace('aria-busy="false">Search</button>', 'aria-busy="false"></button>') })));
  assert.equal(emptied.model.served.get('go'), '');
  const named = await resume(page(body({ slots: (html) => html.replace('<select id="orders-state"', '<select id="orders-state" aria-label="Order state"') })));
  assert.equal(named.model.names.get('state'), 'Order state');
  // Nothing is painted until the runtime asks for it.
  assert.equal(served.model.painted.size, 0);
  served.model.update(['go']);
  assert.deepEqual([...served.model.painted], ['go']);
});

/* ── --mutate-bindings: a zone taken out of the compiled view ─────── */

const EVENTS = [
  { event: 'search', fields: [{ name: 'query', type: 'text' }, { name: 'state', type: 'text' }] },
  { event: 'open', fields: [], param: { collection: 'rows' } },
  { event: 'cancel', fields: [], param: { collection: 'rows' } },
  { event: 'page', fields: [], param: { collection: 'pages' } },
];
const compiled = { ...manifest, events: EVENTS } as unknown as StaticManifest;

test('the manifest without an input: no declaration, no address, and the event no longer carries its field', () => {
  const mutated = manifestWithout(compiled, 'query');
  assert.deepEqual(mutated.zones.map((z) => z.zoneId), ['title', 'state', 'go', 'result', 'total', 'rows', 'pages']);
  assert.deepEqual(mutated.addresses, ['state', 'go', 'result', 'total', 'rows', 'pages']);
  assert.deepEqual(mutated.events.find((e) => e.event === 'search')?.fields.map((f) => f.name), ['state']);
  // The compiled manifest is not changed: requests are still encoded with it.
  assert.deepEqual(compiled.events[0]?.fields.map((f) => f.name), ['query', 'state']);
  assert.equal(compiled.zones.length, 8);
});

test('the manifest without an action, a status or a collection: their events and the references to them go too', () => {
  const noAction = manifestWithout(compiled, 'go');
  assert.deepEqual(noAction.events.map((e) => e.event), ['open', 'cancel', 'page']);
  const noStatus = manifestWithout(compiled, 'result');
  assert.deepEqual(noStatus.zones.find((z) => z.zoneId === 'go')?.action, { event: 'search' });
  assert.deepEqual(noStatus.events.map((e) => e.event), ['search', 'open', 'cancel', 'page']);
  const noRows = manifestWithout(compiled, 'rows');
  assert.deepEqual(noRows.events.map((e) => e.event), ['search', 'page']);
  // A zone the view does not have: the same manifest.
  assert.equal(manifestWithout(compiled, 'nothing'), compiled);
});

test('the page without a zone: its element and its label are gone, the slots are dense again, and the page model resumes it', async () => {
  const context = readPage(page(body())).contexts[0];
  assert.ok(context);
  removeFromPage(context, 'query');
  const left = descendants(context);
  assert.equal(left.some((e) => attribute(e, 'data-zone') === 'query'), false);
  assert.equal(left.some((e) => e.tagName === 'label'), false);
  assert.deepEqual(left.filter((e) => attribute(e, 'data-s') !== undefined).map((e) => `${attribute(e, 'data-zone')}=${attribute(e, 'data-s')}`), ['state=0', 'go=1', 'result=2', 'total=3', 'rows=4', 'pages=5']);
  // The value the removed input held is not given to the runtime: nothing of it can be sent.
  const without = await resume(page(body()), 'query');
  assert.deepEqual(without.typed, { state: 'open' });
  assert.equal(without.model.elements.has('query'), false);
  assert.equal(without.state['query'], undefined);
  assert.deepEqual(without.state['total'], { text: '2 orders < 10' });
  // Control: the untouched view gives the runtime both values.
  assert.deepEqual((await resume(page(body()))).typed, { query: 'lamp & shade', state: 'open' });
  // A collection goes with its items.
  const noRows = await resume(page(body()), 'rows');
  assert.equal(noRows.state['rows'], undefined);
  assert.deepEqual(noRows.state['pages']?.items?.map((i) => i.key), ['p1', 'p2']);
});

test('a sign-out form goes with its button: no empty form is left in the page', () => {
  const html = page(body({ slots: (view) => view.replace('<main>', '<main><form method="post" action="/_luxel/logout"><button type="submit" data-zone="leave">Sign out</button></form>') }));
  const context = readPage(html).contexts[0];
  assert.ok(context);
  assert.equal(descendants(context).filter((e) => e.tagName === 'form').length, 2);
  removeFromPage(context, 'leave');
  const forms = descendants(context).filter((e) => e.tagName === 'form');
  assert.equal(forms.length, 1);
  assert.equal(forms[0] ? attribute(forms[0], 'action') : 'none', undefined);
  assert.equal(descendants(context).some((e) => attribute(e, 'data-zone') === 'leave'), false);
  // A field's form stays when one of its controls goes.
  removeFromPage(context, 'query');
  assert.equal(descendants(context).filter((e) => e.tagName === 'form').length, 1);
});

test('the resume block without a zone keeps everything else', () => {
  assert.equal(resumeWithout('{"v":7,"t":"tok","c":"csrf","z":{"rows":{"n":3},"go":{"d":true}}}', 'rows'), '{"v":7,"t":"tok","c":"csrf","z":{"go":{"d":true}}}');
  assert.equal(resumeWithout('{"v":7,"t":"tok","c":"csrf","z":{"rows":{"n":3}}}', 'rows'), '{"v":7,"t":"tok","c":"csrf"}');
  assert.equal(resumeWithout('{"v":7,"t":"tok","c":"csrf"}', 'rows'), '{"v":7,"t":"tok","c":"csrf"}');
  assert.equal(resumeWithout('not json', 'rows'), 'not json');
});

/* ── --mutate-bindings: what one run of the suite says ────────────── */

const tap = (lines: string[], counts: { tests: number; fail: number; cancelled?: number; skipped?: number; todo?: number }) => {
  const others = counts.fail + (counts.cancelled ?? 0) + (counts.skipped ?? 0) + (counts.todo ?? 0);
  return ['TAP version 13', ...lines, `1..${counts.tests}`, `# tests ${counts.tests}`, '# suites 0', `# pass ${counts.tests - others}`, `# fail ${counts.fail}`, `# cancelled ${counts.cancelled ?? 0}`, `# skipped ${counts.skipped ?? 0}`, `# todo ${counts.todo ?? 0}`, '# duration_ms 80.1', ''].join('\n');
};
const ran = (output: string, code: number | null, more: { signal?: NodeJS.Signals; timedOut?: boolean; spawnError?: string } = {}) =>
  verdict({ code, signal: more.signal ?? null, timedOut: more.timedOut ?? false, output, ...(more.spawnError === undefined ? {} : { spawnError: more.spawnError }) });
const FAILED_TEST = ['not ok 2 - bad', '  ---', '  duration_ms: 1.5', "  type: 'test'", "  failureType: 'testCodeFailure'", "  error: '1 == 2'", "  code: 'ERR_ASSERTION'", '  ...'];
const FILE = (exitCode: string, signal: string) => ['# Subtest: tests/a.test.mjs', 'not ok 1 - tests/a.test.mjs', '  ---', '  duration_ms: 69.0', "  type: 'test'", "  failureType: 'testCodeFailure'", `  exitCode: ${exitCode}`, `  signal: ${signal}`, "  error: 'test failed'", "  code: 'ERR_TEST_FAILURE'", '  ...'];

test('a run is "failed" only when the runner finished and counted a failing test; "passed" only with tests and none failing', () => {
  assert.deepEqual(ran(tap(['ok 1 - fine', ...FAILED_TEST], { tests: 2, fail: 1 }), 1), { kind: 'failed' });
  assert.deepEqual(ran(tap(['ok 1 - fine'], { tests: 1, fail: 0 }), 0), { kind: 'passed' });
});

test('a run that cannot be read as passed or failed is an error, whatever its exit code', () => {
  const reason = (v: ReturnType<typeof verdict>) => (v.kind === 'error' ? v.reason : `(${v.kind})`);
  // The runner did not start, was stopped, or was ended by a signal.
  assert.match(reason(ran('', null, { spawnError: 'spawn node ENOENT' })), /could not start \(spawn node ENOENT\)/);
  assert.match(reason(ran(tap(FAILED_TEST, { tests: 1, fail: 1 }), null, { signal: 'SIGKILL', timedOut: true })), /^timeout: the run was stopped at its time limit$/);
  // Processes of the run that could not be ended: nothing it reported is trusted.
  assert.match(reason(verdict({ code: 1, signal: null, timedOut: false, survivors: true, output: tap(FAILED_TEST, { tests: 1, fail: 1 }) })), /could not be ended/);
  assert.match(reason(ran(tap(FAILED_TEST, { tests: 1, fail: 1 }), null, { signal: 'SIGTERM' })), /ended by SIGTERM/);
  // It exited with 1 and printed no summary (a crash of the runner itself).
  assert.match(reason(ran('TAP version 13\n# Subtest: bad\n', 1)), /without its summary/);
  // A test file's process killed, or exited before its tests finished: the runner counts one failure, which is not a failing test.
  assert.match(reason(ran(tap(FILE('~', "'SIGKILL'"), { tests: 1, fail: 1 }), 1)), /the process of tests\/a\.test\.mjs was ended by SIGKILL/);
  assert.match(reason(ran(tap(FILE('1', '~'), { tests: 1, fail: 1 }), 1)), /the process of tests\/a\.test\.mjs exited with code 1 before its tests finished/);
  // The same next to a real failing test of another file: still not evaluated.
  assert.match(reason(ran(tap([...FAILED_TEST, ...FILE('~', "'SIGKILL'")], { tests: 2, fail: 2 }), 1)), /ended by SIGKILL/);
  // A test that timed out, a cancelled test, no test at all, counts and exit code that disagree.
  assert.match(reason(ran(tap(['not ok 1 - slow', '  ---', "  failureType: 'testTimeoutFailure'", '  ...'], { tests: 1, fail: 1 }), 1)), /a test timed out/);
  assert.match(reason(ran(tap(['ok 1 - fine'], { tests: 2, fail: 0, cancelled: 1 }), 1)), /1 test\(s\) were cancelled/);
  assert.match(reason(ran(tap([], { tests: 0, fail: 0 }), 0)), /no test ran/);
  assert.match(reason(ran(tap(FAILED_TEST, { tests: 1, fail: 1 }), 0)), /counted 1 failing test\(s\) and exited with code 0/);
  assert.match(reason(ran(tap(['ok 1 - fine'], { tests: 1, fail: 0 }), 7)), /counted no failing test and exited with code 7/);
});

test('skipped and todo tests are neither passing nor failing: a run made only of them is not a baseline and not a detection', () => {
  const reason = (v: ReturnType<typeof verdict>) => (v.kind === 'error' ? v.reason : `(${v.kind})`);
  const SKIPPED = ['ok 1 - later # SKIP', '  ---', "  type: 'test'", '  ...'];
  // The runner exits with 0 for these: the exit code alone would call them a passing suite.
  assert.match(reason(ran(tap(SKIPPED, { tests: 1, fail: 0, skipped: 1 }), 0)), /no test passed and none failed \(1 skipped or todo\)/);
  assert.match(reason(ran(tap(['not ok 1 - one day # TODO'], { tests: 1, fail: 0, todo: 1 }), 0)), /no test passed and none failed/);
  assert.match(reason(ran(tap([...SKIPPED, 'not ok 2 - one day # TODO'], { tests: 2, fail: 0, skipped: 1, todo: 1 }), 0)), /no test passed and none failed \(2 skipped or todo\)/);
  // Next to a passing test they change nothing; next to a failing test the run failed.
  assert.deepEqual(ran(tap(['ok 1 - fine', ...SKIPPED], { tests: 2, fail: 0, skipped: 1 }), 0), { kind: 'passed' });
  assert.deepEqual(ran(tap([...SKIPPED, ...FAILED_TEST], { tests: 2, fail: 1, skipped: 1 }), 1), { kind: 'failed' });
});

test('the real runner: an entirely skipped suite is not a baseline, and a suite with one passing test is', async () => {
  const root = mkdtempSync(join(TMP, 'skipped-'));
  writeFileSync(join(root, 'skipped.test.mjs'), "import { test } from 'node:test';\ntest('later', { skip: true }, () => {});\ntest('one day', { todo: true }, () => { throw new Error('not yet'); });\n");
  writeFileSync(join(root, 'passing.test.mjs'), "import { test } from 'node:test';\ntest('fine', () => {});\ntest('later', { skip: true }, () => {});\n");
  const command = { root, files: [], mutate: true, json: false };
  const skipped = await runSuite(command, [join(root, 'skipped.test.mjs')], {}, false);
  assert.equal(skipped.code, 0, skipped.output);
  assert.deepEqual(verdict(skipped), { kind: 'error', reason: 'no test passed and none failed (2 skipped or todo)' });
  assert.deepEqual(verdict(await runSuite(command, [join(root, 'passing.test.mjs')], {}, false)), { kind: 'passed' });
});

test('the time limit ends the whole run: a test file that hangs with an open server is killed with its runner, and its port is free', async () => {
  const root = mkdtempSync(join(TMP, 'hang-'));
  const mark = join(root, 'started.json');
  // The test file's process (not the runner's) holds a listening server and a timer, and never finishes.
  writeFileSync(
    join(root, 'hang.test.mjs'),
    `import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { test } from 'node:test';
test('never ends', async () => {
  const server = createServer(() => {});
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  setInterval(() => {}, 1000);
  writeFileSync(${JSON.stringify(mark)}, JSON.stringify({ pid: process.pid, ppid: process.ppid, port: server.address().port }));
  await new Promise(() => {});
});
`,
  );
  // The harness's own predicate: a killed process nobody collects (a zombie) is not alive.
  const alive = (pid: number): boolean => processAlive(pid);
  const run = await runSuite({ root, files: [], mutate: true, json: false, mutantTimeoutMs: 2_500 }, [join(root, 'hang.test.mjs')], {}, false);
  assert.equal(run.timedOut, true, run.output);
  assert.equal(run.survivors, undefined);
  assert.deepEqual(verdict(run), { kind: 'error', reason: 'timeout: the run was stopped at its time limit' });
  // The server was really up, in a process that is not the runner's.
  assert.ok(existsSync(mark), run.output);
  const started = JSON.parse(readFileSync(mark, 'utf8')) as { pid: number; ppid: number; port: number };
  assert.notEqual(started.pid, started.ppid);
  // Neither the test file's process nor the runner is left, and the port can be bound again.
  assert.equal(alive(started.pid), false);
  assert.equal(alive(started.ppid), false);
  const again = createServer();
  await new Promise<void>((ready, failed) => {
    again.once('error', failed);
    again.listen(started.port, '127.0.0.1', ready);
  });
  await new Promise((closed) => again.close(closed));
});

// A stat line: fields 3 (state), 5 (group) and 20 (threads) are the ones read.
const stat = (pid: number, comm: string, state: string, group: number, threads = 1) => `${pid} (${comm}) ${state} 1 ${group} ${group} 0 -1 4194304 100 0 0 0 1 2 0 0 20 0 ${threads} 0 1000 1 2\n`;
const text = (line: string) => ({ kind: 'stat', text: line }) as const;
const GONE = { kind: 'gone' } as const;
const UNKNOWN = { kind: 'unknown' } as const;

test('/proc/<pid>/stat: state, group and thread count are counted from the last ")", whatever the command is called', () => {
  assert.deepEqual(parseStat('4242 (node) S 4000 4242 4242 0 -1 4194304 100 0 0 0 1 2 0 0 20 0 7 0 1000 1 2\n'), { state: 'S', group: 4242, threads: 7 });
  // A command name with spaces and parentheses, even one that looks like the fields after it.
  assert.deepEqual(parseStat(stat(77, 'my (odd) prog', 'Z', 77)), { state: 'Z', group: 77, threads: 1 });
  assert.deepEqual(parseStat(stat(78, 'a) R 9 9 9) x', 'R', 500, 3)), { state: 'R', group: 500, threads: 3 });
  assert.deepEqual(parseStat(stat(79, '', 'Z', 12, 2)), { state: 'Z', group: 12, threads: 2 });
  // Not a stat line, or one cut before the thread count.
  assert.equal(parseStat(''), null);
  assert.equal(parseStat('80 node S 1 80 80'), null);
  assert.equal(parseStat(stat(81, 'node', '?', 81)), null);
  assert.equal(parseStat('82 (node) S 1 82 82 0 -1 0'), null);
});

const never = (): boolean => {
  throw new Error('signal 0 was not to be asked');
};

test('alive means running: a zombie, a process being removed and a missing process are not; a zombie leader with a live thread is', () => {
  const table: Record<number, string> = {
    10: stat(10, 'node', 'S', 10, 4),
    11: stat(11, 'node', 'Z', 10),
    12: stat(12, 'sleep (z)', 'Z', 12),
    13: stat(13, 'node', 'Z', 12),
    14: stat(14, 'gone', 'X', 14),
    15: stat(15, 'other', 'R', 15),
    // The leader called pthread_exit: a zombie, and one more thread still runs.
    16: stat(16, 'python3', 'Z', 16, 2),
    17: stat(17, 'node', 'Z', 17),
    18: stat(18, 'python3', 'Z', 17, 2),
  };
  const reader: ProcReader = { pids: () => [...Object.keys(table).map(Number), 99], stat: (pid) => (table[pid] === undefined ? GONE : text(table[pid] as string)) };
  const exists = () => true;
  assert.equal(processAlive(10, reader, exists), true);
  assert.equal(processAlive(11, reader, exists), false);
  assert.equal(processAlive(14, reader, exists), false);
  assert.equal(processAlive(99, reader, exists), false);
  assert.equal(processAlive(16, reader, exists), true);
  // Group 10 has a running member; 12 has zombies only; 14 a process being removed; 16 and 17 a zombie leader whose thread runs.
  assert.equal(groupAlive(10, reader, exists), true);
  assert.equal(groupAlive(12, reader, exists), false);
  assert.equal(groupAlive(14, reader, exists), false);
  assert.equal(groupAlive(16, reader, exists), true);
  assert.equal(groupAlive(17, reader, exists), true);
  // Signal 0 fails: nothing exists, and the table is not even read.
  const unread: ProcReader = { pids: never as () => never, stat: never as () => never };
  assert.equal(groupAlive(10, unread, () => false), false);
  // Without /proc the question is signal 0.
  assert.equal(processAlive(process.pid, null), true);
  assert.equal(groupAlive(12, null, exists), true);
  assert.equal(groupAlive(12, null, () => false), false);
});

test('an incomplete scan never says "gone": a table that cannot be listed, a process that cannot be read or understood, leave the answer to signal 0', () => {
  const zombies: Record<number, string> = { 30: stat(30, 'node', 'Z', 30), 31: stat(31, 'node', 'Z', 30) };
  const reader = (extra: Record<number, ReturnType<ProcReader['stat']>>, listed = true): ProcReader => ({
    pids: () => (listed ? [...Object.keys(zombies).map(Number), ...Object.keys(extra).map(Number)] : null),
    stat: (pid) => extra[pid] ?? (zombies[pid] === undefined ? GONE : text(zombies[pid] as string)),
  });
  const exists = () => true;
  // Control: complete scan, zombies only: gone. A process that vanished during the scan is not a gap.
  assert.equal(groupAlive(30, reader({}), exists), false);
  assert.equal(groupAlive(30, reader({ 40: GONE }), exists), false);
  // A process that could not be read (EACCES under hidepid) may be a member: not gone.
  assert.equal(groupAlive(30, reader({ 40: UNKNOWN }), exists), true);
  // A stat that is not understood: the same.
  assert.equal(groupAlive(30, reader({ 40: text('40 (odd) S 1') }), exists), true);
  // The table could not be listed.
  assert.equal(groupAlive(30, reader({}, false), exists), true);
  // In each of those cases signal 0 failing still means gone.
  assert.equal(groupAlive(30, reader({ 40: UNKNOWN }), () => false), false);
  assert.equal(groupAlive(30, reader({}, false), () => false), false);
  // One process: unreadable or not understood, signal 0 decides; vanished, it is gone without asking.
  assert.equal(processAlive(40, reader({ 40: UNKNOWN }), () => true), true);
  assert.equal(processAlive(40, reader({ 40: UNKNOWN }), () => false), false);
  assert.equal(processAlive(40, reader({ 40: text('garbage') }), () => true), true);
  assert.equal(processAlive(40, reader({ 40: GONE }), () => true), false);
});

test('groupGone with a group that holds only a zombie nobody collects, and for which signal 0 succeeds: gone at once, after one scan', async () => {
  let scans = 0;
  let signals = 0;
  const reader: ProcReader = {
    pids: () => {
      scans += 1;
      return [50, 51];
    },
    stat: (pid) => text(pid === 50 ? stat(50, 'node', 'Z', 50) : stat(51, 'other', 'S', 51)),
  };
  const exists = (): boolean => {
    signals += 1;
    return true;
  };
  const started = Date.now();
  assert.equal(await groupGone(50, 5_000, reader, exists), true);
  assert.equal(scans, 1);
  assert.equal(signals, 1);
  assert.ok(Date.now() - started < 1_000);
  // Control: with a running member it waits out its limit and says no.
  const running: ProcReader = { pids: () => [50], stat: () => text(stat(50, 'node', 'S', 50)) };
  assert.equal(await groupGone(50, 120, running, exists), false);
  // Control: a zombie leader with a live thread is waited for too.
  const threaded: ProcReader = { pids: () => [50], stat: () => text(stat(50, 'python3', 'Z', 50, 2)) };
  assert.equal(await groupGone(50, 120, threaded, exists), false);
});

test('signal 0 answering EPERM means "exists, and I cannot see into it": running, whatever the scan says', async () => {
  // A complete, readable scan that shows only zombies (the member that still runs is hidden from it).
  const zombiesOnly: ProcReader = { pids: () => [60], stat: () => text(stat(60, 'node', 'Z', 60)) };
  const empty: ProcReader = { pids: () => [], stat: () => GONE };
  const denied = () => 'denied' as const;
  assert.equal(groupAlive(60, zombiesOnly, denied), true);
  assert.equal(groupAlive(60, empty, denied), true);
  assert.equal(groupAlive(60, null, denied), true);
  assert.equal(await groupGone(60, 100, zombiesOnly, denied), false);
  // One process: the same, even when /proc has no entry for it.
  assert.equal(processAlive(60, empty, denied), true);
  assert.equal(processAlive(60, zombiesOnly, denied), true);
  // Control: the same scans with signal 0 delivered are believed.
  assert.equal(groupAlive(60, zombiesOnly, () => true), false);
  assert.equal(processAlive(60, empty, () => true), false);
});

const MOUNTS = (proc: string) => `22 28 0:21 / /sys rw,nosuid shared:7 - sysfs sysfs rw\n${proc}\n25 28 0:5 / /dev rw - devtmpfs udev rw,size=100k\n`;
const facts = (self: string | null, mountinfo: string | null) => ({ pid: 4242, self: () => self, mountinfo: () => mountinfo });

test('/proc is believed only when it is this process\'s own namespace and is not filtered', () => {
  const plain = MOUNTS('23 28 0:22 / /proc rw,nosuid,nodev,noexec,relatime shared:13 - proc proc rw');
  assert.equal(procProblem(facts('4242', plain)), null);
  assert.equal(procProblem(facts('4242', MOUNTS('23 28 0:22 / /proc rw - proc proc rw,hidepid=0'))), null);
  assert.equal(procProblem(facts('4242', MOUNTS('23 28 0:22 / /proc rw - proc proc rw,hidepid=off'))), null);
  // Another PID namespace's procfs: /proc/self is this process under another number.
  assert.match(procProblem(facts('17', plain)) ?? '', /another PID namespace \(\/proc\/self is 17, this process is 4242\)/);
  // No /proc.
  assert.match(procProblem(facts(null, null)) ?? '', /no \/proc/);
  // Filtered: in the super options (as the kernel lists it), by number or by name, or in the mount options.
  assert.match(procProblem(facts('4242', MOUNTS('23 28 0:22 / /proc rw,relatime - proc proc rw,hidepid=2'))) ?? '', /filtered \(hidepid=2\)/);
  assert.match(procProblem(facts('4242', MOUNTS('23 28 0:22 / /proc rw - proc proc rw,hidepid=invisible'))) ?? '', /filtered \(hidepid=invisible\)/);
  assert.match(procProblem(facts('4242', MOUNTS('23 28 0:22 / /proc rw - proc proc rw,gid=5,hidepid=noaccess'))) ?? '', /filtered \(hidepid=noaccess\)/);
  assert.match(procProblem(facts('4242', MOUNTS('23 28 0:22 / /proc rw,hidepid=1 shared:13 master:2 - proc proc rw'))) ?? '', /filtered \(hidepid=1\)/);
  // Two procfs mounts at /proc, one of them filtered: not believed.
  assert.match(procProblem(facts('4242', `${plain}40 28 0:40 / /proc rw - proc proc rw,hidepid=ptraceable\n`)) ?? '', /filtered/);
  // The mount options cannot be read, or no procfs is listed at /proc (one elsewhere does not count).
  assert.match(procProblem(facts('4242', null)) ?? '', /cannot be read/);
  assert.match(procProblem(facts('4242', MOUNTS('23 28 0:22 / /host/proc rw - proc proc rw'))) ?? '', /no procfs mount at \/proc/);
  // This process's own /proc, as it is here.
  if (procReader() !== null) assert.equal(readerFor(process.pid, procReader()) === null, parseStat(readFileSync('/proc/self/stat', 'utf8'))?.group !== process.pid);
});

test('a run\'s reader: /proc must show the run\'s leader as the leader of its own group, or signal 0 decides (zombies then count as running)', async () => {
  const table = (line: string | null): ProcReader => ({ pids: () => [70], stat: () => (line === null ? GONE : text(line)) });
  const good = table(stat(70, 'node', 'S', 70));
  assert.equal(readerFor(70, good), good);
  // Another namespace's numbers: the pid exists there with another group, or is another process, or is not there.
  assert.equal(readerFor(70, table(stat(70, 'node', 'S', 1))), null);
  assert.equal(readerFor(70, table(null)), null);
  assert.equal(readerFor(70, table('70 (odd) S 1')), null);
  assert.equal(readerFor(70, { pids: () => [70], stat: () => UNKNOWN }), null);
  assert.equal(readerFor(70, null), null);
  // Without a believed reader a group of zombies is "running" for as long as signal 0 finds it: the behaviour before /proc was read.
  const zombiesOnly = table(stat(70, 'node', 'Z', 1));
  assert.equal(await groupGone(70, 100, readerFor(70, zombiesOnly), () => true), false);
  assert.equal(await groupGone(70, 100, readerFor(70, zombiesOnly), () => false), true);
});

test('groupGone scans at least once, checks its limit before and after every scan, and leaves the event loop free between scans', async () => {
  const exists = () => true;
  const running = (scans: { count: number }, busyMs = 0): ProcReader => ({
    pids: () => {
      scans.count += 1;
      // A large process table: the scan holds the event loop this long.
      for (const end = Date.now() + busyMs; Date.now() < end; );
      return [80];
    },
    stat: () => text(stat(80, 'node', 'S', 80)),
  });
  // A limit already over: one scan, no more.
  const once = { count: 0 };
  assert.equal(await groupGone(80, 0, running(once), exists), false);
  assert.equal(once.count, 1);
  // 350 ms with fast scans: one scan every 100 ms at most (4, or 5 if a timer fires late).
  const fast = { count: 0 };
  let ticks = 0;
  const ticker = setInterval(() => {
    ticks += 1;
  }, 10);
  assert.equal(await groupGone(80, 350, running(fast), exists), false);
  clearInterval(ticker);
  assert.ok(fast.count >= 3 && fast.count <= 5, `${fast.count} scans`);
  // Other timers ran in between (a kill timer of another run would have).
  assert.ok(ticks >= 10, `${ticks} ticks`);
  // Slow scans (60 ms each): the pause grows to three scans, so at most 3 fit in 400 ms, and none starts after the limit.
  const slow = { count: 0 };
  const started = Date.now();
  assert.equal(await groupGone(80, 400, running(slow, 60), exists), false);
  assert.ok(slow.count >= 2 && slow.count <= 3, `${slow.count} scans`);
  assert.ok(Date.now() - started < 400 + 60 + 150, `${Date.now() - started} ms`);
});

/** The first output of a helper process, or a failure: it could not start, it ended first, or it said nothing in time. */
function ready(child: ReturnType<typeof spawn>, ms = 5_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const settle = (act: () => void): void => {
      clearTimeout(timer);
      act();
    };
    const timer = setTimeout(() => reject(new Error(`the helper wrote nothing in ${ms} ms`)), ms);
    child.once('error', (error) => settle(() => reject(error)));
    child.once('exit', (code, signal) => settle(() => reject(new Error(`the helper ended before it was ready (code ${code}, signal ${signal})`))));
    child.stdout?.once('data', (chunk: Buffer) => settle(() => resolve(chunk.toString('utf8').trim())));
  });
}

test('a helper that never becomes ready is a failure, not a wait: it ended first, could not start, or said nothing', async () => {
  await assert.rejects(ready(spawn(process.execPath, ['-e', 'process.exit(3)'], { stdio: ['ignore', 'pipe', 'ignore'] })), /ended before it was ready \(code 3/);
  await assert.rejects(ready(spawn(join(TMP, 'no-such-program'), [], { stdio: ['ignore', 'pipe', 'ignore'] })), /ENOENT/);
  const silent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: ['ignore', 'pipe', 'ignore'] });
  await assert.rejects(ready(silent, 150), /wrote nothing in 150 ms/);
  silent.kill('SIGKILL');
  assert.equal(await ready(spawn(process.execPath, ['-e', 'console.log("up"); setTimeout(() => {}, 200)'], { stdio: ['ignore', 'pipe', 'ignore'] })), 'up');
});

/** Ends a helper's process group; a group that is already gone is not an error (the test's own failure is the one to report). */
const endGroup = (group: number): void => {
  try {
    process.kill(-group, 'SIGKILL');
  } catch {
    // Nothing of it is left.
  }
};

const realStat = (pid: number) => {
  const read = procReader()?.stat(pid);
  return read?.kind === 'stat' ? parseStat(read.text) : null;
};
const until = async (condition: () => boolean): Promise<void> => {
  for (let i = 0; i < 300 && !condition(); i++) await new Promise((next) => setTimeout(next, 10));
};

const setsid = spawnSync('setsid', ['true'], { stdio: 'ignore' }).status === 0;
test('a real zombie: signal 0 says it exists, the harness says it is not running, and groupGone says so at once when it is all that is left of a group', { skip: procReader() === null ? 'no /proc on this system' : setsid ? false : 'no setsid command here' }, async () => {
  // `sh` starts a child in a process group of its own that ends at once, and then becomes `sleep`,
  // which never collects it: the child stays a zombie for as long as the sleep runs, under any init.
  // `setsid` gives that child a session and a process group of its own: a group that holds only a zombie.
  const child = spawn('/bin/sh', ['-c', 'setsid true & echo $!; exec sleep 60'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const parent = child.pid as number;
  const closed = new Promise((done) => child.once('close', done));
  try {
    const zombie = Number(await ready(child));
    assert.ok(Number.isInteger(zombie) && zombie > 0);
    await until(() => realStat(zombie)?.state === 'Z');
    // A process that has really ended: Z, one thread (the leader, until collected), a group of its own.
    assert.deepEqual(realStat(zombie), { state: 'Z', group: zombie, threads: 1 });
    // What the first version asked: signal 0 succeeds, on the process and on its group.
    assert.doesNotThrow(() => process.kill(zombie, 0));
    assert.doesNotThrow(() => process.kill(-zombie, 0));
    assert.equal(processAlive(zombie, null), true);
    assert.equal(groupAlive(zombie, null), true);
    // What the harness asks now, with the real /proc and the real signal.
    assert.equal(processAlive(zombie), false);
    assert.equal(groupAlive(zombie), false);
    const started = Date.now();
    assert.equal(await groupGone(zombie, 5_000), true);
    assert.ok(Date.now() - started < 1_000);
    // Control: the sleep's own group is running.
    assert.equal(groupAlive(parent), true);
    assert.equal(await groupGone(parent, 100), false);
  } finally {
    endGroup(parent);
  }
  await closed;
  assert.equal(await groupGone(parent, 5_000), true);
});

const python = spawnSync('python3', ['-c', 'import ctypes, threading'], { stdio: 'ignore' }).status === 0;
test(
  'a real zombie leader with a live thread (the main thread ended with pthread_exit): its process and its group are running',
  { skip: procReader() === null ? 'no /proc on this system' : python ? false : 'no python3 with ctypes here (Node cannot end its main thread alone)' },
  async () => {
    const script = 'import ctypes, os, sys, threading, time\nthreading.Thread(target=time.sleep, args=(60,), daemon=True).start()\nsys.stdout.write(str(os.getpid()) + "\\n")\nsys.stdout.flush()\nctypes.CDLL(None).pthread_exit(None)\n';
    const child = spawn('python3', ['-c', script], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const pid = child.pid as number;
    const closed = new Promise((done) => child.once('close', done));
    try {
      assert.equal(Number(await ready(child)), pid);
      await until(() => realStat(pid)?.state === 'Z');
      const leader = realStat(pid);
      assert.equal(leader?.state, 'Z');
      assert.equal(leader?.threads, 2);
      assert.equal(processAlive(pid), true);
      assert.equal(groupAlive(pid), true);
      assert.equal(await groupGone(pid, 100), false);
    } finally {
      endGroup(pid);
    }
    await closed;
    assert.equal(await groupGone(pid, 5_000), true);
  },
);

test('a page that was not filled by the server cannot be mounted by the page model', () => {
  assert.throws(() => new PageModel().mount(), ScreenTestError);
});

/* ── the build and its sources ────────────────────────────────────── */

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(TMP, 'app-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const at = (root: string, file: string, seconds: number) => utimesSync(join(root, file), seconds, seconds);
const BUILD = {
  'luxel.config.ts': 'export default {};',
  'src/screens/orders.screen.tsx': '// a screen',
  'server/bindings.mjs': '// bindings',
  'luxel.config.json': JSON.stringify({ views: { orders: { manifest: 'manifests/orders.json' }, board: { contexts: ['orders'] } } }),
  'manifests/orders.json': JSON.stringify({ zones, addresses: ['query', 'go', 'go', 'result'] }),
  '.luxel/build.json': JSON.stringify({ files: { 'luxel.config.json': 'sha256-x', 'manifests/orders.json': 'sha256-y' } }),
  'tests/orders.test.mjs': '// a test',
  'tests/helpers/cases.mjs': '// cases',
  'README.md': '# notes',
};
function builtApp(): string {
  const root = app(BUILD);
  for (const file of Object.keys(BUILD)) at(root, file, 1_000);
  at(root, '.luxel/build.json', 2_000);
  // Outputs are written with the build; tests and notes change after it.
  for (const file of ['luxel.config.json', 'manifests/orders.json', 'tests/orders.test.mjs', 'tests/helpers/cases.mjs', 'README.md']) at(root, file, 3_000);
  return root;
}

test('the build: found in the app or its dist/, and missing without its record', () => {
  const root = builtApp();
  assert.equal(findBuild(root)?.out, root);
  assert.equal(buildProblem(root), null);
  const inDist = app(Object.fromEntries(Object.entries(BUILD).map(([file, text]) => [file === 'luxel.config.json' || file.startsWith('manifests/') || file.startsWith('.luxel/') ? `dist/${file}` : file, text])));
  assert.equal(findBuild(inDist)?.out, join(inDist, 'dist'));
  const none = app({ 'luxel.config.ts': 'export default {};', 'luxel.config.json': '{}' });
  assert.equal(findBuild(none), null);
  assert.match(buildProblem(none) ?? '', /no build found .*run `luxel build` first/);
});

test('a source newer than the build is refused and named; outputs, tests and notes are not sources', () => {
  const root = builtApp();
  assert.equal(buildProblem(root), null);
  at(root, 'src/screens/orders.screen.tsx', 4_000);
  assert.match(buildProblem(root) ?? '', /older than a source file \(src\/screens\/orders\.screen\.tsx\): run `luxel build` again/);
  at(root, 'server/bindings.mjs', 4_000);
  at(root, 'luxel.config.ts', 4_000);
  assert.match(buildProblem(root) ?? '', /older than 3 source files \(luxel\.config\.ts, server\/bindings\.mjs, src\/screens\/orders\.screen\.tsx\)/);
});

test('bound zones: the zones of each compiled view\'s address table, once each; test files are found by name', () => {
  const root = builtApp();
  assert.deepEqual(boundZones(root), [
    { view: 'orders', zone: 'query', kind: 'input' },
    { view: 'orders', zone: 'go', kind: 'action' },
    { view: 'orders', zone: 'result', kind: 'status' },
  ]);
  assert.deepEqual(testFiles(root), [join(root, 'tests', 'orders.test.mjs')]);
});

/* ── the command's refusals ───────────────────────────────────────── */

const { LUXEL_ENV: _unset, ...ENV } = process.env;
const luxel = (args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [CLI, 'test', ...args], { encoding: 'utf8', env: { ...ENV, ...env } });

test('luxel test refuses a missing build, an old build and an app without tests, each with its reason', () => {
  const none = app({ 'luxel.config.ts': 'export default {};' });
  const missing = luxel(['--root', none]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /luxel test: no build found/);

  const root = builtApp();
  at(root, 'src/screens/orders.screen.tsx', 4_000);
  const old = luxel(['--root', root]);
  assert.equal(old.status, 1);
  assert.match(old.stderr, /luxel test: the build is older than a source file \(src\/screens\/orders\.screen\.tsx\)/);

  const untested = builtApp();
  rmSync(join(untested, 'tests'), { recursive: true });
  const empty = luxel(['--root', untested]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /luxel test: no test files/);

  const usage = luxel(['--root', root, '--no-such-flag']);
  assert.equal(usage.status, 2);
});

test('luxel test and the harness refuse LUXEL_ENV=production (control: any other value is accepted)', () => {
  const refused = luxel(['--root', builtApp()], { LUXEL_ENV: 'production' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /luxel test: refused: LUXEL_ENV=production/);
  assert.throws(() => refuseProduction({ LUXEL_ENV: 'production' }), ScreenTestError);
  for (const value of [undefined, 'test', 'development']) assert.doesNotThrow(() => refuseProduction(value === undefined ? {} : { LUXEL_ENV: value }));
});
