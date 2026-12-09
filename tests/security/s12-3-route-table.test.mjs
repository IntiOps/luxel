// Sprint 12.3, C5 (ADR-061 §8): the route table, as a security boundary of the host's page addresses.
// The app is tests/fixtures/routes-app (clean paths, one private screen, one admin-only screen).
//   1. An address that is not in the table is a 404, and no view answers under a spelling that was
//      not declared (case, encoding, dot segments, doubled slashes, suffixes, the absolute form).
//   2. A redirect's Location is always an address of the table: nothing of the request reaches it.
//   3. Collisions and addresses outside the grammar are refused by the build, by `luxel check` on the
//      built configuration, and by the host at start-up. Each refusal has its control.
//   4. A clean path changes a view's address, not its access: sign-in and the load policy still apply.
//   5. A link's address is fixed at build and belongs to the table: from data, with a scheme, with a
//      host, or to a path that is not in the table, it is refused (compiler, markup check, host).
//   6. "Fixed at build" (C5 review; ADR-061, "C5: the route table", point 11): a path cannot be built
//      from the environment the build runs in, from the clock or from randomness, in luxel.config.ts
//      (directly, through a helper file, behind a getter) or in a screen file; nothing is written.
//      The same holds for the other public values of the configuration and for the top of a view
//      file. NOT covered, and not claimed: build-time code can still read a file or process.argv,
//      and an author can type a secret as a literal into a path.
//   7. A malformed `routes` in a built configuration gets the same verdict from `luxel check` (a
//      diagnostic) and from the host (it does not start), shape by shape; neither throws.
//   8. <Logout> (C15) next to the route table: the sign-out form's fixed redirect stays an id address
//      ("/<variant>/<view>", the only grammar the gateway accepts); when that view has a path, the id
//      address answers with the table's redirect to the path. Nothing of the request reaches either.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { checkMarkup, checkProject, readRoutes, routeTable } from '@luxel-framework/check';
import { buildApp, readHostConfig, startHost, storeSessions } from '@luxel-framework/gateway';
import { buildRoutesApp, errorsOf, rawGet } from '../helpers/routes-app.mjs';

const TMP = join(import.meta.dirname, '.tmp-route-table');
const ENV = { LUXEL_GATEWAY_LOG: process.env.LUXEL_GATEWAY_LOG, LUXEL_VIEW_KEYS: process.env.LUXEL_VIEW_KEYS };
const SECRET = 'ADMIN-ONLY-REPORT-TOTAL';
let app;
let host;
let table;
let cookieOf;

