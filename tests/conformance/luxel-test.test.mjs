// Sprint 12.3, criterion D4 (ADR-061 §5): `luxel test` on the fixture app written as screen files.
//   - the app's screen tests pass against its build, with no browser (the shared cases of
//     tests/fixtures/screen-app/tests/cases.mjs and the session tests);
//   - a screen test fails when the page shows something else (the harness is not vacuous);
//   - mutation of the view: each bound zone of each compiled view removed in turn from the compiled
//     view the page is built from (served page and manifest, before anything is mounted), 100 %
//     detected by the app's suite; the zones are listed in this test's output;
//   - negative control: the same cases without any reading of one zone, and the mutation run
//     reports exactly that zone;
//   - the removal is of the binding, not of a lookup: a suite that never looks a field up and only
//     sends the form fails when that field is removed (its value is not sent);
//   - a mutant whose run did not finish is "not evaluated": never detected, and the run fails;
//   - an action is pressed by the text the served page shows, not by the manifest's label;
//   - a row's action is pressed only if that served row has the button (the item template is not asked);
//   - mutant runs are one at a time, and the unmutated suite must pass again after them: a suite
//     whose runs share state it does not reset is "not evaluated", never "detected";
//   - the build is never compiled by `luxel test`: a source changed after it is refused;
//   - a screen with a declared route path (C5) opens by its id and the page is at its path;
//   - every example of docs/guide/testing-screens.md runs as written.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { buildRoutesApp } from '../helpers/routes-app.mjs';
import { CLI, luxel, ROOT, screenApp } from '../helpers/screen-app.mjs';

// A screen whose form can be sent as it arrives: its select holds the first option the server wrote.
const PLAN = `
import { allow, choice, options, screen, text } from '@luxel-framework/server/screen';
import { Action, Select, Stack, Status, Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';

const s = screen({ state: { current: text(), plans: options({ max: 4 }) }, messages: { chosen: 'Plan chosen: {0}.' } });
let changes = 0;

export default s.define({ subject: 'none',
  route: { loginView: login },
  lockScope: 'view',
  load: s.load(allow(['user']), async (ctx) =>
    ctx.snapshot(1 + changes, { current: 'No plan.', plans: [{ key: 'basic', label: 'Basic' }, { key: 'pro', label: 'Pro' }] }),
  ),
  events: {
    choose: s.event({ target: 'own', policy: allow(['user']), inputs: { plan: choice('local', { required: true }) } }, async ({ plan }, ctx) => {
      changes += 1;
      return ctx.update({ current: plan }).success(ctx.message.chosen(plan)).version(1 + changes);
    }),
  },
  view: ({ state, events }) => (
    <View title="Plan" dataClass="internal">
      <Text bind={state.current} as="p" />
      <Stack as="form">
        <Select for={events.choose.inputs.plan} label="Plan" options={state.plans} />
        <Action id="choose" event={events.choose} status="result">Choose</Action>
      </Stack>
      <Status id="result" />
    </View>
  ),
});
`;
// It never looks the field up: it presses the action and reads what the server answered.
const PLAN_TEST = `
import { open, test } from '@luxel-framework/cli/test';
test('the form is sent as it arrives', async (t) => {
  if (process.env.DIE_WITHOUT && process.env.LUXEL_TEST_REMOVE_ZONE === process.env.DIE_WITHOUT) process.kill(process.pid, 'SIGKILL');
  const page = await open('plan', { as: { userId: 'u-plan', roles: ['user'] } });
  const pressed = await page.press('Choose');
  t.equal(pressed.outcome, 'applied');
  t.equal(page.status(), 'Plan chosen: basic.');
  t.equal(page.text('current'), 'basic');
});
`;

let app;
let planApp;
before(() => {
  app = screenApp();
  planApp = screenApp({ build: false });
  writeFileSync(join(planApp.dir, 'src', 'screens', 'plan.screen.tsx'), PLAN);
  const built = luxel(['build'], planApp.dir);
  assert.equal(built.status, 0, built.stderr);
  writeFileSync(join(planApp.dir, 'tests', 'plan.test.mjs'), PLAN_TEST);
});
after(() => {
  app?.remove();
  planApp?.remove();
});

const summary = (output) => Object.fromEntries([...output.matchAll(/^ℹ (tests|pass|fail|cancelled|skipped) (\d+)$/gm)].map((m) => [m[1], Number(m[2])]));

