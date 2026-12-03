// H-NESTING (Sprint 9, docs/criteria-phase2a.md; ADR-044): real layouts compile.
//   - every lab view compiles (the build of examples/03-luxel, which the suites already need);
//   - a layout as the pilot application's designers wrote it before flattening it (the /transactions table inside a
//     panel inside a two-column grid) compiles now, and would NOT have compiled with the Sprint 8
//     limit (a JSON depth of 12 for the render.dom@1 payload);
//   - a layout nested deeper than the new limit (16 elements) fails with its own diagnostic
//     (LUXEL-E050), at the view, with a suggestion — not a grammar path;
//   - the cost: validating every manifest as a host does at start-up, before and after the change
//     (the same manifests; the limit only decides what is accepted), and a 16-level layout.
// The internal pilot's own views (a branch in the private pilot repository a commit in the private pilot repository) are compiled in the sprint's measurement
// (examples/bench/results/sprint9/nesting-pilot.json), not here (another repository).
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { buildProject } from '@luxel-framework/compiler';
import { LIMITS, validateExtensions, validateStaticManifest } from '@luxel-framework/protocol';
import { KNOWN_EXTENSIONS } from '@luxel-framework/protocol/ext';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const APP = join(EXAMPLES, '03-luxel');
const results = {};

function copySources(base) {
  const app = join(base, 'examples', '03-luxel');
  mkdirSync(app, { recursive: true });
  for (const entry of ['luxel.config.ts', 'src', 'server', 'i18n', 'package.json', 'tsconfig.json']) cpSync(join(APP, entry), join(app, entry), { recursive: true });
  for (const shared of ['app-template', 'device-panel', 'pilot', 'ledger', 'scenario-a', 'server']) cpSync(join(EXAMPLES, 'shared', shared), join(base, 'examples', 'shared', shared), { recursive: true });
  symlinkSync(join(EXAMPLES, 'node_modules'), join(base, 'examples', 'node_modules'), 'dir');
  return app;
}
const depth = (v) => (Array.isArray(v) ? 1 + Math.max(0, ...v.map(depth)) : v && typeof v === 'object' ? 1 + Math.max(0, ...Object.values(v).map(depth)) : 0);
const elements = (n) => (n && typeof n === 'object' && !('zone' in n && !n.children) ? 1 + Math.max(0, ...[...(n.children ?? []), ...(n.template ?? [])].map(elements)) : 0);
/** Wraps the view's <section> in `levels` <Stack>s (a grid, a column, a panel…). */
const wrap = (source, levels) => {
  const open = Array.from({ length: levels }, (_, i) => `<Stack className="grid-l${i}">`).join('');
  const close = '</Stack>'.repeat(levels);
  const start = source.indexOf('<Stack as="section"');
  const end = source.lastIndexOf('</Stack>\n    </View>');
  assert.ok(start > 0 && end > start, 'the anchors exist');
  return `${source.slice(0, start)}${open}${source.slice(start, end + '</Stack>'.length)}${close}${source.slice(end + '</Stack>'.length)}`;
};

test('H-NESTING: every lab view compiles within the limits', () => {
  const rows = {};
  for (const file of readdirSync(join(APP, 'manifests')).filter((f) => f.endsWith('.json'))) {
    const m = JSON.parse(readFileSync(join(APP, 'manifests', file), 'utf8'));
    const dom = m.extensions['render.dom@1'];
    rows[file] = { jsonDepth: depth(dom), elements: elements(dom.root) };
    assert.ok(rows[file].jsonDepth < LIMITS.maxExtensionDepth, file);
  }
  results.lab = rows;
  results.limits = { maxExtensionDepth: LIMITS.maxExtensionDepth, renderDomElements: 16, before: { maxExtensionDepth: 12, renderDomElements: 8 } };
});

test('H-NESTING: a table in a panel in a grid (the pilot application as designed) compiles; with the Sprint 8 limit it did not', async () => {
  const base = mkdtempSync(join(tmpdir(), 'luxel-nesting-'));
  try {
    const app = copySources(base);
    const file = join(app, 'src', 'views', 'transactions.view.tsx');
    writeFileSync(file, wrap(readFileSync(file, 'utf8'), 3));
    const result = await buildProject({ root: app });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.slice(0, 3)));
    const m = JSON.parse(result.files.get('manifests/transactions.json').toString('utf8'));
    const dom = m.extensions['render.dom@1'];
    const jsonDepth = depth(dom);
    assert.ok(jsonDepth > 12, `the Sprint 8 limit (12) would have refused it (depth ${jsonDepth})`);
    results.gridPanelTable = { wrappers: 3, jsonDepth, elements: elements(dom.root), compiles: true, sprint8Limit: 'refused (depth > 12)' };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('H-NESTING: deeper than 16 elements fails with LUXEL-E050 at the view, with a suggestion', async () => {
  const base = mkdtempSync(join(tmpdir(), 'luxel-nesting-'));
  try {
    const app = copySources(base);
    const file = join(app, 'src', 'views', 'transactions.view.tsx');
    writeFileSync(file, wrap(readFileSync(file, 'utf8'), 14));
    const result = await buildProject({ root: app });
    if (result.ok) {
      const dom = JSON.parse(result.files.get('manifests/transactions.json').toString('utf8')).extensions['render.dom@1'];
      assert.fail(`the build passed: ${elements(dom.root)} elements, JSON depth ${depth(dom)}`);
    }
    const d = result.diagnostics.find((x) => x.code === 'LUXEL-E050');
    assert.ok(d, `LUXEL-E050 expected, got ${result.diagnostics.map((x) => x.code).join(', ')}`);
    assert.match(d.file ?? d.at?.file ?? JSON.stringify(d), /transactions\.view\.tsx/);
    assert.match(d.message, /more than 16 elements/);
    results.tooDeep = { wrappers: 14, code: d.code, message: d.message };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('H-NESTING (cost): validating the manifests as a host does, and a 16-element layout', () => {
  const manifests = readdirSync(join(APP, 'manifests')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(APP, 'manifests', f), 'utf8').replace(/"asset:([^"]+?)(\.[a-z]+)"/g, '"/_luxel/a/$1.000000000000$2"')));
  const validate = (m) => {
    const core = validateStaticManifest(m);
    return core.ok ? validateExtensions(core.value, KNOWN_EXTENSIONS) : core;
  };
  const time = (fn, n) => {
    for (let i = 0; i < 50; i += 1) fn();
    const t = performance.now();
    for (let i = 0; i < n; i += 1) fn();
    return (performance.now() - t) / n;
  };
  for (const m of manifests) assert.ok(validate(m).ok);
  const all = time(() => manifests.forEach(validate), 500);
  // A 16-element chain (the deepest a layout may be) on the dashboard's manifest.
  const deep = structuredClone(manifests.find((m) => m.viewId === 'dashboard'));
  let node = deep.extensions['render.dom@1'].root;
  // elements() counts the root; the grammar counts the levels below it (16).
  for (let i = elements(node); i < 17; i += 1) {
    const wrapper = { el: 'div', children: node.children };
    node.children = [wrapper];
    node = wrapper;
  }
  assert.ok(validate(deep).ok, JSON.stringify(validate(deep).errors?.slice(0, 2)));
  const deepest = time(() => validate(deep), 2000);
  results.cost = { everyLabManifestMs: Number(all.toFixed(4)), sixteenElementManifestMs: Number(deepest.toFixed(4)), note: 'per validation, this machine; the runtime does not validate manifests (SRI, ADR-016)' };
});

test.after(() => {
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'nesting.json'), `${JSON.stringify(results, null, 2)}\n`);
});
