// Sprint 12.3 (C15): <Logout> in a view file (`.view.tsx`). The markup it compiles to, the one redirect
// the build writes into the host config, and the build-time checks of the destination (LUXEL-E066,
// LUXEL-E011). The same checks on a screen file are in tests/security/s12-3-logout.test.mjs.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { checkMarkup } from '@luxel-framework/check/markup';
import { buildProject, CODES, formatText } from '../src/index.js';

const PACKAGE = join(import.meta.dirname, '..', '..');
const TMP = join(PACKAGE, 'test', '.tmp-logout');
mkdirSync(TMP, { recursive: true });
after(() => rmSync(TMP, { recursive: true, force: true }));

const view = (title: string, body: string) => `
import { Action, Collection, Field, Logout, Stack, Status, Text, View } from '@luxel-framework/ui';
export default () => (
  <View title="${title}" dataClass="internal">
    <Text id="t" as="h1">${title}</Text>
    ${body}
  </View>
);
`;

interface Project {
  views: Record<string, string>;
  /** The `views` of luxel.config.ts, as source text. */
  routes?: string;
  variants?: string;
  home?: string;
  /** The views a visitor without a session can open (public, with a public load). Default: the sign-in views. */
  open?: string[];
}

async function build({ views, routes = '{}', variants = "{ dom: { renderer: 'dom', projection: 'slots' } }", home = '/dom/home', open = ['login', 'exit'] }: Project) {
  const isOpen = open.filter((id) => Object.hasOwn(views, id));
  const root = mkdtempSync(join(TMP, 'app-'));
  mkdirSync(join(root, 'src', 'views'), { recursive: true });
  mkdirSync(join(root, 'server'), { recursive: true });
  writeFileSync(join(root, 'luxel.config.ts'), `import { defineConfig } from '@luxel-framework/compiler/config';\nconst routes: Record<string, object> = ${routes};\nfor (const id of ${JSON.stringify(isOpen)}) routes[id] = { ...routes[id], public: true };\nexport default defineConfig({ lang: 'en', server: { bindings: './server/bindings.mjs' }, variants: ${variants}, views: routes, home: '${home}' });\n`);
  writeFileSync(join(root, 'server', 'bindings.mjs'), 'export const views = [];\nexport const resolveSession = () => null;\n');
  const entry = "{ subject: 'none', lockScope: 'user', load: allow(['user']), state: { rows: collection({ key: 'id', fields: { label: text() } }) }, events: { 'x.go': allow(['user'], { target: 'own' }) } }";
  writeFileSync(join(root, 'server', 'contract.ts'), `import { allow, collection, defineContract, publicLoad, text } from '@luxel-framework/compiler/config';\nexport default defineContract({ ${Object.keys(views).map((id) => `'${id}': ${isOpen.includes(id) ? entry.replace("allow(['user'])", 'publicLoad()') : entry}`).join(', ')} });\n`);
  for (const [id, source] of Object.entries(views)) writeFileSync(join(root, 'src', 'views', `${id}.view.tsx`), source);
  const result = await buildProject({ root });
  const file = (name: RegExp) => {
    const found = [...result.files.keys()].find((f) => name.test(f));
    return found === undefined ? undefined : (result.files.get(found) as Buffer).toString('utf8');
  };
  return { root, result, file, text: formatText(result.diagnostics, root), config: () => JSON.parse(file(/^luxel\.config\.json$/) ?? '{}') as { logout?: string } };
}

const HOME = view('Home', '<Text id="x">Home</Text>');
const LOGIN = view('Login', '<Text id="x">Sign in</Text>');

test('<Logout> compiles to a form that posts to the sign-out route, with one submit button and no data', async () => {
  const { result, file, text, config } = await build({ views: { home: view('Home', '<Logout to="login" className="button ghost">Sign out</Logout>'), login: LOGIN } });
  assert.equal(result.ok, true, text);
  const template = file(/^assets\/home\.[0-9a-f]{12}\.html$/) ?? '';
  assert.equal(template, '<main><h1 data-zone="t">Home</h1><form method="post" action="/_luxel/logout"><button class="button ghost" type="submit" data-zone="logout">Sign out</button></form></main>');
  assert.equal(checkMarkup(template), null);
  // The destination is the server's: in the host config, not in the template, the manifest or the slot map.
  assert.equal(config().logout, '/dom/login');
  const manifest = JSON.parse(file(/^manifests\/home\.json$/) ?? '{}');
  assert.deepEqual(manifest.zones, [{ zoneId: 't', kind: 'text', label: 'Home' }, { zoneId: 'logout', kind: 'text', label: 'Sign out' }]);
  assert.deepEqual(manifest.events, []);
  assert.doesNotMatch(JSON.stringify(manifest), /login|_luxel\/logout/);
  assert.deepEqual(JSON.parse(file(/^assets\/home\.slots\.[0-9a-f]{12}\.json$/) ?? '{}').slots, []);
});