test('luxel test: the fixture app\'s screen tests pass against its build, without a browser', () => {
  const run = luxel(['test'], app.dir);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const counts = summary(run.stdout);
  assert.equal(counts.fail, 0);
  assert.equal(counts.skipped, 0);
  assert.equal(counts.pass, counts.tests);
  // The five shared cases and the four session tests.
  assert.equal(counts.tests, 9, run.stdout);
});

test('a screen test fails when the page shows another text, and says which', () => {
  const file = join(app.dir, 'control', 'wrong-text.test.mjs');
  mkdirSync(join(app.dir, 'control'), { recursive: true });
  const source = (expected) => `
import { open, test } from '@luxel-framework/cli/test';
test('the summary of an empty book', async (t) => {
  const page = await open('contacts', { as: { userId: 'u-control', roles: ['user'] } });
  t.equal(page.text('summary'), ${JSON.stringify(expected)});
});
`;
  writeFileSync(file, source('3 contacts · page 1 of 1'));
  const wrong = luxel(['test', file], app.dir);
  assert.equal(wrong.status, 1, wrong.stdout);
  assert.match(wrong.stdout, /No contacts yet\. Add the first one above\./);
  assert.equal(summary(wrong.stdout).fail, 1);
  // Control: the same test with the text the page shows passes.
  writeFileSync(file, source('No contacts yet. Add the first one above.'));
  const right = luxel(['test', file], app.dir);
  assert.equal(right.status, 0, right.stdout + right.stderr);
});

test('mutation of the view: every bound zone removed in turn makes the app\'s suite fail (100 %)', (t) => {
  const run = luxel(['test', '--mutate-bindings', '--json'], app.dir);
  const report = JSON.parse(run.stdout);
  for (const zone of report.zones) t.diagnostic(`${zone.view}/${zone.zone} (${zone.kind}): ${zone.detected ? 'detected' : 'NOT DETECTED'}`);
  t.diagnostic(`${report.detected} of ${report.total} bound zones detected`);
  // The bound zones are the ones the compiled views give a slot (read from the build, not listed here by
  // hand), and after them the view's sign-out form (<Logout>): it has no slot, and a test that signs out fails without it.
  const expected = ['contacts', 'login'].flatMap((view) => [...new Set(JSON.parse(readFileSync(join(app.dir, 'manifests', `${view}.json`), 'utf8')).addresses), ...(view === 'contacts' ? ['logout'] : [])].map((zone) => `${view}/${zone}`));
  assert.deepEqual(report.zones.find((z) => z.zone === 'logout'), { view: 'contacts', zone: 'logout', kind: 'sign-out', detected: true });
  assert.deepEqual(report.zones.map((z) => `${z.view}/${z.zone}`), expected);
  assert.ok(expected.includes('contacts/summary') && expected.includes('contacts/rows') && expected.includes('login/password'), expected.join(' '));
  assert.deepEqual(report.zones.filter((z) => !z.detected), []);
  assert.equal(report.detected, report.total);
  assert.equal(report.ok, true);
  assert.equal(run.status, 0);
});

test('negative control: a suite that never reads one zone, and the mutation run reports exactly that zone', () => {
  // The shared cases with every expectation on the summary text taken out: nothing else changes.
  const file = join(app.dir, 'control', 'ignores-summary.test.mjs');
  mkdirSync(join(app.dir, 'control'), { recursive: true });
  writeFileSync(
    file,
    `
import { open, test } from '@luxel-framework/cli/test';
import { cases } from '../tests/cases.mjs';
import { runSteps } from '../tests/steps.mjs';
const blind = (step) => (step.expect ? { expect: { ...step.expect, text: {} } } : step);
for (const { name, steps } of cases) test(name, (t) => runSteps(steps.map(blind), { open, t }));
`,
  );
  // The text form of the report (the JSON form is read by the test above).
  // The fixture's stores are in memory, one per test process: runs may overlap (--jobs).
  const run = luxel(['test', '--mutate-bindings', '--jobs', '4', file], app.dir);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /contacts\/summary\s+text\s+NOT DETECTED: no test fails without it/);
  assert.equal(run.stderr.match(/NOT DETECTED/g).length, 1, run.stderr);
  assert.equal(run.stderr.match(/ {2}detected$/gm).length, 11, run.stderr);
  assert.match(run.stderr, /11 of 12 detected — 1 zone\(s\) no test would miss/);
});

