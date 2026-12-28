// ADR-073 (0.4.0) on a real luxel-host, without a browser: the document of a page whose load left values pending
// and the read that follows it, as the "Security review surface" of the ADR lists them.
//
//   cache          the document and the follow-up are not storable (no-store; the document varies by cookie)
//   request data   nothing of the request reaches the refresh address or the generated elements
//   the mark       `whole` alone, as a query entry, asks for the whole answer; nothing else does
//   follow-up      needs the page's session, its CSRF token and its view token; its lines never hold the
//                  session cookie; without the session it is refused and nothing of the load is sent
//   static view    a static public view whose load gives a pending value does not start (a start code)
//   start again    ADR-078 (0.6.0): every document carries one link to its own address after its contexts and two
//                  constant styles, each allowed by its hash; nothing of the request is in them; a document with
//                  pending values carries both links and shows one
//
// The gateway's side with stubbed hooks is tests/security/parts-guard.test.mjs (ADR-073 section).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { run } from '../helpers/run-child.mjs';
import { CLI, HOST, screenApp } from '../helpers/screen-app.mjs';

const LEDGER = `import { anyone, collection, screen, text } from '@luxel-framework/server/screen';
import { Collection, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text(), total: text(), rows: collection({ key: 'id', fields: { label: text() } }) } });
export default s.define({
  subject: 'none',
  load: s.load(anyone(), async (ctx) =>
    ctx.snapshot(1, {
      line: 'settled',
      total: () => new Promise((resolve) => setTimeout(() => resolve('total of the load'), 150)),
      rows: () => [{ id: 'r1', label: 'first row' }],
    })),
  events: {},
  view: ({ state }) => (
    <View title="Ledger" dataClass="public">
      <Text id="line" bind={state.line} />
      <Text id="total" bind={state.total} />
      <Collection bind={state.rows} maxItems={5} label="Rows">
        {(row) => <Text>{row.label}</Text>}
      </Collection>
    </View>
  ),
});
`;
// Amendment 4: the same page in Spanish, with a message of its own for an unexpected failure. The link's text is the
// framework's, in the page's language; the view's message is not in it.
const WORDED = LEDGER.replace('<View title="Ledger" dataClass="public">', `<View title="Worded" dataClass="public" messages={{ unexpected: 'Fallo "grave" & raro. Recarga.' }}>`);
const FIXED = `import { screen, text } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text() } });
export default s.define({
  load: s.staticLoad(async (ctx) => ctx.snapshot(1, { line: () => 'later' })),
  events: {},
  view: ({ state }) => (
    <View title="Fixed" dataClass="public">
      <Text id="line" bind={state.line} />
    </View>
  ),
});
`;

