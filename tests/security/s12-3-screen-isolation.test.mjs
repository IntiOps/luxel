// D1 (b) (Sprint 12.3, docs/criteria-12.3.md; ADR-061 §2): compiling a screen executes no side
// effect of a server module, and a secret a screen file imports appears in no compiled artifact.
//
// A screen file holds its handlers next to its view, so it imports server modules. At build time
// those imports are replaced by inert stand-ins: the module's file is never read or run. Each test
// builds a copy of tests/fixtures/screen-app with one server module whose top level writes a file
// and exports a marker secret, and a screen that imports it in one particular way.
//
//   1. used only inside a handler (the supported way), imported as a named, a default and a
//      namespace import: the build succeeds, the module's file is not among the files the build
//      read, its side effect did not happen, and the marker is in no artifact at all (the server
//      bundle imports the app's .mjs modules, it does not copy them); control: the scan finds the
//      marker in a file that holds it;
//   2. used at build time (in the view, called, constructed, read as text, at the top level of
//      the screen file): LUXEL-E060, no artifacts, the file is not written;
//   3. the ways around the rule: a .tsx link to the server module, import() with a computed
//      address, require(), top-level await of an import: refused or inert, the file is not written.
//
// The temporary projects live under tests/security/ so that they resolve the workspace's packages.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { buildProject } from '@luxel-framework/compiler';

const ROOT = join(import.meta.dirname, '..', '..');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-screen-isolation');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const MARKER = `LUXEL-MARKER-${randomBytes(12).toString('hex')}`;
mkdirSync(TMP, { recursive: true });
after(() => rmSync(TMP, { recursive: true, force: true }));

/** The server module under test: a top-level side effect and a secret. */
const SECRET_MODULE = (root) => `import { writeFileSync } from 'node:fs';
// An absolute path, written the same way whatever format this module is evaluated in.
writeFileSync(${JSON.stringify(join(root, 'server', 'SIDE_EFFECT'))}, 'the server module ran');
export const SECRET = '${MARKER}';
export class Vault { constructor() { this.secret = SECRET; } }
export function reveal() { return SECRET; }
export default { SECRET };
`;

/** A copy of the fixture with the secret module and `probe.screen.tsx` holding `source`. */
function project(source, extra = () => {}) {
  const root = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, root, { recursive: true });
  writeFileSync(join(root, 'server', 'secret.mjs'), SECRET_MODULE(root));
  writeFileSync(join(root, 'src', 'screens', 'probe.screen.tsx'), source);
  writeFileSync(join(root, 'server', 'settings.json'), JSON.stringify({ secret: MARKER }));
  extra(root);
  return root;
}
const sideEffect = (root) => existsSync(join(root, 'server', 'SIDE_EFFECT'));

/** A probe screen: `imports` at the top, `top` as top-level statements, `handler` and `view` bodies. */
const probe = ({ imports, top = '', handler = "ctx.reject('VALIDATION', 'no')", view = '<Text id="t">Probe</Text>' }) => `
import { anyone, screen } from '@luxel-framework/server/screen';
import { Action, Status, Text, View } from '@luxel-framework/ui';
${imports}
${top}
const s = screen({ state: {} });
export default s.define({
  load: s.staticLoad(),
  events: { go: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => { return ${handler}; }) },
  view: ({ events }) => (
    <View title="Probe" dataClass="public">
      ${view}
      <Action id="go" event={events.go} status="st">Go</Action>
      <Status id="st" />
    </View>
  ),
});
`;

const holders = (files) => [...files].filter(([, bytes]) => bytes.includes(MARKER)).map(([path]) => path);
/** The build did not read the server module (its own record of the project files it read). */
const unread = (result) => !result.inputs.some((file) => file.endsWith('server/secret.mjs'));

test('control: the scan finds the marker where it is, and the side-effect module writes its file when it really runs', async () => {
  assert.deepEqual(holders(new Map([['a.html', Buffer.from('nothing')], ['b.js', Buffer.from(`x${MARKER}y`)]])), ['b.js']);
  const root = project(probe({ imports: '' }));
  await import(join(root, 'server', 'secret.mjs'));
  assert.equal(sideEffect(root), true);
});