const planZones = (report) => Object.fromEntries(report.zones.filter((z) => z.view === 'plan').map((z) => [z.zone, z.error !== undefined ? 'not evaluated' : z.detected ? 'detected' : 'not detected']));

test('the binding is removed, not a lookup: a suite that only sends the form fails without the field, because its value is not sent', () => {
  const file = join(planApp.dir, 'tests', 'plan.test.mjs');
  // Control: with the view as compiled the select's first option travels and the handler answers.
  const whole = luxel(['test', file], planApp.dir);
  assert.equal(whole.status, 0, whole.stdout + whole.stderr);
  assert.equal(summary(whole.stdout).pass, 1);
  // Without the field's binding the same press sends no value, and the server's validation answers.
  const without = luxel(['test', file], planApp.dir, { LUXEL_TEST_REMOVE_ZONE: 'plan/plan' });
  assert.equal(without.status, 1, without.stdout);
  assert.equal(summary(without.stdout).fail, 1);
  assert.match(without.stdout, /actual: 'VALIDATION'/);
  assert.match(without.stdout, /expected: 'applied'/);
  // And the mutation run counts it: every zone of the screen is detected by this one test.
  const run = luxel(['test', '--mutate-bindings', '--jobs', '4', '--json', file], planApp.dir);
  const report = JSON.parse(run.stdout);
  assert.deepEqual(planZones(report), { current: 'detected', plan: 'detected', choose: 'detected', result: 'detected' });
  assert.equal(report.errors, 0);
});

test('a mutant whose test process is killed is "not evaluated": not detected, not missed, and the run fails', () => {
  const file = join(planApp.dir, 'tests', 'plan.test.mjs');
  const env = { DIE_WITHOUT: 'plan/result' };
  const run = luxel(['test', '--mutate-bindings', '--jobs', '4', '--json', file], planApp.dir, env);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const report = JSON.parse(run.stdout);
  assert.deepEqual(planZones(report), { current: 'detected', plan: 'detected', choose: 'detected', result: 'not evaluated' });
  const killed = report.zones.find((z) => z.view === 'plan' && z.zone === 'result');
  assert.equal(killed.detected, false);
  assert.match(killed.error, /plan\.test\.mjs was ended by SIGKILL/);
  assert.equal(report.errors, 1);
  assert.equal(report.ok, false);
  // Only zones whose removal made a test fail are counted.
  assert.equal(report.detected, report.zones.filter((z) => z.detected).length);
  assert.equal(report.detected, 3);
  // The text form says so on the zone's line and in the total.
  const text = luxel(['test', '--mutate-bindings', '--jobs', '4', file], planApp.dir, env);
  assert.equal(text.status, 1);
  assert.match(text.stderr, /plan\/result\s+status\s+error: not evaluated \(the process of .*plan\.test\.mjs was ended by SIGKILL\)/);
  assert.match(text.stderr, /3 of 16 detected — 12 zone\(s\) no test would miss — 1 zone\(s\) not evaluated/);
});