test('<Logout>: id and text are the author\'s; the text is escaped; without `to` it goes to the view\'s loginView, or to "login"', async () => {
  const named = await build({ views: { home: view('Home', '<Logout id="leave">{"Leave 1 < 2 & rest"}</Logout>'), exit: LOGIN }, routes: "{ home: { loginView: 'exit' } }" });
  assert.equal(named.result.ok, true, named.text);
  assert.match(named.file(/^assets\/home\.[0-9a-f]{12}\.html$/) ?? '', /<form method="post" action="\/_luxel\/logout"><button type="submit" data-zone="leave">Leave 1 &lt; 2 &amp; rest<\/button><\/form>/);
  assert.equal(named.config().logout, '/dom/exit');
  const byDefault = await build({ views: { home: view('Home', '<Logout>Sign out</Logout>'), login: LOGIN } });
  assert.equal(byDefault.result.ok, true, byDefault.text);
  assert.equal(byDefault.config().logout, '/dom/login');
});

test('an app without <Logout> has no sign-out redirect in its host config; several <Logout> with one destination share it', async () => {
  const none = await build({ views: { home: HOME, login: LOGIN } });
  assert.equal(none.result.ok, true, none.text);
  assert.equal(Object.hasOwn(none.config(), 'logout'), false);
  const two = await build({ views: { home: view('Home', '<Logout to="login">Out</Logout>'), other: view('Other', '<Logout>Out</Logout>'), login: LOGIN } });
  assert.equal(two.result.ok, true, two.text);
  assert.equal(two.config().logout, '/dom/login');
});

