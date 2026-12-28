import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkProject } from '@luxel-framework/check';
import { buildProject, formatText, writeBuild } from '@luxel-framework/compiler';
import { securityHeaders } from '@luxel-framework/gateway';
import { buildApp, readHostConfig, renderBootPage } from '../../packages/gateway/dist/src/host.js';
import { noScriptStyle, PHASE_STYLE } from '../../packages/gateway/dist/src/projector.js';
import { bundleRuntime } from '../../packages/runtime/build.mjs';

const repo = join(import.meta.dirname, '../..');
const baseline = JSON.parse(readFileSync(join(repo, 'docs/perf/view-transitions.baseline.json'), 'utf8'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function project(t) {
  const scratch = mkdtempSync(join(tmpdir(), 'luxel-view-transitions-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const root = join(scratch, 'app');
  cpSync(join(repo, 'tests/fixtures/transitions-app'), root, { recursive: true });
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');

  const runtime = join(scratch, 'node_modules/@luxel-framework/runtime');
  mkdirSync(runtime, { recursive: true });
  cpSync(join(repo, 'packages/runtime/package.json'), join(runtime, 'package.json'));
  await bundleRuntime({ outDir: join(runtime, 'dist') });
  return { root, scratch };
}

function load(result) {
  writeBuild(result);
  const { config, dir } = readHostConfig(join(result.outDir, 'luxel.config.json'));
  return { app: buildApp(config, dir), config };
}

function render({ app, config }, result, id) {
  const file = config.assets[`${id}.html`];
  return renderBootPage(app, config, id, 'dom', new Map([[id, result.files.get(file).toString('utf8')]]));
}

// Static acceptance only. NOT TESTED in a browser: that a navigation with JavaScript disabled
// captures the named element, and that a reduced-motion preference suppresses the transition.
test('View Transitions reach both documents through CSS with the same runtime modules', async (t) => {
  const { root, scratch } = await project(t);
  const off = await buildProject({ root, outDir: join(scratch, 'off') });
  assert.ok(off.ok, formatText(off.diagnostics));
  const cssHashes = Object.fromEntries([...off.files].filter(([path]) => path.endsWith('.css')).map(([path, bytes]) => [path, sha256(bytes)]));
  assert.deepEqual(cssHashes, Object.fromEntries(Object.entries(baseline.fixture).map(([path, info]) => [path, info.sha256])));

  const configPath = join(root, 'luxel.config.ts');
  writeFileSync(configPath, readFileSync(configPath, 'utf8').replace('defineConfig({', 'defineConfig({ transitions: true,'));
  const on = await buildProject({ root, outDir: join(scratch, 'on') });
  assert.ok(on.ok, formatText(on.diagnostics));

  const disabled = load(off);
  const enabled = load(on);
  const hashes = ({ modules, moduleFiles }) => Object.fromEntries([...modules].map(([name, { url }]) => [name, sha256(moduleFiles.get(url).body)]));
  assert.deepEqual(hashes(enabled.app), hashes(disabled.app));
  assert.deepEqual(hashes(enabled.app), Object.fromEntries(Object.entries(baseline.runtime).map(([name, info]) => [name, info.sha256])));

  for (const [id, href] of [['index', '/detail'], ['detail', '/']]) {
    const before = render(disabled, off, id);
    const page = render(enabled, on, id);
    assert.deepEqual(page.scripts, before.scripts, `${id}: same script and import map hashes`);
    assert.doesNotMatch(before.html, /luxel-view-transitions-/);
    const head = page.html.split('</head>')[0];
    const match = /<link rel="stylesheet" href="(\/_luxel\/a\/luxel-view-transitions-[^.]+\.[a-f0-9]+\.css)">/.exec(head);
    assert.ok(match, `${id}: a native stylesheet link in the head`);
    const sheet = enabled.app.assets.get(match[1]);
    assert.ok(sheet, `${id}: linked stylesheet served by the host`);
    const css = sheet.body.toString('utf8');
    assert.match(css, /^@media\(prefers-reduced-motion:no-preference\)\{@view-transition\{navigation:auto\}/);
    const tag = id === 'index' ? 'form' : 'div';
    const selector = `[data-luxel-context][data-luxel-view="${id}"]>main:first-child:not([data-luxel-surface])>:nth-child(1 of ${tag}:not([data-zone],[action]))`;
    assert.ok(css.includes(`:root:active-view-transition :where(${selector}){view-transition-name:hero}`), `${id}: compiled name in the stylesheet`);
    assert.ok(page.html.includes(`<${tag} class="panel"`));
    // Round 4: no pending rule. The served sheet is the opt-in and this one name, compared whole.
    assert.equal(css, `@media(prefers-reduced-motion:no-preference){@view-transition{navigation:auto}:root:active-view-transition :where(${selector}){view-transition-name:hero}}`);
    assert.ok(page.html.includes(`href="${href}"`), `${id}: a native link to the other document`);
  }
});

test('opt-in preserves inline CSS and the page CSP at the auto inline limit', async (t) => {
  const { root, scratch } = await project(t);
  const configPath = join(root, 'luxel.config.ts');
  const config = readFileSync(configPath, 'utf8').replace('defineConfig({', 'defineConfig({ css: { mode: "auto", inlineMeasure: "raw", inlineLimit: 64 },');
  writeFileSync(configPath, config);
  writeFileSync(join(root, 'src/styles.css'), '[class="panel"]:hover{padding:1rem}.panel{color:blue}');
  const off = await buildProject({ root, outDir: join(scratch, 'off') });
  assert.ok(off.ok, formatText(off.diagnostics));
  const before = render(load(off), off, 'index');
  const inline = (page) => page.html.match(/<style>[\s\S]*?<\/style>/g);
  const scripts = (page) => page.html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g);
  // The page's own CSS, inline; then the two constant styles every document carries since 0.6.0 (ADR-078; their
  // exact text is pinned in tests/conformance/start-again.test.mjs).
  assert.deepEqual(inline(before), ['<style>[class=panel]:hover{padding:1rem}.panel{color:#00f}</style>', `<style>${PHASE_STYLE}</style>`, `<style>${noScriptStyle(false)}</style>`]);

  writeFileSync(configPath, config.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  const on = await buildProject({ root, outDir: join(scratch, 'on') });
  assert.ok(on.ok, formatText(on.diagnostics));
  const page = render(load(on), on, 'index');
  assert.deepEqual(
    { inline: inline(page), scripts: scripts(page), hashes: page.scripts, csp: securityHeaders(page)['Content-Security-Policy'] },
    { inline: inline(before), scripts: scripts(before), hashes: before.scripts, csp: securityHeaders(before)['Content-Security-Policy'] },
  );
  assert.match(page.html, /<link rel="stylesheet" href="\/_luxel\/a\/luxel-view-transitions-/);
});

// 0.2.0-beta.1 (review round 3): the transition stylesheet is a public output like any other for
// `luxel check`, and its text is read with its CSS escapes decoded.
test('luxel check reads the transition stylesheet with its escapes decoded (LUXEL-E027)', async (t) => {
  const { root, scratch } = await project(t);
  const edit = (file, change) => writeFileSync(join(root, file), change(readFileSync(join(root, file), 'utf8')));
  edit('luxel.config.ts', (s) => s.replace('defineConfig({', 'defineConfig({ transitions: true,'));
  edit('server/contract.ts', (s) => s.replace('defineContract,', 'defineContract, text,').replace('index: { state: {}', 'index: { state: { demo: { heading: text() } }'));
  edit('src/views/index.view.tsx', (s) => s.replace('Stack, View', 'Stack, Text, View').replace('<Link to=', '<Text id="heading" bind="demo.heading" /><Link to='));
  const result = await buildProject({ root, outDir: join(scratch, 'out') });
  assert.ok(result.ok, formatText(result.diagnostics));
  writeBuild(result);
  const runtime = JSON.parse(readFileSync(join(repo, 'packages/runtime/dist/runtime-manifest.json'), 'utf8'));
  const exposures = () => checkProject({ dir: result.outDir, env: {}, runtime }).diagnostics.filter((d) => d.code === 'LUXEL-E027').map((d) => `${d.file}: ${d.message}`);
  assert.deepEqual(exposures(), [], 'the build as compiled is clean');

  const { assets } = JSON.parse(readFileSync(join(result.outDir, 'luxel.config.json'), 'utf8'));
  const sheet = assets['luxel-view-transitions-index.css'];
  assert.ok(sheet, 'the transition stylesheet is a named public asset');
  const css = readFileSync(join(result.outDir, sheet), 'utf8');
  assert.ok(css.includes('view-transition-name:hero}'));
  for (const name of [String.raw`demo\.heading`, String.raw`demo\2e heading`]) {
    writeFileSync(join(result.outDir, sheet), css.replace('view-transition-name:hero}', `view-transition-name:${name}}`));
    const found = exposures();
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.ok(found[0].startsWith(`${sheet}: The public output ${sheet} contains server state path "demo.heading"`), found[0]);
    assert.ok(found[0].endsWith(', written with CSS escapes.'), found[0]);
  }
});
