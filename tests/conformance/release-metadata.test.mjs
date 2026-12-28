// Offline release checks. After `npx tsc -b`, run:
// node --test tests/conformance/release-metadata.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const readJson = (path) => JSON.parse(read(path));
const packages = readdirSync(join(root, 'packages')).map((dir) => `packages/${dir}`);
const manifests = new Map(packages.map((path) => [path, readJson(`${path}/package.json`)]));
const version = '0.6.0';
// The minor release before this one: its notes and changelog section stay checked.
const minor050 = '0.5.0';
// The patch release before that minor: its notes and changelog section stay checked.
const lastFix = '0.4.1';
// The minor release that patch follows: its notes and changelog section stay checked.
const lastMinor = '0.4.0';
// The patch release before that minor: its notes and changelog section stay checked.
const lastPatch = '0.3.1';
// The minor release that patch follows: its notes and changelog section stay checked.
const minorRelease = '0.3.0';
// The patch releases before that one: their notes and changelog sections stay checked.
const patchRelease = '0.2.3';
const previous = '0.2.2';
// The first stable release of the line: its notes, upgrade guide and changelog section stay checked.
const stable = '0.2.0';

test('published packages and the workspace lock entries match the release', () => {
  const lock = readJson('package-lock.json');
  for (const [path, manifest] of manifests) {
    assert.equal(manifest.version, version, manifest.name);
    assert.equal(lock.packages[path].version, version, path);
    assert.deepEqual(lock.packages[path].dependencies, manifest.dependencies, path);
  }
});

test('the compiler source stamps builds with the release version', () => {
  const source = read('packages/compiler/src/build.ts');
  assert.equal(source.match(/^export const COMPILER_VERSION = '([^']+)';$/m)?.[1], version);
});

test('the built compiler stamps builds with the release version', async () => {
  const { COMPILER_VERSION } = await import('../../packages/compiler/dist/src/index.js');
  assert.equal(COMPILER_VERSION, version);
});

test('the checked-in SBOM is reproducible and includes every published workspace', (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, '.sbom-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const generated = join(dir, 'sbom.cdx.json');
  execFileSync(process.execPath, ['scripts/sbom.mjs', '--out', generated], { cwd: root, stdio: 'inherit' });
  assert.equal(readFileSync(generated, 'utf8'), readFileSync(join(root, 'docs/security/sbom.cdx.json'), 'utf8'));

  const sbom = readJson('docs/security/sbom.cdx.json');
  assert.equal(sbom.metadata.component.version, version);
  for (const [path, { name }] of manifests) {
    const component = sbom.components.find((entry) =>
      entry.properties?.some((property) => property.name === 'luxel:workspace' && property.value === path),
    );
    assert.equal(component?.name, name, path);
    assert.equal(component.version, version, path);
    assert.equal(component.purl, `pkg:npm/${name.replace('@', '%40')}@${version}`, path);
  }
});

test('create-luxel pins generated framework dependencies to the release', (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, '.scaffold-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, 'app');
  execFileSync(process.execPath, ['packages/create-luxel/bin.mjs', app], {
    cwd: root,
    env: { ...process.env, LUXEL_PACKAGES: '' },
    stdio: 'inherit',
  });
  const { dependencies, overrides } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  assert.ok(Object.keys(dependencies).length > 0);
  for (const [name, pin] of Object.entries(dependencies)) {
    assert.equal(pin, version, name);
    assert.equal(overrides[name], `$${name}`, name);
  }
});

