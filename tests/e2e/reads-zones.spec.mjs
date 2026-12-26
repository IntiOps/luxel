// ADR-071, amendment (0.5.0), in a browser: a read of another zone does not abort the read in flight. One
// luxel-host serves a copy of the screen fixture app with two more screens. Nothing is held in the browser: the
// reads are slow on the server, and each handler records what became of its request, so the spec sees the
// network from the server's side and holds in every engine.
//
//   desk    a table with pages (a collection: the read `page` takes PAGE_MS), a control that opens a filter panel
//           (an action: another zone, a quick read), a read whose answer arrives in parts (`report`), and a load
//           with a pending value (ADR-073: the page's own follow-up read). `Log` shows the server's record.
//   watch   a view with a poll (`<Action poll>`, slow on the server) and a read of another zone.
//
//   unrelated   next page, then the filter control within 100 ms: both are applied, the table is on page 2,
//               the first request is not cancelled and the second is sent after its answer
//   same zone   page 2, then page 3: page 2 is superseded as before and its request is cancelled on the network
//   follow-up   a read pressed during the load's follow-up read: the load's pending zone is filled
//   parts       a read pressed while an answer in parts is still arriving: the late value arrives, then the read
//   poll        a read pressed while a poll's read is in flight: the poll is answered, then the read
//
// Written to run in every engine (playwright.engines.config.mjs): the origin comes from tls-front.mjs. The front
// offers HTTP/1.1 only, for the reason reads-cancel.spec.mjs gives (WebKit on Linux and an aborted HTTP/2 stream).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { HOST, luxel, screenApp } from '../helpers/screen-app.mjs';
import { port } from './ports.mjs';
import { originFor } from './tls-front.mjs';

const PORT = port(140);
const FRONT = port(139);
/** How long the server takes for a page of the table, for the load's pending value and for a late part. */
const PAGE_MS = 900;
const LOAD_MS = 1200;
const PART_MS = 900;
const POLL_MS = 700;
let app;
let front;
let host;