test('an action is pressed by the text the served page shows: a button whose text was changed or emptied is not pressable by the old label', () => {
  // The compiled template of the screen, changed after the build; its manifest still says "Choose".
  const assets = join(planApp.dir, 'assets');
  const template = join(assets, readdirSync(assets).find((f) => /^plan\.[0-9a-f]+\.html$/.test(f)));
  const compiled = readFileSync(template, 'utf8');
  assert.match(compiled, />Choose<\/button>/);
  assert.equal(JSON.parse(readFileSync(join(planApp.dir, 'manifests', 'plan.json'), 'utf8')).zones.find((z) => z.zoneId === 'choose').label, 'Choose');
  const script = join(planApp.dir, 'tests', 'press.mjs');
  writeFileSync(
    script,
    `
import { close, open } from '@luxel-framework/cli/test';
const out = { label: null, presses: {} };
try {
  const page = await open('plan', { as: { userId: 'u-press', roles: ['user'] } });
  out.label = page.action({ zone: 'choose' }).label;
  for (const [name, how] of [['old', 'Choose'], ['new', 'Pick'], ['id', { zone: 'choose' }]]) {
    try {
      out.presses[name] = (await page.press(how)).outcome;
    } catch (error) {
      out.presses[name] = error.name + ': ' + error.message;
    }
  }
} finally {
  await close();
}
console.log('RESULT ' + JSON.stringify(out));
`,
  );
  const run = () => {
    const { LUXEL_ENV: _env, NODE_TEST_CONTEXT: _context, ...env } = process.env;
    const child = spawnSync(process.execPath, [script], { cwd: planApp.dir, encoding: 'utf8', env: { ...env, LUXEL_TEST_ROOT: planApp.dir } });
    const line = child.stdout.split('\n').find((l) => l.startsWith('RESULT '));
    assert.ok(line, child.stdout + child.stderr);
    return JSON.parse(line.slice(7));
  };
  try {
    // Control: as compiled, the label is the button's text and it is pressable by it.
    const asBuilt = run();
    assert.equal(asBuilt.label, 'Choose');
    assert.equal(asBuilt.presses.old, 'applied');
    assert.match(asBuilt.presses.new, /shows no action labelled "Pick" \(it has: "Choose"\)/);

    writeFileSync(template, compiled.replace('>Choose</button>', '>Pick</button>'));
    const changed = run();
    assert.equal(changed.label, 'Pick');
    assert.match(changed.presses.old, /ScreenTestError: screen "plan" shows no action labelled "Choose" \(it has: "Pick"\)/);
    assert.equal(changed.presses.new, 'applied');

    writeFileSync(template, compiled.replace('>Choose</button>', '></button>'));
    const emptied = run();
    assert.equal(emptied.label, '');
    assert.match(emptied.presses.old, /ScreenTestError: screen "plan" shows no action labelled "Choose"/);
    // Not by its id either: a person has nothing to press.
    assert.match(emptied.presses.id, /ScreenTestError: screen "plan": the action "choose" shows no text in the served page/);
  } finally {
    writeFileSync(template, compiled);
  }
});

// The harness's own host module, by its file: the script below puts a proxy in front of the host it starts.
const HARNESS_HOST = pathToFileURL(join(dirname(CLI), 'test', 'host.js')).href;
const ROW_SCRIPT = `// Serves the app's pages through a proxy that takes the "Remove" button out of ONE served row.
import { createServer } from 'node:http';
import { close, Page } from '@luxel-framework/cli/test';
const { openSession, testHost } = await import(process.env.HARNESS_HOST);
const out = {};
const host = await testHost();
let strip = '';
const proxy = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (!['host', 'connection', 'content-length', 'accept-encoding'].includes(name)) headers.set(name, String(value));
  if (headers.has('origin')) headers.set('origin', host.origin);
  const answer = await fetch(host.origin + req.url, { method: req.method, headers, redirect: 'manual', ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
  let body = Buffer.from(await answer.arrayBuffer());
  if (strip && (answer.headers.get('content-type') ?? '').includes('text/html')) {
    const html = body.toString('utf8');
    const row = new RegExp(\`<tr[^>]*data-key="[^"]*"[^>]*>(?:(?!</tr>).)*\${strip}(?:(?!</tr>).)*</tr>\`, 's').exec(html);
    out.rowFound = row !== null;
    if (row) {
      const without = row[0].replace(/<button[^>]*data-a="0"[^>]*>[^<]*<\\/button>/, '');
      out.buttonRemoved = without !== row[0];
      body = Buffer.from(html.replace(row[0], without));
    }
  }
  const sent = {};
  answer.headers.forEach((value, name) => {
    if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'set-cookie'].includes(name)) sent[name] = value;
  });
  res.writeHead(answer.status, { ...sent, 'set-cookie': answer.headers.getSetCookie() });
  res.end(body);
});
await new Promise((ready) => proxy.listen(0, '127.0.0.1', ready));
try {
  const through = { ...host, origin: \`http://127.0.0.1:\${proxy.address().port}\` };
  const page = new Page(through, 'dom', await openSession(host, { userId: 'u-row', roles: ['user'] }));
  await page.goto('contacts');
  for (const name of ['Ann', 'Bob']) {
    page.fill({ Name: name, Email: \`\${name.toLowerCase()}@example.com\` });
    await page.press('Add');
  }
  // The page is loaded again: both rows are now rows the server wrote; Bob's arrives without its button.
  strip = 'Bob';
  await page.reload();
  out.rows = page.rows('Contacts').map((row) => ({ name: row.cells[0], actions: row.actions }));
  const press = async (...args) => {
    try {
      return (await page.pressIn('Contacts', ...args)).outcome;
    } catch (error) {
      return \`\${error.name}: \${error.message}\`;
    }
  };
  out.bobByLabel = await press('Bob', 'Remove');
  out.bobAlone = await press('Bob');
  out.afterRefusals = page.rows('Contacts').map((row) => row.cells[0]);
  out.ann = await press('Ann', 'Remove');
  out.afterAnn = page.rows('Contacts').map((row) => row.cells[0]);
  // A row that arrives in an answer is written by the runtime from the item template: it has the button.
  strip = '';
  page.fill({ Name: 'Cy', Email: 'cy@example.com' });
  await page.press('Add');
  out.afterAdd = page.rows('Contacts').map((row) => ({ name: row.cells[0], actions: row.actions }));
  out.cy = await press('Cy', 'Remove');
} finally {
  await new Promise((closed) => proxy.close(closed));
  proxy.closeAllConnections?.();
  await close();
}
console.log(\`RESULT \${JSON.stringify(out)}\`);
`;

