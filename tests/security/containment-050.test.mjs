// ADR-075 (graded containment, first delivery) together with what 0.5.0 added, on a real luxel-host without a
// browser: a view whose load leaves values pending (ADR-073: the document carries pending zones and the page's own
// "automatic read", the reserved read `luxel.load`, fills them) and reads that a page sends by itself (that read, and
// the read of a poll). What a browser does with the answers is tests/e2e/containment-050.spec.mjs; the runtime's
// queue of reads (ADR-071, amendment of 0.5.0) is packages/runtime/test/contained-reads.test.ts.
//
//   read-only   the document, the automatic read, a declared read and a poll's read answer as before; a write is
//               refused and its handler never runs; a release needs no restart
//   ceiling     the same, when a control list has been unreadable for LUXEL_CONTROL_STALE_MAX_MS (A2.1)
//   view        the document is refused; the automatic read of a document sent before the entry is refused and the
//               load does not run; after the release the same document's read fills the values
//   event       an entry on another event leaves the automatic read alone; an entry on the reserved read refuses
//               only that read (the page answered whole still shows the value: a limit, not a control)
//   in flight   an entry that lands while the automatic read's answer is being sent in parts stops the remaining
//               parts (`view`); `read-only` landing meanwhile stops nothing
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { noScriptStyle, PENDING_STYLE, PHASE_STYLE, startAgainMarkup } from '../../packages/gateway/dist/src/projector.js';
import { luxel, screenApp } from '../helpers/screen-app.mjs';

const TEXT = 'Esta acción no está disponible temporalmente.';
const REFUSAL = { e: 'CONTAINED', m: TEXT, r: 'retry' };
const POLL = 100;
const by = { actor: 'test-operator', ref: 'INC-050' };
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };

// The record of what ran on the server is a global of this process (the host runs in it): the screen's handlers
// and this file read the same object whatever the build does with the screen's imports.
const record = { loads: 0, totals: 0, slows: 0, looks: 0, ticks: 0, saves: 0, slowMs: 0 };
globalThis.__luxelC75 = record;

// `total` and `slow` are pending values of the load: the document is sent without them and the page's automatic
// read brings them, each in its own part. `refresh` is the read a poll sends; `save` is a write.
const LEDGER = `import { anyone, screen, text } from '@luxel-framework/server/screen';
import { Action, Status, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text(), total: text(), slow: text(), ticks: text(), note: text(), saved: text() } });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const record = (globalThis as unknown as { __luxelC75: Record<string, number> }).__luxelC75;
export default s.define({
  route: { pollMs: 1000 },
  subject: 'none',
  lockScope: 'view',
  load: s.load(anyone(), async (ctx) => {
    record.loads += 1;
    return ctx.snapshot(1, {
      line: 'settled',
      ticks: 'tick 0',
      note: 'none',
      saved: 'nothing saved',
      total: () => wait(20).then(() => {
        record.totals += 1;
        return 'total of the load';
      }),
      slow: () => wait(record.slowMs).then(() => {
        record.slows += 1;
        return 'slow value of the load';
      }),
    });
  }),
  events: {
    refresh: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => {
      record.ticks += 1;
      return ctx.update({ ticks: 'tick ' + record.ticks });
    }),
    look: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => {
      record.looks += 1;
      return ctx.update({ note: 'looked ' + record.looks });
    }),
    save: s.event({ policy: anyone(), target: 'own' }, async (_input, ctx) => {
      record.saves += 1;
      return ctx.update({ saved: 'saved ' + record.saves }).version(1 + record.saves);
    }),
  },
  view: ({ state, events }) => (
    <View title="Ledger" dataClass="public">
      <Text id="line" bind={state.line} />
      <Text id="total" bind={state.total} />
      <Text id="slow" bind={state.slow} />
      <Text id="ticks" bind={state.ticks} />
      <Text id="note" bind={state.note} />
      <Text id="saved" bind={state.saved} />
      <Action id="refresh" event={events.refresh} poll>Refresh</Action>
      <Action id="look" event={events.look} status="result">Look</Action>
      <Action id="save" event={events.save} status="result">Save</Action>
      <Status id="result" />
    </View>
  ),
});
`;

let app;
let bindings;
let manifest;
let host;
let origin;

