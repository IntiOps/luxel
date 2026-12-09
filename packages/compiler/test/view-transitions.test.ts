import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { type BuildResult, buildProject, formatText } from '../src/index.js';

const repo = join(import.meta.dirname, '../../../..');
const fixture = join(repo, 'tests/fixtures/transitions-app');

function project(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-view-transitions-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'app');
  cpSync(fixture, root, { recursive: true });
  symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'), 'dir');
  const edit = (file: string, change: (source: string) => string) => {
    const path = join(root, file);
    writeFileSync(path, change(readFileSync(path, 'utf8')));
  };
  for (const view of ['index', 'detail']) {
    edit(`src/views/${view}.view.tsx`, (source) => source.replace(' transitionName="hero"', ''));
  }
  return {
    build: () => buildProject({ root }),
    configure: (change: (source: string) => string) => edit('luxel.config.ts', change),
    contract: (change: (source: string) => string) => edit('server/contract.ts', change),
    styles: (change: (source: string) => string) => edit('src/styles.css', change),
    name: (expression: string) => edit('src/views/index.view.tsx', (source) => source.replace('className="panel"', `className="panel" ${expression}`)),
    index: (change: (source: string) => string) => edit('src/views/index.view.tsx', change),
    detail: (change: (source: string) => string) => edit('src/views/detail.view.tsx', change),
  };
}

function transitions(result: BuildResult, view = 'index'): string {
  assert.ok(result.ok, formatText(result.diagnostics));
  const page = result.files.get(`pages/${view}.html`)?.toString('utf8');
  assert.ok(page);
  const sheet = /<link rel="stylesheet" href="\/_luxel\/a\/([^"/]+\.css)">/.exec(page)?.[1];
  assert.ok(sheet, `${view}: expected a transition stylesheet link`);
  const css = result.files.get(`assets/${sheet}`);
  assert.ok(css, `${view}: expected compiled transition CSS`);
  return css.toString('utf8');
}

test('disabled transitions preserve the entire build, even with a valid transitionName prop', async (t) => {
  const app = project(t);
  const omitted = await app.build();
  assert.ok(omitted.ok, formatText(omitted.diagnostics));
  assert.ok([...omitted.files].every(([file, body]) => !file.endsWith('.css') || !body.includes('@view-transition')));
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: false,'));
  app.name('transitionName="hero"');
  const off = await app.build();
  assert.ok(off.ok, formatText(off.diagnostics));
  assert.deepEqual(off.files, omitted.files);
});

test('the app opt-in guards cross-document transitions with the motion preference', async (t) => {
  const app = project(t);
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  const css = transitions(await app.build());
  assert.match(css, /^@media\(prefers-reduced-motion:no-preference\)\{@view-transition\{navigation:auto\}\}/);
  assert.equal(css.match(/@view-transition/g)?.length, 1);
});

test('named containers use their position in the compiled template and allow CSS identifier escapes', async (t) => {
  const app = project(t);
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  app.name(String.raw`transitionName="-café\31 "`);
  const result = await app.build();
  const css = transitions(result);
  assert.match(css, /:where\(\[data-luxel-context\]\[data-luxel-view="index"\]>main:first-child:not\(\[data-luxel-surface\]\)>:nth-child\(1 of form:not\(\[data-zone\],\[action\]\)\)\)\{view-transition-name:-café\\31 \}/);
  const template = [...result.files].find(([file]) => /^assets\/index\.[a-f0-9]+\.html$/.test(file))?.[1]?.toString('utf8');
  assert.ok(template);
  assert.match(template, /<main><form class="panel"/);
  assert.doesNotMatch(template, /style=|transitionName=|café/);
});

test('transition selectors distinguish sibling containers with the same classes and skip zone elements', async (t) => {
  const app = project(t);
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  app.index((s) => s.replace('Stack, View', 'Stack, Text, View').replace('<Stack as="form"', `
    <Text as="p" id="intro">Café</Text>
    <Stack as="p" className="pair"><Stack as="span" /></Stack>
    <Stack as="p" className="pair"><Stack as="span" transitionName="target" /></Stack>
    <Stack as="form"`));
  const css = transitions(await app.build());
  assert.match(css, />:nth-child\(2 of p:not\(\[data-zone\],\[action\]\)\)>:nth-child\(1 of span:not\(\[data-zone\],\[action\]\)\)\)\{view-transition-name:target\}/);
});

test('invalid transition names produce LUXEL-E069 at the component', async (t) => {
  for (const expression of [
    'transitionName="3hero"',
    'transitionName="hero other"',
    'transitionName={42}',
    'transitionName="hero; color:red"',
    String.raw`transitionName="\6e one"`,
    'transitionName="root"',
  ]) {
    const app = project(t);
    app.name(expression);
    const result = await app.build();
    assert.equal(result.ok, false, expression);
    assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E069' && d.severity === 'error' && d.file === 'src/views/index.view.tsx' && d.line === 6), formatText(result.diagnostics));
  }
});

