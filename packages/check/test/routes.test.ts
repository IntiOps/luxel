// Sprint 12.3 (C5): the route table the build, the check and the host share.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMarkup } from '../src/markup.js';
import { linkHref, linkProblems, ROUTE_PATH, type RouteConfig, readRoutes, resolveRoute, routePathProblem, routeTable } from '../src/routes.js';

const ONE = { dom: {} };
const app = (more: Partial<RouteConfig> = {}): RouteConfig => ({
  variants: ONE,
  views: { home: {}, pricing: {}, start: {}, contacts: {}, login: {} },
  routes: [
    { path: '/', view: 'home' },
    { path: '/pricing', view: 'pricing' },
    { path: '/docs/getting-started', view: 'start' },
  ],
  ...more,
});

test('the path grammar: static lowercase segments, and nothing else', () => {
  for (const ok of ['/', '/pricing', '/docs/getting-started', '/a/b/c/d/e/f/g/h', '/2026/plans', '/x-1']) assert.ok(ROUTE_PATH.test(ok), ok);
  for (const bad of ['', 'pricing', '/pricing/', '//', '//evil.example', '/a//b', '/Pricing', '/a.b', '/a_b', '/a%20b', '/a b', '/a?x=1', '/a#b', '/-a', '/a/b/c/d/e/f/g/h/i', '/../a', '/./a', '/a\\b', '/a\n', '\n/a', `/${'a'.repeat(64)}`]) {
    assert.ok(!ROUTE_PATH.test(bad), JSON.stringify(bad));
    assert.ok(routePathProblem(bad, ['dom'], 'v') !== null, JSON.stringify(bad));
  }
});

test('a parameter segment is refused, and the message says route parameters are not available yet', () => {
  for (const path of ['/contacts/:id', '/files/*', '/contacts/[id]', '/contacts/{id}', '/contacts/(id)', '/contacts/<id>', '/contacts/$id']) {
    const problem = routePathProblem(path, ['dom'], 'contact');
    assert.equal(problem?.kind, 'parameter', path);
    assert.match(problem?.message ?? '', /route parameters are not available yet/);
  }
  // Control: the same path without the parameter is a route.
  assert.equal(routePathProblem('/contacts', ['dom'], 'contact'), null);
});

test('reserved addresses: the framework prefix, the host\'s own addresses, a variant\'s prefix', () => {
  for (const path of ['/_luxel', '/_luxel/event', '/_luxel/a/x', '/healthz', '/favicon.ico', '/__luxel_timing', '/dom', '/dom/contacts', '/dom/a/b']) {
    assert.equal(routePathProblem(path, ['dom', 'visual'], 'v')?.kind, 'reserved', path);
  }
  // Controls: not a variant of this app; a later segment may be a variant's name.
  assert.equal(routePathProblem('/visual', ['dom'], 'v'), null);
  assert.equal(routePathProblem('/docs/dom', ['dom'], 'v'), null);
});

test('the table of an app with no declared path is exactly its id addresses, and "/" redirects to home', () => {
  const table = routeTable({ variants: { dom: {}, visual: {} }, views: { login: {}, orders: { variants: ['dom'] }, multi: { contexts: ['login'] } }, surfaces: { agent: {} }, home: '/dom/login' });
  assert.deepEqual(table.problems, []);
  assert.deepEqual([...table.entries.keys()].sort(), ['/', '/dom/agent', '/dom/login', '/dom/multi', '/dom/orders', '/visual/agent', '/visual/login', '/visual/multi']);
  assert.deepEqual(table.entries.get('/'), { kind: 'redirect', to: '/dom/login' });
  assert.deepEqual(table.entries.get('/dom/orders'), { kind: 'page', view: 'orders', variant: 'dom' });
  assert.deepEqual(table.entries.get('/visual/agent'), { kind: 'surface', surface: 'agent', variant: 'visual' });
  assert.equal(table.address('orders', 'visual'), undefined);
});