before(async () => {
  app = screenApp({ build: false });
  writeFileSync(join(app.dir, 'src', 'screens', 'ledger.screen.tsx'), LEDGER);
  // The app's bindings gain a containment list and a revocation list whose reads a test can fail.
  appendFileSync(
    join(app.dir, 'server', 'bindings.mjs'),
    `
import { createMemoryContainmentList, createMemoryRevocationList } from '@luxel-framework/gateway';
export const control = { failContainment: false };
const memoryContainment = createMemoryContainmentList({ writable: false });
export const containment = { ...memoryContainment, read: () => (control.failContainment ? Promise.reject(new Error('the store is down')) : memoryContainment.read()) };
export const revocations = createMemoryRevocationList();
`,
  );
  const built = luxel(['build'], app.dir);
  assert.equal(built.status, 0, `${built.stdout}\n${built.stderr}`);
  bindings = await import(pathToFileURL(join(app.dir, 'server', 'bindings.mjs')).href);
  manifest = JSON.parse(readFileSync(join(app.dir, 'manifests', 'ledger.json'), 'utf8'));
  for (const [name, value] of Object.entries({ LUXEL_GATEWAY_LOG: '0', LUXEL_VIEW_KEYS: `c75:${randomBytes(32).toString('base64')}`, LUXEL_REVOCATION_POLL_MS: String(POLL), LUXEL_CONTROL_STALE_MAX_MS: '400' })) process.env[name] = value;
  delete process.env.LUXEL_ENV;
  host = await startHost(join(app.dir, 'luxel.config.json'), 0);
  origin = `http://127.0.0.1:${host.port}`;
});
after(async () => {
  await host?.close();
  app?.remove();
});

const polls = (times = 3) => new Promise((done) => setTimeout(done, POLL * times));
/** Every test starts and ends with an empty list, read by the host. */
async function clean() {
  bindings.control.failContainment = false;
  await bindings.containment.release('all', by);
  record.slowMs = 0;
  await polls();
}

/** The document, and what a browser would hold of it: the session cookie, the CSRF token, the view token, the version. */
async function page(path = '/dom/ledger', cookie) {
  const response = await fetch(`${origin}${path}`, { headers: cookie ? { Cookie: cookie } : {}, redirect: 'manual' });
  const html = await response.text();
  const resume = /<script type="application\/json" id="luxel-resume">([^<]*)<\/script>/.exec(html)?.[1];
  const set = (response.headers.getSetCookie?.() ?? []).map((value) => value.split(';')[0]).join('; ');
  return { status: response.status, html, cookie: set || cookie, csp: response.headers.get('content-security-policy'), type: response.headers.get('content-type'), resume: resume ? JSON.parse(resume) : undefined };
}
const indexOf = (name) => {
  const index = manifest.events.findIndex((event) => event.event === name);
  assert.ok(index >= 0, `the manifest declares ${name}`);
  return index;
};
/** One event of the page `p`, sent as its runtime would. `onLine(n)` is called as each line of the answer arrives. */
function send(p, body, onLine) {
  const url = new URL(`${origin}/_luxel/event`);
  return new Promise((resolve, reject) => {
    const r = request(
      { host: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Cookie: p.cookie, avt: p.resume.t, 'x-csrf-token': p.resume.c } },
      (res) => {
        let text = '';
        let seen = 0;
        res.on('data', (chunk) => {
          text += chunk;
          const whole = text.split('\n').length - 1;
          for (; seen < whole; seen += 1) onLine?.(seen);
        });
        res.on('end', () => {
          const lines = text.split('\n').filter(Boolean);
          let json = null;
          try {
            json = JSON.parse(lines.at(-1) ?? '');
          } catch {}
          resolve({ status: res.statusCode, text, lines, json, retryAfter: res.headers['retry-after'] });
        });
      },
    );
    r.on('error', reject);
    r.end(JSON.stringify(body));
  });
}
/** The automatic read: what the module `late` sends for a document with pending zones (the reserved read, no event id). */
const automatic = (p, onLine) => send(p, [PROTOCOL_VERSION, 'ledger', indexOf('luxel.load'), p.resume.v, []], onLine);
const look = (p) => send(p, [PROTOCOL_VERSION, 'ledger', indexOf('look'), p.resume.v, []]);
const tick = (p) => send(p, [PROTOCOL_VERSION, 'ledger', indexOf('refresh'), p.resume.v, []]);
const eventId = () => randomBytes(16).toString('base64url');
const save = (p, id = eventId()) => send(p, [PROTOCOL_VERSION, 'ledger', indexOf('save'), id, p.resume.v, []]);
const refused = (r, name) => {
  assert.equal(r.status, 403, `${name}: ${r.text}`);
  assert.deepEqual(r.json, REFUSAL, name);
  assert.equal(r.lines.length, 1, `${name}: nothing but the refusal`);
  assert.equal(r.retryAfter, undefined, `${name}: no Retry-After`);
};
/** A document or an answer with everything that changes per request masked (tokens, nonces, ids of 16 or more characters). */
const masked = (text) => text.replace(/[A-Za-z0-9_+/=.-]{16,}/g, '~');
const pending = (p, name) => {
  assert.equal(p.status, 200, name);
  assert.ok(p.html.includes('luxel-load'), `${name}: the document carries the pending zones' generated elements`);
  assert.ok(!p.html.includes('total of the load') && !p.html.includes('slow value of the load'), `${name}: the pending values are not in the document`);
};
const filled = (r, name) => {
  assert.equal(r.status, 200, `${name}: ${r.text}`);
  assert.ok(r.text.includes('total of the load') && r.text.includes('slow value of the load'), `${name}: both pending values arrive: ${r.text}`);
};