test('raw non-identifier code points in a transition name produce LUXEL-E069', async (t) => {
  for (const point of ['\u200b', '\u0080', '\u00a0', '\u3000', '\ufdef', '\u{f0000}']) {
    await t.test(`U+${point.codePointAt(0)?.toString(16).toUpperCase()}`, async (subtest) => {
      const app = project(subtest);
      app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
      const literal = JSON.stringify(`hero${point}`);
      app.name(`transitionName={${literal}}`);
      const result = await app.build();
      assert.equal(result.ok, false);
      assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E069' && d.file === 'src/views/index.view.tsx'), formatText(result.diagnostics));
    });
  }
});

test('a malformed name with repeated hex escapes is rejected promptly', async (t) => {
  const app = project(t);
  app.name(`transitionName="${String.raw`\123456`.repeat(10)};"`);
  const start = performance.now();
  const result = await app.build();
  const elapsed = performance.now() - start;
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E069'), formatText(result.diagnostics));
  assert.ok(elapsed < 750, `Rejecting the malformed name took ${elapsed.toFixed(0)} ms`);
});

test('View Transition and CSS-wide keywords are reserved, including mixed case and escapes', async (t) => {
  for (const name of ['auto', 'AuTo', String.raw`\61 uto`, 'RoOt', 'NoNe', 'Match-Element', 'Initial', 'Inherit', 'Unset', 'Revert', 'Revert-Layer', 'Revert-Rule', 'Default']) {
    const app = project(t);
    app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
    app.name(`transitionName="${name}"`);
    const result = await app.build();
    assert.equal(result.ok, false, name);
    assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E069'), formatText(result.diagnostics));
  }
});

test('a named container only creates a transition stacking context during an active transition', async (t) => {
  const app = project(t);
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  app.name('transitionName="hero"');
  app.styles((s) => `${s}\n.panel label{position:relative;z-index:2}a{position:relative;z-index:1}`);
  const result = await app.build();
  const css = transitions(result);
  const pageCss = [...result.files].find(([path]) => /^assets\/index\.page\./.test(path))?.[1]?.toString('utf8');
  assert.ok(pageCss);
  assert.match(pageCss, /\.panel label\{[^}]*z-index:2/);
  assert.match(pageCss, /a\{[^}]*z-index:1/);
  assert.match(css, /^@media\(prefers-reduced-motion:no-preference\)\{@view-transition\{navigation:auto\}:root:active-view-transition :where\([^{}]+\)\{view-transition-name:hero\}\}/);
  assert.equal(css.match(/view-transition-name:/g)?.length, 1);
});