test('the sign-out form (<Logout>) is pressed as the browser form it is: listed with its served text, answered 303, the page becomes the destination and the session is over', () => {
  const file = join(app.dir, 'tests', 'sign-out.test.mjs');
  writeFileSync(
    file,
    `
import { open, test } from '@luxel-framework/cli/test';
test('signing out, by the text of the button and by its zone', async (t) => {
  for (const how of ['Sign out', { zone: 'logout' }]) {
    const page = await open('contacts', { as: { userId: 'u-out', roles: ['user'] } });
    t.deepEqual(page.action(how), { label: 'Sign out', disabled: false });
    t.deepEqual(await page.press(how), { outcome: 'applied' });
    t.equal(page.screen, 'login');
    t.equal(page.path, '/dom/login');
    // The destination has no sign-out form, and the session of the page is over.
    t.throws(() => page.action('Sign out'), /shows no action labelled "Sign out" \\(it has: "Sign in"\\)/);
    await page.goto('contacts');
    t.equal(page.screen, 'login');
  }
});
`,
  );
  // The compiled view has it as a form, not as an event: nothing in the manifest sends it.
  const manifest = JSON.parse(readFileSync(join(app.dir, 'manifests', 'contacts.json'), 'utf8'));
  assert.equal(manifest.zones.find((z) => z.zoneId === 'logout').kind, 'text');
  assert.equal(manifest.addresses.includes('logout'), false);
  const run = luxel(['test', file], app.dir);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(summary(run.stdout).pass, 1);
  // Without the form the same test fails: the mutation removes the form with its button.
  const without = luxel(['test', file], app.dir, { LUXEL_TEST_REMOVE_ZONE: 'contacts/logout' });
  assert.equal(without.status, 1, without.stdout);
  assert.match(without.stdout, /shows no action labelled "Sign out" \(it has: "Add"\)/);
  rmSync(file);
});

test('a row action is pressed only when that served row has its button: the template and the manifest having it is not enough', () => {
  const script = join(app.dir, 'tests', 'row.mjs');
  writeFileSync(script, ROW_SCRIPT);
  const { LUXEL_ENV: _env, NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const child = spawnSync(process.execPath, [script], { cwd: app.dir, encoding: 'utf8', env: { ...env, LUXEL_TEST_ROOT: app.dir, HARNESS_HOST } });
  const line = child.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, child.stdout + child.stderr);
  const out = JSON.parse(line.slice(7));
  // The proxy did take the button out of Bob's served row, and only there.
  assert.equal(out.rowFound, true);
  assert.equal(out.buttonRemoved, true);
  assert.deepEqual(out.rows, [
    { name: 'Bob', actions: [] },
    { name: 'Ann', actions: ['Remove'] },
  ]);
  // The manifest still declares the row action, and the item template still has the button.
  const manifest = JSON.parse(readFileSync(join(app.dir, 'manifests', 'contacts.json'), 'utf8'));
  assert.equal(manifest.zones.find((z) => z.zoneId === 'rows').collection.row.actions.length, 1);
  // Refused for the row without it, by label and without a label; nothing was sent: both rows are still there.
  assert.match(out.bobByLabel, /ScreenTestError: screen "contacts": the row "Bob" of "Contacts" has no action labelled "Remove" \(it has: none\)/);
  assert.match(out.bobAlone, /ScreenTestError: screen "contacts": the row "Bob" of "Contacts" has 0 actions/);
  assert.deepEqual(out.afterRefusals, ['Bob', 'Ann']);
  // Control: the row that has it is pressed, and removed by the server.
  assert.equal(out.ann, 'applied');
  assert.deepEqual(out.afterAnn, ['Bob']);
  // A row that arrives in an answer is the runtime's clone of the item template: it has the button; Bob's row keeps its own element.
  assert.deepEqual(out.afterAdd, [
    { name: 'Cy', actions: ['Remove'] },
    { name: 'Bob', actions: [] },
  ]);
  assert.equal(out.cy, 'applied');
});