test('the fixture: the manifest declares the reserved read, the poll\'s read and one write; the document leaves two values pending', async () => {
  await clean();
  const declared = Object.fromEntries(manifest.events.map((event) => [event.event, event.read === true]));
  assert.deepEqual(declared, { 'refresh': true, 'look': true, 'save': false, 'luxel.load': true });
  const p = await page();
  pending(p, 'no entry');
  assert.match(p.csp, /style-src[^;]*'sha256-/, 'a document with pending values carries the style\'s hash (0.5.0)');
  filled(await automatic(p), 'no entry');
});

test('read-only with pending values: the document, the automatic read, a declared read and a poll\'s read answer as before; the write is refused and never runs; a release needs no restart', async () => {
  await clean();
  // A write first, with no entry: it runs (and moves the view's version, so every sample below is taken after it).
  const savedBefore = await save(await page());
  assert.equal(savedBefore.status, 200, savedBefore.text);
  const saves = record.saves;
  const before0 = await page();
  const readBefore = await automatic(before0);
  filled(readBefore, 'before the entry');
  const lookBefore = await look(before0);
  const tickBefore = await tick(before0);

  const change = await bindings.containment.contain({ level: 'read-only' }, by);
  await polls();
  // The document: byte for byte what it was, apart from what changes with every request.
  const p = await page();
  pending(p, 'read-only');
  assert.equal(masked(p.html), masked(before0.html), 'the document is the same');
  assert.equal(p.csp, before0.csp, 'and so is its Content-Security-Policy');
  // The automatic read is the reserved read: it continues (decision 13), with the same lines.
  const read = await automatic(p);
  filled(read, 'read-only');
  assert.equal(masked(read.text), masked(readBefore.text), 'the automatic read answers the same lines');
  // A document sent before the entry is not stranded either.
  filled(await automatic(before0), 'read-only, a document sent before the entry');
  // A person's read and a poll's read: as before.
  const looked = await look(p);
  assert.equal(looked.status, 200, looked.text);
  assert.equal(masked(looked.text).replace(/looked \d+/, 'looked n'), masked(lookBefore.text).replace(/looked \d+/, 'looked n'));
  const ticked = await tick(p);
  assert.equal(ticked.status, 200, ticked.text);
  assert.equal(masked(ticked.text).replace(/tick \d+/, 'tick n'), masked(tickBefore.text).replace(/tick \d+/, 'tick n'));
  // The write: refused, and its handler never ran.
  const id = eventId();
  refused(await save(p, id), 'the write under read-only');
  assert.equal(record.saves, saves, 'the write\'s handler did not run');

  await bindings.containment.release(change.entry, by);
  await polls();
  const again = await save(p, id);
  assert.equal(again.status, 200, `the same event id after the release: ${again.text}`);
  assert.equal(record.saves, saves + 1, 'it ran once');
});

test('the stale ceiling (A2.1) with pending values: past it the write is refused; the document, the automatic read and the poll\'s read continue; the first good read lifts it', async () => {
  await clean();
  const before0 = await page();
  const saves = record.saves;
  bindings.control.failContainment = true;
  // LUXEL_CONTROL_STALE_MAX_MS=400 and a poll every 100 ms: past the ceiling after six polls.
  await polls(8);
  const health = await (await fetch(`${origin}/healthz`)).json();
  assert.equal(health.controls, 'stale');
  const p = await page();
  pending(p, 'past the ceiling');
  assert.equal(masked(p.html), masked(before0.html));
  assert.equal(p.csp, before0.csp, 'the same Content-Security-Policy, the style\'s hash included');
  filled(await automatic(p), 'past the ceiling');
  assert.equal((await tick(p)).status, 200);
  assert.equal((await look(p)).status, 200);
  const id = eventId();
  refused(await save(p, id), 'the write past the ceiling');
  assert.equal(record.saves, saves);
  bindings.control.failContainment = false;
  await polls();
  assert.equal((await (await fetch(`${origin}/healthz`)).json()).controls, 'ok');
  assert.equal((await save(p, id)).status, 200);
  assert.equal(record.saves, saves + 1);
});