test('declared paths: the page is at its path, its id address redirects there, the others keep theirs', () => {
  const table = routeTable(app());
  assert.deepEqual(table.problems, []);
  assert.deepEqual(table.entries.get('/'), { kind: 'page', view: 'home', variant: 'dom' });
  assert.deepEqual(table.entries.get('/docs/getting-started'), { kind: 'page', view: 'start', variant: 'dom' });
  assert.deepEqual(table.entries.get('/dom/start'), { kind: 'redirect', to: '/docs/getting-started' });
  assert.deepEqual(table.entries.get('/dom/contacts'), { kind: 'page', view: 'contacts', variant: 'dom' });
  assert.equal(table.address('pricing', 'dom'), '/pricing');
  assert.equal(table.address('contacts', 'dom'), '/dom/contacts');
  assert.deepEqual([...table.linkable].sort(), ['/', '/docs/getting-started', '/dom/contacts', '/dom/login', '/pricing']);
});

test('collisions and other refusals, each with its control', () => {
  const kinds = (config: RouteConfig) => routeTable(config).problems.map((p) => p.kind);
  assert.deepEqual(kinds(app()), [], 'control');
  // Two views, one path.
  const twice = routeTable(app({ routes: [{ path: '/pricing', view: 'pricing' }, { path: '/pricing', view: 'contacts' }], home: '/pricing' }));
  assert.deepEqual(twice.problems.map((p) => [p.kind, p.views]), [['collision', ['pricing', 'contacts']]]);
  // One view, two paths.
  assert.deepEqual(kinds(app({ routes: [{ path: '/', view: 'home' }, { path: '/pricing', view: 'pricing' }, { path: '/prices', view: 'pricing' }] })), ['collision']);
  // Paths that differ only by case or by a trailing slash: the second spelling is outside the grammar.
  assert.deepEqual(kinds(app({ routes: [{ path: '/', view: 'home' }, { path: '/pricing', view: 'pricing' }, { path: '/Pricing', view: 'contacts' }] })), ['path']);
  assert.deepEqual(kinds(app({ routes: [{ path: '/', view: 'home' }, { path: '/pricing', view: 'pricing' }, { path: '/pricing/', view: 'contacts' }] })), ['path']);
  // A view that does not exist; a prototype name is not a view.
  assert.deepEqual(kinds(app({ routes: [{ path: '/', view: 'home' }, { path: '/x', view: 'nowhere' }] })), ['unknown-view']);
  assert.deepEqual(kinds(app({ routes: [{ path: '/', view: 'home' }, { path: '/x', view: 'constructor' }] })), ['unknown-view']);
  // A path needs one variant.
  const two = { variants: { dom: {}, visual: {} }, views: { pricing: {} }, home: '/pricing' };
  assert.deepEqual(kinds({ ...two, routes: [{ path: '/pricing', view: 'pricing' }] }), ['variants', 'home']);
  assert.deepEqual(kinds({ ...two, views: { pricing: { variants: ['dom'] } }, routes: [{ path: '/pricing', view: 'pricing' }] }), [], 'control: one variant named');
  // Home: missing, not an address, an id address that now redirects, or "/" claimed twice.
  assert.deepEqual(kinds({ variants: ONE, views: { a: {} } }), ['home']);
  assert.deepEqual(kinds({ variants: ONE, views: { a: {} }, home: '/dom/nowhere' }), ['home']);
  assert.deepEqual(kinds({ variants: ONE, views: { a: {} }, home: 'https://evil.example/' }), ['home']);
  assert.deepEqual(kinds({ variants: ONE, views: { a: {} }, home: '//evil.example' }), ['home']);
  assert.deepEqual(kinds({ variants: ONE, views: { a: {} }, routes: [{ path: '/a', view: 'a' }], home: '/dom/a' }), ['home']);
  assert.deepEqual(kinds(app({ home: '/pricing' })), ['home']);
  assert.deepEqual(kinds({ variants: ONE, views: { a: {} }, home: '/dom/a' }), [], 'control');
  assert.deepEqual(kinds(app({ home: '/' })), [], 'control: home "/" with a view at "/"');
});

