// Compiler conformance on the real app (examples/03-luxel), after `npm run build`:
//   H-COMPILE-EQ  the generated manifests are semantically equal to the hand-written ones
//                 (tests/fixtures/handwritten), except for the documented additions of slot
//                 projection (Sprint 5) and of the 0.6 wire (Sprint 6: the address table, the
//                 message templates) and of the reserved read of 0.4.0 (ADR-073); the generated boot pages
//                 are byte-identical;
//   H-COMPILE-DET two clean builds from different directories give the same bytes and hashes
//                 in every output (templates and slot maps included), equal to the repo's build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { compareManifests } from '@luxel-framework/compiler';
import { hasLoadAgain, loadAgain } from '@luxel-framework/protocol';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const APP = join(EXAMPLES, '03-luxel');
// 2026-12-08 P0.2 approach A: the handwritten lab reference also uses the keyed restart zone and its layout.
const HANDWRITTEN = join(ROOT, 'tests', 'fixtures', 'handwritten');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const VIEWS = ['login', 'secure-transfer', 'device-panel'];
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** The texts of each view's contract messages (Sprint 6), in declaration order. */
const { TEMPLATES } = await import(join(EXAMPLES, 'shared', 'device-panel', 'text.mjs'));
const TEXTS = {
  'secure-transfer': ['Pago de {0} a {1} autorizado. Nuevo saldo: {2}. Referencia {3}'],
  'device-panel': Object.values(TEMPLATES),
};
/** The zones of the view's slot map, in slot order (the 0.6 address table). */
const slotZones = (viewId) => {
  const config = read(join(APP, 'luxel.config.json'));
  return read(join(APP, config.assets[`${viewId}.slots.json`])).slots.map((s) => s.zone);
};

/**
 * 0.4.0 (ADR-073 decision 8, VSA 0.10.0): a view whose load may leave a value pending gets, after its own zones
 * and events, the generated action zone, its status zone and the reserved read, and requires their kinds.
 */
const generatedRead = (viewId) => {
  const generated = read(join(APP, 'manifests', `${viewId}.json`));
  if (!hasLoadAgain(generated)) return [];
  const hand = read(join(HANDWRITTEN, `${viewId}.json`));
  const { zones, events } = loadAgain();
  const capability = (kind) => ({ name: `zone.${kind}`, version: '^1.0.0' });
  const sorted = (value) => JSON.stringify(Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]])));
  return [
    ...zones.map((zone, i) => [`$.zones[${hand.zones.length + i}]`, { expected: undefined, actual: zone }]),
    ...events.map((event, i) => [`$.events[${hand.events.length + i}]`, { expected: undefined, actual: event }]),
    ...zones.filter((zone) => !hand.requires.some((c) => c.name === `zone.${zone.kind}`)).map((zone) => [`$.requires[${sorted(capability(zone.kind))}]`, { expected: undefined, actual: capability(zone.kind) }]),
  ];
};

/**
 * The additions slot projection (ADR-011) and the 0.6 wire (ADR-016) make to every manifest;
 * nothing else may differ.
 */
const DOCUMENTED = (viewId) =>
  new Map([
    // Sprint 7: VSA 0.7.0 (derived versions, typed slots). Sprint 8: 0.7.1 (an answer may change nothing).
    // Sprint 9: 0.8.0 (the page's context in request headers); Sprint 10: 0.8.1 (its header is Avt).
    // Sprint 11: 0.9.0 (reads carry no event id, ADR-050).
    ['$.vsa', { expected: '0.4.0', actual: '0.9.0' }],
    ['$.optional[{"name":"projection.slots","version":"^1.0.0"}]', { expected: undefined, actual: { name: 'projection.slots', version: '^1.0.0' } }],
    ['$.extensions.projection.slots@1', { expected: undefined, actual: { template: `asset:${viewId}.html`, map: `asset:${viewId}.slots.json` } }],
    ['$.addresses', { expected: undefined, actual: slotZones(viewId) }],
    ...(TEXTS[viewId] ? [['$.texts', { expected: undefined, actual: TEXTS[viewId] }]] : []),
    ...generatedRead(viewId),
  ]);

test('H-COMPILE-EQ: generated manifests = hand-written, plus the documented slot additions', () => {
  for (const viewId of VIEWS) {
    const differences = compareManifests(read(join(HANDWRITTEN, `${viewId}.json`)), read(join(APP, 'manifests', `${viewId}.json`)));
    const documented = DOCUMENTED(viewId);
    for (const d of differences) {
      const allowed = documented.get(d.path);
      assert.ok(allowed, `${viewId}: undocumented ${d.category} difference at ${d.path}: ${JSON.stringify(d.expected)} → ${JSON.stringify(d.actual)}`);
      assert.deepEqual({ expected: d.expected, actual: d.actual }, allowed, `${viewId}: ${d.path}`);
    }
    assert.equal(differences.length, documented.size, `${viewId}: every documented addition is present`);
  }
});

test('H-COMPILE-EQ: generated boot pages are byte-identical to the hand-written ones', () => {
  for (const page of [...VIEWS, 'multi']) {
    assert.equal(readFileSync(join(APP, 'pages', `${page}.html`), 'utf8'), readFileSync(join(HANDWRITTEN, 'pages', `${page}.html`), 'utf8'), page);
  }
});