test('a `view` entry with pending values: the document is refused; the automatic read of a document sent before the entry is refused and the load does not run; after the release it fills the values', async () => {
  await clean();
  const open = await page();
  pending(open, 'before the entry');
  const change = await bindings.containment.contain({ level: 'view', view: 'ledger' }, by);
  await polls();
  const { loads, totals, slows } = record;
  const refusedPage = await page('/dom/ledger', open.cookie);
  assert.equal(refusedPage.status, 403);
  assert.equal(refusedPage.html, TEXT, 'the fixed text, and nothing else');
  assert.match(refusedPage.type, /^text\/plain/);
  const whole = await page('/dom/ledger?whole', open.cookie);
  assert.equal(whole.status, 403, 'the document asked whole is the same page: refused');
  assert.equal(whole.html, TEXT);
  // The page that was already open: its automatic read, its poll and its read are refused; nothing of the load is sent.
  refused(await automatic(open), 'the automatic read of a contained view');
  refused(await tick(open), 'the poll\'s read of a contained view');
  refused(await look(open), 'a read of a contained view');
  refused(await save(open), 'a write of a contained view');
  assert.deepEqual({ loads: record.loads, totals: record.totals, slows: record.slows }, { loads, totals, slows }, 'the load did not run, nor any pending value');

  await bindings.containment.release(change.entry, by);
  await polls();
  filled(await automatic(open), 'the same document after the release');
  pending(await page('/dom/ledger', open.cookie), 'after the release');
});

test('an `event` entry: on another event of the view the automatic read is not touched; on the reserved read only that read is refused, and the page answered whole still shows the values', async () => {
  await clean();
  const other = await bindings.containment.contain({ level: 'event', view: 'ledger', event: 'look' }, by);
  await polls();
  const p = await page();
  pending(p, 'another event contained');
  filled(await automatic(p), 'another event contained');
  assert.equal((await tick(p)).status, 200, 'the poll\'s read is another event');
  assert.equal((await save(p)).status, 200, 'so is the write');
  refused(await look(p), 'the contained read');
  await bindings.containment.release(other.entry, by);

  // The reserved read is an event of the manifest, so an operator can name it.
  await bindings.containment.contain({ level: 'event', view: 'ledger', event: 'luxel.load' }, by);
  await polls();
  const q = await page();
  pending(q, 'the reserved read contained: the document is still sent with its pending zones');
  const totals = record.totals;
  refused(await automatic(q), 'the automatic read, contained by name');
  assert.equal(record.totals, totals, 'no pending value was computed for it');
  assert.equal((await look(q)).status, 200, 'the view\'s other reads answer');
  // What it does not stop (a limit: the same data through another way): the document answered whole.
  const whole = await page('/dom/ledger?whole', q.cookie);
  assert.equal(whole.status, 200);
  assert.ok(whole.html.includes('total of the load'), 'the page answered whole carries the value');
});

test('in flight: a `view` entry that lands while the automatic read is being answered in parts stops the remaining parts; `read-only` landing meanwhile stops nothing', async () => {
  await clean();
  record.slowMs = 1500;
  // read-only lands after the first line: the read is a read, its parts continue.
  {
    const p = await page();
    let entry;
    const answer = await automatic(p, (line) => {
      if (line === 0) entry = bindings.containment.contain({ level: 'read-only' }, by);
    });
    filled(answer, 'read-only landed during the automatic read');
    assert.ok(entry, 'the entry was written while the answer was being sent');
    await bindings.containment.release((await entry).entry, by);
    await polls();
  }
  // A view entry lands after the first line: the slow value is never sent, the answer ends with the refusal.
  {
    const p = await page();
    let entry;
    const answer = await automatic(p, (line) => {
      if (line === 0) entry = bindings.containment.contain({ level: 'view', view: 'ledger' }, by);
    });
    assert.ok(entry, 'the entry was written while the answer was being sent');
    assert.equal(answer.status, 200, 'the answer had started');
    assert.ok(!answer.text.includes('slow value of the load'), `the part that was pending is not sent: ${answer.text}`);
    assert.deepEqual(answer.json, REFUSAL, 'the answer ends with the refusal');
  }
});