before(async () => {
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = `c5s:${Buffer.alloc(32, 53).toString('base64')}`;
  app = await buildRoutesApp(TMP);
  assert.equal(app.result.ok, true, JSON.stringify(errorsOf(app.result), null, 1));
  host = await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1');
  table = routeTable(JSON.parse(readFileSync(join(app.dir, 'luxel.config.json'), 'utf8')));
  // Sessions come from the app's own store (the module instance the host loaded), like a sign-in does.
  const bindings = await import(pathToFileURL(join(app.dir, 'server', 'bindings.mjs')).href);
  const sessions = storeSessions(bindings.sessionStore);
  cookieOf = async (principal) => (await sessions.login(null, principal)).setCookie.split(';')[0];
});
after(async () => {
  await host?.close();
  rmSync(TMP, { recursive: true, force: true });
  for (const [k, v] of Object.entries(ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const TITLES = /<title>(Home|Pricing|Getting started|Sign in|Status|Account|Reports) · Routes<\/title>/;

test('1. control: the declared addresses answer', async () => {
  for (const path of ['/', '/pricing', '/docs/getting-started', '/sign-in', '/dom/status']) {
    const res = await rawGet(host.port, path);
    assert.equal(res.status, 200, path);
    assert.match(res.body, TITLES, path);
  }
});

test('1. an address that is not in the table is a 404: no view answers under an undeclared spelling', async () => {
  const spellings = [
    // case
    '/Pricing', '/PRICING', '/pricinG', '/Docs/Getting-Started', '/DOM/status', '/dom/Status',
    // percent-encoding of a character, of the separator, of a dot; an overlong or double encoding
    '/%70ricing', '/pricin%67', '/docs%2Fgetting-started', '/docs%2fgetting-started', '/docs/getting%2Dstarted', '/%2e/pricing', '/%2e%2e/pricing', '/docs/%2e%2e/pricing', '/%252e%252e/pricing', '/pricing%00', '/pricing%20', '/pricing%0a', '/%c0%afpricing',
    // dot segments and doubled or mixed slashes, as written on the wire
    '/./pricing', '/docs/../pricing', '/docs/./getting-started', '/docs//getting-started', '//pricing', '///pricing', '/pricing//', '/pricing/.', '/pricing/..', '/docs/getting-started/..', '/\\pricing', '/docs\\getting-started', '/..', '/.', '//',
    // suffixes and parameters of the path
    '/pricing.html', '/pricing/index.html', '/pricing;jsessionid=1', '/pricing;a=b', '/pricing~', '/pricing+', '/pricing,', '/pricing:80',
    // prefixes and parts of declared paths
    '/docs', '/getting-started', '/docs/getting', '/admin', '/reports', '/sign', '/account/settings', '/dom', '/status', '/dom/status/x',
    // view ids that are not addresses, other variants, the framework's own names
    '/home', '/login', '/dom/nowhere', '/visual/pricing', '/visual/status', '/dom/dom/status', '/constructor', '/__proto__', '/dom/__proto__', '/dom/constructor', '/toString',
    // not a path at all
    'pricing', '*', 'http://evil.example/pricing', `http://127.0.0.1/pricing`, '/pricing#x',
  ];
  for (const target of spellings) {
    let res;
    try {
      res = await rawGet(host.port, target);
    } catch (error) {
      // The HTTP client or the server's parser refused the request target itself: nothing was served.
      assert.match(String(error.code ?? error.message), /ERR_UNESCAPED_CHARACTERS|ECONNRESET|HPE_|socket hang up/, target);
      continue;
    }
    assert.ok(res.status === 404 || res.status === 400, `${target} answered ${res.status}`);
    assert.doesNotMatch(res.body, TITLES, target);
    assert.equal(res.headers.location, undefined, target);
  }
});

test('1. the query string is not part of the path: it selects nothing and is copied nowhere', async () => {
  const plain = await rawGet(host.port, '/pricing');
  for (const target of ['/pricing?', '/pricing?view=reports', '/pricing?path=/admin/reports', '/pricing?/admin/reports', '/pricing?%2e%2e/admin/reports']) {
    const res = await rawGet(host.port, target);
    assert.equal(res.status, 200, target);
    assert.equal(res.body, plain.body, target);
  }
  // A query does not make an unknown address known.
  assert.equal((await rawGet(host.port, '/nowhere?to=/pricing')).status, 404);
});

test('2. no redirect to a location taken from the request', async () => {
  const hostile = [
    '//evil.example', '//evil.example/', '//evil.example/pricing', '//evil.example/pricing/', '/\\evil.example/', '/\\\\evil.example/', '///evil.example/', '/%2f%2fevil.example/', '/%2Fevil.example/', '/https://evil.example/', '/pricing//evil.example/',
    'http://evil.example/', 'http://evil.example/pricing/', 'http://evil.example/dom/pricing', '//evil.example/dom/pricing',
    '/pricing/?next=//evil.example', '/pricing/?https://evil.example', '/dom/pricing?to=https://evil.example', '/dom/pricing?//evil.example', '/account?next=https://evil.example', '/account/?next=https://evil.example',
    '/dom/pricing/', '/dom/pricing#//evil.example',
  ];
  const known = new Set(table.entries.keys());
  let redirects = 0;
  for (const target of hostile) {
    for (const headers of [{}, { Host: 'evil.example' }, { 'X-Forwarded-Host': 'evil.example', 'X-Original-URL': '/admin/reports', 'X-Rewrite-URL': '/admin/reports', Referer: 'https://evil.example/' }]) {
      let res;
      try {
        res = await rawGet(host.port, target, headers);
      } catch {
        continue;
      }
      assert.doesNotMatch(res.body, TITLES, `${target} served a page that needs sign-in or does not exist`);
      if (res.status >= 300 && res.status < 400) {
        redirects += 1;
        // Exactly an address of the table: a single leading "/", no host, no scheme, nothing of the query.
        assert.ok(known.has(res.headers.location), `${target} → Location ${res.headers.location}`);
        assert.match(res.headers.location, /^\/(?:[a-z0-9]|$)/, target);
        assert.doesNotMatch(res.headers.location, /evil|\?|#|\\|\/\//, target);
      } else {
        assert.equal(res.headers.location, undefined, target);
        assert.equal(res.status, 404, `${target} answered ${res.status}`);
      }
    }
  }
  // Control: the redirects of the table do happen (so the assertions above ran on real redirects).
  assert.ok(redirects >= 15, `${redirects} redirects checked`);
  const slash = await rawGet(host.port, '/pricing/?next=//evil.example');
  assert.deepEqual([slash.status, slash.headers.location], [308, '/pricing']);
  const alias = await rawGet(host.port, '/dom/pricing?to=https://evil.example');
  assert.deepEqual([alias.status, alias.headers.location], [302, '/pricing']);
  const login = await rawGet(host.port, '/account?next=https://evil.example');
  assert.deepEqual([login.status, login.headers.location], [302, '/sign-in']);
});

/* ── 3. collisions and invalid addresses: build, check, host ── */
const edit = (file, from, to) => (dir) => {
  const path = join(dir, file);
  const before = readFileSync(path, 'utf8');
  assert.ok(before.includes(from), `${file} has ${from}`);
  writeFileSync(path, before.replace(from, to));
};
const pricingPath = (path) => edit('src/screens/pricing.screen.tsx', "path: '/pricing'", `path: '${path}'`);

test('3. the build refuses two views with one path, a reserved prefix, and a second spelling of a path; the control builds', async () => {
  for (const [path, code] of [
    ['/docs/getting-started', 'LUXEL-E065'],
    ['/', 'LUXEL-E065'],
    ['/_luxel/event', 'LUXEL-E064'],
    ['/_luxel/a/home.000000000000.html', 'LUXEL-E064'],
    ['/_luxel', 'LUXEL-E064'],
    ['/healthz', 'LUXEL-E064'],
    ['/favicon.ico', 'LUXEL-E064'],
    ['/dom/status', 'LUXEL-E064'],
    ['/dom/account', 'LUXEL-E064'],
    ['/Docs/Getting-Started', 'LUXEL-E064'],
    ['/docs/getting-started/', 'LUXEL-E064'],
    ['/docs//getting-started', 'LUXEL-E064'],
    ['/docs/./getting-started', 'LUXEL-E064'],
    ['/docs%2fgetting-started', 'LUXEL-E064'],
    ['//evil.example', 'LUXEL-E064'],
    ['https://evil.example/', 'LUXEL-E064'],
    ['/contacts/:id', 'LUXEL-E064'],
  ]) {
    const refused = await buildRoutesApp(TMP, pricingPath(path));
    assert.equal(refused.result.ok, false, `${path} was accepted`);
    assert.ok(errorsOf(refused.result).some((d) => d.code === code), `${path}: ${JSON.stringify(errorsOf(refused.result).map((d) => d.code))}`);
    assert.equal(refused.result.files.size, 0, path);
  }
  const control = await buildRoutesApp(TMP, pricingPath('/plans'));
  assert.equal(control.result.ok, true, JSON.stringify(errorsOf(control.result)));
});

/** A built copy whose luxel.config.json was changed after the build. */
async function tampered(change) {
  const built = await buildRoutesApp(TMP);
  assert.equal(built.result.ok, true);
  const file = join(built.dir, 'luxel.config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  change(config);
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return built.dir;
}
/** No view at "/" any more, and `home` set to something else. */
const homeIs = (home) => (c) => {
  c.routes = c.routes.filter((r) => r.path !== '/');
  c.home = home;
};
const TAMPERINGS = [
  ['two views with one path', (c) => void c.routes.push({ path: '/pricing', view: 'status' }), 'LUXEL-E065', /declare the same path/],
  ['one view with two paths', (c) => void c.routes.push({ path: '/prices', view: 'pricing' }), 'LUXEL-E065', /declares two paths/],
  ['a path under the framework prefix', (c) => void c.routes.push({ path: '/_luxel/event', view: 'status' }), 'LUXEL-E064', /framework's own prefix/],
  ['a path under a variant prefix', (c) => void c.routes.push({ path: '/dom/pricing', view: 'status' }), 'LUXEL-E064', /prefix of the variant/],
  ['a path that differs only by case', (c) => void c.routes.push({ path: '/Pricing', view: 'status' }), 'LUXEL-E064', /lower case/],
  ['a path that differs only by a trailing slash', (c) => void c.routes.push({ path: '/pricing/', view: 'status' }), 'LUXEL-E064', /must not end with/],
  ['a parameter segment', (c) => void c.routes.push({ path: '/status/:id', view: 'status' }), 'LUXEL-E064', /route parameters are not available yet/],
  ['a route to a view that does not exist', (c) => void c.routes.push({ path: '/ghost', view: 'ghost' }), 'LUXEL-E064', /not a view or page/],
  ['a home outside the app', homeIs('https://evil.example/'), 'LUXEL-E024', /not an address of this app/],
  ['a protocol-relative home', homeIs('//evil.example'), 'LUXEL-E024', /not an address of this app/],
];

test('3. luxel check refuses a built configuration whose routes collide or leave the grammar; the control passes', async () => {
  for (const [what, change, code, message] of TAMPERINGS) {
    const report = checkProject({ dir: await tampered(change) });
    assert.equal(report.ok, false, what);
    assert.ok(report.diagnostics.some((d) => d.code === code && d.file === 'luxel.config.json' && message.test(d.message)), `${what}: ${JSON.stringify(report.diagnostics.filter((d) => d.severity === 'error'))}`);
  }
  // Control: the same file rewritten with its routes in another order is the same table.
  const control = checkProject({ dir: await tampered((c) => void c.routes.reverse()) });
  assert.deepEqual(control.diagnostics.filter((d) => d.severity === 'error'), []);
});

/** B1: the host's coded refusal of a route table: the `luxel check` code of its first problem, its kind, the count. */
const S018 = (code, kind, count = 1) => `LUXEL-S018 (routes-invalid) cause=${code} kind=${kind} count=${count}`;
/** The kind of each of TAMPERINGS' problems, in order. */
const TAMPERING_KINDS = ['collision', 'collision', 'reserved', 'reserved', 'path', 'path', 'parameter', 'unknown-view', 'home', 'home'];
/** The first problem of the table the host builds from `dir`'s configuration, and luxel check's report of it. */
const firstProblem = (dir) => {
  const problem = routeTable(JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8'))).problems[0];
  return { problem, found: checkProject({ dir }).diagnostics.find((d) => d.file === 'luxel.config.json' && d.message === problem.message) };
};

test('3. luxel-host does not start on such a configuration; the control starts', async () => {
  assert.equal(TAMPERING_KINDS.length, TAMPERINGS.length);
  for (const [index, [what, change, code, message]] of TAMPERINGS.entries()) {
    const dir = await tampered(change);
    // The same verdict as luxel check: the problem the host refuses is the one the check reports, with its code.
    const { problem, found } = firstProblem(dir);
    assert.ok(message.test(problem.message) && found?.code === code, `${what}: ${problem.message}`);
    await assert.rejects(startHost(join(dir, 'luxel.config.json'), 0, '127.0.0.1'), (error) => error.message === S018(code, TAMPERING_KINDS[index]), what);
  }
  // Fields the route grammar does not have are refused too (the configuration is closed).
  for (const [routes, message] of [[(c) => Object.assign(c.routes[1], { redirect: 'https://evil.example/' }), /a route is \{ "path"/], [(c) => Object.assign(c, { routes: { '/pricing': 'pricing' } }), /"routes" must be a list/]]) {
    const dir = await tampered(routes);
    assert.match(readRoutes(JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8')).routes).problems[0].message, message);
    await assert.rejects(startHost(join(dir, 'luxel.config.json'), 0, '127.0.0.1'), (error) => error.message === S018('LUXEL-E064', 'shape'));
  }
  // A valid route added after the build, for a view the compiled templates link to by its id address:
  // the table and the templates no longer agree, and the host does not start (buildApp, which it runs, names the link).
  const relinked = await tampered((c) => void c.routes.push({ path: '/status', view: 'status' }));
  await assert.rejects(startHost(join(relinked, 'luxel.config.json'), 0, '127.0.0.1'), (error) => error.message === 'LUXEL-S022 (build-invalid)');
  assert.throws(() => buildApp(readHostConfig(join(relinked, 'luxel.config.json')).config, relinked), /the value "\/dom\/status" of "href" on <a> is not allowed/);
  // Control: the same file rewritten with its routes in another order is the same table.
  const control = await startHost(join(await tampered((c) => void c.routes.reverse()), 'luxel.config.json'), 0, '127.0.0.1');
  try {
    assert.equal((await rawGet(control.port, '/pricing')).status, 200);
    assert.equal((await rawGet(control.port, '/dom/status')).status, 200);
  } finally {
    await control.close();
  }
});

/* ── 4. a clean path does not bypass sign-in or the load policy ── */
test('4. a private view at a clean path: anonymous is sent to the sign-in address, and gets none of the page', async () => {
  for (const target of ['/account', '/admin/reports']) {
    const res = await rawGet(host.port, target);
    assert.deepEqual([res.status, res.headers.location], [302, '/sign-in'], target);
    assert.equal(res.body, '', target);
    assert.equal(res.headers['cache-control'], 'no-store', target);
  }
  // Every other way to the same views is a redirect with no body, or a 404: never the page.
  for (const target of ['/dom/account', '/dom/reports', '/account/', '/admin/reports/', '/Account', '/admin/Reports', '/admin%2Freports', '/admin//reports', '/admin/./reports', '/admin/reports/.', '/pricing/../admin/reports', '/admin/reports;x', '/admin/reports.json', '/reports']) {
    const res = await rawGet(host.port, target);
    assert.ok([302, 308, 404].includes(res.status), `${target} answered ${res.status}`);
    assert.doesNotMatch(res.body, /Signed in as|ADMIN-ONLY/, target);
    assert.doesNotMatch(res.body, TITLES, target);
  }
});

test('4. signed in: the view\'s own load policy still decides (403 for a role it does not allow), and the page is private', async () => {
  const user = await cookieOf({ userId: 'u-demo', roles: ['user'] });
  const admin = await cookieOf({ userId: 'u-root', roles: ['user', 'admin'] });
  const mine = await rawGet(host.port, '/account', { Cookie: user });
  assert.equal(mine.status, 200);
  assert.match(mine.body, /Signed in as u-demo/);
  assert.equal(mine.headers['cache-control'], 'no-store');
  assert.equal(mine.headers.vary, 'Cookie');
  // The admin-only screen: refused for the role "user", at its path and at every redirecting spelling.
  const refused = await rawGet(host.port, '/admin/reports', { Cookie: user });
  assert.equal(refused.status, 403);
  assert.doesNotMatch(refused.body, new RegExp(SECRET));
  for (const target of ['/dom/reports', '/admin/reports/']) {
    const res = await rawGet(host.port, target, { Cookie: user });
    assert.ok(res.status === 302 || res.status === 308, target);
    assert.equal(res.headers.location, '/admin/reports');
    assert.doesNotMatch(res.body, new RegExp(SECRET));
  }
  // The state endpoint of the gateway is unchanged by the page's address: the same refusal.
  const state = await rawGet(host.port, '/_luxel/view/reports', { Cookie: user });
  assert.notEqual(state.status, 200);
  assert.doesNotMatch(state.body, new RegExp(SECRET));
  // Control: the role the policy names does load it.
  const allowed = await rawGet(host.port, '/admin/reports', { Cookie: admin });
  assert.equal(allowed.status, 200);
  assert.match(allowed.body, new RegExp(SECRET));
  assert.equal(allowed.headers['cache-control'], 'no-store');
});

test('4. the framework\'s own addresses are not pages: /_luxel/ and the assets answer as before', async () => {
  const config = JSON.parse(readFileSync(join(app.dir, 'luxel.config.json'), 'utf8'));
  assert.equal(JSON.parse((await rawGet(host.port, '/healthz')).body).status, 'ok');
  assert.equal((await rawGet(host.port, '/_luxel/nowhere')).status, 404);
  assert.equal((await rawGet(host.port, '/_luxel')).status, 404);
  // A build file is not an address: the server-only directory, the configuration, a template by its file name.
  for (const target of ['/.luxel/events.mjs', '/.luxel/events.json', '/luxel.config.json', `/${config.assets['home.html']}`, '/server/users.mjs', '/src/screens/reports.screen.tsx']) {
    assert.equal((await rawGet(host.port, target)).status, 404, target);
  }
});

/* ── 5. a link's address is fixed at build and belongs to the table ── */
const HOME = 'src/screens/home.screen.tsx';
const link = (jsx) => (dir) => {
  edit(HOME, "import { Text, View } from '@luxel-framework/ui';", "import { Link, Text, View } from '@luxel-framework/ui';")(dir);
  edit(HOME, '<Text id="title" as="h1">Home</Text>', `<Text id="title" as="h1">Home</Text>\n      ${jsx}`)(dir);
};

test('5. compile: `to` is a view id and nothing else: a path, a scheme, a host, data or an unknown view does not build', async () => {
  for (const [what, jsx, codes] of [
    ['a path of the table', '<Link to="/pricing" id="x">x</Link>', ['LUXEL-E011']],
    ['a path that is not in the table', '<Link to="/nowhere" id="x">x</Link>', ['LUXEL-E011']],
    ['a scheme', '<Link to="https://evil.example/" id="x">x</Link>', ['LUXEL-E011']],
    ['a javascript: address', '<Link to="javascript:alert(1)" id="x">x</Link>', ['LUXEL-E011']],
    ['a host', '<Link to="//evil.example" id="x">x</Link>', ['LUXEL-E011']],
    ['a relative path', '<Link to="../pricing" id="x">x</Link>', ['LUXEL-E011']],
    ['a view id with a query', '<Link to="pricing?plan=1" id="x">x</Link>', ['LUXEL-E011']],
    ['an unknown view', '<Link to="nowhere" id="x">x</Link>', ['LUXEL-E059']],
    ['an href next to to', '<Link to="pricing" href="/admin/reports" id="x">x</Link>', ['LUXEL-E010']],
  ]) {
    const refused = await buildRoutesApp(TMP, link(jsx));
    assert.equal(refused.result.ok, false, what);
    assert.ok(errorsOf(refused.result).some((d) => codes.includes(d.code)), `${what}: ${JSON.stringify(errorsOf(refused.result).map((d) => `${d.code} ${d.message}`))}`);
  }
  const control = await buildRoutesApp(TMP, link('<Link to="pricing" id="x">x</Link>'));
  assert.equal(control.result.ok, true, JSON.stringify(errorsOf(control.result)));
});

test('5. compile: an address from state does not build (a screen\'s state accessor in `to`)', async () => {
  const change = (dir) => {
    const file = join(dir, 'src', 'screens', 'account.screen.tsx');
    const before = readFileSync(file, 'utf8');
    const after = before.replace('<Link to="home" className="nav-link">Home</Link>', '<Link to={state.who} className="nav-link">Home</Link>');
    assert.notEqual(after, before);
    writeFileSync(file, after);
  };
  const refused = await buildRoutesApp(TMP, change);
  assert.equal(refused.result.ok, false);
  assert.equal(refused.result.files.size, 0);
});

test('5. markup: with the app\'s table, an href is a view id or exactly one of its page addresses', () => {
  const a = (href) => `<a href="${href}">x</a>`;
  for (const ok of ['/', '/pricing', '/docs/getting-started', '/account', '/dom/status', 'status']) assert.equal(checkMarkup(a(ok), { routes: table.linkable }), null, ok);
  for (const bad of [
    '/nowhere', '/docs', '/dom/pricing', '/dom/nowhere', '/pricing/', '/Pricing', '/pricing?x=1', '/pricing#x', '/pricing/../admin/reports', '/_luxel/event', '/healthz',
    '//evil.example', '//evil.example/pricing', '/\\evil.example', 'https://evil.example', 'https://evil.example/pricing', 'http:/pricing', 'javascript:alert(1)', 'JavaScript:alert(1)', '&#106;avascript:alert(1)', 'data:text/html,x', 'mailto:a@b.example',
    '../pricing', './pricing', 'docs/getting-started', ' /pricing', '/pricing ', '\t/pricing', '/pricing\n', '&#47;pricing&#47;', '',
  ]) {
    assert.match(checkMarkup(a(bad), { routes: table.linkable }) ?? '', /./, JSON.stringify(bad));
  }
  // Without a table (every caller before this sprint), no path is accepted at all.
  for (const path of ['/', '/pricing', '/docs/getting-started']) assert.match(checkMarkup(a(path)) ?? '', /is not allowed/, path);
});

test('5. luxel-host and luxel check refuse a built template whose link was rewritten; the control starts', async () => {
  const rewritten = async (href) => {
    const built = await buildRoutesApp(TMP);
    const assets = join(built.dir, 'assets');
    const file = readdirSync(assets).find((f) => /^home\.[0-9a-f]{12}\.html$/.test(f));
    const html = readFileSync(join(assets, file), 'utf8');
    assert.ok(html.includes('href="/pricing"'));
    writeFileSync(join(assets, file), html.replace('href="/pricing"', `href="${href}"`));
    return built.dir;
  };
  for (const [href, message] of [
    ['/nowhere', /forbidden markup/],
    ['//evil.example', /forbidden markup/],
    ['https://evil.example/', /forbidden markup/],
    ['/pricing?next=//evil.example', /forbidden markup/],
    ['/dom/pricing', /forbidden markup/],
    // A view id is still valid markup; from "/" it leads to "/pricing-x", which is not in the table.
    ['pricing-x', /a link goes to "pricing-x", which is not a view of this host/],
    // "pricing" as a relative address from "/" happens to be "/pricing": it is in the table, so it is accepted.
  ]) {
    const dir = await rewritten(href);
    // B1: the host refuses by code; buildApp, which it runs, names the problem.
    await assert.rejects(startHost(join(dir, 'luxel.config.json'), 0, '127.0.0.1'), (error) => error.message === 'LUXEL-S022 (build-invalid)', href);
    assert.throws(() => buildApp(readHostConfig(join(dir, 'luxel.config.json')).config, dir), message, href);
    const report = checkProject({ dir });
    assert.ok(report.diagnostics.some((d) => d.severity === 'error' && (d.code === 'LUXEL-E022' || d.code === 'LUXEL-E059')), `${href}: ${JSON.stringify(report.diagnostics.filter((d) => d.severity === 'error'))}`);
  }
  const control = await startHost(join(await rewritten('/docs/getting-started'), 'luxel.config.json'), 0, '127.0.0.1');
  await control.close();
});

/* ── 6. fixed at build: a path does not come from the environment the build runs in ── */
const BUILD_SECRET = 'build-env-secret-c5-9d41';
/** The fixture plus one view FILE, whose path is declared in luxel.config.ts as `expression`. */
const aboutPath = (expression, more = () => {}) => (dir) => {
  mkdirSync(join(dir, 'src', 'views'), { recursive: true });
  writeFileSync(join(dir, 'src', 'views', 'about.view.tsx'), "import { Text, View } from '@luxel-framework/ui';\nexport default function About() {\n  return (\n    <View title=\"About\" dataClass=\"public\">\n      <Text id=\"title\" as=\"h1\">About</Text>\n    </View>\n  );\n}\n");
  writeFileSync(join(dir, 'server', 'contract.ts'), "import { defineContract, publicLoad } from '@luxel-framework/compiler/config';\nexport default defineContract({ about: { state: {}, load: publicLoad(), events: {} } });\n");
  edit('luxel.config.ts', "bindings: 'server/bindings.mjs',", "bindings: 'server/bindings.mjs',\n    contract: 'server/contract.ts',")(dir);
  edit('luxel.config.ts', "outDir: '.',", `outDir: '.',\n  views: { about: { public: true, static: true, path: ${expression} } },`)(dir);
  more(dir);
};
/** Every file under `dir` that is not a source of the fixture and holds `needle`. */
const holding = (dir, needle, found = []) => {
  for (const name of readdirSync(dir)) {
    if (['node_modules', 'src', 'server', 'luxel.config.ts', 'tsconfig.json'].includes(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) holding(path, needle, found);
    else if (readFileSync(path).includes(needle)) found.push(path.slice(dir.length + 1));
  }
  return found;
};
async function withBuildSecret(run) {
  process.env.C5_BUILD_SECRET = BUILD_SECRET;
  try {
    return await run();
  } finally {
    delete process.env.C5_BUILD_SECRET;
  }
}
const refusedWith = (built, code, file, what) => {
  assert.equal(built.result.ok, false, `${what} built`);
  assert.equal(built.result.files.size, 0, what);
  assert.ok(errorsOf(built.result).some((d) => d.code === code && d.file === file), `${what}: ${JSON.stringify(errorsOf(built.result).map((d) => `${d.code} ${d.file}:${d.line} ${d.message}`))}`);
  assert.deepEqual(holding(built.dir, BUILD_SECRET), [], what);
};

test('6. control: a literal path in luxel.config.ts builds, and a variable of the build\'s environment reaches no output', async () => {
  await withBuildSecret(async () => {
    const built = await buildRoutesApp(TMP, aboutPath("'/company/about'"));
    assert.equal(built.result.ok, true, JSON.stringify(errorsOf(built.result), null, 1));
    assert.ok(JSON.parse(readFileSync(join(built.dir, 'luxel.config.json'), 'utf8')).routes.some((r) => r.path === '/company/about' && r.view === 'about'));
    assert.deepEqual(holding(built.dir, BUILD_SECRET), []);
  });
});

test('6. a path built from process.env in luxel.config.ts does not build: directly, through a helper file, behind a getter', async () => {
  await withBuildSecret(async () => {
    // The value would be a valid path: only where it comes from is wrong.
    assert.match(`/${BUILD_SECRET}`, /^\/[a-z0-9][a-z0-9-]{0,62}$/);
    refusedWith(await buildRoutesApp(TMP, aboutPath('`/${process.env.C5_BUILD_SECRET}`')), 'LUXEL-E054', 'luxel.config.ts', 'process.env in the path');
    refusedWith(await buildRoutesApp(TMP, aboutPath("'/' + process.env['C5_BUILD_SECRET']")), 'LUXEL-E054', 'luxel.config.ts', 'process.env by a computed key');
    refusedWith(await buildRoutesApp(TMP, aboutPath("'/' + Object.values(process.env).find((v) => String(v).startsWith('build-env-secret'))")), 'LUXEL-E054', 'luxel.config.ts', 'the environment enumerated');
    const helper = (dir) => {
      writeFileSync(join(dir, 'src', 'route-names.ts'), "// Reads the build's environment: this is what must not reach a path.\nexport const aboutRoute = () => `/${process.env.C5_BUILD_SECRET}`;\n");
      edit('luxel.config.ts', "import { defineConfig } from '@luxel-framework/compiler/config';", "import { defineConfig } from '@luxel-framework/compiler/config';\nimport { aboutRoute } from './src/route-names.js';")(dir);
    };
    refusedWith(await buildRoutesApp(TMP, aboutPath('aboutRoute()', helper)), 'LUXEL-E054', 'src/route-names.ts', 'a helper that reads process.env');
    // A getter is read while the configuration is loaded, not later.
    const getter = (dir) => edit('luxel.config.ts', "path: '/placeholder'", 'get path() { return `/${process.env.C5_BUILD_SECRET}`; }')(dir);
    refusedWith(await buildRoutesApp(TMP, aboutPath("'/placeholder'", getter)), 'LUXEL-E054', 'luxel.config.ts', 'a getter that reads process.env');
    // `home` is an address of the table too.
    refusedWith(await buildRoutesApp(TMP, edit('luxel.config.ts', "outDir: '.',", "outDir: '.',\n  home: `/${process.env.C5_BUILD_SECRET}`,")), 'LUXEL-E054', 'luxel.config.ts', 'home from process.env');
  });
});

test('6. a path built from the clock or from randomness does not build (LUXEL-E026)', async () => {
  refusedWith(await buildRoutesApp(TMP, aboutPath('`/v${Date.now()}`')), 'LUXEL-E026', 'luxel.config.ts', 'Date.now() in the path');
  refusedWith(await buildRoutesApp(TMP, aboutPath('`/y${new Date().getFullYear()}`')), 'LUXEL-E026', 'luxel.config.ts', 'new Date() in the path');
  refusedWith(await buildRoutesApp(TMP, aboutPath('`/r${Math.random().toString(36).slice(2, 8)}`')), 'LUXEL-E026', 'luxel.config.ts', 'Math.random() in the path');
});

test('6. a screen\'s route.path cannot read the environment either: the screen does not build', async () => {
  await withBuildSecret(async () => {
    const fromEnv = await buildRoutesApp(TMP, edit('src/screens/pricing.screen.tsx', "route: { path: '/pricing' }", 'route: { path: `/${process.env.C5_BUILD_SECRET ?? "the-environment-was-empty"}` }'));
    assert.equal(fromEnv.result.ok, false);
    assert.equal(fromEnv.result.files.size, 0);
    assert.ok(errorsOf(fromEnv.result).some((d) => /process\.env\.C5_BUILD_SECRET/.test(d.message)), JSON.stringify(errorsOf(fromEnv.result).map((d) => `${d.code} ${d.message}`)));
    assert.deepEqual(holding(fromEnv.dir, BUILD_SECRET), []);
    assert.deepEqual(holding(fromEnv.dir, 'the-environment-was-empty'), []);
  });
});

test('6. the same for the other public values: a title suffix or a message of luxel.config.ts, and the top of a view file', async () => {
  await withBuildSecret(async () => {
    refusedWith(await buildRoutesApp(TMP, edit('luxel.config.ts', "titleSuffix: ' · Routes'", 'titleSuffix: ` · ${process.env.C5_BUILD_SECRET}`')), 'LUXEL-E054', 'luxel.config.ts', 'titleSuffix from process.env');
    refusedWith(await buildRoutesApp(TMP, edit('luxel.config.ts', "lang: 'en',", "lang: 'en',\n  messages: { network: String(process.env.C5_BUILD_SECRET) },")), 'LUXEL-E054', 'luxel.config.ts', 'messages from process.env');
    const topOfView = (dir) => {
      const file = join(dir, 'src', 'views', 'about.view.tsx');
      writeFileSync(file, readFileSync(file, 'utf8').replace('export default function About', "const BUILT_WITH = String(process.env.C5_BUILD_SECRET);\nexport default function About").replace('>About</Text>', '>{BUILT_WITH}</Text>'));
    };
    refusedWith(await buildRoutesApp(TMP, aboutPath("'/company/about'", topOfView)), 'LUXEL-E054', 'src/views/about.view.tsx', 'process.env at the top of a view file');
  });
});

test('6. nothing of the configuration stays live after it is read: a class instance, a prototype getter, a Proxy, a function', async () => {
  await withBuildSecret(async () => {
    const READS = "'/' + process.env.C5_BUILD_SECRET";
    /** `views.about` written as `expression`, with `before` at the top of luxel.config.ts. */
    const aboutIs = (before, expression) =>
      aboutPath("'/placeholder'", (dir) => {
        edit('luxel.config.ts', "about: { public: true, static: true, path: '/placeholder' }", `about: ${expression}`)(dir);
        edit('luxel.config.ts', 'export default defineConfig(', `${before}\nexport default defineConfig(`)(dir);
      });
    const refusedPlain = (built, what) => {
      assert.equal(built.result.ok, false, `${what} built`);
      assert.equal(built.result.files.size, 0, what);
      assert.ok(errorsOf(built.result).some((d) => ['LUXEL-E024', 'LUXEL-E054'].includes(d.code) && d.file === 'luxel.config.ts'), `${what}: ${JSON.stringify(errorsOf(built.result).map((d) => `${d.code} ${d.message}`))}`);
      assert.deepEqual(holding(built.dir, BUILD_SECRET), [], what);
    };
    // An object of a class whose getter reads the environment (the reviewer's case): the getter would
    // have run after the traps were lifted. Refused by name; the getter never runs.
    const instance = await buildRoutesApp(TMP, aboutIs(`class Route {\n  public = true;\n  static = true;\n  get path() { return ${READS}; }\n}`, 'new Route()'));
    refusedPlain(instance, 'a class instance with a getter');
    assert.ok(errorsOf(instance.result).some((d) => /"views\.about" in luxel\.config\.ts is an object of the class Route/.test(d.message)));
    // A getter on a prototype of a plain-looking object.
    refusedPlain(await buildRoutesApp(TMP, aboutIs(`const lazy = { get path() { return ${READS}; } };`, 'Object.assign(Object.create(lazy), { public: true, static: true })')), 'a prototype getter');
    // A Proxy that reads the environment when asked.
    refusedPlain(await buildRoutesApp(TMP, aboutIs('', `new Proxy({ public: true, static: true, path: '/x' }, { get: (target, key) => (key === 'path' ? ${READS} : target[key]) })`)), 'a Proxy that reads the environment');
    // A list that holds such an object.
    refusedPlain(await buildRoutesApp(TMP, aboutIs(`class Lazy {\n  toString() { return String(process.env.C5_BUILD_SECRET); }\n}`, "{ public: true, static: true, path: '/company/about', variants: [new Lazy()] }")), 'a list holding a class instance');
    // A function that would read the environment when called later.
    const later = await buildRoutesApp(TMP, aboutIs('', `{ public: true, static: true, path: () => ${READS} }`));
    refusedPlain(later, 'a function-valued path');
    assert.ok(errorsOf(later.result).some((d) => /"views\.about\.path" in luxel\.config\.ts is a function/.test(d.message)));
    refusedPlain(await buildRoutesApp(TMP, edit('luxel.config.ts', "titleSuffix: ' · Routes'", 'titleSuffix: { toString: () => String(process.env.C5_BUILD_SECRET) }')), 'a title with a toString');
    // The contract is read the same way.
    const contract = (dir) => {
      const file = join(dir, 'server', 'contract.ts');
      writeFileSync(file, readFileSync(file, 'utf8').replace('state: {}', "state: {}, messages: { get saved() { return 'Saved ' + process.env.C5_BUILD_SECRET; } }"));
    };
    const fromContract = await buildRoutesApp(TMP, aboutPath("'/company/about'", contract));
    assert.equal(fromContract.result.ok, false);
    assert.ok(errorsOf(fromContract.result).some((d) => d.code === 'LUXEL-E054' && d.file === 'server/contract.ts'), JSON.stringify(errorsOf(fromContract.result).map((d) => `${d.code} ${d.file} ${d.message}`)));
    assert.deepEqual(holding(fromContract.dir, BUILD_SECRET), []);

    // Controls. A Proxy and a getter that answer with a literal when they are read (and would answer
    // with the environment the second time) build: with the first answer, read under the traps, and
    // the secret in no output.
    const twoFaced = await buildRoutesApp(
      TMP,
      aboutIs('let asked = 0;', `new Proxy({ public: true, static: true, path: '/x' }, { get: (target, key) => (key === 'path' ? ((asked += 1) === 1 ? '/company/about' : ${READS}) : target[key]) })`),
    );
    assert.equal(twoFaced.result.ok, true, JSON.stringify(errorsOf(twoFaced.result), null, 1));
    assert.ok(JSON.parse(readFileSync(join(twoFaced.dir, 'luxel.config.json'), 'utf8')).routes.some((r) => r.path === '/company/about' && r.view === 'about'));
    assert.deepEqual(holding(twoFaced.dir, BUILD_SECRET), []);
    const getterTwice = await buildRoutesApp(TMP, aboutIs('let read = 0;', `{ public: true, static: true, get path() { return (read += 1) === 1 ? '/company/about' : ${READS}; } }`));
    assert.equal(getterTwice.result.ok, true, JSON.stringify(errorsOf(getterTwice.result), null, 1));
    assert.ok(JSON.parse(readFileSync(join(getterTwice.dir, 'luxel.config.json'), 'utf8')).routes.some((r) => r.path === '/company/about'));
    assert.deepEqual(holding(getterTwice.dir, BUILD_SECRET), []);
  });
});

/* ── 7. a malformed `routes`: one reader, the same verdict from the check and from the host ── */
const MALFORMED = [
  ['an object instead of a list', (c) => Object.assign(c, { routes: { '/pricing': 'pricing' } }), /"routes" must be a list/],
  ['a string instead of a list', (c) => Object.assign(c, { routes: '/pricing' }), /"routes" must be a list/],
  ['null instead of a list', (c) => Object.assign(c, { routes: null }), /"routes" must be a list/],
  ['a null entry', (c) => void c.routes.push(null), /Route \d+ of "routes"/],
  ['a string entry', (c) => void c.routes.push('/ghost'), /Route \d+ of "routes"/],
  ['a list entry', (c) => void c.routes.push(['/ghost', 'status']), /Route \d+ of "routes"/],
  ['an entry with no view', (c) => void c.routes.push({ path: '/ghost' }), /Route \d+ of "routes"/],
  ['an entry whose path is a number', (c) => void c.routes.push({ path: 5, view: 'status' }), /Route \d+ of "routes"/],
  ['an entry with an extra key', (c) => Object.assign(c.routes[1], { redirect: 'https://evil.example/' }), /Route 1 of "routes"/],
];

test('7. each malformed shape of `routes`: luxel check reports it (LUXEL-E064) and the host does not start, with the same message', async () => {
  for (const [what, change, message] of MALFORMED) {
    const dir = await tampered(change);
    let report;
    assert.doesNotThrow(() => {
      report = checkProject({ dir });
    }, what);
    assert.equal(report.ok, false, what);
    const found = report.diagnostics.find((d) => d.code === 'LUXEL-E064' && d.file === 'luxel.config.json' && message.test(d.message));
    assert.ok(found, `${what}: ${JSON.stringify(report.diagnostics.filter((d) => d.severity === 'error'))}`);
    // B1: the host prints the check's code and the problem's kind, never its message (it quotes the file); the
    // reader the host refuses with reports the very message the check does.
    const routes = JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8')).routes;
    assert.equal(readRoutes(routes).problems[0].message, found.message, what);
    await assert.rejects(
      startHost(join(dir, 'luxel.config.json'), 0, '127.0.0.1'),
      (error) => error.message === S018(found.code, 'shape'),
      what,
    );
  }
  // Control: no `routes` at all is a valid file for an app without paths (checked on the fixture's
  // own configuration by the tests of section 3; here, the well-formed file passes both).
  const dir = await tampered(() => {});
  assert.deepEqual(checkProject({ dir }).diagnostics.filter((d) => d.severity === 'error'), []);
  const control = await startHost(join(dir, 'luxel.config.json'), 0, '127.0.0.1');
  await control.close();
});

/* ── 8. <Logout> with a destination that has a declared path ── */
test('8. <Logout to> a view with a path: 303 to its id address (fixed at build), which the table redirects to the path', async () => {
  const withLogout = (dir) => {
    edit('src/screens/account.screen.tsx', "import { Action, Link, Status, Text, View } from '@luxel-framework/ui';", "import { Action, Link, Logout, Status, Text, View } from '@luxel-framework/ui';")(dir);
    edit('src/screens/account.screen.tsx', '<Status id="result" errorClassName="notice" />', '<Status id="result" errorClassName="notice" />\n      <Logout id="leave" to="login" className="button">Leave</Logout>')(dir);
  };
  const built = await buildRoutesApp(TMP, withLogout);
  assert.equal(built.result.ok, true, JSON.stringify(errorsOf(built.result), null, 1));
  const config = JSON.parse(readFileSync(join(built.dir, 'luxel.config.json'), 'utf8'));
  // The app has no `home` (a screen declares "/"): the variant is the one the page at "/" is served in.
  assert.equal(config.home, '/');
  assert.equal(config.logout, '/dom/login');
  assert.ok(config.routes.some((r) => r.path === '/sign-in' && r.view === 'login'));
  assert.deepEqual(checkProject({ dir: built.dir }).diagnostics.filter((d) => d.severity === 'error'), []);

  const other = await startHost(join(built.dir, 'luxel.config.json'), 0, '127.0.0.1');
  try {
    const origin = `http://127.0.0.1:${other.port}`;
    const bindings = await import(pathToFileURL(join(built.dir, 'server', 'bindings.mjs')).href);
    const cookie = (await storeSessions(bindings.sessionStore).login(null, { userId: 'u-demo', roles: ['user'] })).setCookie.split(';')[0];
    const account = await rawGet(other.port, '/account', { Cookie: cookie });
    assert.equal(account.status, 200);
    assert.match(account.body, /<form method="post" action="\/_luxel\/logout"/);
    // The form's post, as a browser sends it. A hostile query and body choose nothing.
    const post = (path, headers) =>
      new Promise((resolve, reject) => {
        const body = 'next=https://evil.example/&to=/admin/reports';
        const req = request({ host: '127.0.0.1', port: other.port, method: 'POST', path, headers: { Host: `127.0.0.1:${other.port}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body), ...headers }, agent: false }, (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
        });
        req.on('error', reject);
        req.end(body);
      });
    const form = { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', Cookie: cookie };
    // Control of the refusal: from another origin the session is kept.
    assert.equal((await post('/_luxel/logout', { ...form, Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await rawGet(other.port, '/account', { Cookie: cookie })).status, 200);
    const out = await post('/_luxel/logout?next=//evil.example&to=/admin/reports', form);
    assert.equal(out.status, 303);
    assert.equal(out.headers.location, '/dom/login');
    // The id address of the routed view: the table's redirect to its path, then the page.
    const hop = await rawGet(other.port, out.headers.location);
    assert.equal(hop.status, 302);
    assert.equal(hop.headers.location, '/sign-in');
    const page = await rawGet(other.port, hop.headers.location);
    assert.equal(page.status, 200);
    assert.match(page.body, /<title>Sign in · Routes<\/title>/);
    // The session is over: the cookie opens nothing, and the private page sends to the sign-in path.
    const after = await rawGet(other.port, '/account', { Cookie: cookie });
    assert.equal(after.status, 302);
    assert.equal(after.headers.location, '/sign-in');
  } finally {
    await other.close();
  }
  // The destination must be a view of the table that a visitor without a session can open, path or not.
  const toPrivate = await buildRoutesApp(TMP, (dir) => {
    withLogout(dir);
    edit('src/screens/account.screen.tsx', 'to="login"', 'to="reports"')(dir);
  });
  assert.equal(toPrivate.result.ok, false);
  assert.ok(errorsOf(toPrivate.result).some((d) => d.code === 'LUXEL-E066' && /not public/.test(d.message)), JSON.stringify(errorsOf(toPrivate.result).map((d) => `${d.code} ${d.message}`)));
  const toNowhere = await buildRoutesApp(TMP, (dir) => {
    withLogout(dir);
    edit('src/screens/account.screen.tsx', 'to="login"', 'to="nowhere"')(dir);
  });
  assert.equal(toNowhere.result.ok, false);
  assert.ok(errorsOf(toNowhere.result).some((d) => d.code === 'LUXEL-E066' && /not a view or page/.test(d.message)), JSON.stringify(errorsOf(toNowhere.result).map((d) => `${d.code} ${d.message}`)));
});

const SCREENS = ['home', 'pricing', 'getting-started', 'login', 'account', 'reports', 'status'];
/** The fixture with a <Logout to="login"> in the account screen. */
const logoutInAccount = (to) => (dir) => {
  edit('src/screens/account.screen.tsx', "import { Action, Link, Status, Text, View } from '@luxel-framework/ui';", "import { Action, Link, Logout, Status, Text, View } from '@luxel-framework/ui';")(dir);
  edit('src/screens/account.screen.tsx', '<Status id="result" errorClassName="notice" />', `<Status id="result" errorClassName="notice" />\n      <Logout id="leave" to="${to}" className="button">Leave</Logout>`)(dir);
};

test('8. two variants: the sign-out redirect is in the variant of the page served at "/", not in the first variant', async () => {
  // Two variants, "dom" first. Every screen is served in `variant` only (a view with a path has one variant).
  const servedIn = (variant) => (dir) => {
    logoutInAccount('login')(dir);
    edit('luxel.config.ts', "dom: { renderer: 'dom', projection: 'slots' },", "dom: { renderer: 'dom', projection: 'slots' },\n    alt: { renderer: 'dom', projection: 'slots' },")(dir);
    for (const id of SCREENS) {
      const file = `src/screens/${id}.screen.tsx`;
      if (id === 'status') edit(file, 'export default s.define({', `export default s.define({\n  route: { variants: ['${variant}'] },`)(dir);
      else edit(file, 'route: { ', `route: { variants: ['${variant}'], `)(dir);
    }
  };
  const second = await buildRoutesApp(TMP, servedIn('alt'));
  assert.equal(second.result.ok, true, JSON.stringify(errorsOf(second.result), null, 1));
  const config = JSON.parse(readFileSync(join(second.dir, 'luxel.config.json'), 'utf8'));
  assert.deepEqual(Object.keys(config.variants), ['dom', 'alt']);
  assert.equal(config.home, '/');
  assert.deepEqual(config.views.home.variants, ['alt']);
  // The page at "/" is served in "alt": the redirect is there, though "dom" is the first variant.
  assert.equal(config.logout, '/alt/login');
  assert.deepEqual(checkProject({ dir: second.dir }).diagnostics.filter((d) => d.severity === 'error'), []);
  const other = await startHost(join(second.dir, 'luxel.config.json'), 0, '127.0.0.1');
  try {
    const hop = await rawGet(other.port, config.logout);
    assert.equal(hop.status, 302);
    assert.equal(hop.headers.location, '/sign-in');
    assert.equal((await rawGet(other.port, '/sign-in')).status, 200);
    // In the first variant the view is not served at all.
    assert.equal((await rawGet(other.port, '/dom/login')).status, 404);
  } finally {
    await other.close();
  }
  // Control: the same app served in the first variant gives the first variant.
  const first = await buildRoutesApp(TMP, servedIn('dom'));
  assert.equal(first.result.ok, true, JSON.stringify(errorsOf(first.result), null, 1));
  assert.equal(JSON.parse(readFileSync(join(first.dir, 'luxel.config.json'), 'utf8')).logout, '/dom/login');
});

test('8. a home that is not an address AND a <Logout> the build cannot fix: both are reported (LUXEL-E024, LUXEL-E066) and nothing is written', async () => {
  const bothReported = (built, home, logout, what) => {
    assert.equal(built.result.ok, false, `${what} built`);
    const errors = errorsOf(built.result);
    const shown = JSON.stringify(errors.map((d) => `${d.code} ${d.file} ${d.message}`));
    assert.ok(errors.some((d) => d.code === 'LUXEL-E024' && d.file === 'luxel.config.ts' && home.test(d.message)), `${what}: ${shown}`);
    assert.ok(errors.some((d) => d.code === 'LUXEL-E066' && d.file === 'src/screens/account.screen.tsx' && logout.test(d.message)), `${what}: ${shown}`);
    // No file in the result, and none on disk: the build's outputs do not exist.
    assert.equal(built.result.files.size, 0, what);
    for (const output of ['luxel.config.json', 'manifests', 'pages', 'assets', '.luxel']) assert.equal(existsSync(join(built.dir, output)), false, `${what}: ${output}`);
  };
  // A view declares "/", and `home` names something else.
  bothReported(
    await buildRoutesApp(TMP, (dir) => {
      logoutInAccount('nowhere')(dir);
      edit('luxel.config.ts', "outDir: '.',", "outDir: '.',\n  home: '/dom/status',")(dir);
    }),
    /"\/" cannot be both a page and a redirect/,
    /<Logout to="nowhere">: "nowhere" is not a view or page/,
    'home next to a view at "/"',
  );
  // No view at "/", and `home` is not an address of the app; the sign-out destination is private.
  bothReported(
    await buildRoutesApp(TMP, (dir) => {
      logoutInAccount('reports')(dir);
      edit('src/screens/home.screen.tsx', "route: { path: '/' }", "route: { path: '/start' }")(dir);
      edit('luxel.config.ts', "outDir: '.',", "outDir: '.',\n  home: '/dom/nowhere',")(dir);
    }),
    /home is "\/dom\/nowhere", which is not an address of this app/,
    /<Logout to="reports">: "reports" is not public/,
    'a home that is no address',
  );
  // Controls: each fault alone gives its own code only.
  const onlyHome = await buildRoutesApp(TMP, (dir) => {
    logoutInAccount('login')(dir);
    edit('luxel.config.ts', "outDir: '.',", "outDir: '.',\n  home: '/dom/status',")(dir);
  });
  assert.deepEqual([...new Set(errorsOf(onlyHome.result).map((d) => d.code))], ['LUXEL-E024']);
  const onlyLogout = await buildRoutesApp(TMP, logoutInAccount('nowhere'));
  assert.deepEqual([...new Set(errorsOf(onlyLogout.result).map((d) => d.code))], ['LUXEL-E066']);
  const neither = await buildRoutesApp(TMP, logoutInAccount('login'));
  assert.equal(neither.result.ok, true, JSON.stringify(errorsOf(neither.result), null, 1));
});