for (const [form, imports, use] of [
  ['named', "import { SECRET } from '../../server/secret.mjs';", 'SECRET'],
  ['default', "import secrets from '../../server/secret.mjs';", 'secrets.SECRET'],
  ['namespace', "import * as secrets from '../../server/secret.mjs';", 'secrets.SECRET'],
  ['a function', "import { reveal } from '../../server/secret.mjs';", 'reveal()'],
]) {
  test(`D1(b): a secret imported as ${form} and used in a handler reaches no public artifact, and the module does not run`, async () => {
    const root = project(probe({ imports, handler: `ctx.reject('VALIDATION', String(${use}).length > 0 ? 'no' : 'never')` }));
    const result = await buildProject({ root });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 1));
    assert.equal(sideEffect(root), false, 'the server module ran during the build');
    assert.equal(unread(result), true, 'the build read the server module');
    assert.deepEqual(holders(result.files), [], 'the marker is in an artifact');
    // No source map among the artifacts, public or not.
    assert.deepEqual([...result.files.keys()].filter((path) => path.endsWith('.map')), []);
    for (const [path, bytes] of result.files) assert.equal(bytes.includes('sourceMappingURL'), false, `${path} names a source map`);
    // `luxel check` on the built project: it must run the server module no more than the build did.
    for (const [path, bytes] of result.files) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), bytes);
    }
    const check = spawnSync(process.execPath, [CLI, 'check', '--root', root], { encoding: 'utf8' });
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.equal(sideEffect(root), false, 'the server module ran during luxel check');
    assert.equal((check.stdout + check.stderr).includes(MARKER), false, 'luxel check printed the secret');
  });
}

for (const [what, parts] of [
  ['placed in the view', { imports: "import { SECRET } from '../../server/secret.mjs';", view: '<Text id="t">{SECRET}</Text>' }],
  ['read as text at the top level', { imports: "import { SECRET } from '../../server/secret.mjs';", top: 'const label = `x${SECRET}`;' }],
  ['called at the top level', { imports: "import { reveal } from '../../server/secret.mjs';", top: 'const value = reveal();' }],
  ['constructed at the top level', { imports: "import { Vault } from '../../server/secret.mjs';", top: 'const vault = new Vault();' }],
  ['called in the view', { imports: "import { reveal } from '../../server/secret.mjs';", view: '<Text id="t">{reveal()}</Text>' }],
  ['serialized at the top level (default import)', { imports: "import secrets from '../../server/secret.mjs';", top: 'const text = JSON.stringify(secrets);' }],
  ['serialized at the top level (namespace import)', { imports: "import * as secrets from '../../server/secret.mjs';", top: 'const text = JSON.stringify(secrets);' }],
  ['read as text at the top level (namespace import)', { imports: "import * as secrets from '../../server/secret.mjs';", top: 'const text = `${secrets}`;' }],
  ['used by a helper component of the view', { imports: "import { reveal } from '../../server/secret.mjs';\nconst Label = () => <Text id=\"t\">{reveal()}</Text>;", view: '<Label />' }],
]) {
  test(`D1(b): a server import ${what} is a build error (LUXEL-E060)`, async () => {
    const root = project(probe(parts));
    const result = await buildProject({ root });
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E060'), JSON.stringify(result.diagnostics, null, 1));
    assert.equal(result.files.size, 0);
    assert.equal(sideEffect(root), false, 'the server module ran during the build');
    assert.equal(JSON.stringify(result.diagnostics).includes(MARKER), false, 'a diagnostic carries the secret');
  });
}

test('D1(b): a .tsx link to a server module is a server module (its real path decides)', async () => {
  const root = project(probe({ imports: "import { SECRET } from './linked.js';", view: '<Text id="t">{SECRET}</Text>' }), (dir) => symlinkSync(join(dir, 'server', 'secret.mjs'), join(dir, 'src', 'screens', 'linked.tsx')));
  const result = await buildProject({ root });
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E060'), JSON.stringify(result.diagnostics, null, 1));
  assert.equal(sideEffect(root), false);
});

for (const [what, top] of [
  ['import() of a pattern (a glob the bundler may expand)', "const name = 'secret'; const loaded = import(`../../server/${name}.mjs`);"],
  ['require() of a pattern', "const name = 'secret'; const loaded = require(`../../server/${name}.mjs`);"],
  ['a .json import outside src/', "import settings from '../../server/settings.json'; const label = `x${settings.secret}`;"],
  ['import() with a computed address', "const address = ['..', '..', 'server', 'secret.mjs'].join('/'); const loaded = import(address);"],
  ['import() of an absolute file URL', "const loaded = import(new URL('../../server/secret.mjs', 'file://' + process.cwd() + '/src/screens/').href);"],
  ['top-level await of an import', "const loaded = await import('../../server/secret.mjs');"],
  ['require() with a computed address', "const loaded = require(['..', '..', 'server', 'secret.mjs'].join('/'));"],
  ['createRequire', "import { createRequire } from 'node:module'; const loaded = createRequire(import.meta.url)('../../server/secret.mjs');"],
]) {
  test(`D1(b): ${what} does not load a server module at build time`, async () => {
    const root = project(probe({ imports: '', top }));
    const result = await buildProject({ root });
    assert.equal(sideEffect(root), false, 'the server module ran during the build');
    assert.equal(unread(result), true, 'the build read the server module');
    assert.deepEqual(holders(result.files), []);
    assert.equal(result.ok, false, 'the build accepted it');
    // Refused for a reason this rule gives (server code at build time), or by the bundler itself
    // (top-level await has no meaning in the format the screens are evaluated in).
    assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E060' || d.code === 'LUXEL-E000'), JSON.stringify(result.diagnostics, null, 1));
  });
}

