// ADR-073 (0.4.0), in a browser: a load whose values are pending. One luxel-host serves a copy of the screen
// fixture app with three more screens: `ledger` (its load gives two pending values, as functions), `faulty` (a
// pending value of its load fails) and `plain` (a load without pending values: the control).
//
//   document        the page arrives whole with the settled values; a pending zone is empty and carries no mark;
//                   the document has the generated button and status element, the module `late` and the refresh
//   follow-up       ONE event request, sent by the page itself, answered in parts: the pending values are painted
//                   as they arrive; busy and live-region attributes as ADR-072; nothing stays busy
//   failed          a pending value that fails: an alert at the end of the view, the settled values stay, the
//                   pending zone is empty and not busy (ADR-073 amendment A2)
//   write           a write pressed after the follow-up's first line: applied at once, the follow-up asked again
//   read            a person's read waits for the follow-up: the pending zones are filled, then the read is applied
//                   (until 0.4.1 it superseded the follow-up and the zones stayed empty; ADR-071 amendment, 0.5.0)
//   no JavaScript   one refresh to the same page with the mark `?whole`: complete, no pending zone, no second
//                   refresh; with JavaScript the refresh is ignored
//   whole           `?whole` and LUXEL_PARTS=0 answer the document whole: no button, no module, no refresh
//   start again     (ADR-078, 0.6.0) every document also carries one link to its own address for a start that
//                   fails: never seen on a page that starts, however slow its load; with the core module missing
//                   the page shows ONE link after the delay, to its own address, and the link to `?whole` yields;
//                   without JavaScript it is not rendered
//   budget          a page whose jsBudgetKiB has no room for the module `late` is answered whole (amendment A1)
//   control         a page whose load has no pending value carries none of it and sends no request
//
// Written to run in every engine (playwright.engines.config.mjs): the origin comes from tls-front.mjs.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { HOST, luxel, screenApp } from '../helpers/screen-app.mjs';
import { port } from './ports.mjs';
import { originFor } from './tls-front.mjs';

const PORT = port(147);
const PORT_WHOLE = port(146);
const FRONT = port(145);
const FRONT_WHOLE = port(144);
const PORT_TIGHT = port(143);
const FRONT_TIGHT = port(142);
const DELAY = 700;
let app;
let tight;
let front;
let frontWhole;
let frontTight;
const hosts = [];

// `total` arrives after DELAY, `rows` after twice that. The load runs once for the document and once for the
// follow-up (and again for a write's version): it shows what is stored (`saves`), so a follow-up asked again
// after a write repeats the write's value.
const screenFile = (total) => `import { anyone, collection, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Status, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text(), total: text(), saved: text(), rows: collection({ key: 'id', fields: { label: text() } }) } });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let saves = 0;
export default s.define({
  subject: 'none',
  lockScope: 'view',
  load: s.load(anyone(), async (ctx) =>
    ctx.snapshot(1, {
      line: 'settled',
      saved: saves ? 'saved ' + saves : 'never',
      total: ${total},
      rows: () => wait(${DELAY * 2}).then(() => [{ id: 'r1', label: 'first row' }]),
    })),
  events: {
    quick: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => ctx.update({ line: 'quick' })),
    save: s.event({ policy: anyone({ effect: 'write' }), target: 'own' }, async (_input, ctx) => {
      saves += 1;
      return ctx.update({ saved: 'saved ' + saves });
    }),
  },
  view: ({ state, events }) => (
    <View title="Ledger" dataClass="public">
      <Text id="line" bind={state.line} />
      <Text id="total" bind={state.total} />
      <Text id="saved" bind={state.saved} />
      <Collection bind={state.rows} maxItems={5} label="Rows">
        {(row) => <Text>{row.label}</Text>}
      </Collection>
      <Action id="quick" event={events.quick} status="result">Quick</Action>
      <Action id="save" event={events.save} status="result">Save</Action>
      <Status id="result" />
    </View>
  ),
});
`;
const LEDGER = screenFile(`() => wait(${DELAY}).then(() => 'total of the load')`);
// Amendment 4: a value slower than the 8 s after which a page whose read was never sent shows its link (and
// inside the limit of one part, 10 s).
const SLOW_MS = 9000;
const SLOW = screenFile(`() => wait(${SLOW_MS}).then(() => 'slow total')`);
const FAULTY = screenFile(`() => wait(300).then(() => { throw new Error('source down'); })`);
const REDUCED_MOTION_RESET = '@media (prefers-reduced-motion: reduce) { * { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; } }';
const PLAIN = `import { anyone, screen, text } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text() } });
export default s.define({
  subject: 'none',
  load: s.load(anyone(), async (ctx) => ctx.snapshot(1, { line: 'settled' })),
  events: {},
  view: ({ state }) => (
    <View title="Plain" dataClass="public">
      <Text id="line" bind={state.line} />
    </View>
  ),
});
`;

