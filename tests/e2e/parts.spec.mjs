// ADR-072 (0.3.0), in a browser: a read whose answer arrives in parts, on one luxel-host serving a copy of the
// screen fixture app with one more screen. Its read gives `ctx.update` two values that are still pending.
//
//   settled first   the settled value is painted while the pending zones are empty and busy; each pending value is
//                   painted when it arrives; ONE request, one response (application/x-ndjson)
//   accessibility   a pending text is aria-busy and a polite live region, a pending collection is aria-busy, the
//                   sender is busy until the last part; nothing stays busy afterwards
//   failed part     the settled value stays, the failure message is shown in the status zone (a live region), the pending zone is emptied
//                   and is not busy
//   write           a write pressed while a part is pending is sent at once and applied; the read is asked again
//                   afterwards and its pending zones end filled (prototype defect (a))
//   other zone      a read of another zone waits for the parts still arriving, then it is applied (0.5.0)
//   same read       the same read again is dropped while its parts arrive; every part is painted once
//   operator        the page records the User Timing measure "luxel-parts"
//   LUXEL_PARTS=0   the same press answers whole (one JSON body), as 0.2.3
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { HOST, luxel, screenApp } from '../helpers/screen-app.mjs';
import { port } from './ports.mjs';

const PORT = port(150);
const PORT_WHOLE = port(149);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DELAY = 700;
let app;
const hosts = [];

// `total` arrives after DELAY, `rows` after twice that. `reads` counts the runs of the handler: a read is asked
// again after a write, so the handler is idempotent (it shows what it is asked for; the count is only evidence).
const BOARD = `import { anyone, collection, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Status, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text(), total: text(), saved: text(), rows: collection({ key: 'id', fields: { label: text() } }) } });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let reads = 0;
let saves = 0;
export default s.define({
  subject: 'none',
  lockScope: 'view',
  load: s.load(anyone(), async (ctx) => ctx.snapshot(1, { line: 'loaded', total: 'none yet', saved: 'never', rows: [] })),
  events: {
    refresh: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => {
      reads += 1;
      const n = reads;
      return ctx.update({
        line: 'settled ' + n,
        total: wait(${DELAY}).then(() => 'total of read ' + n),
        rows: wait(${DELAY * 2}).then(() => [{ id: 'r1', label: 'row of read ' + n }]),
      });
    }),
    quick: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => ctx.update({ line: 'quick', total: 'quick total' })),
    broken: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) =>
      ctx.update({ line: 'settled before a failure', total: wait(300).then(() => { throw new Error('source down'); }) })),
    save: s.event({ policy: anyone({ effect: 'write' }), target: 'own' }, async (_input, ctx) => {
      saves += 1;
      return ctx.update({ saved: 'saved ' + saves });
    }),
  },
  view: ({ state, events }) => (
    <View title="Board" dataClass="public">
      <Text id="line" bind={state.line} />
      <Text id="total" bind={state.total} />
      <Text id="saved" bind={state.saved} />
      <Collection bind={state.rows} maxItems={5} label="Rows">
        {(row) => <Text>{row.label}</Text>}
      </Collection>
      <Action id="refresh" event={events.refresh} status="result" busyLabel="Refreshing…">Refresh</Action>
      <Action id="quick" event={events.quick} status="result">Quick</Action>
      <Action id="broken" event={events.broken} status="result">Broken</Action>
      <Action id="save" event={events.save} status="result">Save</Action>
      <Status id="result" />
    </View>
  ),
});
`;