const freePort = () =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
const hostEnv = () => {
  const { LUXEL_ENV: _unset, ...env } = process.env;
  return { ...env, LUXEL_VIEW_KEYS: `load:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0' };
};
async function build(screens, lang = 'en') {
  const app = screenApp({ build: false });
  const config = join(app.dir, 'luxel.config.ts');
  writeFileSync(config, readFileSync(config, 'utf8').replace("  lang: 'en',", `  lang: '${lang}',`));
  for (const [name, text] of Object.entries(screens)) writeFileSync(join(app.dir, 'src', 'screens', `${name}.screen.tsx`), text);
  // The environment of the helper's `luxel` (tests/helpers/screen-app.mjs): this process's, without LUXEL_ENV.
  const { LUXEL_ENV: _unset, ...env } = process.env;
  const built = await run([CLI, 'build'], { cwd: app.dir, env });
  assert.equal(built.status, 0, `${built.stdout}\n${built.stderr}`);
  return app;
}

let app;
let host;
let origin;
async function serve(built) {
  const port = await freePort();
  const at = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [HOST, join(built.dir, 'luxel.config.json')], { cwd: built.dir, env: { ...hostEnv(), PORT: String(port) }, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(`${at}/healthz`)).ok) return { child, at };
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  throw new Error('host did not start');
}
before(async () => {
  app = await build({ ledger: LEDGER, worded: WORDED });
  ({ child: host, at: origin } = await serve(app));
});
after(() => {
  host?.kill();
  app?.remove();
});

/** The page, and what a browser would hold of it: the session cookie, the CSRF token, the view token. */
async function page(path = '/dom/ledger', headers = {}) {
  const response = await fetch(`${origin}${path}`, { headers, redirect: 'manual' });
  const html = await response.text();
  const resume = /<script type="application\/json" id="luxel-resume">([^<]*)<\/script>/.exec(html)?.[1];
  const cookie = (response.headers.getSetCookie?.() ?? []).map((value) => value.split(';')[0]).join('; ');
  return { response, html, cookie, resume: resume ? JSON.parse(resume) : undefined };
}
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const eventIndex = () => JSON.parse(readFileSync(join(app.dir, 'manifests', 'ledger.json'), 'utf8')).events.findIndex((event) => event.event === 'luxel.load');
const followUp = (p, headers = {}) =>
  fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Cookie: p.cookie, avt: p.resume.t, 'x-csrf-token': p.resume.c, ...headers },
    body: JSON.stringify(['0.9.0', 'ledger', eventIndex(), p.resume.v, []]),
  });

test('ADR-073 cache: the document with pending zones is no-store and varies by cookie; so is the whole one', async () => {
  for (const path of ['/dom/ledger', '/dom/ledger?whole']) {
    const { response, html } = await page(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store', path);
    assert.match(response.headers.get('vary') ?? '', /Cookie/, path);
    assert.equal(response.headers.get('etag'), null, path);
    assert.equal(html.includes('luxel-load'), path === '/dom/ledger');
    assert.equal(html.includes('total of the load'), path !== '/dom/ledger');
  }
});

/** Amendment 4: the three generated elements of the fixture page; the link's text is the framework's, in the page's language (`en`). */
const GENERATED =
  '<button type="button" hidden data-zone="luxel-load"></button><div data-zone="luxel-load-status"></div>' +
  '<div aria-live="polite"><a href="/dom/ledger?whole">Reload the page</a></div>';
const sha256 = (text) => `sha256-${createHash('sha256').update(text).digest('base64')}`;
const stylesOf = (html) => [...html.matchAll(/<style>(.*?)<\/style>/gs)].map((m) => m[1]);
/** ADR-078 (0.6.0): the link every document carries after its contexts, to its own address; and every generated link of a document. */
const startAgain = (path, text = 'Reload the page') => `<div aria-live="polite"><a href="${path}">${text}</a></div>`;
const linksOf = (html) => html.match(/<div aria-live="polite"><a href="[^"]*">[^<]*<\/a><\/div>/g) ?? [];
/**
 * The constant styles the host writes (the page's own CSS is the first style of a document, and is not one of them).
 * 0.6.0: the style of the link of a load in parts has one more rule (that link yields to the page's own link while
 * the context has no phase); every document has the style of the page's own link and, inside <noscript>, the one
 * that does not render it without JavaScript (a document with pending values: and keeps the other link as it was).
 */
const PENDING_STYLE =
  '@keyframes luxel-load{from,to{max-height:0;visibility:hidden}}[data-zone=luxel-load-status]+div>a{display:block;overflow:hidden;animation:luxel-load 8s!important}[data-zone=luxel-load][name][aria-busy]+div:empty+div>a{display:none}[data-zone=luxel-load-status]:not(:empty)+div>a{animation:none!important}' +
  '[data-luxel-context]:not([data-luxel-phase]) [data-zone=luxel-load-status]+div>a{max-height:0;visibility:hidden}';
const PHASE_STYLE =
  '@keyframes luxel-phase{from,to{max-height:0;visibility:hidden}}[data-luxel-context]~[aria-live]{position:absolute}[data-luxel-context]~[aria-live]>a{display:none}' +
  '[data-luxel-context]:not([data-luxel-phase])~[aria-live]>a{display:block;overflow:hidden;animation:luxel-phase 8s!important}' +
  '[data-luxel-context][data-luxel-phase=failed]~[aria-live]{position:static}[data-luxel-context][data-luxel-phase=failed]~[aria-live]>a{display:block;animation:none!important}';
const NO_SCRIPT_STYLE = '[data-luxel-context]~[aria-live]{display:none}';
const NO_SCRIPT_PENDING_STYLE = `${NO_SCRIPT_STYLE}[data-luxel-context]:not([data-luxel-phase]) [data-zone=luxel-load-status]+div>a{max-height:none;visibility:visible}`;
const generatedStyles = (html) => stylesOf(html).filter((css) => /luxel-load|luxel-phase|data-luxel-context/.test(css));
const directive = (csp, name) => csp.split('; ').find((d) => d.startsWith(`${name} `)) ?? '';

test('ADR-073 request data: nothing of the request reaches the refresh address or the generated elements', async () => {
  const hostile = ['next=//evil.example/', 'x="><script>alert(1)</script>', 'url=javascript:alert(1)', 'whole=1', 'WHOLE', 'wholesome', '%77hole'];
  for (const query of hostile) {
    const { response, html } = await page(`/dom/ledger?${query}`, { Referer: 'https://evil.example/"><meta>', 'X-Forwarded-Host': 'evil.example' });
    assert.equal(response.status, 200, query);
    const refreshes = html.match(/<noscript>.*?<\/noscript>/g) ?? [];
    // 0.6.0 (ADR-078): the second <noscript> holds a constant style, no address.
    assert.deepEqual(refreshes, ['<noscript><meta http-equiv="refresh" content="0;url=/dom/ledger?whole"></noscript>', `<noscript><style>${NO_SCRIPT_PENDING_STYLE}</style></noscript>`], `${query}: one refresh, a route address and the mark`);
    assert.ok(html.includes(`${GENERATED}</div>`), query);
    // ADR-078: the page's own link is the route's address, whatever the request carries.
    assert.deepEqual(linksOf(html), ['<div aria-live="polite"><a href="/dom/ledger?whole">Reload the page</a></div>', startAgain('/dom/ledger')], query);
    assert.ok(html.includes(`${GENERATED}</div>${startAgain('/dom/ledger')}`), `${query}: after the context, as its sibling`);
    assert.ok(!html.includes('evil.example') && !html.includes('alert(1)'), query);
  }
});

test('ADR-073 amendment 4: the link to the whole page is a route address and the mark, its text the framework\'s in the page\'s language; one constant style, allowed by its hash', async () => {
  const { response, html } = await page('/dom/ledger');
  const pendingStyle = stylesOf(html).filter((css) => css.includes('@keyframes luxel-load'));
  assert.equal(pendingStyle.length, 1, 'one generated style for the link of the load in parts');
  // Constant: no value of the app, the request or the session is in it. (0.6.0: one more rule, see PENDING_STYLE above.)
  assert.equal(pendingStyle[0], PENDING_STYLE);
  // Every style of the document that names the load: that one and, inside <noscript>, the one that keeps this link as it was without JavaScript.
  assert.deepEqual(stylesOf(html).filter((css) => css.includes('luxel-load')), [PENDING_STYLE, NO_SCRIPT_PENDING_STYLE]);
  const csp = response.headers.get('content-security-policy') ?? '';
  assert.ok(csp.includes(`'${sha256(pendingStyle[0])}'`), 'the style is allowed by its hash');
  assert.ok(!/unsafe-inline|unsafe-hashes/.test(csp), csp);
  // Every other directive is the one of a page without pending values.
  const whole = await page('/dom/ledger?whole');
  const directives = (policy) => policy.split('; ').map((d) => (d.startsWith('style-src') ? 'style-src' : d.startsWith('script-src') ? 'script-src' : d));
  assert.deepEqual(directives(csp), directives(whole.response.headers.get('content-security-policy') ?? ''));
  assert.ok(!(whole.response.headers.get('content-security-policy') ?? '').includes(sha256(pendingStyle[0])), 'the whole document does not allow a style it does not carry');
  assert.equal(stylesOf(whole.html).filter((css) => css.includes('luxel-load')).length, 0);
  // 0.6.0 (ADR-078): the whole document has no link to the whole page; its one link is the page's own address.
  assert.ok(!whole.html.includes('?whole'), 'the whole document has no link to the whole page');
  assert.deepEqual(linksOf(whole.html), [startAgain('/dom/ledger')]);

  // A view with a message of its own for a failure: that message is not the link's text (it is in the manifest).
  const worded = await page('/dom/worded');
  assert.ok(worded.html.includes(`<div aria-live="polite"><a href="/dom/worded?whole">Reload the page</a></div></div>${startAgain('/dom/worded')}`), worded.html.slice(-700));
  assert.ok(!worded.html.includes('Recarga.'));
  assert.deepEqual(stylesOf(worded.html).filter((css) => css.includes('luxel-load')), [PENDING_STYLE, NO_SCRIPT_PENDING_STYLE]);

  // The same app built in Spanish: the framework's Spanish text, the same style.
  const spanish = await build({ ledger: LEDGER }, 'es-PE');
  const second = await serve(spanish);
  try {
    const html = await (await fetch(`${second.at}/dom/ledger`)).text();
    assert.ok(html.includes('<html lang="es-PE">'), html.slice(0, 120));
    assert.ok(html.includes(`<div aria-live="polite"><a href="/dom/ledger?whole">Volver a cargar la página</a></div></div>${startAgain('/dom/ledger', 'Volver a cargar la página')}`), html.slice(-700));
    assert.deepEqual(stylesOf(html).filter((css) => css.includes('luxel-load')), [PENDING_STYLE, NO_SCRIPT_PENDING_STYLE]);
  } finally {
    second.child.kill('SIGKILL');
    spanish.remove();
  }
});

test('ADR-078: every document carries one link to its own address and two constant styles, each allowed by its hash; a document with pending values carries both links', async () => {
  // A static public page, a page answered whole and a document with pending values.
  const login = await page('/dom/login');
  const whole = await page('/dom/ledger?whole');
  const pending = await page('/dom/ledger');
  for (const [path, p, styles] of [
    ['/dom/login', login, [PHASE_STYLE, NO_SCRIPT_STYLE]],
    ['/dom/ledger', whole, [PHASE_STYLE, NO_SCRIPT_STYLE]],
    ['/dom/ledger', pending, [PENDING_STYLE, PHASE_STYLE, NO_SCRIPT_PENDING_STYLE]],
  ]) {
    assert.equal(p.response.status, 200, path);
    // The link: one, after the last context, the route's address, the framework's text; no handler, no other attribute.
    assert.equal(p.html.split(startAgain(path)).length - 1, 1, path);
    assert.match(p.html, new RegExp(`</div>${startAgain(path).replaceAll('/', '\\/')}\\s*<script type="importmap">`), `${path}: after the contexts, before the runtime`);
    // The styles: exactly these, in this order, in the head; the last inside <noscript>.
    assert.deepEqual(generatedStyles(p.html), styles, path);
    assert.ok(p.html.indexOf(`<noscript><style>${styles.at(-1)}</style></noscript>`) > 0 && p.html.indexOf(`<noscript><style>${styles.at(-1)}</style></noscript>`) < p.html.indexOf('</head>'), path);
    // The policy: style-src is 'self', the page's own CSS and exactly the hashes of these styles; nothing looser.
    const csp = p.response.headers.get('content-security-policy') ?? '';
    const pageCss = stylesOf(p.html)[0];
    assert.ok(!generatedStyles(p.html).includes(pageCss), 'the first style is the page CSS');
    assert.equal(directive(csp, 'style-src'), `style-src 'self' ${[pageCss, ...styles].map((css) => `'${sha256(css)}'`).join(' ')}`, path);
    assert.ok(!/unsafe-inline|unsafe-hashes|strict-dynamic|nonce-/.test(csp), csp);
    // No script for it: script-src holds the hashes of the import map and of the modules the document names, nothing else.
    const scripts = [...p.html.matchAll(/<script type="module" src="[^"]+" integrity="([^"]+)"/g)].map((m) => m[1]);
    const importMap = /<script type="importmap">(.*?)<\/script>/s.exec(p.html)?.[1];
    const mapped = importMap ? Object.values(JSON.parse(importMap).integrity) : [];
    assert.deepEqual(directive(csp, 'script-src').split(' ').slice(1).sort(), [...new Set([...(importMap ? [sha256(importMap)] : []), ...scripts, ...mapped])].map((hash) => `'${hash}'`).sort(), path);
    assert.deepEqual(csp.split('; ').map((d) => d.split(' ')[0]), ['default-src', 'script-src', 'style-src', 'img-src', 'font-src', 'connect-src', 'base-uri', 'form-action', 'frame-ancestors', 'require-trusted-types-for', 'trusted-types'], path);
  }
  // The same styles and the same link for another session and another request: nothing of either is in them.
  const again = await page('/dom/ledger?x=1&y="><script>', { Cookie: 'other=1', Referer: 'https://evil.example/' });
  assert.deepEqual(generatedStyles(again.html), generatedStyles(pending.html));
  assert.deepEqual(linksOf(again.html), linksOf(pending.html));
  // A document with pending values: the link of the load in parts inside the view, the page's own after the context.
  assert.deepEqual(linksOf(pending.html), ['<div aria-live="polite"><a href="/dom/ledger?whole">Reload the page</a></div>', startAgain('/dom/ledger')]);
});

test('ADR-073 the mark: `whole` as a query entry answers whole (no pending zone, no refresh: no loop); any position', async () => {
  for (const query of ['whole', 'a=1&whole', 'whole&b=2']) {
    const { html } = await page(`/dom/ledger?${query}`);
    assert.ok(html.includes('total of the load') && html.includes('first row'), query);
    // 0.6.0 (ADR-078): every document has a <noscript> with a constant style; the refresh is what must not be there.
    assert.ok(!html.includes('http-equiv') && !html.includes('luxel-load'), query);
    assert.deepEqual(html.match(/<noscript>.*?<\/noscript>/g), [`<noscript><style>${NO_SCRIPT_STYLE}</style></noscript>`], query);
  }
});

test('ADR-073 follow-up: the page\'s own session, CSRF token and view token; in parts, not storable, no session cookie in any line', async () => {
  const p = await page();
  assert.ok(p.cookie && p.resume?.t && p.resume?.c, 'the document delivers the session and the page\'s tokens');
  const response = await followUp(p);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-luxel-parts'), '2');
  const body = await response.text();
  const lines = body.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[0].includes('settled') && !lines[0].includes('total of the load'), 'line 1: the settled state');
  assert.ok(body.includes('total of the load') && body.includes('first row'));
  const secret = p.cookie.split('=')[1];
  assert.ok(secret.length >= 16 && !body.includes(secret), 'the session cookie is in no line');
});

test('ADR-073 follow-up: refused without the session, with another session, without the CSRF token or with a foreign origin; nothing of the load leaves', async () => {
  const p = await page();
  const other = await page();
  const refusals = [
    ['no cookie', { Cookie: '' }, 401],
    ['another session', { Cookie: other.cookie }, 403],
    ['no CSRF token', { 'x-csrf-token': '' }, 403],
    ['a foreign origin', { Origin: 'https://evil.example' }, 403],
    ['a cross-site fetch', { 'Sec-Fetch-Site': 'cross-site' }, 403],
  ];
  for (const [name, headers, status] of refusals) {
    const response = await followUp(p, headers);
    const body = await response.text();
    assert.equal(response.status, status, name);
    assert.ok(!body.includes('settled') && !body.includes('total of the load'), name);
    assert.equal(response.headers.get('cache-control'), 'no-store', name);
  }
});

test('ADR-073 static public view: a load that gives a pending value does not start (a start code, not a request error)', async () => {
  const fixed = await build({ fixed: FIXED });
  try {
    const manifest = JSON.parse(readFileSync(join(fixed.dir, 'manifests', 'fixed.json'), 'utf8'));
    assert.ok(!manifest.events.some((event) => event.event === 'luxel.load'), 'a static view has no reserved read');
    const port = await freePort();
    const start = await run([HOST, join(fixed.dir, 'luxel.config.json')], { cwd: fixed.dir, timeout: 30_000, env: { ...hostEnv(), PORT: String(port) } });
    assert.equal(start.status, 1, start.stdout + start.stderr);
    assert.match(start.stdout + start.stderr, /not starting: LUXEL-S043 \(static-page-failed\)/);
  } finally {
    fixed.remove();
  }
});

test('ADR-073 a page without pending values: its manifest has none of the generated declarations (the bytes of a build without them)', async () => {
  const compiled = JSON.parse(readFileSync(join(app.dir, 'manifests', 'ledger.json'), 'utf8'));
  assert.ok(compiled.events.some((event) => event.event === 'luxel.load'), 'the compiled manifest declares the load again');
  const named = async (path) => {
    const { html } = await page(path);
    const url = /data-luxel-manifest="([^"]+)"/.exec(html)?.[1];
    return { url, body: await (await fetch(`${origin}${url}`)).text() };
  };
  const pending = await named('/dom/ledger');
  const whole = await named('/dom/ledger?whole');
  assert.notEqual(pending.url, whole.url);
  assert.ok(pending.body.includes('luxel.load') && pending.body.includes('luxel-load-status'));
  assert.ok(!whole.body.includes('luxel.load') && !whole.body.includes('luxel-load'), 'nothing of it in the manifest of the whole page');
  // Exactly the compiled manifest without the two zones and the event (the view has no other action or status zone,
  // so those two capabilities leave `requires` with them): what the compiler wrote before 0.4.0.
  const before = JSON.parse(pending.body);
  before.zones = before.zones.filter((zone) => !zone.zoneId.startsWith('luxel-load'));
  before.events = before.events.filter((event) => event.event !== 'luxel.load');
  before.requires = before.requires.filter((r) => r.name !== 'zone.action' && r.name !== 'zone.status');
  assert.equal(whole.body, JSON.stringify(before));
});
