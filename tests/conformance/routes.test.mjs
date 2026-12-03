// Sprint 12.3, C5 (ADR-061 §8): the route table. The fixture tests/fixtures/routes-app declares clean
// paths ("/", "/pricing", "/docs/getting-started", "/sign-in", "/account", "/admin/reports") and one
// screen without a path ("/dom/status"). This file checks:
//   - the build: the declared routes in the host configuration, every link written with its target's
//     address in the table (absolute on a nested path), and `luxel check` passing on it;
//   - the host: each page at its path, the id address of a routed view redirecting to it, anything
//     else a 404; the headers of a page unchanged by its address;
//   - saved pages: a link to a routed view names the same page from "/x" and from "/x/"; an id-relative
//     link (between views without a path) does not, and the test says so;
//   - the diagnostics: a parameter, a path outside the grammar, a reserved prefix, a collision, a view
//     in several variants, each with the location of the declaration; the control is the fixture.
//   - an app that declares no path: no `routes` in its host configuration and today's addresses.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { checkProject } from '@luxel-framework/check';
import { linkTargets } from '@luxel-framework/check/markup';
import { buildProject } from '@luxel-framework/compiler';
import { startHost } from '@luxel-framework/gateway';
import { buildRoutesApp, errorsOf, ROOT, rawGet } from '../helpers/routes-app.mjs';

const TMP = join(import.meta.dirname, '.tmp-routes');
const ENV = { LUXEL_GATEWAY_LOG: process.env.LUXEL_GATEWAY_LOG, LUXEL_VIEW_KEYS: process.env.LUXEL_VIEW_KEYS };
let app;
let host;