test('guide files pass the secret-exposure pattern', () => {
  const guide = join(root, 'docs/guide');
  const pattern = /\b(?:password|passwd|secret|api[_-]?key)\s*[=:]\s*["']?[^\s"'<>]{6,}/i;
  for (const file of readdirSync(guide, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const text = readFileSync(join(file.parentPath, file.name), 'utf8');
    assert.doesNotMatch(text, pattern, file.name);
  }
});

test('the changelog dates 0.2.0 as the beta.2 code with security fixes and keeps the beta.2 entries', () => {
  const changelog = read('CHANGELOG.md');
  // Between the Unreleased heading and the 0.6.0 section sits only what is not released yet (the entries of the
  // next version), never another version's section; the 0.6.0, 0.5.0, 0.4.1, 0.4.0, 0.3.1, 0.3.0, 0.2.3 and 0.2.2
  // sections are the only ones before 0.2.0. Version 0.2.1 was never published: it has no section.
  const unreleased = changelog.split('## [Unreleased]\n')[1]?.split(`## [${version}] - 2026-12-28\n`)[0];
  assert.ok(unreleased?.startsWith('\n') && !unreleased.includes('\n## '), 'the 0.6.0 section follows the Unreleased heading');
  const section060 = changelog.split(`## [${version}] - 2026-12-28\n`)[1]?.split(`## [${minor050}] - 2026-12-26\n`)[0] ?? '';
  assert.ok(section060.includes('ADR-075') && section060.includes('ADR-078') && !section060.includes('\n## '), 'the 0.6.0 section names ADR-075 and ADR-078 and is the only one before 0.5.0');
  assert.ok(section060.includes('\n### Fixed\n'), 'the 0.6.0 section has its fix');
  assert.ok(section060.includes('\n### Behaviour to review in an existing app\n'), 'the 0.6.0 section says what to review in an existing app');
  assert.ok(section060.includes('**Source-breaking changes (types only): `ErrorCode` gains `\'CONTAINED\'`.**'), 'the 0.6.0 section names the break of ErrorCode');
  assert.ok(section060.includes('**Source-breaking changes (types only): `LogEvent` gains two events.**'), 'the 0.6.0 section names the break of LogEvent');
  assert.ok(section060.includes(`(docs/release/notes-${version}.md)`), 'the 0.6.0 section links its release notes');
  assert.ok(section060.includes('`style-src`'), 'the 0.6.0 section states the policy change');
  assert.ok(section060.includes('byte-identical to\n`0.5.0`') || section060.includes('byte-identical to `0.5.0`'), 'the 0.6.0 section says that the runtime module files are those of 0.5.0');
  assert.doesNotMatch(section060, /Planned (?:as|for)|pending the owner|PROPOSED|not released/, 'the 0.6.0 section no longer describes a planned version');
  const section050 = changelog.split(`## [${minor050}] - 2026-12-26\n`)[1]?.split(`## [${lastFix}] - 2026-12-25\n`)[0] ?? '';
  assert.ok(section050.includes('`CompleteOrPending`') && !section050.includes('\n## '), 'the 0.5.0 section names CompleteOrPending and is the only one before 0.4.1');
  assert.ok(section050.includes('**Behaviour to review in an existing app:**'), 'the 0.5.0 section says what to review in an existing app');
  assert.ok(section050.includes(`(docs/release/notes-${minor050}.md)`), 'the 0.5.0 section links its release notes');
  assert.ok(section050.includes('`style-src`'), 'the 0.5.0 section states the policy change');
  assert.doesNotMatch(section050, /Planned (?:as|for)|pending the owner/, 'the 0.5.0 section no longer describes a planned version');
  const fix = changelog.split(`## [${lastFix}] - 2026-12-25\n`)[1]?.split(`## [${lastMinor}] - 2026-12-23\n`)[0] ?? '';
  assert.ok(fix.includes('`types.complete`') && !fix.includes('\n## '), 'the 0.4.1 section names types.complete and is the only one before 0.4.0');
  assert.ok(fix.includes('**Behaviour to review in an existing app:**'), 'the 0.4.1 section says what to review in an existing app');
  assert.ok(fix.includes(`(docs/release/notes-${lastFix}.md)`), 'the 0.4.1 section links its release notes');
  assert.doesNotMatch(fix, /Planned as|pending the owner/, 'the 0.4.1 section no longer describes a planned version');
  assert.ok(fix.includes('a regression of `0.4.0`'), 'the 0.4.1 section says that 0.4.0 shipped the regression');
  const newest = changelog.split(`## [${lastMinor}] - 2026-12-23\n`)[1]?.split(`## [${lastPatch}] - 2026-12-23\n`)[0] ?? '';
  assert.ok(newest.includes('ADR-073') && !newest.includes('\n## '), 'the 0.4.0 section names ADR-073 and is the only one before 0.3.1');
  assert.ok(newest.includes('**Behaviour to review in an existing app:**'), 'the 0.4.0 section says what to review in an existing app');
  assert.ok(newest.includes(`(docs/release/notes-${lastMinor}.md)`), 'the 0.4.0 section links its release notes');
  assert.doesNotMatch(newest, /Planned as|pending the owner/, 'the 0.4.0 section no longer describes a planned version');
  assert.ok(newest.includes('messages keep `vsa: "0.9.0"`'), 'the 0.4.0 section states the wire value');
  const latest = changelog.split(`## [${lastPatch}] - 2026-12-23\n`)[1]?.split(`## [${minorRelease}] - 2026-12-22\n`)[0] ?? '';
  assert.ok(latest.includes('ADR-072') && !latest.includes('\n## '), 'the 0.3.1 section names ADR-072 and is the only one before 0.3.0');
  assert.ok(latest.includes('**Behaviour to review in an existing app:**'), 'the 0.3.1 section says what to review in an existing app');
  assert.ok(latest.includes(`(docs/release/notes-${lastPatch}.md)`), 'the 0.3.1 section links its release notes');
  assert.doesNotMatch(latest, /Planned as/, 'the 0.3.1 section no longer describes a planned version');
  const minor = changelog.split(`## [${minorRelease}] - 2026-12-22\n`)[1]?.split(`## [${patchRelease}] - 2026-12-21\n`)[0] ?? '';
  assert.ok(minor.includes('ADR-072') && !minor.includes('\n## '), 'the 0.3.0 section names ADR-072 and is the only one before 0.2.3');
  assert.ok(minor.includes('\n### Behaviour to review in an existing app\n'), 'the 0.3.0 section says what to review in an existing app');
  assert.doesNotMatch(changelog, /^## 0\.(?:3\.[01]|4\.[01])|not released/m);
  const current = changelog.split(`## [${patchRelease}] - 2026-12-21\n`)[1]?.split(`## [${previous}] - 2026-12-21\n`)[0] ?? '';
  assert.ok(current.includes('ADR-071') && !current.includes('\n## '), 'the 0.2.3 section names ADR-071 and is the only one before 0.2.2');
  assert.ok(current.includes('\n### Behaviour to review in an existing app\n'), 'the 0.2.3 section says what to review in an existing app');
  assert.doesNotMatch(changelog, /\(unreleased\)/);
  const patch = changelog.split(`## [${previous}] - 2026-12-21\n`)[1]?.split(`## [${stable}] - 2026-12-07\n`)[0] ?? '';
  assert.ok(patch.includes('ADR-071') && !patch.includes('\n## '), 'the 0.2.2 section names ADR-071 and is the only one before 0.2.0');
  assert.match(patch.replace(/\s+/g, ' '), /Version `0\.2\.1` was never published/);
  assert.doesNotMatch(changelog, /^## \[?0\.2\.1/m);
  const heading = `## [${stable}] - 2026-12-07`;
  const release = changelog.split(heading)[1]?.split('\n## ')[0] ?? '';
  assert.match(release.replace(/\s+/g, ' '), /adds security fixes found by an internal red-team exercise to the code of `0\.2\.0-beta\.2`/);
  assert.doesNotMatch(release.replace(/\s+/g, ' '), /same code as `0\.2\.0-beta\.2`|no package changes except/);
  const beta2 = changelog.split('## [0.2.0-beta.2] - 2026-12-07')[1]?.split('\n## ')[0] ?? '';
  assert.match(beta2, /^- View Transitions \(C10, opt-in\)/m);
  assert.match(beta2, /^- Security: the build's exposure check/m);
});

test('0.2.0 release notes and upgrade guide are discoverable and document the dist-tags', () => {
  const notesPath = `../release/notes-${stable}.md`;
  const upgradePath = `upgrading-${stable}.md`;
  const index = read('docs/guide/README.md');
  assert.ok(index.includes(`(${notesPath})`), notesPath);
  assert.ok(index.includes(`(${upgradePath})`), upgradePath);

  const notes = read(`docs/release/notes-${stable}.md`);
  assert.ok(notes.includes(`| \`latest\` | \`0.1.0-beta.1\` | \`${stable}\` |`));
  assert.ok(notes.includes('| `beta` | `0.2.0-beta.2` | `0.2.0-beta.2` |'));
  assert.ok(notes.includes(`\`npm create luxel@${stable}\``));
  assert.ok(notes.includes('(../guide/upgrading-0.2.0-beta.1.md)'));
  assert.ok(notes.includes('(../guide/upgrading-0.2.0-beta.2.md)'));
  const upgrade = read(`docs/guide/${upgradePath}`);
  assert.ok(upgrade.includes(`to \`${stable}\``));

  // 0.2.2, a patch release: its notes are listed, give the dist-tags and the install command.
  assert.ok(index.includes(`(../release/notes-${previous}.md)`));
  const patchNotes = read(`docs/release/notes-${previous}.md`);
  assert.ok(patchNotes.includes(`| \`latest\` | \`${stable}\` | \`${previous}\` |`));
  assert.ok(patchNotes.includes(`\`npm create luxel@${previous}\``));
  assert.ok(patchNotes.includes('(notes-0.2.0.md#known-limitations)'));

  // 0.2.3, the patch release before this one: the same, and its upgrading notes say that reads must be idempotent
  // since 0.2.2 and repeat the changelog's "Behaviour to review in an existing app".
  assert.ok(index.includes(`(../release/notes-${patchRelease}.md)`));
  const currentNotes = read(`docs/release/notes-${patchRelease}.md`);
  assert.ok(currentNotes.includes(`| \`latest\` | \`${previous}\` | \`${patchRelease}\` |`));
  assert.ok(currentNotes.includes(`\`npm create luxel@${patchRelease}\``));
  assert.ok(currentNotes.includes('(notes-0.2.0.md#known-limitations)'));
  assert.ok(currentNotes.includes('\n### Reads must be idempotent (since 0.2.2)\n'));
  assert.ok(currentNotes.includes('a superseded read may still commit on the server'));
  assert.ok(currentNotes.includes('\n### Behaviour to review in an existing app\n'));
  assert.ok(upgrade.includes('(upgrading-0.2.0-beta.1.md)'));

  // 0.3.0, the minor release before this one: its notes are listed, give the dist-tags and the install command,
  // repeat the changelog's "Behaviour to review in an existing app" and say how the answers in parts are turned off.
  assert.ok(index.includes(`(../release/notes-${minorRelease}.md)`));
  const minorNotes = read(`docs/release/notes-${minorRelease}.md`);
  assert.ok(minorNotes.includes(`| \`latest\` | \`${patchRelease}\` | \`${minorRelease}\` |`));
  assert.ok(minorNotes.includes(`\`npm create luxel@${minorRelease}\``));
  assert.ok(minorNotes.includes('(notes-0.2.0.md#known-limitations)'));
  assert.ok(minorNotes.includes('\n### Behaviour to review in an existing app\n'));
  assert.ok(minorNotes.includes('`LUXEL_PARTS=0`'));

  // 0.3.1, the patch release before this one: the same, and its notes say that admission refuses no request, name
  // the log reason of a read answered whole and what was not tested.
  assert.ok(index.includes(`(../release/notes-${lastPatch}.md)`));
  const latestNotes = read(`docs/release/notes-${lastPatch}.md`);
  assert.ok(latestNotes.includes(`| \`latest\` | \`${minorRelease}\` | \`${lastPatch}\` |`));
  assert.ok(latestNotes.includes(`\`npm create luxel@${lastPatch}\``));
  assert.ok(latestNotes.includes('(notes-0.2.0.md#known-limitations)'));
  assert.ok(latestNotes.includes('\n### Behaviour to review in an existing app\n'));
  assert.ok(latestNotes.includes('`LUXEL_PARTS=0`'));
  assert.ok(latestNotes.includes('`part-whole`'));
  assert.ok(latestNotes.includes('No request is refused'));
  assert.ok(latestNotes.includes('NOT TESTED: admission with the shared PostgreSQL limiter'));

  // 0.4.0, the minor release before this one: listed, with the dist-tags and the install command; its notes repeat what to
  // review, say how the feature is turned off, state each known limitation the owner accepted (2026-12-23) and
  // the wire value, and claim neither an external review nor readiness for production.
  assert.ok(index.includes(`(../release/notes-${lastMinor}.md)`));
  const newNotes = read(`docs/release/notes-${lastMinor}.md`);
  const flat = newNotes.replace(/\s+/g, ' ');
  assert.ok(newNotes.includes(`| \`latest\` | \`${lastPatch}\` | \`${lastMinor}\` |`));
  assert.ok(newNotes.includes(`\`npm create luxel@${lastMinor}\``));
  assert.ok(newNotes.includes('(notes-0.2.0.md#known-limitations)'));
  assert.ok(newNotes.includes('\n### Behaviour to review in an existing app\n'));
  assert.ok(newNotes.includes('\n## Known limitations\n'));
  assert.ok(newNotes.includes('`LUXEL_PARTS=0`'));
  for (const stated of [
    'A write sent before the first line of that read arrives.',
    'A read of the page sent by the person while that read is in flight',
    'The module `late` fails to load',
    'There is no retry control.',
    'Do not give as pending a collection that an event inserts into.',
    'Every message keeps `vsa: "0.9.0"` on the wire.',
    'The specification is VSA 0.10.0',
    'There is no external security review',
    'not "production ready"',
    'NOT TESTED:',
  ]) {
    assert.ok(flat.includes(stated), stated);
  }

  // 0.4.1, the patch release before this one: its notes say that 0.4.0
  // shipped the typing regression and why the gate missed it, repeat what to review (the owner's decisions of
  // 2026-12-25), say what was not tested, and claim neither an external review nor readiness for production.
  assert.ok(index.includes(`(../release/notes-${lastFix}.md)`));
  const fixNotes = read(`docs/release/notes-${lastFix}.md`);
  const fixFlat = fixNotes.replace(/\s+/g, ' ');
  assert.ok(fixNotes.includes(`| \`latest\` | \`${lastMinor}\` | \`${lastFix}\` |`));
  assert.ok(fixNotes.includes(`\`npm create luxel@${lastFix}\``));
  assert.ok(fixNotes.includes('(notes-0.2.0.md#known-limitations)'));
  assert.ok(fixNotes.includes('(notes-0.4.0.md#known-limitations)'));
  assert.ok(fixNotes.includes('\n### Behaviour to review in an existing app\n'));
  for (const stated of [
    '**`0.4.0` shipped a typing regression**',
    'the release gate did not catch it, because no type test passed a value of a screen\'s `types.complete` to a write',
    'no longer compiles.** An object that holds a function for a part does not pass `satisfies typeof s.types.complete`',
    '**`LoadValues<V>`** (`@luxel-framework/server`, the lower-level API) admits a function for each path since `0.4.0`',
    '**`LoadContext.signal` is required** since `0.4.0`',
    '**The `brotli` field of a runtime module\'s record is required** since `0.4.0`',
    'The ten module files are byte-identical to `0.4.0`',
    'There is no external security review',
    'not "production ready"',
    'NOT TESTED:',
  ]) {
    assert.ok(fixFlat.includes(stated), stated);
  }

  // 0.5.0, the minor release before this one: listed, with the dist-tags and the install command; its notes list every
  // source-breaking change by name with what a consumer changes, state the exact policy change and the visible
  // changes of reads, say what was not tested, and claim neither an external review nor readiness for production.
  assert.ok(index.includes(`(../release/notes-${minor050}.md)`));
  const minorNotes050 = read(`docs/release/notes-${minor050}.md`);
  const flat050 = minorNotes050.replace(/\s+/g, ' ');
  assert.ok(minorNotes050.includes(`| \`latest\` | \`${lastFix}\` | \`${minor050}\` |`));
  assert.ok(minorNotes050.includes(`\`npm create luxel@${minor050}\``));
  assert.ok(minorNotes050.includes('(notes-0.2.0.md#known-limitations)'));
  assert.ok(minorNotes050.includes('(notes-0.4.0.md#known-limitations)'));
  assert.ok(minorNotes050.includes('\n### Source-breaking changes\n'));
  assert.ok(minorNotes050.includes('\n### Behaviour to review in an existing app\n'));
  for (const stated of [
    '**`LoadValues<V>`** (`@luxel-framework/server`): a program that annotated values holding a pending function',
    'annotate them with `CompleteOrPending<V>`',
    '**`buildApp`** (`@luxel-framework/gateway`): a program that reads `brotli`',
    '**one more source expression in `style-src`**',
    "'sha256-YK0XaWSg8CbdDXBRfPu5U9y9ZJy6KNBU/YTY8Qigp54='",
    '**Separate actions that mean one choice no longer supersede each other.**',
    "**A person's read waits for a poll's read**",
    'There is no external security review',
    'not "production ready"',
    'NOT TESTED:',
  ]) {
    assert.ok(flat050.includes(stated), stated);
  }
  for (const unsaid of ['ADR-074', 'ADR-075', 'ADR-076']) {
    assert.ok(!minorNotes050.includes(unsaid), unsaid);
  }

  // 0.6.0, the current release: listed, with the dist-tags and the install command; its notes list every
  // source-breaking change by name with what a consumer changes, state the exact policy change of every document
  // and that no script changed, state the limits of containment the owner accepted (2026-12-26) and the limit of
  // the fix, name the gaps F-1 to F-4, say what was not tested, and claim neither an external review nor
  // readiness for production.
  assert.ok(index.includes(`(../release/notes-${version}.md)`));
  const minorNotes060 = read(`docs/release/notes-${version}.md`);
  const flat060 = minorNotes060.replace(/\s+/g, ' ');
  assert.ok(minorNotes060.includes(`| \`latest\` | \`${minor050}\` | \`${version}\` |`));
  assert.ok(minorNotes060.includes(`\`npm create luxel@${version}\``));
  assert.ok(minorNotes060.includes('(notes-0.2.0.md#known-limitations)'));
  assert.ok(minorNotes060.includes('(notes-0.4.0.md#known-limitations)'));
  assert.ok(minorNotes060.includes('(notes-0.5.0.md#known-gaps)'));
  assert.ok(minorNotes060.includes('\n### Source-breaking changes\n'));
  assert.ok(minorNotes060.includes('\n### Behaviour to review in an existing app\n'));
  assert.ok(minorNotes060.includes('\n## Known gaps\n'));
  for (const stated of [
    "**`ErrorCode` gains `'CONTAINED'`**",
    "**`LogEvent` gains `'luxel.containment'` and `'luxel.control.list'`**",
    'Carried by `LogEvent`, `Logger`, `GatewayOptions` and `createGateway`.',
    '| `@luxel-framework/protocol` | `ErrorCode`, `ERROR_CODES`, `ErrorResponse`, `WireError`, `DecodedAnswer`, `isErrorCode`, `validateErrorResponse`, `checkEventAnswer`, `decodeEventAnswer` |',
    '`Answer`, `Transport`, `TransportFactory`, `RuntimeOptions`, `createHttpTransport` |',
    '`ViewAdapter`, `ViewEvent`, `ViewEventResult`, and with the same union `Bindings`, `GatewayOptions`, `loadViews` |',
    '`ServerViewAdapter`, `createAdapterFactory`, `createViewAdapters` |',
    '**A node that cannot read the revocation list stops accepting writes**',
    'The levels "one user" and "no new sessions" of ADR-075 are not in this release.',
    'a malformed row left in the store stops writes on every node past the ceiling',
    'exit 5 means "written, not confirmed"',
    '**Every document changes**',
    '**Two more source expressions in `style-src` of every document**',
    "'sha256-XP7QbS844RMRTkzQQFvRvzFYAlwpl5rpjut/9C3rXdg='",
    "'sha256-SDTN8jLm2gHZ1hzphvVWxge1lu1Zznt2yyuqBVeCzmU='",
    "'sha256-db66oBFkuXnG35EK3xYcNHy5vlwq1iJvNrK4+mIZjZo='",
    "'sha256-XwKHSYfQXj8Lbffd69grCCt96lDANrvVtGhkSz5WxUo='",
    'The ten runtime module files are byte-identical to `0.5.0`',
    'HTTP 403 `TOKEN_INVALID` (401 `TOKEN_EXPIRED` for an expired one) with recovery `refresh`',
    '**The page is told to read its state again; it is not loaded again.**',
    '**F-1.', '**F-2.', '**F-3.', '**F-4.',
    'There is no external security review',
    'not "production ready"',
    'NOT TESTED:',
  ]) {
    assert.ok(flat060.includes(stated), stated);
  }
  for (const path of ['README.md', 'docs/guide/getting-started.md', 'docs/guide/getting-started.es.md', 'packages/create-luxel/README.md']) {
    const install = read(path);
    assert.ok(install.includes(version), path);
    assert.match(install, /npm create luxel@(?:0\.6\.0|latest)(?![\w.-])/, path);
  }
});

test('0.2.0 documents the hand-written bindings limit and its mitigation', () => {
  const limit = /Until host-enforced policies land \(planned for a later 0\.2\.x release\), per-event authorization, idempotency and parameter-key validation depend on the app's bindings when the bindings are hand-written; adapters built by the framework enforce them\./;
  for (const path of [`docs/release/notes-${stable}.md`, 'docs/guide/production.md']) {
    const limitations = read(path).split('## Known limitations')[1]?.split('\n## ')[0] ?? '';
    assert.match(limitations.replace(/\s+/g, ' '), limit, path);
  }
  const gap = read('GAPS.md').split('\n').find((line) => line.includes('Until host-enforced policies land')) ?? '';
  assert.match(gap, limit);
  assert.match(gap, /Use framework-built adapters, or enforce per-event authorization, idempotency by event id and parameter keys in hand-written bindings/);
});

test('the roadmap puts follow-ups in the 0.2.0 betas and keeps the stable gates', () => {
  for (const path of ['ROADMAP.md', 'GAPS.md', 'docs/guide/production.md', 'docs/release/notes-0.2.0-beta.1.md', 'CHANGELOG.md']) {
    const source = read(path);
    const relevant = path === 'CHANGELOG.md' ? source.split('## [0.2.0-beta.1]')[1]?.split('\n## ')[0] ?? '' : source;
    assert.doesNotMatch(relevant, /\b(?:0\.2\.1|0\.3\.0)\b/, path);
  }
  const roadmap = read('ROADMAP.md');
  const planned = roadmap.split('## 0.2.0-beta.3 and later')[1]?.split('\n## ')[0] ?? '';
  for (const item of [/host-enforced policies/i, /regardless of the bindings module/, /idempotency by event id/, /parameter-key validation against the collection/, /\bB1\b/, /\bB2\b/, /\bE2\b/, /\bE8\b/, /\bE9\b/, /exposure check decoding/i, /\bD5\b/, /\bD6\b/, /event store follow-ups/i]) {
    assert.match(planned, item);
  }
  assert.match(planned.replace(/\s+/g, ' '), /`luxel audit`.*regression check for host enforcement and the request body limit/);
  assert.match(roadmap, /^## Criteria phases \(not package versions\)$/m);
  const gates = roadmap.split('### Review and exit gates')[1]?.split('\n## ')[0] ?? '';
  assert.match(gates, /external security review/);
  assert.match(gates, /outside developer/);
  assert.match(gates, /red-team exercise/);
});