test('a request is matched by exact equality; one trailing slash redirects to the table\'s own key', () => {
  const table = routeTable(app());
  assert.deepEqual(resolveRoute(table, '/pricing'), { entry: { kind: 'page', view: 'pricing', variant: 'dom' }, path: '/pricing' });
  assert.deepEqual(resolveRoute(table, '/'), { entry: { kind: 'page', view: 'home', variant: 'dom' }, path: '/' });
  assert.deepEqual(resolveRoute(table, '/pricing/'), { redirect: '/pricing', status: 308 });
  assert.deepEqual(resolveRoute(table, '/docs/getting-started/'), { redirect: '/docs/getting-started', status: 308 });
  assert.deepEqual(resolveRoute(table, '/dom/pricing'), { redirect: '/pricing', status: 302 });
  for (const other of [
    '/Pricing', '/PRICING', '/pricing//', '//pricing', '/pricing/.', '/./pricing', '/docs/../pricing', '/docs//getting-started', '/%70ricing', '/pricing%2f', '/pricing%00', '/pricing;x', '/pricing.html', '/pricing/index.html',
    '/docs', '/docs/', '/getting-started', '/dom/pricing/', '/dom', '/dom/', '//', '///', '//evil.example', '//evil.example/', '/\\evil.example', 'http://evil.example/pricing', 'pricing', '', '/pricing\n', '/pricing ', '/constructor', '/__proto__', '/dom/constructor', '/dom/nowhere',
  ]) {
    assert.equal(resolveRoute(table, other), null, JSON.stringify(other));
  }
});

test('a link\'s address: the target\'s id between id addresses, an absolute path of the table otherwise', () => {
  const config = app();
  const table = routeTable(config);
  assert.deepEqual(linkHref(table, config, 'contacts', 'login'), { href: 'login' });
  assert.deepEqual(linkHref(table, config, 'start', 'pricing'), { href: '/pricing' });
  assert.deepEqual(linkHref(table, config, 'start', 'home'), { href: '/' });
  assert.deepEqual(linkHref(table, config, 'start', 'contacts'), { href: '/dom/contacts' });
  assert.deepEqual(linkHref(table, config, 'contacts', 'start'), { href: '/docs/getting-started' });
  assert.ok('problem' in linkHref(table, config, 'start', 'nowhere'));
  // A view mounted by a page that has a path is shown at that path: its links are absolute too.
  const mounted: RouteConfig = { variants: ONE, views: { a: {}, b: {}, board: { contexts: ['a'] } }, routes: [{ path: '/team/board', view: 'board' }], home: '/dom/a' };
  assert.deepEqual(linkHref(routeTable(mounted), mounted, 'a', 'b'), { href: '/dom/b' });
  // Several variants: a link between id addresses keeps the variant; one that touches a path cannot.
  const multi: RouteConfig = { variants: { dom: {}, visual: {} }, views: { a: {}, b: {}, p: { variants: ['dom'] }, q: { variants: ['dom'] } }, routes: [{ path: '/p', view: 'p' }], home: '/p' };
  const multiTable = routeTable(multi);
  assert.deepEqual(multiTable.problems, []);
  assert.deepEqual(linkHref(multiTable, multi, 'a', 'b'), { href: 'b' });
  assert.deepEqual(linkHref(multiTable, multi, 'q', 'p'), { href: '/p' });
  assert.deepEqual(linkHref(multiTable, multi, 'p', 'a'), { href: '/dom/a' });
  assert.match((linkHref(multiTable, multi, 'a', 'p') as { problem: string }).problem, /not served in every variant/);
});

test('links are followed from every address of the view; one that leaves the table is a problem', () => {
  const config = app();
  const table = routeTable(config);
  assert.deepEqual(linkProblems(table, config, 'start', ['/pricing', '/', '/dom/contacts']), []);
  assert.deepEqual(linkProblems(table, config, 'contacts', ['login', '/pricing']), []);
  // A relative id from a nested path leads nowhere; the id address of a view with a path is not a page.
  assert.equal(linkProblems(table, config, 'start', ['pricing']).length, 1);
  assert.equal(linkProblems(table, config, 'contacts', ['pricing']).length, 1);
  assert.equal(linkProblems(table, config, 'contacts', ['/dom/pricing']).length, 1);
  assert.equal(linkProblems(table, config, 'contacts', ['/nowhere']).length, 1);
});

test('markup: an absolute href is accepted only as a member of the table given, never by its shape', () => {
  const table = routeTable(app());
  const a = (href: string) => `<a href="${href}">x</a>`;
  for (const path of ['/pricing', '/', '/docs/getting-started', '/dom/contacts']) {
    assert.equal(checkMarkup(a(path), { routes: table.linkable }), null, path);
    assert.match(checkMarkup(a(path)) ?? '', /is not allowed/, `${path} without a table`);
  }
  for (const bad of ['/nowhere', '/dom/pricing', '/pricing/', '/Pricing', '//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/pricing?x=1', '/pricing#x', '../pricing', './pricing', ' /pricing', '/pricing ', '']) {
    assert.match(checkMarkup(a(bad), { routes: table.linkable }) ?? '', /./, JSON.stringify(bad));
  }
  // A set that is not a route table cannot widen the rule: a member must still be a static route path.
  const hostile = new Set(['//evil.example', 'https://evil.example', 'javascript:alert(1)', '/a?b', '/A']);
  for (const bad of hostile) assert.match(checkMarkup(a(bad), { routes: hostile }) ?? '', /is not allowed/, bad);
  // A view id is accepted as before.
  assert.equal(checkMarkup(a('contacts'), { routes: table.linkable }), null);
});