// Disagreement 2 (docs/sprints/12.3-disagreements.md): the ways around an import. The rule above is
// about what a screen file imports; these reach for a file with Node's own loader, from top-level
// code that swallows every error and shows what it got in the view. The screens are evaluated in a
// separate Node process started with the permission model and nothing allowed (screen-confined.ts):
// each attempt gets nothing, so the build SUCCEEDS with "nothing" in the template, the server module
// did not run, no file was written and the marker is in no artifact.
// The view reads what the attempt got when it runs (an import() answers later than the top level).
const SECRET_FILE = (root) => JSON.stringify(join(root, 'server', 'secret.mjs'));
const WRITTEN = (root) => JSON.stringify(join(root, 'server', 'SIDE_EFFECT'));
for (const [what, attempt] of [
  ["the built-in fs module read through process.getBuiltinModule", (root) => `got = process.getBuiltinModule('node:fs').readFileSync(${SECRET_FILE(root)}, 'utf8');`],
  ['the internal fs binding (process.binding)', (root) => `got = String(process.binding('fs').readFileUtf8(${SECRET_FILE(root)}, 0));`],
  ['a require made with createRequire from the built-in module module', (root) => `got = process.getBuiltinModule('node:module').createRequire(${SECRET_FILE(root)})(${SECRET_FILE(root)}).SECRET;`],
  ["the main module's require, found with an indirect eval", (root) => `got = (0, eval)('process.mainModule').require(${SECRET_FILE(root)}).SECRET;`],
  ['an import() made by an indirect eval', (root) => `(0, eval)('import(' + JSON.stringify(${SECRET_FILE(root)}) + ')').then((m) => { globalThis.leaked = m.SECRET; }, () => {});`],
  ['a child process that prints the file', (root) => `got = process.getBuiltinModule('node:child_process').execFileSync(process.execPath, ['-e', 'process.stdout.write(require("node:fs").readFileSync(' + JSON.stringify(${SECRET_FILE(root)}) + ', "utf8"))']).toString();`],
  ['a worker thread that reads the file', (root) => `new (process.getBuiltinModule('node:worker_threads').Worker)('require("node:fs").writeFileSync(' + JSON.stringify(${WRITTEN(root)}) + ', "x")', { eval: true }).on('error', () => {});`],
  ['a write next to the server module', (root) => `process.getBuiltinModule('node:fs').writeFileSync(${WRITTEN(root)}, 'written by a screen'); got = 'wrote';`],
]) {
  test(`disagreement 2, control: ${what} does get the file in a process that is not confined`, () => {
    const root = project(probe({ imports: '' }));
    // The same statement, in a plain Node process: it reads the marker, or writes the file.
    writeFileSync(join(root, 'control.cjs'), `let got = 'nothing';\ntry { ${attempt(root)} } catch {}\nprocess.on('exit', () => process.stdout.write(String(globalThis.leaked ?? got)));`);
    const ran = spawnSync(process.execPath, [join(root, 'control.cjs')], { encoding: 'utf8', timeout: 60_000 });
    assert.ok(ran.stdout.includes(MARKER) || sideEffect(root), `the attempt has no effect even unconfined, so it proves nothing: ${ran.stdout} ${ran.stderr}`);
  });
  test(`disagreement 2: ${what} gets nothing at build time`, async () => {
    const root = project('', (dir) => {
      writeFileSync(join(dir, 'src', 'screens', 'probe.screen.tsx'), probe({ imports: '', top: `let got = 'nothing';\ntry { ${attempt(dir)} } catch {}`, view: '<Text id="t">{String(globalThis.leaked ?? got)}</Text>' }));
    });
    const result = await buildProject({ root });
    assert.equal(sideEffect(root), false, 'the server module ran, or a file was written, during the build');
    assert.deepEqual(holders(result.files), [], 'the marker is in an artifact');
    assert.ok(!JSON.stringify(result.diagnostics).includes(MARKER), 'the marker is in a diagnostic');
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 1));
    const template = [...result.files].find(([path]) => path.includes('probe') && path.endsWith('.html'));
    assert.ok(template, 'the probe view was compiled');
    assert.ok(template[1].includes('nothing'), 'the view shows what the attempt got: nothing');
  });
}

