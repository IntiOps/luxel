// Sprint 12.1 (H-LINK, ADR-058): <Link to="view"> compiles to <a href="<view id>">, an address fixed at build
// time. A link never goes elsewhere and never takes its address from data:
//   - the structural markup check accepts `href` on <a> only, and only a view id (no scheme, host, path,
//     query or fragment can match), and refuses every other navigating element or attribute;
//   - the compiler refuses an address from data (LUXEL-E043/E028), a link in an item template (E015), an
//     address that is not a view id (E011), a view that is not a route of the app or not served in the
//     linking view's variants (E059), and a raw <a> (E004);
//   - luxel-host refuses to start when a template links to a view it does not serve.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkMarkup, linkTargets } from '../../packages/check/dist/src/markup.js';
import { buildApp, readHostConfig, startHost } from '../../packages/gateway/dist/src/host.js';
import { CLI, classicApp } from '../helpers/template-app.mjs';

test('markup: <a href> with a view id is accepted, and its address is read back from the tree', () => {
  for (const ok of ['<a href="contacts">Contacts</a>', '<a class="nav-link" data-zone="link-guide" href="guide-2">Guide</a>', '<p><a href="x">x</a></p>']) assert.equal(checkMarkup(ok), null, ok);
  assert.deepEqual(linkTargets('<div><a href="a">1</a><p><a href="b-2">2</a></p></div>'), ['a', 'b-2']);
});

test('markup: an address that is not a view id is refused (scheme, host, path, query, fragment, references, case, space, empty)', () => {
  const bad = [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    '&#106;avascript:alert(1)',
    'data:text/html,x',
    '//evil.example',
    'https://evil.example',
    '/dom/contacts',
    '../contacts',
    './contacts',
    'contacts/x',
    'contacts?x=1',
    'contacts#top',
    'contacts.html',
    'Contacts',
    ' contacts',
    'contacts ',
    '',
    '1contacts',
    'a'.repeat(64),
  ];
  for (const href of bad) assert.match(checkMarkup(`<a href="${href}">x</a>`) ?? '', /./, href);
  assert.match(checkMarkup('<a href>x</a>') ?? '', /./, 'an empty boolean-style href');
  // An unquoted value is read by the tokenizer like a quoted one, and checked the same way.
  assert.equal(checkMarkup('<a href=contacts>x</a>'), null);
  assert.match(checkMarkup('<a href=javascript:alert(1)>x</a>') ?? '', /./);
});

test('markup: <a> takes no other navigating or handler attribute, and no other element navigates', () => {
  for (const attr of ['target="_blank"', 'rel="opener"', 'ping="https://evil.example"', 'download', 'onclick="x()"', 'style="x"', 'xlink:href="x"', 'formaction="x"', 'name="x"', 'id="x"']) {
    assert.match(checkMarkup(`<a href="contacts" ${attr}>x</a>`) ?? '', /./, attr);
  }
  for (const markup of ['<area href="contacts">', '<link href="contacts">', '<base href="contacts">', '<svg><a href="contacts"></a></svg>', '<svg><a xlink:href="contacts"></a></svg>', '<form action="contacts"></form>', '<button formaction="contacts">x</button>', '<iframe src="contacts"></iframe>', '<a href="contacts"><a href="guide">x</a></a>']) {
    assert.match(checkMarkup(markup) ?? '', /./, markup);
  }
  // No element but <a> carries href.
  assert.match(checkMarkup('<p href="contacts">x</p>') ?? '', /"href" is not allowed/);
  assert.match(checkMarkup('<button href="contacts">x</button>') ?? '', /"href" is not allowed/);
});

/** Builds a copy of the template with `change` applied to its contacts view; returns the diagnostic codes. */
function buildWith(change, config) {
  const copy = classicApp({ build: false });
  try {
    const file = join(copy.dir, 'src', 'views', 'contacts.view.tsx');
    const before = readFileSync(file, 'utf8');
    const after = change(before);
    assert.notEqual(after, before, 'the view changed');
    writeFileSync(file, after);
    if (config) {
      const cfg = join(copy.dir, 'luxel.config.ts');
      const text = readFileSync(cfg, 'utf8');
      const changed = config(text);
      assert.notEqual(changed, text, 'the config changed');
      writeFileSync(cfg, changed);
    }
    const run = spawnSync(process.execPath, [CLI, 'build', '--json'], { cwd: copy.dir, encoding: 'utf8' });
    const result = JSON.parse(run.stdout);
    return { status: run.status, codes: result.diagnostics.map((d) => d.code), messages: result.diagnostics.map((d) => d.message) };
  } finally {
    copy.remove();
  }
}
const withImport = (t) => t.replace("import { Action, Collection,", "import { Action, Collection, Link,");
const afterTitle = (t, jsx) => withImport(t).replace('<Text id="title" as="h1">Contacts</Text>', `<Text id="title" as="h1">Contacts</Text>\n        ${jsx}`);