// Two suites on the plan screen whose runs meet through a file (what a database is to a real app).
const SHARED = (body) => `
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { open, test } from '@luxel-framework/cli/test';
const dir = join(import.meta.dirname, '.state');
mkdirSync(dir, { recursive: true });
const record = join(dir, 'record');
const running = join(dir, 'running');
test('one record, made once', async (t) => {
  ${body}
  const page = await open('plan', { as: { userId: 'u-shared', roles: ['user'] } });
  t.equal((await page.press('Choose')).outcome, 'applied');
  t.equal(page.status(), 'Plan chosen: basic.');
  t.equal(page.text('current'), 'basic');
});
`;

test('a suite whose runs share state it does not reset: the unmutated suite fails when run again, so no zone is evaluated and none is detected', () => {
  // It creates a record that must not exist yet, and leaves it: the first run passes, every later run fails for that reason.
  const file = join(planApp.dir, 'tests', 'leaves-state.test.mjs');
  writeFileSync(file, SHARED("t.equal(existsSync(record), false, 'the record already exists'); writeFileSync(record, 'made');"));
  const run = luxel(['test', '--mutate-bindings', '--json', file], planApp.dir);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const report = JSON.parse(run.stdout);
  // Every mutant run failed, but for the record, not for the zone: none of it counts.
  assert.equal(report.total, 16);
  assert.equal(report.detected, 0);
  assert.equal(report.errors, 16);
  assert.equal(report.ok, false);
  for (const zone of report.zones) {
    assert.equal(zone.detected, false);
    assert.match(zone.error, /the suite, unchanged, fails when it runs again after the mutant runs: its runs share state it does not reset/);
  }
  rmSync(join(planApp.dir, 'tests', '.state'), { recursive: true, force: true });
  const text = luxel(['test', '--mutate-bindings', file], planApp.dir);
  assert.equal(text.status, 1);
  assert.match(text.stderr, /its runs share state it does not reset\. Make every test set up or reset what it needs/);
  assert.match(text.stderr, /0 of 16 detected — 16 zone\(s\) not evaluated/);
  assert.doesNotMatch(text.stderr, / {2}detected$/m);
  rmSync(join(planApp.dir, 'tests', '.state'), { recursive: true, force: true });
  rmSync(file);
});

test('mutant runs are one at a time: a suite that resets its state, and fails if another copy of it is running, is evaluated zone by zone', () => {
  // It resets the record, and holds a marker while it runs: a second copy running at the same time fails on the marker.
  const file = join(planApp.dir, 'tests', 'resets-state.test.mjs');
  writeFileSync(
    file,
    SHARED(`writeFileSync(running, String(process.pid), { flag: 'wx' });
  t.context.after(() => rmSync(running, { force: true }));
  rmSync(record, { force: true });
  writeFileSync(record, 'made');
  await new Promise((later) => setTimeout(later, 150));`),
  );
  const run = luxel(['test', '--mutate-bindings', '--json', file], planApp.dir);
  const report = JSON.parse(run.stdout);
  assert.equal(report.errors, 0, run.stdout);
  // Only the plan screen's zones are detected: a run that met another would have failed for every zone.
  assert.deepEqual(planZones(report), { current: 'detected', plan: 'detected', choose: 'detected', result: 'detected' });
  assert.deepEqual(report.zones.filter((z) => z.view !== 'plan' && z.detected), []);
  assert.equal(report.detected, 4);
  assert.equal(run.status, 1);
  rmSync(join(planApp.dir, 'tests', '.state'), { recursive: true, force: true });
  rmSync(file);
});

