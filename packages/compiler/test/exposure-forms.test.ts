// 0.2.0-beta.1 (review of D2): the build's exposure check (LUXEL-E027) reads every public output in
// each form a client can receive it (@luxel-framework/check publicForms), whoever wrote the file:
// the compiler (the transition stylesheet) or the app (an authored stylesheet).
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { type BuildResult, buildProject, formatText } from '../src/index.js';

const repo = join(import.meta.dirname, '../../../..');

/** The transitions fixture with a Text bound to the server state path "demo.heading", and a state path no zone binds ("demo.unbound"). */
function project(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-exposure-forms-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'app');
  cpSync(join(repo, 'tests/fixtures/transitions-app'), root, { recursive: true });
  symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'), 'dir');
  const edit = (file: string, change: (source: string) => string) => {
    const path = join(root, file);
    const source = readFileSync(path, 'utf8');
    const changed = change(source);
    assert.notEqual(changed, source, `${file}: the edit applies`);
    writeFileSync(path, changed);
  };
  edit('server/contract.ts', (s) => s.replace('defineContract,', 'defineContract, text,').replace('index: { state: {}', 'index: { state: { demo: { heading: text(), unbound: text() } }'));
  edit('src/views/index.view.tsx', (s) => s.replace('Stack, View', 'Stack, Text, View').replace('<Link to=', '<Text id="heading" bind="demo.heading" /><Link to='));
  return {
    build: () => buildProject({ root }),
    transitions: () => edit('luxel.config.ts', (s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,')),
    name: (name: string) => edit('src/views/index.view.tsx', (s) => s.replace('transitionName="hero"', `transitionName="${name}"`)),
    styles: (css: string) => edit('src/styles.css', (s) => `${s}\n${css}`),
  };
}

const exposures = (result: BuildResult) => result.diagnostics.filter((d) => d.code === 'LUXEL-E027').map((d) => d.message);

test('a transitionName whose CSS escapes decode to a bound state path fails the build (LUXEL-E027)', async (t) => {
  // The first is the fixture of the review; the others spell the same identifier with other escapes.
  for (const name of [String.raw`demo\.heading`, String.raw`demo\2e heading`, String.raw`demo\00002Eheading`, String.raw`\64 emo\.heading`, String.raw`x-demo\.heading-y`]) {
    await t.test(name, async (subtest) => {
      const app = project(subtest);
      app.transitions();
      app.name(name);
      const result = await app.build();
      assert.equal(result.ok, false, 'the build must fail');
      const found = exposures(result);
      assert.equal(found.length, 1, formatText(result.diagnostics));
      assert.match(found[0] as string, /^The public output assets\/luxel-view-transitions-index\.[a-f0-9]{12}\.css contains the server state path "demo\.heading" \(bound by index\.heading\), written with CSS escapes\.$/);
    });
  }
});

test('controls: a name that decodes to no state path builds, and a name that is not published is not judged', async (t) => {
  const app = project(t);
  app.transitions();
  app.name(String.raw`demo\2d heading`);
  const published = await app.build();
  assert.ok(published.ok, formatText(published.diagnostics));
  const sheet = [...published.files].find(([file]) => file.startsWith('assets/luxel-view-transitions-index.'))?.[1]?.toString('utf8');
  assert.match(sheet ?? '', /view-transition-name:demo\\2d heading\}/);

  // Without transitions: true the name reaches no public output.
  const off = project(t);
  off.name(String.raw`demo\.heading`);
  const result = await off.build();
  assert.ok(result.ok, formatText(result.diagnostics));
  assert.ok([...result.files].every(([file, body]) => file.startsWith('.luxel/') || !body.includes('heading}')));
});

test('an authored stylesheet that spells a bound state path with CSS escapes fails the build (LUXEL-E027)', async (t) => {
  for (const css of [String.raw`.panel::after{content:"demo\2e heading"}`, String.raw`.demo\.heading{color:red}`, '.panel{background:url("/x?demo%2Eheading")}']) {
    await t.test(css, async (subtest) => {
      const app = project(subtest);
      app.styles(css);
      const result = await app.build();
      assert.equal(result.ok, false, 'the build must fail');
      // The authored copy always; the page CSS too when the rule is one the view can use.
      assert.ok(exposures(result).some((message) => /^The public output assets\/styles\.[a-f0-9]{12}\.css contains the server state path "demo\.heading" \(bound by index\.heading\), written with (?:CSS escapes|percent-encoding)\.$/.test(message)), formatText(result.diagnostics));
    });
  }
  const app = project(t);
  app.styles(String.raw`.panel::after{content:"memo\2e heading"}.memo\.heading{color:red}`);
  const control = await app.build();
  assert.ok(control.ok, formatText(control.diagnostics));
});

test('a state path as written is reported as before, without a decoding', async (t) => {
  const app = project(t);
  app.styles('.panel::after{content:"demo.heading"}');
  const result = await app.build();
  assert.equal(result.ok, false);
  assert.ok(exposures(result).some((message) => /^The public output assets\/styles\.[a-f0-9]{12}\.css contains the server state path "demo\.heading" \(bound by index\.heading\)\.$/.test(message)), formatText(result.diagnostics));
});

// The build judges the names `luxel check` judges: every state path of the contract, not only the
// ones a zone binds.
test('a state path that no zone binds is judged too, as written and decoded (LUXEL-E027)', async (t) => {
  const named = project(t);
  named.transitions();
  named.name(String.raw`demo\.unbound`);
  const first = await named.build();
  assert.equal(first.ok, false, 'the build must fail');
  assert.deepEqual(exposures(first).map((message) => message.replace(/\.[a-f0-9]{12}\./, '.<hash>.')), [
    'The public output assets/luxel-view-transitions-index.<hash>.css contains the server state path "demo.unbound" (a state path of "index"), written with CSS escapes.',
  ]);

  const styled = project(t);
  styled.styles('.panel::after{content:"demo.unbound"}');
  const second = await styled.build();
  assert.equal(second.ok, false, 'the build must fail');
  assert.ok(exposures(second).some((message) => /^The public output assets\/styles\.[a-f0-9]{12}\.css contains the server state path "demo\.unbound" \(a state path of "index"\)\.$/.test(message)), formatText(second.diagnostics));
});