test('LUXEL-E066: a destination the build cannot fix (unknown, two in one app, not in the variant of home, a view with no filled template)', async () => {
  assert.deepEqual(CODES['LUXEL-E066'], ['logout', 'error']);
  const slots = "{ dom: { renderer: 'dom', projection: 'slots' }, alt: { renderer: 'dom', projection: 'slots' } }";
  const cases: [string, Project, RegExp][] = [
    ['unknown view', { views: { home: view('Home', '<Logout to="nowhere">Out</Logout>'), login: LOGIN } }, /<Logout to="nowhere">: "nowhere" is not a view or page of luxel\.config\./],
    ['the default "login" does not exist', { views: { home: view('Home', '<Logout>Out</Logout>') } }, /<Logout> \(to the view's loginView, "login"\): "login" is not a view or page/],
    ['two destinations', { views: { home: view('Home', '<Logout to="login">Out</Logout>'), other: view('Other', '<Logout to="home">Out</Logout>'), login: LOGIN } }, /<Logout to="home">: another <Logout> of this app goes to "login" \(src\/views\/home\.view\.tsx:6:5\)/],
    ['not served in the variant of home', { views: { home: view('Home', '<Logout to="login">Out</Logout>'), login: LOGIN }, variants: slots, routes: "{ login: { variants: ['alt'] }, home: { variants: ['alt'] } }" }, /"login" is not served in the variant "dom" \(the variant of home\)/],
    ['a variant that fills no template', { views: { home: view('Home', '<Logout to="login">Out</Logout>'), login: LOGIN }, variants: "{ dom: { renderer: 'dom', projection: 'slots' }, plain: { renderer: 'dom' } }" }, /view "home" is served in a variant that does not fill templates \(plain\)/],
  ];
  for (const [name, project, message] of cases) {
    const { result, text } = await build(project);
    assert.equal(result.ok, false, `${name}: it built`);
    const hit = result.diagnostics.find((d) => d.code === 'LUXEL-E066' && message.test(d.message));
    assert.ok(hit, `${name}: ${text}`);
    assert.equal(hit.rule, 'logout');
    assert.equal(hit.file, `src/views/${name === 'two destinations' ? 'other' : 'home'}.view.tsx`, name);
    assert.deepEqual([hit.line, hit.column], [6, 5], name);
    assert.ok(hit.suggestion.length > 20, name);
    assert.equal(result.files.size, 0, name);
  }
  // Controls: with two filled variants the destination served in the variant of home builds; the
  // view restricted to the filled variant builds.
  const served = await build({ views: { home: view('Home', '<Logout to="login">Out</Logout>'), login: LOGIN }, variants: slots, home: '/alt/home' });
  assert.equal(served.result.ok, true, served.text);
  assert.equal(served.config().logout, '/alt/login');
  const restricted = await build({ views: { home: view('Home', '<Logout to="login">Out</Logout>'), login: LOGIN }, variants: "{ dom: { renderer: 'dom', projection: 'slots' }, plain: { renderer: 'dom' } }", routes: "{ home: { variants: ['dom'] } }" });
  assert.equal(restricted.result.ok, true, restricted.text);
  assert.equal(restricted.config().logout, '/dom/login');
});

test('LUXEL-E066: the destination is a view a visitor without a session can open (public); a private sign-in view and any other private view are refused', async () => {
  const home = view('Home', '<Logout to="login">Out</Logout>');
  // The sign-in view is not public: after signing out the host would redirect it to its own loginView.
  const closed = await build({ views: { home, login: LOGIN }, open: [] });
  assert.equal(closed.result.ok, false, 'it built');
  const hit = closed.result.diagnostics.find((d) => d.code === 'LUXEL-E066');
  assert.ok(hit, closed.text);
  assert.match(hit.message, /<Logout to="login">: "login" is not public, so a visitor who has just signed out cannot open it/);
  assert.match(hit.suggestion, /public: true/);
  assert.equal(hit.file, 'src/views/home.view.tsx');
  assert.equal(closed.result.files.size, 0);
  // The same for the default destination (the view's loginView) and for another private view.
  const byDefault = await build({ views: { home: view('Home', '<Logout>Out</Logout>'), login: LOGIN }, open: [] });
  assert.ok(byDefault.result.diagnostics.some((d) => d.code === 'LUXEL-E066' && /to the view's loginView, "login"\): "login" is not public/.test(d.message)), byDefault.text);
  const toPrivate = await build({ views: { home: view('Home', '<Logout to="other">Out</Logout>'), other: HOME, login: LOGIN } });
  assert.ok(toPrivate.result.diagnostics.some((d) => d.code === 'LUXEL-E066' && /"other" is not public/.test(d.message)), toPrivate.text);
  // Control: the same app with the sign-in view public builds, and the redirect is that view.
  const open = await build({ views: { home, login: LOGIN } });
  assert.equal(open.result.ok, true, open.text);
  assert.equal(open.config().logout, '/dom/login');
});

test('<Logout>: an address that is not a view id, an address from data, a form inside a form and an item template do not build', async () => {
  const cases: [string, string, string, RegExp][] = [
    ['an URL', '<Logout to="https://evil.example/">Out</Logout>', 'LUXEL-E011', /to="https:\/\/evil\.example\/" is not a view id/],
    ['a path', '<Logout to="/dom/login">Out</Logout>', 'LUXEL-E011', /is not a view id/],
    ['not a string', '<Logout to={7 as unknown as string}>Out</Logout>', 'LUXEL-E011', /"to" on <Logout> must be a string/],
    ['no text', '<Logout to="login" />', 'LUXEL-E012', /<Logout> needs its text/],
    ['an unknown prop (an address of its own)', '<Logout to="login" {...({ action: "https://evil.example/" } as object)}>Out</Logout>', 'LUXEL-E010', /action/],
    ['inside a form', '<Stack as="form"><Field name="q" label="Q" /><Logout to="login">Out</Logout><Action id="go" event="x.go" status="st">Go</Action></Stack><Status id="st" />', 'LUXEL-E066', /<Logout> is inside a form/],
    ['in an item template', '<Collection bind="rows" itemKey="id" maxItems={5} as="tbody">{() => (<Stack as="tr"><Logout to="login">Out</Logout></Stack>)}</Collection>', 'LUXEL-E015', /<Logout> is not allowed in an item template/],
    ['a second zone with its id', '<Logout to="login">Out</Logout><Text id="logout">x</Text>', 'LUXEL-E005', /"logout" is already used/],
  ];
  for (const [name, body, code, message] of cases) {
    const { result, text } = await build({ views: { home: view('Home', body), login: LOGIN } });
    assert.equal(result.ok, false, `${name}: it built`);
    assert.ok(result.diagnostics.some((d) => d.code === code && message.test(d.message)), `${name}: ${text}`);
  }
});