// The server's record, one entry per run of a slow handler: "<what>:ok" when its answer was still wanted when it
// was ready, "<what>:gone" when the browser had closed the request by then (ctx.signal, ADR-072). A quick read
// records "<what>" when it runs, so the order of the entries is the order the requests reached the handlers.
const DESK = `import { anyone, collection, local, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Status, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { table: text(), panel: text(), total: text(), report: text(), count: text(), log: text(), pages: collection({ key: 'id', fields: { label: text() } }) } });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const record: string[] = [];
let logs = 0;
export default s.define({
  subject: 'none',
  load: s.load(anyone(), async (ctx) =>
    ctx.snapshot(1, {
      table: 'page 1',
      panel: 'closed',
      report: 'none',
      count: 'none',
      log: '',
      pages: [{ id: 'p1', label: '1' }, { id: 'p2', label: '2' }, { id: 'p3', label: '3' }],
      total: () => wait(${LOAD_MS}).then(() => 'total of the load'),
    })),
  events: {
    page: s.event({ policy: anyone({ effect: 'read' }), param: local() }, async (_input, ctx) => {
      await wait(${PAGE_MS});
      record.push(ctx.param + (ctx.signal.aborted ? ':gone' : ':ok'));
      return ctx.update({ table: 'page ' + ctx.param.slice(1) });
    }),
    filters: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => {
      record.push('filters');
      return ctx.update({ panel: 'filters open' });
    }),
    report: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => {
      record.push('report');
      return ctx.update({ report: 'report ready', count: wait(${PART_MS}).then(() => '12 lines') });
    }),
    log: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => ctx.update({ log: ['read' + (logs += 1), ...record].join(' ') })),
  },
  view: ({ state, events }) => (
    <View title="Desk" dataClass="public">
      <Text id="table" bind={state.table} />
      <Text id="panel" bind={state.panel} />
      <Text id="total" bind={state.total} />
      <Text id="report" bind={state.report} />
      <Text id="count" bind={state.count} />
      <Text id="log" bind={state.log} />
      <Collection bind={state.pages} maxItems={5} label="Pages" className="pager">
        {(p) => <Action event={events.page} param={p.id} status="result">{p.label}</Action>}
      </Collection>
      <Action id="open-filters" event={events.filters} status="result" busyLabel="Opening…">Filters</Action>
      <Action id="run-report" event={events.report} status="result">Report</Action>
      <Action id="show-log" event={events.log}>Log</Action>
      <Status id="result" />
    </View>
  ),
});
`;
const WATCH = `import { anyone, screen, text } from '@luxel-framework/server/screen';
import { Action, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { ticks: text(), note: text(), log: text() } });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const record: string[] = [];
let logs = 0;
let ticks = 0;
export default s.define({
  route: { pollMs: 1000 },
  subject: 'none',
  load: s.load(anyone(), async (ctx) => ctx.snapshot(1, { ticks: 'tick 0', note: 'none', log: '' })),
  events: {
    refresh: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => {
      ticks += 1;
      const n = ticks;
      await wait(${POLL_MS});
      record.push('tick' + n + (ctx.signal.aborted ? ':gone' : ':ok'));
      return ctx.update({ ticks: 'tick ' + n });
    }),
    note: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => {
      record.push('note');
      return ctx.update({ note: 'noted after tick ' + ticks });
    }),
    log: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => ctx.update({ log: ['read' + (logs += 1), ...record].join(' ') })),
  },
  view: ({ state, events }) => (
    <View title="Watch" dataClass="public">
      <Text id="ticks" bind={state.ticks} />
      <Text id="note" bind={state.note} />
      <Text id="log" bind={state.log} />
      <Action id="refresh" event={events.refresh} poll>Refresh</Action>
      <Action id="add-note" event={events.note}>Note</Action>
      <Action id="show-log" event={events.log}>Log</Action>
    </View>
  ),
});
`;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browserName }) => {
  app = screenApp({ build: false });
  writeFileSync(join(app.dir, 'src', 'screens', 'desk.screen.tsx'), DESK);
  writeFileSync(join(app.dir, 'src', 'screens', 'watch.screen.tsx'), WATCH);
  const built = luxel(['build'], app.dir);
  if (built.status !== 0) throw new Error(`luxel build failed:\n${built.stdout}\n${built.stderr}`);
  const { LUXEL_ENV: _unset, ...env } = process.env;
  host = spawn(process.execPath, [HOST, join(app.dir, 'luxel.config.json')], {
    cwd: app.dir,
    env: { ...env, PORT: String(PORT), LUXEL_VIEW_KEYS: `zones:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  let up = false;
  for (let i = 0; i < 300 && !up; i += 1) {
    try {
      up = (await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok;
    } catch {}
    if (!up) await new Promise((r) => setTimeout(r, 100));
  }
  if (!up) throw new Error('host did not start');
  front = await originFor(browserName, PORT, FRONT, 'h1');
});

test.afterAll(() => {
  front?.stop();
  host?.kill();
  app?.remove();
});

const isEvent = (url) => new URL(url).pathname === '/_luxel/event';

/** A page of the app. `events`: its event requests, each with when it was sent and when its answer ended (ms). */
async function open(browser, path, { mounted = true } = {}) {
  const context = await browser.newContext({ ...front.contextOptions });
  const page = await context.newPage();
  const events = [];
  page.on('request', (request) => {
    if (isEvent(request.url())) events.push({ request, sent: Date.now(), ended: null, failed: false });
  });
  const end = (failed) => (request) => {
    const entry = events.find((e) => e.request === request);
    if (entry) Object.assign(entry, { ended: Date.now(), failed });
  };
  page.on('requestfinished', end(false));
  page.on('requestfailed', end(true));
  await page.goto(`${front.origin}${path}`);
  if (mounted) await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  const zone = (id) => page.locator(`[data-zone="${id}"]:not([data-key])`);
  const button = (name) => page.getByRole('button', { name, exact: true });
  /**
   * The server's record, read with one more read. Its first word changes with every such read, so the text
   * always changes when the answer is applied. If a read is in flight this one waits for it, like any read.
   */
  const log = async () => {
    const shown = await zone('log').textContent();
    await button('Log').click();
    await expect(zone('log')).not.toHaveText(shown);
    return (await zone('log').textContent()).split(' ').slice(1);
  };
  return { page, context, events, zone, button, log, pager: page.getByRole('group', { name: 'Pages' }) };
}

/** The desk once its load's follow-up read has ended, so that nothing is in flight. */
async function desk(browser) {
  const d = await open(browser, '/dom/desk');
  await expect(d.zone('total')).toHaveText('total of the load');
  await expect(d.page.locator('[aria-busy="true"]')).toHaveCount(0);
  d.events.length = 0;
  return d;
}

test('unrelated reads: next page, then the filter control within 100 ms: both are applied and the table is on page 2', async ({ browser }) => {
  const d = await desk(browser);
  const before = (await d.log()).length;
  d.events.length = 0;
  // Two presses 60 ms apart, made by the page itself so that no test round trip is between them.
  await d.page.evaluate(() => {
    const press = (name) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === name).click();
    press('2');
    setTimeout(() => press('Filters'), 60);
  });
  // While the page read is in flight: its collection is busy, the waiting control is not, nothing is disabled,
  // and the panel has not changed (the second read waits; it was not sent ahead of the first).
  await expect(d.pager).toHaveAttribute('aria-busy', 'true');
  await d.page.waitForTimeout(200);
  await expect(d.pager).toHaveAttribute('aria-busy', 'true');
  await expect(d.zone('panel')).toHaveText('closed');
  await expect(d.page.locator('button:disabled')).toHaveCount(0);
  expect(d.events, 'one request in flight; the second read waits').toHaveLength(1);
  // Both answers are applied: the page change is not lost.
  await expect(d.zone('table')).toHaveText('page 2');
  await expect(d.zone('panel')).toHaveText('filters open');
  await expect(d.page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(d.events).toHaveLength(2);
  expect(d.events.map((e) => e.failed), 'no request was aborted').toEqual([false, false]);
  expect(d.events[1].sent, 'the second read is sent when the first has settled').toBeGreaterThanOrEqual(d.events[0].sent + PAGE_MS - 100);
  // The server's side: page 2 was answered while its request was still open, then the filters ran.
  expect((await d.log()).slice(before)).toEqual(['p2:ok', 'filters']);
  await d.context.close();
});

test('the same zone: page 2, then page 3: page 2 is superseded as before, and its request is cancelled on the network', async ({ browser }) => {
  const d = await desk(browser);
  const before = (await d.log()).length;
  d.events.length = 0;
  await d.button('2').click();
  await expect(d.pager).toHaveAttribute('aria-busy', 'true');
  await d.button('3').click();
  expect(d.events, 'the newer read of the zone is sent at once').toHaveLength(2);
  await expect(d.zone('table')).toHaveText('page 3');
  // Page 2 is never shown, and the list of pages is no longer busy.
  await d.page.waitForTimeout(PAGE_MS);
  await expect(d.zone('table')).toHaveText('page 3');
  await expect(d.page.locator('[aria-busy="true"]')).toHaveCount(0);
  // The server saw page 2's request closed before its answer was ready; page 3's was open.
  expect((await d.log()).slice(before)).toEqual(['p2:gone', 'p3:ok']);
  await d.context.close();
});

test('the load in parts: a read pressed during the follow-up read waits for it; the load\'s pending zone is filled', async ({ browser }) => {
  const d = await open(browser, '/dom/desk');
  // The follow-up's first line was applied: the pending zone is busy. A person presses a control now.
  await expect(d.zone('total')).toHaveAttribute('aria-busy', 'true');
  await d.button('Filters').click();
  await d.page.waitForTimeout(150);
  await expect(d.zone('panel')).toHaveText('closed');
  expect(d.events, 'only the follow-up is in flight').toHaveLength(1);
  // The load's value arrives (it was emptied and left empty until 0.4.1), and then the person's read is applied.
  await expect(d.zone('total')).toHaveText('total of the load');
  await expect(d.zone('panel')).toHaveText('filters open');
  await expect(d.page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(d.page.locator('[data-zone="luxel-load-status"]')).toBeEmpty();
  expect(d.events.map((e) => e.failed)).toEqual([false, false]);
  await d.context.close();
});

test('an answer in parts: a read pressed while a part is still arriving waits; the late value arrives, then the read', async ({ browser }) => {
  const d = await desk(browser);
  await d.button('Report').click();
  await expect(d.zone('report')).toHaveText('report ready');
  await expect(d.zone('count')).toHaveAttribute('aria-busy', 'true');
  await d.button('Filters').click();
  await d.page.waitForTimeout(150);
  await expect(d.zone('panel')).toHaveText('closed');
  await expect(d.zone('count')).toHaveAttribute('aria-busy', 'true');
  expect(d.events).toHaveLength(1);
  await expect(d.zone('count')).toHaveText('12 lines');
  await expect(d.zone('panel')).toHaveText('filters open');
  await expect(d.zone('report')).toHaveText('report ready');
  await expect(d.page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(d.events.map((e) => e.failed)).toEqual([false, false]);
  // The same zone again while its parts arrive still supersedes (ADR-072 decision 10): covered by parts.spec.mjs.
  await d.context.close();
});

test('a poll: a read pressed while the poll\'s read is in flight waits for it; the poll is answered, then the read', async ({ browser }) => {
  const w = await open(browser, '/dom/watch');
  // The first poll is sent one interval after the page starts; press the other control while it is in flight.
  await expect.poll(() => w.events.length, { intervals: [25], timeout: 5000 }).toBe(1);
  await w.button('Note').click();
  await expect(w.zone('ticks')).toHaveText('tick 1');
  await expect(w.zone('note')).toHaveText('noted after tick 1');
  expect(w.events[0].failed, 'the poll\'s request was not aborted').toBe(false);
  // A poll may be in flight: the Log read then waits for it, like any read of another zone.
  const record = await w.log();
  // The server's record starts with the poll answered while its request was open, then the note.
  expect(record.slice(0, 2)).toEqual(['tick1:ok', 'note']);
  expect(record.filter((entry) => entry.endsWith(':gone')), 'no poll was cancelled').toEqual([]);
  await w.context.close();
});