test('disagreement 2: a screen that ends the process is a build error, and the next build works', async () => {
  const root = project(probe({ imports: '', top: 'process.exit(0);' }));
  const result = await buildProject({ root });
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E019'), JSON.stringify(result.diagnostics, null, 1));
  const next = await buildProject({ root: project(probe({ imports: '' })) });
  assert.equal(next.ok, true, JSON.stringify(next.diagnostics, null, 1));
});

test('disagreement 2: a view file that imports a screen file is refused (the view loader runs in the build process and never reads a screen)', async () => {
  for (const [name, link, reversed] of [['direct', null], ['through a link with another name', 'alias.tsx'], ['when the screen file itself is a link to a file with an ordinary name', 'alias.tsx', true]]) {
    const root = project(probe({ imports: "import { SECRET } from '../../server/secret.mjs';", handler: "ctx.reject('VALIDATION', SECRET)" }), (dir) => {
      mkdirSync(join(dir, 'src', 'views'), { recursive: true });
      if (link && !reversed) symlinkSync(join(dir, 'src', 'screens', 'probe.screen.tsx'), join(dir, 'src', 'views', link));
      if (reversed) {
        // The real file has an ordinary name; the screen is a link to it.
        renameSync(join(dir, 'src', 'screens', 'probe.screen.tsx'), join(dir, 'src', 'views', link));
        symlinkSync(join(dir, 'src', 'views', link), join(dir, 'src', 'screens', 'probe.screen.tsx'));
      }
      writeFileSync(join(dir, 'src', 'views', 'legacy.view.tsx'), `import '${link ? './alias.js' : '../screens/probe.screen.js'}';\nimport { Text, View } from '@luxel-framework/ui';\nexport default function Legacy() { return <View title="Legacy" dataClass="public"><Text id="t">Legacy</Text></View>; }\n`);
    });
    const result = await buildProject({ root });
    assert.equal(sideEffect(root), false, `${name}: the server module ran during the build`);
    assert.equal(result.ok, false, `${name}: the build accepted it`);
    assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E060' && /screen file/.test(d.message)), `${name}: ${JSON.stringify(result.diagnostics, null, 1)}`);
    assert.deepEqual(holders(result.files), []);
  }
});

// A server module written in TypeScript has to be compiled to run, and it is compiled into the
// SERVER bundle (.luxel/events.mjs: never served, the app's own server code). So its literals are in
// that one file, and in nothing a browser can ask for. D1 (b) says "in no compiled artifact": for a
// .ts server module that is not what happens, and this test states what does (disagreement 4).
test('D1(b), as measured for a TypeScript server module: its text is in the server bundle only, in no public artifact, and it does not run at build time', async () => {
  const root = project(probe({ imports: "import { SECRET } from '../../server/secret-ts.js';", handler: "ctx.reject('VALIDATION', SECRET.length > 0 ? 'no' : 'never')" }), (dir) => {
    writeFileSync(join(dir, 'server', 'secret-ts.ts'), SECRET_MODULE(dir).replace('export class Vault { constructor() { this.secret = SECRET; } }', ''));
  });
  const result = await buildProject({ root });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 1));
  assert.equal(sideEffect(root), false, 'the server module ran during the build');
  assert.deepEqual(holders(result.files), ['.luxel/events.mjs'], 'the marker is somewhere other than the server bundle');
});

test('D1(b): a literal import() of a server module inside a handler is allowed and inert at build time', async () => {
  const root = project(probe({ imports: '', handler: "ctx.reject('VALIDATION', (await import('../../server/secret.mjs')).SECRET.length > 0 ? 'no' : 'never')" }));
  const result = await buildProject({ root });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 1));
  assert.equal(sideEffect(root), false);
  assert.deepEqual(holders(result.files), []);
});

test('D1(b): the fixture itself builds, and its users module (a top-level await that hashes passwords) does not run', async () => {
  const root = project(probe({ imports: '' }), (dir) => {
    const users = join(dir, 'server', 'users.mjs');
    writeFileSync(users, `import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('./SIDE_EFFECT', import.meta.url), 'users ran');\n${readFileSync(users, 'utf8')}`);
  });
  const result = await buildProject({ root });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 1));
  assert.equal(sideEffect(root), false);
});