async function start(listen, extra = {}, from = app) {
  const { LUXEL_ENV: _unset, ...env } = process.env;
  hosts.push(
    spawn(process.execPath, [HOST, join(from.dir, 'luxel.config.json')], {
      cwd: from.dir,
      env: { ...env, PORT: String(listen), LUXEL_VIEW_KEYS: `load:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', ...extra },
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

/** A copy of the fixture app with the three screens, built. `budget`: its `policies.jsBudgetKiB` (KiB). */
function build(budget) {
  const copy = screenApp({ build: false });
  for (const [name, text] of [['ledger', LEDGER], ['second', LEDGER.replace('title="Ledger"', 'title="Second"')], ['faulty', FAULTY], ['slow', SLOW], ['plain', PLAIN]]) writeFileSync(join(copy.dir, 'src', 'screens', `${name}.screen.tsx`), text);
  // A composite page: two views, each with pending values of its own load (decision 10).
  {
    const file = join(copy.dir, 'luxel.config.ts');
    const config = readFileSync(file, 'utf8');
    if (!config.includes('  variants: {')) throw new Error('the fixture app has no variants');
    writeFileSync(file, config.replace('  variants: {', "  pages: { both: { title: 'Both', contexts: ['ledger', 'second'], loginView: 'login' } },\n  variants: {"));
  }
  // The reset many apps carry for people who ask for less motion. It must not end the delay of the link.
  {
    const file = join(copy.dir, 'src', 'styles.css');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n${REDUCED_MOTION_RESET}\n`);
  }
  if (budget !== undefined) {
    const file = join(copy.dir, 'luxel.config.ts');
    const config = readFileSync(file, 'utf8');
    if (!/jsBudgetKiB: [0-9.]+,/.test(config)) throw new Error('the fixture app has no jsBudgetKiB');
    writeFileSync(file, config.replace(/jsBudgetKiB: [0-9.]+,/, `jsBudgetKiB: ${budget},`));
  }
  const built = luxel(['build'], copy.dir);
  if (built.status !== 0) throw new Error(`luxel build failed:\n${built.stdout}\n${built.stderr}`);
  return copy;
}

test.beforeAll(async ({ browserName }) => {
  app = build();
  // The same app with the budget the starter had before 0.4.0: core + collection fit, the module `late` does not.
  tight = build(9);
  await start(PORT);
  await start(PORT_WHOLE, { LUXEL_PARTS: '0' });
  await start(PORT_TIGHT, {}, tight);
  front = await originFor(browserName, PORT, FRONT);
  frontWhole = await originFor(browserName, PORT_WHOLE, FRONT_WHOLE);
  frontTight = await originFor(browserName, PORT_TIGHT, FRONT_TIGHT);
});

test.afterAll(() => {
  front?.stop();
  frontWhole?.stop();
  frontTight?.stop();
  for (const host of hosts) host.kill();
  app?.remove();
  tight?.remove();
});

const isEvent = (url) => new URL(url).pathname === '/_luxel/event';
const BUTTON = 'button[data-zone="luxel-load"]';
const STATUS = '[data-zone="luxel-load-status"]';
/** Amendment 4: the generated link to the whole page (the framework's fixed text for an English page). */
const LINK = `${STATUS} + div[aria-live="polite"] > a`;
const LINK_TEXT = 'Reload the page';
/** The delay of the generated style, and what is allowed on top of it for the engine to paint. */
const LINK_DELAY = 8000;
/** Milliseconds since the page's navigation started, on the page's clock. */
const pageClock = (page) => page.evaluate(() => performance.now());
/** The link as assistive technology is given it: by role and name. */
const linkByRole = (page) => page.getByRole('link', { name: LINK_TEXT });
/** ADR-078 (0.6.0): the link every document carries after its contexts, to the page's own address (same text). */
const START_AGAIN = '[data-luxel-context] ~ [aria-live="polite"] > a';
/** Runs in the page before its scripts: counts, every frame, each of the given links that has a box that is seen. */
function watchLinks(selectors) {
  window.__linksSeen = Object.fromEntries(selectors.map((selector) => [selector, 0]));
  const look = () => {
    for (const selector of selectors) {
      for (const link of document.querySelectorAll(selector)) {
        if (getComputedStyle(link).visibility === 'visible' && link.getBoundingClientRect().height > 0) window.__linksSeen[selector] += 1;
      }
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/**
 * Runs in the page before any of its scripts: the page's own record of when each zone first showed each text and
 * when it was first busy, on the page's clock (`performance.now()`: milliseconds since the navigation started, so
 * neither the browser's start-up nor the test process is in it). A zone seen busy keeps what it then was: its
 * `aria-live` and its text.
 */
function recordTimeline() {
  const timeline = { text: {}, busy: {} };
  window.__timeline = timeline;
  const note = () => {
    for (const zone of document.querySelectorAll('[data-zone]:not([data-key])')) {
      const id = zone.getAttribute('data-zone');
      const text = zone.textContent ?? '';
      if (text !== '' && timeline.text[`${id}=${text}`] === undefined) timeline.text[`${id}=${text}`] = performance.now();
      if (zone.getAttribute('aria-busy') === 'true' && timeline.busy[id] === undefined) timeline.busy[id] = { at: performance.now(), live: zone.getAttribute('aria-live'), text };
    }
  };
  new MutationObserver(note).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
}
/** The page's record, with how long its document took to start arriving once it was asked for. */
const timelineOf = (page) =>
  page.evaluate(() => {
    const [navigation] = performance.getEntriesByType('navigation');
    return { ...window.__timeline, documentWait: navigation.responseStart - navigation.requestStart };
  });

/** A page of the app, with its document and event requests recorded. `hold`: stop the event requests until released. */
async function open(browser, path, { origin = front, options = {}, mounted = true, context: given, timeline = false } = {}) {
  const context = given ?? (await browser.newContext({ ...origin.contextOptions, ...options }));
  const page = await context.newPage();
  if (timeline) await page.addInitScript(recordTimeline);
  const events = [];
  const answers = [];
  const documents = [];
  page.on('request', (request) => {
    if (isEvent(request.url())) events.push(request);
    if (request.isNavigationRequest()) documents.push(request.url());
  });
  page.on('response', (response) => {
    if (isEvent(response.url())) answers.push(response);
  });
  const response = await page.goto(`${origin.origin}${path}`);
  if (mounted) await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  const zone = (id) => page.locator(`[data-zone="${id}"]:not([data-key])`);
  return { page, context, events, answers, documents, response, zone, list: page.getByRole('group', { name: 'Rows' }), button: (name) => page.getByRole('button', { name }) };
}

test('document and follow-up: the page arrives with its settled values, the pending ones in one automatic read in parts', async ({ browser }) => {
  const p = await open(browser, '/dom/ledger', { mounted: false, timeline: true });
  // The document itself: whole, private, the settled values in it, the pending zones empty and unmarked.
  const html = await p.response.text();
  expect(p.response.headers()['cache-control']).toBe('no-store');
  expect(p.response.headers().vary).toContain('Cookie');
  expect(html).toContain('>settled<');
  expect(html).not.toContain('total of the load');
  expect(html).not.toContain('first row');
  expect(html).not.toContain('aria-busy="true"');
  expect(html).toContain(`<button type="button" hidden data-zone="luxel-load"></button><div data-zone="luxel-load-status"></div><div aria-live="polite"><a href="/dom/ledger?whole">${LINK_TEXT}</a></div></div>`);
  expect(html).toMatch(/<noscript><meta http-equiv="refresh" content="0;url=\/dom\/ledger\?whole"><\/noscript>/);
  expect(html).toMatch(/<script type="module" src="\/_luxel\/r\/luxel-late\.[0-9a-f]{12}\.js"/);
  await expect(p.zone('line')).toHaveText('settled');
  await expect(p.zone('total')).toHaveText('total of the load');
  // What the page itself saw, on its own clock (no browser start-up, no test process in it).
  const seen = await timelineOf(p.page);
  const settledAt = seen.text['line=settled'];
  const totalAt = seen.text['total=total of the load'];
  expect(settledAt, 'the page showed the settled value').toEqual(expect.any(Number));
  expect(totalAt, 'the page showed the pending value').toEqual(expect.any(Number));
  // The settled value is on screen well before the first pending value exists: the first pending value takes the
  // server DELAY from the follow-up, which the page sends after it showed the document. A document held back for
  // its pending values, or pending values computed before the document left, would close this gap.
  expect(totalAt - settledAt, `settled at ${settledAt} ms, the first pending value at ${totalAt} ms`).toBeGreaterThanOrEqual(DELAY * 0.9);
  // The document did not wait for a pending value: it started to arrive in less time than that value took.
  expect(seen.documentWait, `the document started arriving after ${seen.documentWait} ms`).toBeLessThan(totalAt - settledAt);
  // Line 1 of the follow-up: the pending zone was busy before its value came, as a polite live region, empty.
  expect(seen.busy.total, 'the pending zone was seen busy').toMatchObject({ live: 'polite', text: '' });
  expect(seen.busy.total.at).toBeGreaterThanOrEqual(settledAt);
  expect(seen.busy.total.at).toBeLessThan(totalAt);
  await expect(p.list.getByRole('listitem')).toHaveCount(0);
  await expect(p.list.getByText('first row')).toBeVisible();
  // Afterwards nothing is busy, the status element is empty, and the button is not in the accessibility tree.
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(p.page.locator(STATUS)).toBeEmpty();
  await expect(p.page.locator(BUTTON)).toBeHidden();
  await expect(p.page.getByRole('button')).toHaveCount(2);
  // Amendment 4: the link to the whole page is in the document, not rendered and not in the accessibility tree.
  await expect(p.page.locator(LINK)).toHaveCount(1);
  await expect(p.page.locator(LINK)).toBeHidden();
  await expect(p.page.locator(BUTTON)).toHaveAttribute('name', '');
  await expect(p.page.getByRole('link')).toHaveCount(0);
  // One request, sent by the page; one response in parts; the page did not navigate again.
  expect(p.events).toHaveLength(1);
  expect(p.answers[0].status()).toBe(200);
  expect(p.answers[0].headers()['content-type']).toContain('application/x-ndjson');
  expect(p.answers[0].headers()['x-luxel-parts']).toBe('2');
  expect(p.answers[0].headers()['cache-control']).toBe('no-store');
  expect(p.documents).toHaveLength(1);
  expect(new URL(p.page.url()).search).toBe('');
  await p.context.close();
});

test('amendment 4, a slow load that succeeds: the link is in the document and is never seen, before the value, when it arrives or after', async ({ browser }) => {
  const p = await open(browser, '/dom/slow');
  await expect(p.page.locator(LINK)).toHaveAttribute('href', '/dom/slow?whole');
  await expect(p.page.locator(LINK)).toHaveText(LINK_TEXT);
  // In flight: the read was sent, so the link is not rendered, whatever the time.
  await expect(p.zone('total')).toHaveAttribute('aria-busy', 'true');
  await expect(p.page.locator(BUTTON)).toHaveAttribute('aria-busy', 'true');
  const seen = [];
  const look = async () => seen.push({ at: Math.round(await pageClock(p.page)), visible: await p.page.locator(LINK).isVisible(), role: await linkByRole(p.page).count() });
  await look();
  // Past the delay and still in flight: a page whose read was never sent would show the link now.
  await p.page.waitForFunction((ms) => performance.now() > ms, LINK_DELAY + 400);
  await expect(p.zone('total')).toHaveAttribute('aria-busy', 'true');
  await look();
  await expect(p.zone('total')).toHaveText('slow total', { timeout: 15_000 });
  await look();
  await p.page.waitForTimeout(1000);
  await look();
  expect(seen.filter((s) => s.visible || s.role), JSON.stringify(seen)).toEqual([]);
  expect(seen.at(1).at).toBeGreaterThan(LINK_DELAY);
  await expect(p.page.locator(STATUS)).toBeEmpty();
  expect(p.events).toHaveLength(1);
  await p.context.close();
});

test('amendment 4, window (c): the module `late` fails to load; nothing is asked, and after the delay the page shows a link that loads it whole', async ({ browser }) => {
  const context = await browser.newContext({ ...front.contextOptions });
  // The one file fails: the network, as a person with JavaScript on would have it.
  await context.route(/\/luxel-late\.[0-9a-f]+\.js$/, (route) => route.abort('failed'));
  const p = await open(browser, '/dom/ledger', { context });
  await expect(p.zone('line')).toHaveText('settled');
  // Not at once: a page that is only slow to start must not flash it.
  await p.page.waitForFunction((ms) => performance.now() > ms, 3000);
  await expect(p.page.locator(LINK)).toBeHidden();
  await expect(linkByRole(p.page)).toHaveCount(0);
  expect(await pageClock(p.page)).toBeLessThan(LINK_DELAY);
  // After the delay: seen, an ordinary link, named, reachable by keyboard.
  await expect(p.page.locator(LINK)).toBeVisible({ timeout: LINK_DELAY });
  expect(await pageClock(p.page)).toBeGreaterThanOrEqual(LINK_DELAY);
  await expect(linkByRole(p.page)).toHaveCount(1);
  await expect(p.zone('total')).toHaveText('');
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(p.page.locator(STATUS)).toBeEmpty();
  expect(p.events).toHaveLength(0);
  // The person uses the page: an event of the view paints the generated button like any action (not busy). The
  // link stays, because the module never ran (the button has no `name`).
  await p.button('Quick').click();
  await expect(p.zone('line')).toHaveText('quick');
  await expect(p.page.locator(BUTTON)).toHaveAttribute('aria-busy', 'false');
  expect(await p.page.locator(BUTTON).getAttribute('name')).toBeNull();
  await expect(p.page.locator(LINK)).toBeVisible();
  await linkByRole(p.page).focus();
  await expect(linkByRole(p.page)).toBeFocused();
  // It loads the page whole: every value, nothing generated, no second link.
  await linkByRole(p.page).click();
  await p.page.waitForURL(/\/dom\/ledger\?whole$/);
  await expect(p.zone('total')).toHaveText('total of the load');
  await expect(p.list.getByText('first row')).toBeVisible();
  await expect(p.page.locator(LINK)).toHaveCount(0);
  await expect(p.page.locator(BUTTON)).toHaveCount(0);
  await p.context.close();
});

test('amendment 4, prefers-reduced-motion: an app that shortens every animation for it does not shorten the delay of the link', async ({ browser }) => {
  // The page that loads well: the link is never seen, although the app's reset would end its animation at once.
  const watched = await browser.newContext({ ...front.contextOptions, reducedMotion: 'reduce' });
  // The page's own record, every frame from before its scripts: was the link ever given a box that is seen?
  await watched.addInitScript((selector) => {
    window.__linkSeen = 0;
    const look = () => {
      const link = document.querySelector(selector);
      if (link && getComputedStyle(link).visibility === 'visible' && link.getBoundingClientRect().height > 0) window.__linkSeen += 1;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, LINK);
  const good = await open(browser, '/dom/ledger', { context: watched });
  expect(await good.page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  // The reset is in the page and applies to an ordinary element; the link keeps its 8 s.
  const durations = await good.page.evaluate((selector) => {
    const probe = document.body.appendChild(document.createElement('p'));
    probe.style.animation = 'x 5s';
    const got = { probe: getComputedStyle(probe).animationDuration, link: getComputedStyle(document.querySelector(selector)).animationDuration };
    probe.remove();
    return got;
  }, LINK);
  expect(durations.probe).toMatch(/^(0\.01ms|1e-0?5s|0\.00001s)$/);
  await expect(good.zone('total')).toHaveText('total of the load');
  await good.page.waitForTimeout(500);
  expect(await good.page.evaluate(() => window.__linkSeen)).toBe(0);
  await expect(good.page.locator(LINK)).toBeHidden();
  await good.context.close();

  // The module fails to load: still not at once, and seen after the delay.
  const context = await browser.newContext({ ...front.contextOptions, reducedMotion: 'reduce' });
  await context.route(/\/luxel-late\.[0-9a-f]+\.js$/, (route) => route.abort('failed'));
  const p = await open(browser, '/dom/ledger', { context });
  expect(await p.page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).animationDuration, LINK)).toBe('8s');
  await p.page.waitForFunction((ms) => performance.now() > ms, 3000);
  await expect(p.page.locator(LINK)).toBeHidden();
  expect(await pageClock(p.page)).toBeLessThan(LINK_DELAY);
  await expect(p.page.locator(LINK)).toBeVisible({ timeout: LINK_DELAY });
  expect(await pageClock(p.page)).toBeGreaterThanOrEqual(LINK_DELAY);
  await expect(linkByRole(p.page)).toHaveCount(1);
  await p.context.close();
});

test('amendment 4, window (d): the read that follows the document fails; the alert says so and the link is under it at once, in a polite live region', async ({ browser }) => {
  const context = await browser.newContext({ ...front.contextOptions });
  // The follow-up's request fails on the network (the first event request of the page).
  await context.route('**/_luxel/event', (route) => route.abort('failed'));
  const p = await open(browser, '/dom/ledger', { context });
  const alert = p.page.locator(`${STATUS} [role="alert"]`);
  await expect(alert).toBeVisible();
  await expect(alert).not.toBeEmpty();
  // At once: far inside the delay of a page whose read was never sent.
  await expect(p.page.locator(LINK)).toBeVisible();
  expect(await pageClock(p.page)).toBeLessThan(LINK_DELAY - 2000);
  await expect(linkByRole(p.page)).toHaveCount(1);
  await expect(p.page.locator(`${STATUS} + div`)).toHaveAttribute('aria-live', 'polite');
  // The alert comes first, the link after it.
  expect(await p.page.evaluate(([status, link]) => Boolean(document.querySelector(status).compareDocumentPosition(document.querySelector(link)) & Node.DOCUMENT_POSITION_FOLLOWING), [`${STATUS} [role="alert"]`, LINK])).toBe(true);
  await expect(p.zone('total')).toHaveText('');
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  // The retry is the link: the whole page (a document request, which the route above does not touch).
  await linkByRole(p.page).click();
  await p.page.waitForURL(/\/dom\/ledger\?whole$/);
  await expect(p.zone('total')).toHaveText('total of the load');
  await expect(p.page.locator(LINK)).toHaveCount(0);
  await p.context.close();
});

test('composite page (decision 10): two views with pending values, each asks for its own in its own read; a document with pending values in both', async ({ browser }) => {
  // A composite page needs a signed-in session: sign in first, then open it in the same browser context.
  const context = await browser.newContext(front.contextOptions);
  const signIn = await context.newPage();
  await signIn.goto(`${front.origin}/dom/login`);
  await signIn.locator('input[name=username]').fill('demo');
  await signIn.locator('input[name=password]').fill('demo-password');
  await signIn.getByRole('button', { name: 'Sign in' }).click();
  await signIn.waitForURL(/\/dom\/contacts$/);
  await signIn.close();
  const p = await open(browser, '/dom/both', { mounted: false, context });
  const html = await p.response.text();
  expect(html.split('<button type="button" hidden data-zone="luxel-load"></button>').length - 1).toBe(2);
  expect(html.split('http-equiv="refresh"').length - 1).toBe(1);
  expect(html).toMatch(/content="0;url=\/dom\/both\?whole"/);
  expect(html).not.toContain('total of the load');
  const views = p.page.locator('[data-luxel-context]');
  await expect(views).toHaveCount(2);
  for (const index of [0, 1]) {
    const view = views.nth(index);
    await expect(view.locator('[data-zone="line"]')).toHaveText('settled');
    await expect(view.locator('[data-zone="total"]')).toHaveText('total of the load');
    await expect(view.getByText('first row')).toBeVisible();
    await expect(view.locator(STATUS)).toBeEmpty();
  }
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  // One read per view, each in parts, each naming its own view.
  expect(p.events).toHaveLength(2);
  expect(p.events.map((request) => JSON.parse(request.postData())[1]).sort()).toEqual(['ledger', 'second']);
  for (const answer of p.answers) expect(answer.headers()['x-luxel-parts']).toBe('2');
  expect(p.documents).toHaveLength(1);
  await p.page.close();
  // With the mark: one whole document for both views.
  const whole = await open(browser, '/dom/both?whole', { mounted: false, context });
  const wholeHtml = await whole.response.text();
  expect(wholeHtml.split('total of the load').length - 1).toBe(2);
  expect(wholeHtml).not.toContain('luxel-load');
  await whole.context.close();
});

test('a pending value that fails: an alert in the view, the settled values stay, the pending zone is empty and not busy', async ({ browser }) => {
  const p = await open(browser, '/dom/faulty');
  await expect(p.zone('line')).toHaveText('settled');
  const alert = p.page.locator(`${STATUS} [role="alert"]`);
  await expect(alert).toBeVisible();
  await expect(alert).not.toBeEmpty();
  await expect(p.zone('total')).toHaveText('');
  await expect(p.zone('total')).not.toHaveAttribute('aria-busy', 'true');
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(p.events).toHaveLength(1);
  // Amendment 4: a value that fails is a failed read; the link is under the alert, at once.
  await expect(p.page.locator(LINK)).toBeVisible();
  await expect(p.page.locator(LINK)).toHaveAttribute('href', '/dom/faulty?whole');
  expect(await pageClock(p.page)).toBeLessThan(LINK_DELAY - 2000);
  await p.context.close();
});

test('a write pressed after the first line of the follow-up is applied at once; the follow-up is asked again and completes', async ({ browser }) => {
  const p = await open(browser, '/dom/ledger');
  await expect(p.zone('total')).toHaveAttribute('aria-busy', 'true');
  await p.button('Save').click();
  await expect(p.zone('saved')).toHaveText(/^saved \d+$/);
  await expect(p.zone('total')).toHaveText('total of the load');
  await expect(p.list.getByText('first row')).toBeVisible();
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  // The follow-up, the write, the follow-up again.
  expect(p.events).toHaveLength(3);
  await p.context.close();
});

test('a person\'s read during the follow-up waits for it: the pending zones are filled, then the read is applied (closed in 0.5.0, ADR-071 amendment)', async ({ browser }) => {
  const p = await open(browser, '/dom/ledger');
  await expect(p.zone('total')).toHaveAttribute('aria-busy', 'true');
  await p.button('Quick').click();
  await expect(p.zone('total')).toHaveText('total of the load');
  await expect(p.list.getByText('first row')).toBeVisible();
  await expect(p.zone('line')).toHaveText('quick');
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(p.page.locator(STATUS)).toBeEmpty();
  expect(p.events).toHaveLength(2);
  // The link of amendment 4 is never shown for it.
  await expect(p.page.locator(LINK)).toBeHidden();
  await p.context.close();
});

test('without JavaScript: one refresh to the whole answer; the page is complete and does not refresh again', async ({ browser }) => {
  const p = await open(browser, '/dom/ledger', { options: { javaScriptEnabled: false }, mounted: false });
  await p.page.waitForURL(/\/dom\/ledger\?whole$/);
  await expect(p.zone('line')).toHaveText('settled');
  await expect(p.zone('total')).toHaveText('total of the load');
  await expect(p.page.getByText('first row')).toBeVisible();
  // No second refresh in the whole document (0.6.0: its one `noscript` is the style of ADR-078, not a refresh).
  await expect(p.page.locator('meta[http-equiv]')).toHaveCount(0);
  await expect(p.page.locator(BUTTON)).toHaveCount(0);
  // ADR-078: the link to the page itself is in the document and, without JavaScript, is not rendered.
  await expect(p.page.locator(START_AGAIN)).toHaveCount(1);
  await expect(p.page.locator(START_AGAIN)).toHaveAttribute('href', '/dom/ledger');
  await expect(p.page.locator(START_AGAIN)).toBeHidden();
  await expect(p.page.getByRole('link')).toHaveCount(0);
  await p.page.waitForTimeout(1500);
  expect(p.documents.map((url) => new URL(url).pathname + new URL(url).search)).toEqual(['/dom/ledger', '/dom/ledger?whole']);
  expect(p.events).toHaveLength(0);
  await p.context.close();
});

test('whole answers: the mark, LUXEL_PARTS=0 and a page budget with no room for the module give today\'s document: every value, no button, no module, no refresh', async ({ browser }) => {
  for (const [origin, path] of [[front, '/dom/ledger?whole'], [frontWhole, '/dom/ledger'], [frontTight, '/dom/ledger']]) {
    const p = await open(browser, path, { origin });
    const html = await p.response.text();
    expect(html).toContain('total of the load');
    expect(html).toContain('first row');
    expect(html).not.toContain('luxel-load');
    // The view has a read of its own, so the module is mapped for it (0.3.0); it is not a script of the page.
    expect(html).not.toMatch(/<script type="module" src="[^"]*luxel-late/);
    // No refresh, no link to `?whole` (0.6.0: the document's one `noscript` is the style of ADR-078).
    expect(html).not.toContain('http-equiv');
    expect(html).not.toContain('?whole"');
    expect(html.split('<noscript>').length - 1).toBe(1);
    expect(p.response.headers()['cache-control']).toBe('no-store');
    await p.page.waitForTimeout(500);
    expect(p.events).toHaveLength(0);
    await p.context.close();
  }
});

test('control: a page whose load has no pending value carries nothing of it and sends nothing', async ({ browser }) => {
  const p = await open(browser, '/dom/plain');
  const html = await p.response.text();
  expect(html).not.toContain('luxel-load');
  expect(html).not.toContain('luxel-late');
  expect(html).not.toContain('http-equiv');
  expect(html).not.toContain('?whole');
  expect(html.split('<noscript>').length - 1).toBe(1);
  await p.page.waitForTimeout(500);
  expect(p.events).toHaveLength(0);
  await p.context.close();
});

/* ── ADR-078 (0.6.0): a start that fails says so ──────────────────── */

test('ADR-078, a page that starts: its own link is in the document and is never seen, frame by frame, through a load slower than the delay and with the app\'s reduced-motion reset', async ({ browser }) => {
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const context = await browser.newContext({ ...front.contextOptions, reducedMotion });
    await context.addInitScript(watchLinks, [START_AGAIN, LINK]);
    const p = await open(browser, '/dom/slow', { context });
    const own = p.page.locator(START_AGAIN);
    await expect(own).toHaveCount(1);
    await expect(own).toHaveAttribute('href', '/dom/slow');
    await expect(own).toHaveText(LINK_TEXT);
    expect(await own.evaluate((a) => a.parentElement.getAttribute('aria-live'))).toBe('polite');
    // Past the delay, the load still in flight: neither link, by sight or by role.
    await p.page.waitForFunction((ms) => performance.now() > ms, LINK_DELAY + 400);
    await expect(p.zone('total')).toHaveAttribute('aria-busy', 'true');
    await expect(own).toBeHidden();
    await expect(p.page.getByRole('link')).toHaveCount(0);
    await expect(p.zone('total')).toHaveText('slow total', { timeout: 15_000 });
    await p.page.waitForTimeout(500);
    await expect(own).toBeHidden();
    await expect(p.page.getByRole('link')).toHaveCount(0);
    expect(await p.page.evaluate(() => window.__linksSeen), `reduced motion: ${reducedMotion}`).toEqual({ [START_AGAIN]: 0, [LINK]: 0 });
    await p.context.close();
  }
});

test('ADR-078, a document with pending values whose core module fails to load: nothing at 3 s; after the delay ONE link, to the page\'s own address; the link to `?whole` yields; reduced motion does not shorten it', async ({ browser }) => {
  const context = await browser.newContext({ ...front.contextOptions, reducedMotion: 'reduce' });
  let failing = true;
  await context.route(/\/luxel-core\.[0-9a-f]+\.js$/, (route) => (failing ? route.abort('failed') : route.continue()));
  const p = await open(browser, '/dom/ledger', { context, mounted: false });
  const own = p.page.locator(START_AGAIN);
  const whole = p.page.locator(LINK);
  // The document is the server's: the settled value is there, the pending zone is empty, nothing was asked.
  await expect(p.zone('line')).toHaveText('settled');
  await expect(own).toHaveCount(1);
  await expect(whole).toHaveCount(1);
  expect(await p.page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).animationDuration, START_AGAIN)).toBe('8s');
  await p.page.waitForFunction((ms) => performance.now() > ms, 3000);
  await expect(own).toBeHidden();
  await expect(whole).toBeHidden();
  await expect(p.page.getByRole('link')).toHaveCount(0);
  expect(await pageClock(p.page)).toBeLessThan(LINK_DELAY);
  // After the delay: one link, the page's own.
  await expect(own).toBeVisible({ timeout: LINK_DELAY });
  expect(await pageClock(p.page)).toBeGreaterThanOrEqual(LINK_DELAY);
  await expect(p.page.getByRole('link')).toHaveCount(1);
  await expect(linkByRole(p.page)).toHaveAttribute('href', '/dom/ledger');
  await expect(whole).toBeHidden();
  expect(await p.page.locator('[data-luxel-context]').getAttribute('data-luxel-phase')).toBeNull();
  await expect(p.zone('total')).toHaveText('');
  expect(p.events).toHaveLength(0);
  // A second later it is still the one link (the link to `?whole` does not follow it).
  await p.page.waitForTimeout(1000);
  await expect(whole).toBeHidden();
  await expect(p.page.getByRole('link')).toHaveCount(1);
  // The link asks for the same address; this time the module loads and the page starts and fills its pending values.
  failing = false;
  await linkByRole(p.page).focus();
  await expect(linkByRole(p.page)).toBeFocused();
  await linkByRole(p.page).click();
  await expect(p.page.locator('[data-luxel-context]')).toHaveAttribute('data-luxel-phase', 'mounted');
  expect(new URL(p.page.url()).pathname + new URL(p.page.url()).search).toBe('/dom/ledger');
  await expect(p.zone('total')).toHaveText('total of the load');
  await expect(p.page.getByRole('link')).toHaveCount(0);
  await p.context.close();
});

test('ADR-078, without JavaScript in a browser that does not follow the refresh: the page\'s own link is never rendered; the link to `?whole` is, after the delay, as in 0.5.0', async ({ browser }) => {
  const context = await browser.newContext({ ...front.contextOptions, javaScriptEnabled: false });
  // A browser set not to follow a refresh: the document reaches it without that one element, everything else as sent.
  const REFRESH = '<noscript><meta http-equiv="refresh" content="0;url=/dom/ledger?whole"></noscript>';
  let removed = 0;
  await context.route(/\/dom\/ledger$/, async (route) => {
    const original = await route.fetch();
    const html = await original.text();
    removed += html.split(REFRESH).length - 1;
    await route.fulfill({ response: original, body: html.replace(REFRESH, '') });
  });
  const p = await open(browser, '/dom/ledger', { context, mounted: false });
  expect(removed).toBe(1);
  const own = p.page.locator(START_AGAIN);
  const whole = p.page.locator(LINK);
  await expect(p.zone('line')).toHaveText('settled');
  await expect(own).toHaveCount(1);
  await p.page.waitForTimeout(3000);
  await expect(own).toBeHidden();
  await expect(whole).toBeHidden();
  await expect(p.page.getByRole('link')).toHaveCount(0);
  // After the delay: the link of amendment 4, and only it.
  await expect(whole).toBeVisible({ timeout: LINK_DELAY + 2000 });
  await expect(own).toBeHidden();
  await expect(p.page.getByRole('link')).toHaveCount(1);
  await expect(p.page.getByRole('link')).toHaveAttribute('href', '/dom/ledger?whole');
  expect(p.documents).toHaveLength(1);
  // It gives the page whole, where neither link is rendered.
  await p.page.getByRole('link').click();
  await p.page.waitForURL(/\/dom\/ledger\?whole$/);
  await expect(p.zone('total')).toHaveText('total of the load');
  await expect(p.page.getByRole('link')).toHaveCount(0);
  await p.context.close();
});