async function start(listen, extra = {}) {
  const { LUXEL_ENV: _unset, ...env } = process.env;
  hosts.push(
    spawn(process.execPath, [HOST, join(app.dir, 'luxel.config.json')], {
      cwd: app.dir,
      env: { ...env, PORT: String(listen), LUXEL_VIEW_KEYS: `parts:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', ...extra },
      stdio: ['ignore', 'ignore', 'inherit'],
    }),
  );
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${listen}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('host did not start');
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  app = screenApp({ build: false });
  writeFileSync(join(app.dir, 'src', 'screens', 'board.screen.tsx'), BOARD);
  const built = luxel(['build'], app.dir);
  if (built.status !== 0) throw new Error(`luxel build failed:\n${built.stdout}\n${built.stderr}`);
  await start(PORT);
  await start(PORT_WHOLE, { LUXEL_PARTS: '0' });
});

test.afterAll(() => {
  for (const host of hosts) host.kill();
  app?.remove();
});

/** The board, mounted, with its event requests and their responses recorded. */
async function board(browser, origin = ORIGIN) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const sent = [];
  const answered = [];
  const isEvent = (url) => new URL(url).pathname === '/_luxel/event';
  page.on('request', (request) => {
    if (isEvent(request.url())) sent.push(request);
  });
  page.on('response', (response) => {
    if (isEvent(response.url())) answered.push(response);
  });
  await page.goto(`${origin}/dom/board`);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  const zone = (id) => page.locator(`[data-zone="${id}"]:not([data-key])`);
  const button = (name) => page.getByRole('button', { name });
  return { page, context, sent, answered, zone, button, list: page.getByRole('group', { name: 'Rows' }) };
}

test('settled first: the settled value is painted while the pending zones are empty and busy; one request', async ({ browser }) => {
  const b = await board(browser);
  await expect(b.zone('total')).toHaveText('none yet');
  const pressed = Date.now();
  await b.button('Refresh').click();
  await expect(b.zone('line')).toHaveText('settled 1');
  const settledAt = Date.now() - pressed;
  // Pending: empty, busy, a polite live region; the sender is busy and still enabled; the list is busy.
  await expect(b.zone('total')).toHaveText('');
  await expect(b.zone('total')).toHaveAttribute('aria-busy', 'true');
  await expect(b.zone('total')).toHaveAttribute('aria-live', 'polite');
  await expect(b.list).toHaveAttribute('aria-busy', 'true');
  await expect(b.page.locator('[data-zone="refresh"]')).toHaveAttribute('aria-busy', 'true');
  await expect(b.zone('line')).not.toHaveAttribute('aria-busy', 'true');
  expect(await b.zone('line').getAttribute('aria-live'), 'a zone that was never pending is not made a live region').toBeNull();
  // The first part arrives; the second is still pending.
  await expect(b.zone('total')).toHaveText('total of read 1');
  const totalAt = Date.now() - pressed;
  await expect(b.zone('total')).not.toHaveAttribute('aria-busy', 'true');
  await expect(b.list).toHaveAttribute('aria-busy', 'true');
  await expect(b.list.getByText('row of read 1')).toHaveCount(0);
  await expect(b.page.locator('[data-zone="refresh"]')).toHaveAttribute('aria-busy', 'true');
  // The last part: nothing is busy any more.
  await expect(b.list.getByText('row of read 1')).toBeVisible();
  const rowsAt = Date.now() - pressed;
  await expect(b.list).not.toHaveAttribute('aria-busy', 'true');
  await expect(b.page.locator('[data-zone="refresh"]')).not.toHaveAttribute('aria-busy', 'true');
  await expect(b.page.locator('[aria-busy="true"]')).toHaveCount(0);
  // The live region lasted for the paint that brought the value (announced), and is still there until the zone is painted again.
  await expect(b.zone('total')).toHaveAttribute('aria-live', 'polite');
  expect(settledAt, `the settled value did not wait for the pending ones (${settledAt} ms)`).toBeLessThan(DELAY);
  expect(totalAt).toBeGreaterThanOrEqual(DELAY - 50);
  expect(rowsAt).toBeGreaterThanOrEqual(DELAY * 2 - 50);
  // One request, one response, in parts, not compressed.
  expect(b.sent.length).toBe(1);
  const headers = b.answered[0].headers();
  expect(headers['content-type']).toMatch(/^application\/x-ndjson/);
  expect(headers['x-luxel-parts']).toBe('2');
  expect(headers['content-encoding']).toBeUndefined();
  // The operator's measure: first line to last line, as this page received them.
  const measures = await b.page.evaluate(() => performance.getEntriesByName('luxel-parts').map((entry) => entry.duration));
  expect(measures.length).toBe(1);
  expect(measures[0]).toBeGreaterThanOrEqual(DELAY);
  console.log(`parts e2e: settled ${settledAt} ms, first part ${totalAt} ms, last part ${rowsAt} ms, measure ${Math.round(measures[0])} ms`);
  await b.context.close();
});

test('a part that fails: the settled value stays, the failure is announced, the pending zone is emptied and not busy', async ({ browser }) => {
  const b = await board(browser);
  await b.button('Broken').click();
  await expect(b.zone('line')).toHaveText('settled before a failure');
  await expect(b.zone('total')).toHaveAttribute('aria-busy', 'true');
  // The message of a failed event, as a handler that throws shows today (the gateway's fixed INTERNAL text).
  await expect(b.zone('result')).toHaveText('Error interno.');
  await expect(b.zone('result')).toHaveAttribute('aria-live', 'polite');
  await expect(b.zone('total')).toHaveText('');
  await expect(b.page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(b.zone('line')).toHaveText('settled before a failure');
  await b.context.close();
});

test('a write pressed while a part is pending is applied at once, and the read is asked again afterwards', async ({ browser }) => {
  const b = await board(browser);
  await b.button('Refresh').click();
  await expect(b.zone('total')).toHaveAttribute('aria-busy', 'true');
  await b.button('Save').click();
  await expect(b.zone('saved')).toHaveText(/^saved \d+$/);
  // The read is asked again (a second read request after the write) and its pending zones end filled.
  await expect(b.zone('total')).toHaveText(/^total of read \d+$/);
  await expect(b.list.getByText(/^row of read \d+$/)).toBeVisible();
  await expect(b.page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(b.sent.length, 'read, write, read again').toBe(3);
  const first = /settled (\d+)/.exec((await b.zone('line').textContent()) ?? '')?.[1];
  expect(await b.zone('total').textContent(), 'the values shown are of the read asked again, not of the superseded one').toBe(`total of read ${first}`);
  await b.context.close();
});

test('a read of another zone waits for the parts still arriving: every part is painted, then that read is applied (ADR-071 amendment, 0.5.0)', async ({ browser }) => {
  const b = await board(browser);
  await b.button('Refresh').click();
  await expect(b.zone('total')).toHaveAttribute('aria-busy', 'true');
  await b.button('Quick').click();
  // Nothing of the read in parts is closed or emptied: its parts arrive.
  await expect(b.zone('total')).toHaveText(/^total of read \d+$/);
  await expect(b.list.getByText(/row of read/)).toHaveCount(1);
  // Then the read that waited is sent and applied: it sets the line and the total.
  await expect(b.zone('line')).toHaveText('quick');
  await expect(b.zone('total')).toHaveText('quick total');
  // A zone that is no longer pending does not stay a live region (review finding 7).
  expect(await b.zone('total').getAttribute('aria-live')).toBeNull();
  await expect(b.list.getByText(/row of read/)).toHaveCount(1);
  await expect(b.page.locator('[aria-busy="true"]')).toHaveCount(0);
  await b.context.close();
});

test('the same read again is dropped while its parts arrive: the answer in flight is kept and every part is painted', async ({ browser }) => {
  const b = await board(browser);
  await b.button('Refresh').click();
  await expect(b.zone('total')).toHaveAttribute('aria-busy', 'true');
  const line = await b.zone('line').textContent();
  // The same control again asks what the read in flight already asks (ADR-071 decision 3; ADR-072 decision 10).
  await b.button('Refresh').click();
  await expect(b.zone('total')).toHaveText(line.replace('settled', 'total of read'));
  await expect(b.list.getByText(line.replace('settled', 'row of read'))).toHaveCount(1);
  await expect(b.zone('line')).toHaveText(line);
  await expect(b.page.locator('[aria-busy="true"]')).toHaveCount(0);
  await b.context.close();
});

test('LUXEL_PARTS=0: the same press answers whole, one JSON body, as 0.2.3', async ({ browser }) => {
  const b = await board(browser, `http://127.0.0.1:${PORT_WHOLE}`);
  const pressed = Date.now();
  await b.button('Refresh').click();
  await expect(b.zone('line')).toHaveText(/^settled \d+$/);
  expect(Date.now() - pressed).toBeGreaterThanOrEqual(DELAY * 2 - 50);
  await expect(b.zone('total')).toHaveText(/^total of read \d+$/);
  await expect(b.list.getByText(/^row of read \d+$/)).toBeVisible();
  expect(b.answered[0].headers()['content-type']).toMatch(/^application\/json/);
  expect(b.answered[0].headers()['x-luxel-parts']).toBeUndefined();
  await b.context.close();
});