before(async () => {
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = `c5:${Buffer.alloc(32, 5).toString('base64')}`;
  app = await buildRoutesApp(TMP);
  assert.equal(app.result.ok, true, JSON.stringify(errorsOf(app.result), null, 1));
  host = await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1');
});
after(async () => {
  await host?.close();
  rmSync(TMP, { recursive: true, force: true });
  for (const [k, v] of Object.entries(ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const template = (id) => {
  const file = readdirSync(join(app.dir, 'assets')).find((f) => new RegExp(`^${id}\\.[0-9a-f]{12}\\.html$`).test(f));
  return readFileSync(join(app.dir, 'assets', file), 'utf8');
};
const STATIC = { '/': 'Home', '/pricing': 'Pricing', '/docs/getting-started': 'Getting started', '/sign-in': 'Sign in', '/dom/status': 'Status' };

test('build: the host configuration holds the declared routes, sorted, and nothing else changes shape', () => {
  const config = JSON.parse(readFileSync(join(app.dir, 'luxel.config.json'), 'utf8'));
  assert.deepEqual(config.routes, [
    { path: '/', view: 'home' },
    { path: '/account', view: 'account' },
    { path: '/admin/reports', view: 'reports' },
    { path: '/docs/getting-started', view: 'getting-started' },
    { path: '/pricing', view: 'pricing' },
    { path: '/sign-in', view: 'login' },
  ]);
  // No `home` was written in luxel.config.ts: the screen at "/" is the home.
  assert.equal(config.home, '/');
  // The path is the route table's: no view entry repeats it.
  for (const view of Object.values(config.views)) assert.equal(Object.hasOwn(view, 'path'), false);
});

test('build: a link is written with its target\'s address in the table; on a nested path it is absolute', () => {
  const nav = ['/', '/pricing', '/docs/getting-started', '/dom/status', '/account'];
  assert.deepEqual(linkTargets(template('getting-started')), nav);
  assert.deepEqual(linkTargets(template('home')), nav);
  // From a screen that keeps its id address: paths for the routed targets, and its own id for itself
  // (between id addresses a link stays relative, ADR-058).
  assert.deepEqual(linkTargets(template('status')), ['/', '/pricing', '/docs/getting-started', 'status', '/account']);
  assert.deepEqual(linkTargets(template('account')), ['/', '/admin/reports']);
  // No address of the table is in a manifest or a slot map: links exist in templates only (ADR-058, point 5).
  for (const file of readdirSync(join(app.dir, 'manifests'))) assert.doesNotMatch(readFileSync(join(app.dir, 'manifests', file), 'utf8'), /\/docs\/getting-started|\/pricing/);
});

test('luxel check passes on the fixture', () => {
  const report = checkProject({ dir: app.dir });
  assert.deepEqual(report.diagnostics.filter((d) => d.severity === 'error'), []);
});

test('host: every page answers at its path, with the headers a page has', async () => {
  for (const [path, title] of Object.entries(STATIC)) {
    const res = await rawGet(host.port, path);
    assert.equal(res.status, 200, path);
    assert.match(res.body, new RegExp(`<title>${title} · Routes</title>`), path);
    assert.match(res.headers['content-type'], /^text\/html/);
    // A static page: public, revalidated; its own CSP with the runtime modules' hashes; Trusted Types.
    assert.equal(res.headers['cache-control'], 'public, no-cache', path);
    assert.match(res.headers['content-security-policy'], /script-src 'sha256-[^;]+; style-src 'self'/, path);
    assert.match(res.headers['content-security-policy'], /require-trusted-types-for 'script'; trusted-types 'none'/, path);
    assert.equal(res.headers['set-cookie'], undefined, path);
  }
});

test('host: the id address of a view with a path redirects to the path; a trailing slash redirects to the address', async () => {
  for (const [id, path] of Object.entries({ home: '/', pricing: '/pricing', 'getting-started': '/docs/getting-started', login: '/sign-in', account: '/account', reports: '/admin/reports' })) {
    const res = await rawGet(host.port, `/dom/${id}`);
    assert.equal(res.status, 302, id);
    assert.equal(res.headers.location, path, id);
    assert.equal(res.body, '', id);
  }
  for (const path of ['/pricing', '/docs/getting-started', '/dom/status', '/account']) {
    const res = await rawGet(host.port, `${path}/`);
    assert.equal(res.status, 308, path);
    assert.equal(res.headers.location, path);
    assert.equal(res.body, '');
  }
});

test('host: what the runtime follows after a handler\'s navigate() arrives at the path', async () => {
  // The page's context element still maps a view id to its id address (the runtime is unchanged) …
  const page = await rawGet(host.port, '/sign-in');
  assert.match(page.body, /data-luxel-route="\/dom\/\{view\}"/);
  // … and the id address of "account" (what `navigate('account')` becomes) redirects to its path.
  const hop = await rawGet(host.port, '/dom/account');
  assert.deepEqual([hop.status, hop.headers.location], [302, '/account']);
});

test('host: an address that is not in the table is a 404', async () => {
  for (const path of ['/nowhere', '/docs', '/getting-started', '/docs/pricing', '/dom/nowhere', '/dom', '/status', '/visual/status', '/pricing.html', '/index.html']) {
    const res = await rawGet(host.port, path);
    assert.equal(res.status, 404, path);
    assert.equal(res.body, 'Not Found', path);
  }
});

test('saved pages: a link to a routed view is the same address from both spellings a static host gives a page; an id-relative link is not', async () => {
  // What this proves, and no more. There is no `luxel export`. Here each static page is saved as
  // <address>/index.html, the way a static host stores a page, and such a host serves that file at
  // "/x" or at "/x/" (many redirect the first to the second). A link is followed from BOTH.
  //   - A link to a view with a path is an absolute path of the table: it names the same saved page
  //     from either spelling, with no table of names and no rewriting.
  //   - A link between views WITHOUT a path is the bare view id (ADR-058: relative to the id address).
  //     From "/dom/status/" it names "/dom/status/status", which was never saved. A site that is
  //     saved as files gives a path to every view it links to.
  const out = join(TMP, 'export');
  for (const path of Object.keys(STATIC)) {
    const res = await rawGet(host.port, path);
    const file = join(out, path, 'index.html');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, res.body);
  }
  const exported = new Set(Object.keys(STATIC));
  const spellings = (path) => (path === '/' ? ['/'] : [path, `${path}/`]);
  const targetOf = (href, from) => new URL(href, `http://site.example${from}`).pathname;
  let absolute = 0;
  const relative = [];
  for (const path of exported) {
    const html = readFileSync(join(out, path, 'index.html'), 'utf8');
    const hrefs = [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(hrefs.length >= 5 || path === '/sign-in', `${path} has its links`);
    for (const href of hrefs) {
      if (!href.startsWith('/')) {
        relative.push({ path, href });
        continue;
      }
      for (const from of spellings(path)) {
        const target = targetOf(href, from);
        assert.equal(target, href, `${from}: an absolute link is its own address`);
        if (target === '/account') continue; // a private page: not among the saved ones
        assert.ok(exported.has(target), `${from} links to ${href}`);
        assert.match(readFileSync(join(out, target, 'index.html'), 'utf8'), new RegExp(`<title>${STATIC[target]} · Routes</title>`));
        absolute += 1;
      }
    }
  }
  assert.ok(absolute >= 20, `${absolute} absolute links followed`);
  // The one id-relative link of the fixture: the status page (no path) to itself.
  assert.deepEqual(relative, [{ path: '/dom/status', href: 'status' }]);
  assert.equal(targetOf('status', '/dom/status'), '/dom/status');
  // The limit, stated as a fact: from the directory spelling this link leaves the saved pages.
  assert.equal(targetOf('status', '/dom/status/'), '/dom/status/status');
  assert.equal(exported.has('/dom/status/status'), false);
});

/* ── diagnostics ── */
const edit = (file, from, to) => (dir) => {
  const path = join(dir, file);
  const before = readFileSync(path, 'utf8');
  assert.ok(before.includes(from), `${file} has ${from}`);
  writeFileSync(path, before.replace(from, to));
};
const PRICING = 'src/screens/pricing.screen.tsx';
for (const [what, change, code, message, at] of [
  ['a parameter segment', edit(PRICING, "path: '/pricing'", "path: '/pricing/:plan'"), 'LUXEL-E064', /route parameters are not available yet/, PRICING],
  ['a wildcard', edit(PRICING, "path: '/pricing'", "path: '/pricing/*'"), 'LUXEL-E064', /route parameters are not available yet/, PRICING],
  ['a bracket parameter', edit(PRICING, "path: '/pricing'", "path: '/pricing/[plan]'"), 'LUXEL-E064', /route parameters are not available yet/, PRICING],
  ['an upper-case letter', edit(PRICING, "path: '/pricing'", "path: '/Pricing'"), 'LUXEL-E064', /must be lower case/, PRICING],
  ['a trailing slash', edit(PRICING, "path: '/pricing'", "path: '/pricing/'"), 'LUXEL-E064', /must not end with "\/"/, PRICING],
  ['no leading slash', edit(PRICING, "path: '/pricing'", "path: 'pricing'"), 'LUXEL-E064', /must start with "\/"/, PRICING],
  ['a dot segment', edit(PRICING, "path: '/pricing'", "path: '/docs/../pricing'"), 'LUXEL-E064', /not a valid route/, PRICING],
  ['a path that is not a string', edit(PRICING, "path: '/pricing'", 'path: 7 as unknown as string'), 'LUXEL-E064', /must be a string/, PRICING],
  ['the framework prefix', edit(PRICING, "path: '/pricing'", "path: '/_luxel/pricing'"), 'LUXEL-E064', /framework's own prefix/, PRICING],
  ['a variant prefix', edit(PRICING, "path: '/pricing'", "path: '/dom/pricing'"), 'LUXEL-E064', /prefix of the variant "dom"/, PRICING],
  ['the health address', edit(PRICING, "path: '/pricing'", "path: '/healthz'"), 'LUXEL-E064', /reserved/, PRICING],
  ['two screens with one path', edit(PRICING, "path: '/pricing'", "path: '/docs/getting-started'"), 'LUXEL-E065', /"getting-started" and "pricing" declare the same path "\/docs\/getting-started".*src\/screens\/getting-started\.screen\.tsx:9/, PRICING],
  ['a path in an app with two variants', edit('luxel.config.ts', "dom: { renderer: 'dom', projection: 'slots' },", "dom: { renderer: 'dom', projection: 'slots' },\n    plain: { renderer: 'dom', projection: 'slots' },"), 'LUXEL-E064', /served in 2 variants \(dom, plain\)/, 'src/screens/account.screen.tsx'],
  ['home next to a screen at "/"', edit('luxel.config.ts', "outDir: '.',", "outDir: '.',\n  home: '/pricing',"), 'LUXEL-E024', /"\/" cannot be both a page and a redirect/, 'luxel.config.ts'],
]) {
  test(`build: ${what} is refused (${code}), at the declaration`, async () => {
    const refused = await buildRoutesApp(TMP, change);
    assert.equal(refused.result.ok, false, 'the build accepted it');
    const found = errorsOf(refused.result).find((d) => d.code === code && message.test(d.message));
    assert.ok(found, JSON.stringify(errorsOf(refused.result), null, 1));
    assert.equal(found.file, at);
    assert.ok(found.line > 1, `line ${found.line}`);
    assert.ok(found.suggestion.length > 10);
    assert.equal(refused.result.files.size, 0);
  });
}

test('build: no home and no screen at "/" is refused; with home it builds, and "/" redirects there', async () => {
  const noRoot = edit('src/screens/home.screen.tsx', "route: { path: '/' },", "route: { path: '/welcome' },");
  const refused = await buildRoutesApp(TMP, noRoot);
  assert.ok(errorsOf(refused.result).some((d) => d.code === 'LUXEL-E024' && /has no home/.test(d.message)), JSON.stringify(errorsOf(refused.result)));
  // home must be an address of the table: an id address that now redirects, or a made-up one, is refused.
  for (const [home, message] of [['/dom/home', /id address of a view whose address is now "\/welcome"/], ['/elsewhere', /not an address of this app/], ['https://evil.example/', /not an address of this app/]]) {
    const wrong = await buildRoutesApp(TMP, (dir) => {
      noRoot(dir);
      edit('luxel.config.ts', "outDir: '.',", `outDir: '.',\n  home: '${home}',`)(dir);
    });
    assert.ok(errorsOf(wrong.result).some((d) => d.code === 'LUXEL-E024' && message.test(d.message)), `${home}: ${JSON.stringify(errorsOf(wrong.result))}`);
  }
  const control = await buildRoutesApp(TMP, (dir) => {
    noRoot(dir);
    edit('luxel.config.ts', "outDir: '.',", "outDir: '.',\n  home: '/welcome',")(dir);
  });
  assert.equal(control.result.ok, true, JSON.stringify(errorsOf(control.result)));
  const other = await startHost(join(control.dir, 'luxel.config.json'), 0, '127.0.0.1');
  try {
    const res = await rawGet(other.port, '/');
    assert.deepEqual([res.status, res.headers.location], [302, '/welcome']);
  } finally {
    await other.close();
  }
});

test('build: a view file takes its path from views.<id>.path, like a screen from route.path', async () => {
  const built = await buildRoutesApp(TMP, (dir) => {
    mkdirSync(join(dir, 'src', 'views'), { recursive: true });
    mkdirSync(join(dir, 'server'), { recursive: true });
    writeFileSync(join(dir, 'src', 'views', 'about.view.tsx'), "import { Link, Text, View } from '@luxel-framework/ui';\nexport default function About() {\n  return (\n    <View title=\"About\" dataClass=\"public\">\n      <Text id=\"title\" as=\"h1\">About</Text>\n      <Link to=\"pricing\">Pricing</Link>\n    </View>\n  );\n}\n");
    writeFileSync(join(dir, 'server', 'contract.ts'), "import { defineContract, publicLoad } from '@luxel-framework/compiler/config';\nexport default defineContract({ about: { state: {}, load: publicLoad(), events: {} } });\n");
    edit('luxel.config.ts', "bindings: 'server/bindings.mjs',", "bindings: 'server/bindings.mjs',\n    contract: 'server/contract.ts',")(dir);
    edit('luxel.config.ts', "outDir: '.',", "outDir: '.',\n  views: { about: { public: true, static: true, path: '/company/about' } },")(dir);
  });
  assert.equal(built.result.ok, true, JSON.stringify(errorsOf(built.result), null, 1));
  const config = JSON.parse(built.result.files.get('luxel.config.json').toString('utf8'));
  assert.ok(config.routes.some((r) => r.path === '/company/about' && r.view === 'about'));
  const about = [...built.result.files].find(([f]) => /^assets\/about\.[0-9a-f]{12}\.html$/.test(f))[1].toString('utf8');
  assert.deepEqual(linkTargets(about), ['/pricing']);
});

test('LUXEL-E065 for two view files: reported at the second view\'s own declaration, naming the line of the first', async () => {
  const twoViews = (config) => (dir) => {
    mkdirSync(join(dir, 'src', 'views'), { recursive: true });
    for (const id of ['about', 'team']) writeFileSync(join(dir, 'src', 'views', `${id}.view.tsx`), `import { Text, View } from '@luxel-framework/ui';\nexport default function Page() {\n  return (\n    <View title="${id}" dataClass="public">\n      <Text id="title" as="h1">${id}</Text>\n    </View>\n  );\n}\n`);
    writeFileSync(join(dir, 'server', 'contract.ts'), "import { defineContract, publicLoad } from '@luxel-framework/compiler/config';\nexport default defineContract({ about: { state: {}, load: publicLoad(), events: {} }, team: { state: {}, load: publicLoad(), events: {} } });\n");
    edit('luxel.config.ts', "bindings: 'server/bindings.mjs',", "bindings: 'server/bindings.mjs',\n    contract: 'server/contract.ts',")(dir);
    edit('luxel.config.ts', "outDir: '.',", `outDir: '.',\n${config}`)(dir);
  };
  const lineOf = (dir, text) => readFileSync(join(dir, 'luxel.config.ts'), 'utf8').split('\n').findIndex((l) => l.includes(text)) + 1;
  // The same literal on two lines: each declaration is found by its view, not by the literal.
  const separate = await buildRoutesApp(TMP, twoViews("  views: {\n    about: { public: true, static: true, path: '/company' },\n    team: { public: true, static: true, path: '/company' },\n  },"));
  assert.equal(separate.result.ok, false);
  const [collision] = errorsOf(separate.result).filter((d) => d.code === 'LUXEL-E065');
  const aboutLine = lineOf(separate.dir, 'about: {');
  const teamLine = lineOf(separate.dir, 'team: {');
  assert.equal(teamLine, aboutLine + 1);
  assert.equal(collision.file, 'luxel.config.ts');
  assert.equal(collision.line, teamLine, collision.message);
  assert.match(collision.message, new RegExp(`The other declaration is at luxel\\.config\\.ts:${aboutLine}\\.`));
  // Spread over several lines, and with a `home` line (the word "home" is not a view here): still by the view.
  const spread = await buildRoutesApp(TMP, twoViews("  views: {\n    about: {\n      public: true,\n      static: true,\n      path: '/company',\n    },\n    team: {\n      public: true,\n      static: true,\n      path: '/company',\n    },\n  },"));
  const [second] = errorsOf(spread.result).filter((d) => d.code === 'LUXEL-E065');
  assert.equal(second.line, lineOf(spread.dir, 'team: {') + 3, second.message);
  assert.match(second.message, new RegExp(`The other declaration is at luxel\\.config\\.ts:${lineOf(spread.dir, 'about: {') + 3}\\.`));
  // Both on one line: the column tells them apart.
  const oneLine = await buildRoutesApp(TMP, twoViews("  views: { about: { public: true, static: true, path: '/company' }, team: { public: true, static: true, path: '/company' } },"));
  const [third] = errorsOf(oneLine.result).filter((d) => d.code === 'LUXEL-E065');
  const text = readFileSync(join(oneLine.dir, 'luxel.config.ts'), 'utf8').split('\n')[third.line - 1];
  assert.equal(third.column, text.lastIndexOf("path: '/company'") + 1, third.message);
});

test('a composite page and a view cannot share an id (LUXEL-E024 at both declarations): the page would take the view\'s path', async () => {
  const withPage = (pageId) => (dir) => {
    mkdirSync(join(dir, 'src', 'views'), { recursive: true });
    writeFileSync(join(dir, 'src', 'views', 'about.view.tsx'), "import { Text, View } from '@luxel-framework/ui';\nexport default function About() {\n  return (\n    <View title=\"About\" dataClass=\"public\">\n      <Text id=\"title\" as=\"h1\">About</Text>\n    </View>\n  );\n}\n");
    writeFileSync(join(dir, 'server', 'contract.ts'), "import { defineContract, publicLoad } from '@luxel-framework/compiler/config';\nexport default defineContract({ about: { state: {}, load: publicLoad(), events: {} } });\n");
    edit('luxel.config.ts', "bindings: 'server/bindings.mjs',", "bindings: 'server/bindings.mjs',\n    contract: 'server/contract.ts',")(dir);
    edit('luxel.config.ts', "outDir: '.',", `outDir: '.',\n  views: {\n    about: { public: true, path: '/about' },\n  },\n  pages: {\n    ${pageId}: { title: 'Board', public: true, contexts: ['about'] },\n  },`)(dir);
  };
  const refused = await buildRoutesApp(TMP, withPage('about'));
  assert.equal(refused.result.ok, false);
  assert.equal(refused.result.files.size, 0);
  const twice = errorsOf(refused.result).filter((d) => d.code === 'LUXEL-E024' && /"about" is declared twice/.test(d.message));
  const lines = readFileSync(join(refused.dir, 'luxel.config.ts'), 'utf8').split('\n');
  const pageLine = lines.findIndex((l) => l.includes("about: { title: 'Board'")) + 1;
  assert.deepEqual(twice.map((d) => `${d.file}:${d.line}:${d.column}`).sort(), [`luxel.config.ts:${pageLine}:5`, 'src/views/about.view.tsx:1:1'], JSON.stringify(errorsOf(refused.result)));
  // Control: the same page under an id of its own builds, the path leads to the VIEW, and the page has its id address.
  const control = await buildRoutesApp(TMP, withPage('board'));
  assert.equal(control.result.ok, true, JSON.stringify(errorsOf(control.result), null, 1));
  const config = JSON.parse(control.result.files.get('luxel.config.json').toString('utf8'));
  assert.ok(config.routes.some((r) => r.path === '/about' && r.view === 'about'));
  assert.equal(Object.hasOwn(config.views.about, 'contexts'), false);
  assert.deepEqual(config.views.board.contexts, ['about']);
});

test('a path that is not text is LUXEL-E064 at its declaration, whatever the value is (never an exception of the build)', async () => {
  for (const expression of ['{ toString: 0 }', "{ toJSON: 1, toString: null }", '5', "['/about']", 'null', 'true']) {
    const built = await buildRoutesApp(TMP, (dir) => {
      mkdirSync(join(dir, 'src', 'views'), { recursive: true });
      writeFileSync(join(dir, 'src', 'views', 'about.view.tsx'), "import { Text, View } from '@luxel-framework/ui';\nexport default function About() {\n  return (\n    <View title=\"About\" dataClass=\"public\">\n      <Text id=\"title\" as=\"h1\">About</Text>\n    </View>\n  );\n}\n");
      writeFileSync(join(dir, 'server', 'contract.ts'), "import { defineContract, publicLoad } from '@luxel-framework/compiler/config';\nexport default defineContract({ about: { state: {}, load: publicLoad(), events: {} } });\n");
      edit('luxel.config.ts', "bindings: 'server/bindings.mjs',", "bindings: 'server/bindings.mjs',\n    contract: 'server/contract.ts',")(dir);
      edit('luxel.config.ts', "outDir: '.',", `outDir: '.',\n  views: {\n    about: { public: true, path: ${expression} },\n  },`)(dir);
    });
    assert.equal(built.result.ok, false, expression);
    const found = errorsOf(built.result).find((d) => d.code === 'LUXEL-E064');
    assert.ok(found, `${expression}: ${JSON.stringify(errorsOf(built.result))}`);
    assert.match(found.message, /The path of "about" must be a string \(got (an object|a number|a list|null|a boolean)\)\./, expression);
    assert.equal(found.file, 'luxel.config.ts');
    assert.match(readFileSync(join(built.dir, 'luxel.config.ts'), 'utf8').split('\n')[found.line - 1], /about: \{ public: true, path:/);
  }
});

test('an app that declares no path: no `routes` in its host configuration, and today\'s addresses', async () => {
  for (const fixture of ['tests/fixtures/screen-app', 'examples/03-luxel']) {
    const result = await buildProject({ root: join(ROOT, fixture) });
    assert.equal(result.ok, true, `${fixture}: ${JSON.stringify(errorsOf(result).slice(0, 3))}`);
    const config = JSON.parse(result.files.get('luxel.config.json').toString('utf8'));
    assert.equal(Object.hasOwn(config, 'routes'), false, fixture);
    assert.match(config.home, /^\/dom\/[a-z]+$/, fixture);
    // Every link of every template is a view id, as before (ADR-058).
    for (const [file, body] of result.files) if (/^assets\/.*\.html$/.test(file)) for (const href of linkTargets(body.toString('utf8'))) assert.match(href, /^[a-z][a-z0-9-]*$/, `${fixture} ${file}`);
  }
});
