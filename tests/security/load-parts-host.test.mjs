// ADR-073 (0.4.0) on a real luxel-host, without a browser: the document of a page whose load left values pending
// and the read that follows it, as the "Security review surface" of the ADR lists them.
//
//   cache          the document and the follow-up are not storable (no-store; the document varies by cookie)
//   request data   nothing of the request reaches the refresh address or the generated elements
//   the mark       `whole` alone, as a query entry, asks for the whole answer; nothing else does
//   follow-up      needs the page's session, its CSRF token and its view token; its lines never hold the
//                  session cookie; without the session it is refused and nothing of the load is sent
//   static view    a static public view whose load gives a pending value does not start (a start code)
//
// The gateway's side with stubbed hooks is tests/security/parts-guard.test.mjs (ADR-073 section).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { HOST, luxel, screenApp } from '../helpers/screen-app.mjs';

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
function build(screens) {
  const app = screenApp({ build: false });
  for (const [name, text] of Object.entries(screens)) writeFileSync(join(app.dir, 'src', 'screens', `${name}.screen.tsx`), text);
  const built = luxel(['build'], app.dir);
  assert.equal(built.status, 0, `${built.stdout}\n${built.stderr}`);
  return app;
}

let app;
let host;
let origin;
before(async () => {
  app = build({ ledger: LEDGER });
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  host = spawn(process.execPath, [HOST, join(app.dir, 'luxel.config.json')], { cwd: app.dir, env: { ...hostEnv(), PORT: String(port) }, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(`${origin}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('host did not start');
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

test('ADR-073 request data: nothing of the request reaches the refresh address or the generated elements', async () => {
  const hostile = ['next=//evil.example/', 'x="><script>alert(1)</script>', 'url=javascript:alert(1)', 'whole=1', 'WHOLE', 'wholesome', '%77hole'];
  for (const query of hostile) {
    const { response, html } = await page(`/dom/ledger?${query}`, { Referer: 'https://evil.example/"><meta>', 'X-Forwarded-Host': 'evil.example' });
    assert.equal(response.status, 200, query);
    const refreshes = html.match(/<noscript>.*?<\/noscript>/g) ?? [];
    assert.deepEqual(refreshes, ['<noscript><meta http-equiv="refresh" content="0;url=/dom/ledger?whole"></noscript>'], `${query}: one refresh, a route address and the mark`);
    assert.ok(html.includes('<button type="button" hidden data-zone="luxel-load"></button><div data-zone="luxel-load-status"></div></div>'), query);
    assert.ok(!html.includes('evil.example') && !html.includes('alert(1)'), query);
  }
});

test('ADR-073 the mark: `whole` as a query entry answers whole (no pending zone, no refresh: no loop); any position', async () => {
  for (const query of ['whole', 'a=1&whole', 'whole&b=2']) {
    const { html } = await page(`/dom/ledger?${query}`);
    assert.ok(html.includes('total of the load') && html.includes('first row'), query);
    assert.ok(!html.includes('noscript') && !html.includes('luxel-load'), query);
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
  const fixed = build({ fixed: FIXED });
  try {
    const manifest = JSON.parse(readFileSync(join(fixed.dir, 'manifests', 'fixed.json'), 'utf8'));
    assert.ok(!manifest.events.some((event) => event.event === 'luxel.load'), 'a static view has no reserved read');
    const port = await freePort();
    const run = spawnSync(process.execPath, [HOST, join(fixed.dir, 'luxel.config.json')], { cwd: fixed.dir, encoding: 'utf8', timeout: 30_000, env: { ...hostEnv(), PORT: String(port) } });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout + run.stderr, /not starting: LUXEL-S043 \(static-page-failed\)/);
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