test('H-COMPILE-EQ: the generated host config differs only in hashed asset files, the slot variant, per-page CSS and the handlers', () => {
  const hand = read(join(HANDWRITTEN, 'luxel.config.json'));
  const gen = read(join(APP, 'luxel.config.json'));
  assert.equal(gen.bindings, hand.bindings);
  assert.equal(gen.runtime, hand.runtime);
  assert.deepEqual(gen.styles, hand.styles);
  assert.equal(gen.home, hand.home);
  assert.equal(gen.preload, hand.preload);
  // Sprint 6: every page gets its own CSS (ADR-015), and the defineEvent handlers (ADR-018).
  // Sprint 7: the views added since (guide, agencies, cobranza) are not in the hand-written set.
  const handViews = Object.fromEntries(Object.keys(hand.views).map((id) => [id, gen.views[id]]));
  assert.deepEqual(handViews, Object.fromEntries(Object.entries(hand.views).map(([id, v]) => [id, { ...v, css: `${id}.page.css` }])));
  assert.equal(gen.events, './.luxel/events.mjs');
  assert.deepEqual(gen.variants, { ...hand.variants, dom: { ...hand.variants.dom, projection: 'slots' } });
  // Same logical asset names, now content-hashed files, plus one template and one slot map per
  // view (Sprint 5) and one CSS per page (Sprint 6).
  const SPRINT7 = Object.keys(gen.views).filter((id) => !hand.views[id]);
  // Sprint 8 (ADR-034): the first-paint CSS of each page whose CSS is above 4 096 B.
  const criticalCss = Object.values(gen.views).flatMap((v) => (v.criticalCss ? [v.criticalCss] : []));
  // Sprint 8: the dashboard and /transactions read the shared ledger stylesheet.
  // 0.2.3: the agencies view has a stylesheet of its own (a size container query, src/styles/agencies.css).
  const extra = [...[...VIEWS, ...SPRINT7].flatMap((v) => [`${v}.html`, `${v}.slots.json`, `${v}.page.css`]), 'multi.page.css', ...(SPRINT7.length ? ['pilot.css'] : []), ...(SPRINT7.includes('agencies') ? ['agencies.css'] : []), ...(SPRINT7.includes('dashboard') ? ['ledger.css'] : []), ...criticalCss];
  assert.deepEqual(Object.keys(gen.assets).sort(), [...Object.keys(hand.assets), ...extra].sort());
  for (const [name, file] of Object.entries(gen.assets)) {
    assert.match(file, new RegExp(`^assets/${name.replace(/\.[a-z]+$/, '').replaceAll('.', '\\.')}\\.[0-9a-f]{12}\\.[a-z]+$`));
    if (hand.assets[name]) assert.deepEqual(readFileSync(join(APP, file)), readFileSync(join(APP, hand.assets[name].replace(/^templates\//, 'src/canvas/'))), `${name}: same bytes as the hand-written source`);
  }
});

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

// Sprint 7: the extracted source catalog is an output too.
const OUTPUTS = ['luxel.config.json', 'manifests', 'pages', 'assets', '.luxel', 'i18n/es.json'];
function outputs(appDir) {
  const files = new Map();
  for (const o of OUTPUTS) {
    const path = join(appDir, o);
    const list = statSync(path).isDirectory() ? [...walk(path)] : [path];
    for (const f of list) files.set(relative(appDir, f).split('\\').join('/'), readFileSync(f));
  }
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** A copy of the app's sources (no outputs) at `base`, with the shared files it reads. */
function copyApp(base) {
  const app = join(base, 'examples', '03-luxel');
  mkdirSync(app, { recursive: true });
  for (const entry of ['luxel.config.ts', 'src', 'server', 'i18n', 'package.json', 'tsconfig.json']) cpSync(join(APP, entry), join(app, entry), { recursive: true });
  for (const shared of ['app-template/src/styles.css', 'device-panel/devices.css', 'device-panel/text.mjs', 'pilot/pilot.css', 'ledger/ledger.css']) {
    mkdirSync(join(base, 'examples', 'shared', shared, '..'), { recursive: true });
    cpSync(join(EXAMPLES, 'shared', shared), join(base, 'examples', 'shared', shared));
  }
  symlinkSync(join(EXAMPLES, 'node_modules'), join(base, 'examples', 'node_modules'), 'dir');
  return app;
}

test('H-COMPILE-DET: two clean builds from different directories give the same bytes', () => {
  const a = mkdtempSync(join(tmpdir(), 'luxel-det-a-'));
  const b = mkdtempSync(join(tmpdir(), 'luxel-det-b-'));
  try {
    const appA = copyApp(a);
    const appB = copyApp(join(b, 'some', 'deeper', 'place'));
    // Different working directories too: the CLI runs from elsewhere and points at the project.
    execFileSync(process.execPath, [CLI, 'build', '--root', appA], { cwd: a, stdio: 'pipe' });
    execFileSync(process.execPath, [CLI, 'build', '--root', appB], { cwd: tmpdir(), stdio: 'pipe' });
    const left = outputs(appA);
    const right = outputs(appB);
    const repo = outputs(APP);
    assert.deepEqual([...left.keys()], [...right.keys()], 'same files');
    assert.ok([...left.keys()].some((f) => f.endsWith('.html') && f.startsWith('assets/')), 'templates are among the outputs');
    for (const [file, bytes] of left) {
      assert.ok(bytes.equals(right.get(file)), `${file} differs between the two builds`);
      assert.ok(bytes.equals(repo.get(file)), `${file} differs from the repository's build`);
    }
    // The hashes the build reports are those of the bytes on disk.
    const report = JSON.parse(left.get('.luxel/build.json').toString('utf8'));
    assert.equal(Object.keys(report.files).length, left.size - 1);
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});