// 0.6.0: containment (ADR-075) and the link of a page whose runtime does not start (ADR-078) on the same document.
// Each was built without the other. The link and its two styles are on every document; an entry changes neither
// the document nor its policy; the contained write of that page is refused; a refused page carries no link.
test('containment and the page\'s own link on one document: the link, its styles and the exact `style-src` are the same with and without an entry; the page\'s write is refused; a contained page is the fixed plain text with no link; a release gives the document back', async () => {
  await clean();
  const sha256 = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
  const stylesOf = (html) => [...html.matchAll(/<style>([^<]*)<\/style>/g)].map((m) => m[1]);
  const linksOf = (html) => [...html.matchAll(/<div aria-live="polite"><a [^>]*>[^<]*<\/a><\/div>/g)].map((m) => m[0]);
  const own = startAgainMarkup('/dom/ledger', 'Reload the page');
  /** The document carries the page's own link once, the generated styles `styles` after the page's CSS, and a `style-src` of exactly those hashes. */
  const carriesTheLink = (p, styles, links, name) => {
    assert.equal(p.status, 200, name);
    assert.deepEqual(linksOf(p.html), links, name);
    assert.deepEqual(stylesOf(p.html).slice(1), styles, `${name}: the generated styles, in order, after the page's CSS`);
    assert.ok(p.html.includes(`<noscript><style>${styles.at(-1)}</style></noscript>`), `${name}: the last one inside <noscript>`);
    const styleSrc = p.csp.split('; ').find((directive) => directive.startsWith('style-src '));
    assert.equal(styleSrc, `style-src 'self' ${stylesOf(p.html).map(sha256).join(' ')}`, `${name}: exactly the hashes of the document's styles`);
    assert.ok(!/unsafe-inline|unsafe-hashes|nonce-/.test(p.csp), name);
  };
  const PENDING = [PENDING_STYLE, PHASE_STYLE, noScriptStyle(true)];
  const WHOLE = [PHASE_STYLE, noScriptStyle(false)];
  const BOTH_LINKS = ['<div aria-live="polite"><a href="/dom/ledger?whole">Reload the page</a></div>', own];

  // No entry.
  const before0 = await page();
  carriesTheLink(before0, PENDING, BOTH_LINKS, 'no entry, pending values');
  const whole0 = await page('/dom/ledger?whole', before0.cookie);
  carriesTheLink(whole0, WHOLE, [own], 'no entry, answered whole');

  // Read-only, and one event of the view: the same document and the same policy; the write of that page is refused.
  for (const [name, entry] of [['read-only', { level: 'read-only' }], ['the event save', { level: 'event', view: 'ledger', event: 'save' }]]) {
    const change = await bindings.containment.contain(entry, by);
    await polls();
    const p = await page('/dom/ledger', before0.cookie);
    carriesTheLink(p, PENDING, BOTH_LINKS, `${name}, pending values`);
    assert.equal(masked(p.html), masked(before0.html), `${name}: the document is the same`);
    assert.equal(p.csp, before0.csp, `${name}: and its policy`);
    const whole = await page('/dom/ledger?whole', before0.cookie);
    carriesTheLink(whole, WHOLE, [own], `${name}, answered whole`);
    assert.equal(whole.csp, whole0.csp, name);
    const saves = record.saves;
    refused(await save(p), `the write of the page that carries the link, under ${name}`);
    assert.equal(record.saves, saves, 'its handler did not run');
    filled(await automatic(p), `${name}: the pending values still arrive`);
    await bindings.containment.release(change.entry, by);
    await polls();
  }

  // The view contained: the page is the fixed sentence as plain text. Nothing of a document: no link, no style.
  const off = await bindings.containment.contain({ level: 'view', view: 'ledger' }, by);
  await polls();
  for (const path of ['/dom/ledger', '/dom/ledger?whole']) {
    const p = await page(path, before0.cookie);
    assert.equal(p.status, 403, path);
    assert.equal(p.type, 'text/plain; charset=utf-8', path);
    assert.equal(p.html, TEXT, `${path}: the address the link names answers the fixed sentence`);
    assert.deepEqual([linksOf(p.html), stylesOf(p.html)], [[], []], path);
  }
  await bindings.containment.release(off.entry, by);
  await polls();

  // Released: the document, its link and its policy are what they were, and the write runs.
  const after0 = await page('/dom/ledger', before0.cookie);
  carriesTheLink(after0, PENDING, BOTH_LINKS, 'after the release');
  assert.equal(masked(after0.html), masked(before0.html));
  assert.equal(after0.csp, before0.csp);
  assert.equal((await save(after0)).status, 200);
});