test('route table (C5): a screen opens by its id and the page is at its declared path; redirects, sign-in and navigation arrive at paths too', async () => {
  // The route-table fixture: /, /pricing, /sign-in, /account (private), and "status" without a path.
  const tmp = join(import.meta.dirname, '.tmp-luxel-test-routes');
  const routed = await buildRoutesApp(tmp);
  try {
    assert.equal(routed.result.ok, true);
    const routes = JSON.parse(readFileSync(join(routed.dir, 'luxel.config.json'), 'utf8')).routes;
    assert.ok(routes.some((r) => r.path === '/account' && r.view === 'account'), JSON.stringify(routes));
    mkdirSync(join(routed.dir, 'tests'), { recursive: true });
    const file = join(routed.dir, 'tests', 'routes.test.mjs');
    writeFileSync(
      file,
      `
import { open, test } from '@luxel-framework/cli/test';
const at = (page) => [page.screen, page.path];
test('a routed screen, opened by its id, is at its path', async (t) => {
  // The id address answers with a redirect to the path; the harness follows it as a browser does.
  t.deepEqual(at(await open('pricing')), ['pricing', '/pricing']);
  t.deepEqual(at(await open('getting-started')), ['getting-started', '/docs/getting-started']);
  t.deepEqual(at(await open('home')), ['home', '/']);
  // A screen without a path keeps its id address.
  t.deepEqual(at(await open('status')), ['status', '/dom/status']);
});
test('a private routed screen: without a session the sign-in path, with one its own path; signing out navigates to the sign-in path', async (t) => {
  t.deepEqual(at(await open('account')), ['login', '/sign-in']);
  const page = await open('account', { as: { userId: 'u-routes', roles: ['user'] } });
  t.deepEqual(at(page), ['account', '/account']);
  t.equal(page.text('who'), 'Signed in as u-routes');
  t.equal((await page.press('Sign out')).outcome, 'applied');
  t.deepEqual(at(page), ['login', '/sign-in']);
  await page.goto('account');
  t.deepEqual(at(page), ['login', '/sign-in']);
  await page.goto('pricing');
  t.deepEqual(at(page), ['pricing', '/pricing']);
  await page.reload();
  t.deepEqual(at(page), ['pricing', '/pricing']);
});
`,
    );
    const run = luxel(['test', file], routed.dir);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(summary(run.stdout).pass, 2);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('every example of the guide page runs as written against the fixture app', () => {
  const guide = readFileSync(join(ROOT, 'docs', 'guide', 'testing-screens.md'), 'utf8');
  const examples = [...guide.matchAll(/^```js\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
  // Each js block of the page is a whole test file.
  assert.ok(examples.length >= 2, `${examples.length} examples`);
  const guideApp = screenApp();
  try {
    const files = examples.map((source, i) => {
      assert.match(source, /from '@luxel-framework\/cli\/test'/, `example ${i + 1} is not a whole file`);
      const file = join(guideApp.dir, 'tests', `guide-${i + 1}.test.mjs`);
      writeFileSync(file, source);
      return file;
    });
    const run = luxel(['test', ...files], guideApp.dir);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const counts = summary(run.stdout);
    assert.equal(counts.fail, 0);
    assert.ok(counts.tests >= examples.length, run.stdout);
    assert.equal(counts.pass, counts.tests);
  } finally {
    guideApp.remove();
  }
});

test('luxel test does not compile: a screen changed after the build is refused, and accepted again after luxel build', () => {
  const screen = join(app.dir, 'src', 'screens', 'contacts.screen.tsx');
  const later = new Date(Date.now() + 60_000);
  utimesSync(screen, later, later);
  const stale = luxel(['test'], app.dir);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /luxel test: the build is older than a source file \(src\/screens\/contacts\.screen\.tsx\): run `luxel build` again/);
  const now = new Date();
  utimesSync(screen, now, now);
  assert.equal(luxel(['build'], app.dir).status, 0);
  const fresh = luxel(['test', join(app.dir, 'tests', 'sessions.test.mjs')], app.dir);
  assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
});