test('compile: a <Link> to a route of the app builds to <a href="<view id>">', () => {
  const copy = classicApp({ build: false });
  try {
    const file = join(copy.dir, 'src', 'views', 'contacts.view.tsx');
    writeFileSync(file, afterTitle(readFileSync(file, 'utf8'), '<Link to="login" className="button">Login page</Link>'));
    const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: copy.dir, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const template = readdirSync(join(copy.dir, 'assets')).find((f) => /^contacts\.[0-9a-f]{12}\.html$/.test(f));
    const html = readFileSync(join(copy.dir, 'assets', template), 'utf8');
    assert.match(html, /<a class="button" data-zone="link-login" href="login">Login page<\/a>/);
    assert.deepEqual(linkTargets(html), ['login']);
  } finally {
    copy.remove();
  }
});

test('compile: an address from data, a link in an item template, a non-id address, an unknown view and a raw <a> do not build', () => {
  const cases = {
    'to from an item field (E028)': [(t) => withImport(t).replace('<Text as="td">{c.name}</Text>', '<Text as="td">{c.name}</Text><Link to={c.id}>Open</Link>'), ['LUXEL-E028', 'LUXEL-E015']],
    'a link in an item template (E015)': [(t) => withImport(t).replace('<Text as="td">{c.name}</Text>', '<Text as="td">{c.name}</Text><Link to="login">Open</Link>'), ['LUXEL-E015']],
    'an URL (E011)': [(t) => afterTitle(t, '<Link to="https://evil.example">x</Link>'), ['LUXEL-E011']],
    'a path (E011)': [(t) => afterTitle(t, '<Link to="/dom/login">x</Link>'), ['LUXEL-E011']],
    'an unknown view (E059)': [(t) => afterTitle(t, '<Link to="nowhere">x</Link>'), ['LUXEL-E059']],
    'href on a Link (E010)': [(t) => afterTitle(t, '<Link to="login" href="https://evil.example">x</Link>'), ['LUXEL-E010']],
    'no text (E012)': [(t) => afterTitle(t, '<Link to="login" />'), ['LUXEL-E012']],
    'a raw <a> (E004)': [(t) => t.replace('<Text id="title" as="h1">Contacts</Text>', '<Text id="title" as="h1">Contacts</Text>\n        <a href="login">x</a>'), ['LUXEL-E004']],
  };
  for (const [name, [change, expected]] of Object.entries(cases)) {
    const { status, codes } = buildWith(change);
    assert.equal(status, 1, name);
    assert.ok(expected.some((code) => codes.includes(code)), `${name}: ${codes.join(',')}`);
  }
});

test('compile: a link to a view not served in every variant of the linking view does not build (E059)', () => {
  const { status, codes, messages } = buildWith(
    (t) => afterTitle(t, '<Link to="login">x</Link>'),
    (c) => c.replace("login: { public: true, static: true, identity: 'username' },", "login: { public: true, static: true, identity: 'username', variants: ['nowhere-variant'] },"),
  );
  assert.equal(status, 1);
  assert.ok(codes.includes('LUXEL-E059'), codes.join(','));
  assert.ok(messages.some((m) => /not served in every variant/.test(m)), messages.join(' | '));
});

test('luxel-host: a template whose link names a view the host does not serve stops the host', async () => {
  const copy = classicApp({ build: false });
  const env = { LUXEL_GATEWAY_LOG: process.env.LUXEL_GATEWAY_LOG, LUXEL_VIEW_KEYS: process.env.LUXEL_VIEW_KEYS };
  try {
    const file = join(copy.dir, 'src', 'views', 'contacts.view.tsx');
    writeFileSync(file, afterTitle(readFileSync(file, 'utf8'), '<Link to="login">Login page</Link>'));
    const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: copy.dir, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    // After the build, someone rewrites the address in the built template (still a valid view id).
    const assets = join(copy.dir, 'assets');
    const template = readdirSync(assets).find((f) => /^contacts\.[0-9a-f]{12}\.html$/.test(f));
    const html = readFileSync(join(assets, template), 'utf8');
    writeFileSync(join(assets, template), html.replace('href="login"', 'href="nowhere"'));
    process.env.LUXEL_GATEWAY_LOG = '0';
    process.env.LUXEL_VIEW_KEYS = `s121:${Buffer.alloc(32, 121).toString('base64')}`;
    // B1: the host refuses by code; buildApp, which it runs, names the link.
    await assert.rejects(startHost(join(copy.dir, 'luxel.config.json'), 0), (error) => error.message === 'LUXEL-S022 (build-invalid)');
    assert.throws(() => buildApp(readHostConfig(join(copy.dir, 'luxel.config.json')).config, copy.dir), /a link goes to "nowhere", which is not a view of this host/);
  } finally {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    copy.remove();
  }
});