test('the routes field of a configuration file: every malformed shape is a problem, never an exception or an ignored entry', () => {
  const shapes: [string, unknown, RegExp][] = [
    ['an object', { '/pricing': 'pricing' }, /"routes" must be a list/],
    ['a string', '/pricing', /"routes" must be a list/],
    ['null', null, /"routes" must be a list/],
    ['a number', 7, /"routes" must be a list/],
    ['a null entry', [null], /Route 0 of "routes"/],
    ['a string entry', ['/pricing'], /Route 0 of "routes"/],
    ['a list entry', [['/pricing', 'pricing']], /Route 0 of "routes"/],
    ['an entry without a view', [{ path: '/pricing' }], /Route 0 of "routes"/],
    ['an entry without a path', [{ view: 'pricing' }], /Route 0 of "routes"/],
    ['a path that is not a string', [{ path: 5, view: 'pricing' }], /Route 0 of "routes"/],
    ['a view that is not a string', [{ path: '/pricing', view: ['pricing'] }], /Route 0 of "routes"/],
    ['an extra key', [{ path: '/pricing', view: 'pricing', redirect: 'https://evil.example/' }], /Route 0 of "routes"/],
    ['a bad entry after a good one', [{ path: '/pricing', view: 'pricing' }, 3], /Route 1 of "routes"/],
  ];
  for (const [what, routes, message] of shapes) {
    const read = readRoutes(routes);
    assert.equal(read.problems.length, 1, what);
    assert.equal(read.problems[0]?.kind, 'shape', what);
    assert.match(read.problems[0]?.message ?? '', message, what);
    // The table of such a configuration has the same problem: nobody serves from it.
    const table = routeTable({ ...app(), routes });
    assert.ok(table.problems.some((p) => p.kind === 'shape' && message.test(p.message)), what);
  }
  assert.deepEqual(readRoutes(undefined), { routes: [], problems: [] });
  assert.deepEqual(readRoutes([{ path: '/pricing', view: 'pricing' }]), { routes: [{ path: '/pricing', view: 'pricing' }], problems: [] });
});

test('a rejected value is described by its type and never converted: no toString, no toJSON, no exception', () => {
  const cyclic: Record<string, unknown> = {};
  cyclic['self'] = cyclic;
  const hostile: [string, unknown, RegExp][] = [
    ['toString that is not a function', { toString: 0 }, /got an object/],
    ['toString that throws', { toString: () => { throw new Error('called'); } }, /got an object/],
    ['toJSON that throws', { toJSON: () => { throw new Error('called'); } }, /got an object/],
    ['a cycle', cyclic, /got an object/],
    ['an object with no prototype', Object.create(null), /got an object/],
    ['a symbol', Symbol('x'), /got a symbol/],
    ['a bigint', 10n, /got a bigint/],
    ['a list', ['/a'], /got a list/],
    ['null', null, /got null/],
    ['a number', 5, /got a number/],
  ];
  for (const [what, value, message] of hostile) {
    const problem = routePathProblem(value, ['dom'], 'pricing');
    assert.equal(problem?.kind, 'path', what);
    assert.match(problem?.message ?? '', message, what);
    // As `home`, with and without a view at "/": a problem of the table, not an exception.
    for (const routes of [app().routes, [{ path: '/pricing', view: 'pricing' }]]) {
      const table = routeTable({ ...app(), routes, home: value });
      assert.ok(table.problems.some((p) => p.kind === 'home'), `home: ${what}`);
    }
    // As a view's `variants`: the view is served nowhere, so its path is a problem.
    const table = routeTable({ ...app(), views: { ...app().views, pricing: { variants: value as never } } });
    assert.ok(table.problems.some((p) => p.kind === 'variants' && p.views[0] === 'pricing'), `variants: ${what}`);
  }
});