test('opting in preserves class selectors, templates and renderer classes', async (t) => {
  const app = project(t);
  app.name('transitionName="hero"');
  app.index((s) => s.replace('<View title=', '<View transitionName="page" title='));
  app.styles(() => '[class=panel]{padding:1rem}[class$=panel]{margin:1rem}main:not([class]){display:block}');
  const off = await app.build();
  assert.ok(off.ok, formatText(off.diagnostics));
  const pageCss = [...off.files].find(([path]) => /^assets\/index\.page\./.test(path))?.[1]?.toString('utf8');
  assert.match(pageCss ?? '', /\[class=panel\]\{padding:1rem\}/);
  assert.match(pageCss ?? '', /\[class\$=panel\]\{margin:1rem\}/);
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  const on = await app.build();
  assert.match(transitions(on), /view-transition-name:hero/);
  assert.match(transitions(on), /view-transition-name:page/);
  const template = (result: BuildResult) => [...result.files].find(([path]) => /^assets\/index\.[a-f0-9]+\.html$/.test(path))?.[1]?.toString('utf8');
  assert.match(template(off) ?? '', /<main><form class="panel"/);
  assert.equal(template(on), template(off));
  const originalAssets = (result: BuildResult) => [...result.files].filter(([path]) => /^(assets|manifests)\//.test(path) && !path.startsWith('assets/luxel-view-transitions-'));
  assert.deepEqual(originalAssets(on), originalAssets(off));
});

test('a named container can use all eight authored class slots', async (t) => {
  const app = project(t);
  app.name('transitionName="hero"');
  const classes = 'a b c d e f luxel-vt-custom panel';
  app.index((s) => s.replace('className="panel"', `className="${classes}"`));
  const off = await app.build();
  assert.ok(off.ok, formatText(off.diagnostics));
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  const on = await app.build();
  assert.match(transitions(on), /view-transition-name:hero/);
  const template = [...off.files].find(([path]) => /^assets\/index\.[a-f0-9]+\.html$/.test(path));
  assert.ok(template);
  assert.ok(template[1].includes(`class="${classes}"`));
  assert.deepEqual(on.files.get(template[0]), template[1]);
});

test('the transition stylesheet link can coexist with a binding named index.transitions', async (t) => {
  const app = project(t);
  app.contract((s) => s.replace('defineContract,', 'defineContract, text,').replace('index: { state: {}', 'index: { state: { index: { transitions: text() } }'));
  app.index((s) => s.replace('Stack, View', 'Stack, Text, View').replace('<Link to=', '<Text id="value" bind="index.transitions" /><Link to='));
  const off = await app.build();
  assert.ok(off.ok, formatText(off.diagnostics));
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  const on = await app.build();
  assert.match(transitions(on), /@view-transition/);
  const page = on.files.get('pages/index.html')?.toString('utf8');
  assert.ok(page);
  assert.doesNotMatch(page, /index\.transitions/);
});

test('plain and escaped spellings of a name collide in the same view', async (t) => {
  const app = project(t);
  app.name('transitionName="hero"');
  app.index((s) => s.replace('<View title=', String.raw`<View transitionName="\68 ero" title=`));
  const result = await app.build();
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E069' && /already used/.test(d.message)), formatText(result.diagnostics));
});

test('names can repeat across documents but must be unique on a composite page', async (t) => {
  const app = project(t);
  app.name('transitionName="hero"');
  app.detail((s) => s.replace('className="panel"', 'className="panel" transitionName="hero"'));
  const separate = await app.build();
  assert.ok(separate.ok, formatText(separate.diagnostics));
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ pages: { both: { title: "Both", contexts: ["index", "detail"] } },'));
  const combined = await app.build();
  assert.equal(combined.ok, false);
  assert.ok(combined.diagnostics.some((d) => d.code === 'LUXEL-E069' && /both/.test(d.message)), formatText(combined.diagnostics));
});

// Round 4: this test required the pending rule (a form and a standalone button outlined on
// aria-busy). The rule is not compiled any more (see the tests below), so it requires its absence.
test('no rule on aria-busy is compiled: no busy form frame, no standalone button frame, no motion', async (t) => {
  const app = project(t);
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  const css = transitions(await app.build());
  assert.doesNotMatch(css, /form:has\(|button\[|aria-busy|outline/);
  assert.doesNotMatch(css, /disabled|animation|keyframes/);
});

// 0.2.0-beta.1 (review round 3): the pending outline is not compiled. The runtime marks every
// action of a view busy during any request of the view (a hidden poll included), so a CSS rule on
// aria-busy outlined forms the user never submitted. The sheet is compared whole: an extra rule, or
// a rule with an empty block, fails.
const NAVIGATION = '@view-transition{navigation:auto}';
const named = (selector: string, name: string) => `:root:active-view-transition :where(${selector}){view-transition-name:${name}}`;
const sheet = (...rules: string[]) => `@media(prefers-reduced-motion:no-preference){${NAVIGATION}${rules.join('')}}`;

test('the transition stylesheet is the navigation opt-in and the compiled names, inside the motion query, and nothing else', async (t) => {
  const app = project(t);
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  const result = await app.build();
  // A document with no named container: the opt-in alone.
  assert.equal(transitions(result), sheet());
  assert.equal(transitions(result, 'detail'), sheet());

  app.name('transitionName="hero"');
  app.index((s) => s.replace('<View title=', '<View transitionName="page" title='));
  const root = '[data-luxel-context][data-luxel-view="index"]>main:first-child:not([data-luxel-surface])';
  assert.equal(transitions(await app.build()), sheet(named(root, 'page'), named(`${root}>:nth-child(1 of form:not([data-zone],[action]))`, 'hero')));
});

test('a view with two forms and a polling action compiles no pending-feedback rule', async (t) => {
  const app = project(t);
  app.configure((s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,').replace("index: { path: '/', public: true }", "index: { path: '/', public: true, pollMs: 5000 }"));
  app.contract((s) => s.replace("events: { 'form.submit': publicEvent({ target: 'own' }) }", "events: { 'form.submit': publicEvent({ target: 'own' }), 'form.other': publicEvent({ target: 'own' }), 'form.poll': publicEvent({ effect: 'read' }) }"));
  app.index((s) => s.replace('<Link to=', `
      <Stack as="form" className="panel">
        <Field name="other" label="Other" />
        <Action id="again" event="form.other">Again</Action>
      </Stack>
      <Action id="refresh" event="form.poll" poll>Refresh</Action>
      <Link to=`));
  const result = await app.build();
  const css = transitions(result);
  const template = [...result.files].find(([file]) => /^assets\/index\.[a-f0-9]+\.html$/.test(file))?.[1]?.toString('utf8') ?? '';
  assert.equal(template.match(/<form /g)?.length, 2, template);
  assert.equal(template.match(/<button /g)?.length, 3, template);
  assert.match(template, /<button [^>]*hidden/);
  assert.equal(css, sheet());
  assert.doesNotMatch(css, /aria-busy|outline|:has\(|button/);
});
