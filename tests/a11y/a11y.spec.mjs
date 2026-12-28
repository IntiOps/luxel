// Phase 0 accessibility checklist: evidence for H-CANVAS-A11Y (docs/criteria.md, frozen).
//
// Targets: 01, 02, 04, 05, 03-luxel-dom, 03-luxel-visual (profile Accessible) and
// 03-luxel-visual-pure (profile Pure), on Scenario A (/secure-transfer) and the login.
// D-mini (device-panel) gets the Pure-relevant items in dom / visual / visual-pure.
//
// Every checklist item is RECORDED (PASS / FAIL / NOT TESTED + evidence) in
// tests/a11y/.results/a11y.json. An item failing for an implementation is a finding,
// not a test failure: the assertions here only protect the harness (servers up, pages
// mounted, results written). What is not automated is recorded as NOT TESTED.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import {
  canvasLayout,
  center,
  contrast,
  DATABASE_URL,
  diffRegion,
  focused,
  gitState,
  INIT,
  initResults,
  login,
  loadResults,
  MANIFESTS,
  MONEY,
  markPaint,
  message,
  mounted,
  openTransfer,
  parseColor,
  RESULTS_FILE,
  ROOT,
  record,
  regionStats,
  STYLE_PROBE,
  saveShot,
  slotRect,
  startServers,
  submitByClick,
  TARGETS,
  tabTo,
  waitFor,
} from './helpers.mjs';

const PLAYWRIGHT = JSON.parse(readFileSync(join(ROOT, 'node_modules', '@playwright', 'test', 'package.json'), 'utf8')).version;
const BASE_VIEWPORT = { width: 1280, height: 900 };
const ZOOM = { width: BASE_VIEWPORT.width / 2, height: BASE_VIEWPORT.height / 2, deviceScaleFactor: 2 };
const TOUCH = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const OK_CONFIRM = (recipient, amount) => `Pago de $${amount} a ${recipient} autorizado`;
const BAD_AMOUNT = 'Ingresa un monto válido';
const NOT_TESTED_SR = 'No screen reader was run. Automated runs cannot hear NVDA or VoiceOver; see the human script in docs/phase0-a11y.md.';

// Which frozen point of H-CANVAS-A11Y each item supports, per profile (null: not part of it).
const CRITERION = {
  keyboard: { accessible: 'A1 keyboard task', pure: 'P1 keyboard operation' },
  focusVisible: { accessible: null, pure: 'P3 visible focus' },
  names: { accessible: 'A2 screen reader (supporting evidence only)', pure: null },
  messagesExposed: { accessible: 'A2 screen reader (supporting evidence only)', pure: null },
  messagesVisible: { accessible: null, pure: 'P4 visible error messages' },
  zoom200: { accessible: 'A3 200 % zoom', pure: null },
  forcedColors: { accessible: 'A4 forced-colors', pure: null },
  autocomplete: { accessible: 'A5 autocomplete', pure: null },
  touch: { accessible: null, pure: 'P2 touch operation' },
  screenReader: { accessible: 'A2 screen reader (NVDA or VoiceOver)', pure: null },
};

let children = [];
let analysisContext;
let analysis;
let systemColors = {};

const put = (t, item, status, evidence) => record('scenarioA', t.name, item, { status, criterion: CRITERION[item]?.[t.profile] ?? null, evidence });
const putD = (variant, item, status, evidence) => record('deviceMini', variant, item, { status, evidence });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(60_000);
  const results = loadResults();
  // A worker restart re-runs this hook: keep what the same run already recorded.
  if (results.meta?.run !== process.env.A11Y_RUN) {
    initResults({
      run: process.env.A11Y_RUN,
      date: new Date().toISOString(),
      ...gitState(),
      chromium: browser.version(),
      playwright: PLAYWRIGHT,
      headless: true,
      baseViewport: BASE_VIEWPORT,
      zoomEmulation: { ...ZOOM, note: '200 % of the base viewport: half the CSS width/height, deviceScaleFactor 2' },
      touchEmulation: TOUCH,
      targets: TARGETS.map((t) => ({ name: t.name, profile: t.profile, renderer: t.renderer, port: t.port, login: t.login, page: t.page })),
    });
  }
  children = startServers(TARGETS);
  for (const t of TARGETS) {
    let up = false;
    for (let i = 0; i < 150 && !up; i += 1) {
      try {
        up = (await fetch(`${t.origin}${t.login}`)).ok;
      } catch {}
      if (!up) await new Promise((r) => setTimeout(r, 100));
    }
    expect(up, `${t.name} server on ${t.port}`).toBe(true);
  }
  analysisContext = await browser.newContext();
  analysis = await analysisContext.newPage();
  // System colours as this Chromium resolves them under emulated forced colours.
  await analysis.emulateMedia({ forcedColors: 'active' });
  systemColors = await analysis.evaluate(() => {
    const out = {};
    for (const name of ['Canvas', 'CanvasText', 'ButtonFace', 'ButtonText', 'ButtonBorder', 'Field', 'FieldText', 'Highlight', 'HighlightText', 'GrayText', 'LinkText', 'VisitedText', 'Mark', 'MarkText', 'AccentColor', 'AccentColorText']) {
      const el = document.createElement('span');
      el.style.color = name;
      document.documentElement.append(el);
      out[name] = getComputedStyle(el).color;
      el.remove();
    }
    return out;
  });
  record('meta', 'forcedColorsSystemColors', 'value', systemColors);
});

test.afterAll(async () => {
  for (const child of children) child.kill();
  await analysisContext?.close();
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  for (const t of TARGETS) await db.query(`DROP SCHEMA IF EXISTS ${t.schema} CASCADE`);
  await db.end();
});

/* ── shared in-page probes ────────────────────────────────────────── */

// Element handles are evaluated through CDP (Runtime.callFunctionOn), which the 03 pages' CSP and
// Trusted Types do not apply to; no string is ever turned into code inside the page.
const RECT = (el) => {
  const r = el.getBoundingClientRect();
  return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height };
};

/** Deepest element whose text contains `text` (optionally outside the canvas surface), or null. */
async function deepest(page, text, { outsideSurface = false } = {}) {
  const handle = await page.evaluateHandle(
    ({ needle, outside }) => {
      let best = null;
      for (const el of document.body.querySelectorAll('*')) if ((el.textContent ?? '').includes(needle) && !(outside && el.closest('[data-luxel-surface]'))) best = el;
      return best;
    },
    { needle: text, outside: outsideSurface },
  );
  const el = handle.asElement();
  if (!el) await handle.dispose();
  return el;
}

const isAuthorize = (d) => d.tag === 'button' && /Autorizar Pago/.test(`${d.aria ?? ''} ${d.text}`);

async function screenshot(page, options = {}) {
  await page.mouse.move(0, 0);
  // CSS-px scale: the pixel analyses take rectangles in CSS px whatever the device scale factor.
  return page.screenshot({ fullPage: true, scale: 'css', ...options });
}

/** Deepest element whose text contains `text`, its live-region ancestor and its ARIA exposure. */
async function exposure(page, text) {
  const dom = await page.evaluate((needle) => {
    let best = null;
    for (const el of document.body.querySelectorAll('*')) if ((el.textContent ?? '').includes(needle)) best = el;
    if (!best) return { inDom: false };
    let live = null;
    for (let n = best; n && n !== document.documentElement; n = n.parentElement) {
      const role = n.getAttribute('role');
      const ariaLive = n.getAttribute('aria-live');
      if ((ariaLive && ariaLive !== 'off') || ['alert', 'status', 'log'].includes(role ?? '') || n.tagName === 'OUTPUT') {
        live = { tag: n.tagName.toLowerCase(), role, ariaLive, presentAtLoad: (window.__a11yLiveAtLoad ?? []).includes(n) };
        break;
      }
    }
    const r = best.getBoundingClientRect();
    return {
      inDom: true,
      tag: best.tagName.toLowerCase(),
      role: best.getAttribute('role'),
      ariaHidden: best.closest('[aria-hidden=true]') !== null,
      live,
      rect: { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height },
    };
  }, text);
  const tree = await page.locator('body').ariaSnapshot();
  const needle = text.split('$')[0].trim(); // inline <strong> splits the rest into separate tree nodes
  const lines = tree.split('\n').filter((l) => l.includes(needle));
  return { ...dom, ariaTreeLines: lines };
}

async function rememberLiveRegions(page) {
  return page.evaluate(() => {
    window.__a11yLiveAtLoad = [...document.querySelectorAll('[aria-live], [role=alert], [role=status], [role=log], output')];
    return window.__a11yLiveAtLoad.map((n) => ({ tag: n.tagName.toLowerCase(), role: n.getAttribute('role'), ariaLive: n.getAttribute('aria-live'), zone: n.dataset?.zone ?? null }));
  });
}

/** Painted (canvas) or DOM text: does the screen show the message, readable? */
async function messageVisibility(page, t, text, shotName) {
  const shot = await screenshot(page);
  const path = saveShot(shotName, shot);
  if (t.renderer === 'canvas') {
    const r = await slotRect(page, 'secure-transfer', 'result');
    const scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
    const rect = { x: r.x + scroll.x, y: r.y + scroll.y, w: r.w, h: r.h };
    const stats = await regionStats(analysis, shot, rect);
    const painted = await page.evaluate(() => window.__luxelTest.fill.slice(window.__luxelTest.mark).join(' '));
    const bridgeColor = await page.evaluate(() => {
      const el = document.querySelector('[data-luxel-surface] [data-zone=result]');
      return el ? getComputedStyle(el).color : null;
    });
    const ok = painted.includes(text) && stats.contrastP1P99 >= 3;
    return { ok, how: 'painted on the base canvas (fillText log + pixels of the result slot)', paintedTextContainsMessage: painted.includes(text), slotPixels: stats, bridgeTextColor: bridgeColor, screenshot: path };
  }
  const handle = await deepest(page, text);
  if (!handle) return { ok: false, how: 'DOM text', found: false, screenshot: path };
  const el = { rect: await handle.evaluate(RECT), style: await handle.evaluate(STYLE_PROBE), visibility: await handle.evaluate((n) => getComputedStyle(n).visibility) };
  await handle.dispose();
  const c = parseColor(el.style.color);
  const bg = parseColor(el.style.background ?? 'rgb(255, 255, 255)');
  const ratio = c && bg ? contrast(c, bg) : null;
  const stats = await regionStats(analysis, shot, el.rect);
  const ok = el.rect.w > 0 && el.rect.h > 0 && el.visibility === 'visible' && (ratio ?? 0) >= 4.5 && stats.contrastP1P99 >= 3;
  return { ok, how: 'DOM text (computed colour vs effective background + pixels)', rect: el.rect, color: el.style.color, background: el.style.background, textContrast: ratio, pixels: stats, screenshot: path };
}

/** Records the Tab order from page load with a screenshot per stop, then diffs each stop against the unfocused page. */
async function tabOrderWithFocus(page, prefix, { max = 20, sample = null } = {}) {
  await page.waitForTimeout(400);
  const unfocused = await screenshot(page);
  const stops = [];
  for (let i = 1; i <= max; i += 1) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(150);
    const d = await focused(page);
    if (d.key === 'body') {
      stops.push({ step: i, element: 'body (nothing focused)' });
      if (stops.at(-2)?.element === 'body (nothing focused)' || stops.length === 1) break;
      continue;
    }
    if (stops.some((s) => s.key === d.key)) break; // wrapped
    const take = sample === null || sample(d, stops.filter((s) => s.key).length);
    const stop = { step: i, key: d.key, role: d.aria, tag: d.tag, name: d.name, zone: d.zone };
    if (take) {
      const handle = await page.evaluateHandle(() => document.activeElement);
      const info = { rect: await handle.evaluate(RECT), style: await handle.evaluate(STYLE_PROBE) };
      const shot = await screenshot(page);
      const region = { x: info.rect.x - 8, y: info.rect.y - 8, w: info.rect.w + 16, h: info.rect.h + 16 };
      const diff = await diffRegion(analysis, unfocused, shot, region);
      const perimeter = Math.round(2 * (info.rect.w + info.rect.h));
      stop.focus = {
        rect: info.rect,
        focusedStyle: { outline: info.style.outline, boxShadow: info.style.boxShadow, borderColor: info.style.borderColor },
        pixelDiff: diff,
        perimeterPx: perimeter,
        visible: diff.changedPxContrast3 >= perimeter,
        screenshot: saveShot(`${prefix}-focus-${String(i).padStart(2, '0')}`, shot),
      };
      stop.handle = handle;
    }
    stops.push(stop);
  }
  // Unfocused computed style of the same elements (DOM evidence that the style changes).
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.waitForTimeout(150);
  for (const s of stops) {
    if (!s.handle) continue;
    const st = await s.handle.evaluate(STYLE_PROBE);
    s.focus.unfocusedStyle = { outline: st.outline, boxShadow: st.boxShadow, borderColor: st.borderColor };
    s.focus.computedStyleChanges =
      s.focus.unfocusedStyle.outline !== s.focus.focusedStyle.outline || s.focus.unfocusedStyle.boxShadow !== s.focus.focusedStyle.boxShadow || s.focus.unfocusedStyle.borderColor !== s.focus.focusedStyle.borderColor;
    await s.handle.dispose();
    delete s.handle;
  }
  saveShot(`${prefix}-unfocused`, unfocused);
  return { stops, unfocusedScreenshot: `tests/a11y/.results/screens/${prefix}-unfocused.png` };
}

/* ── Scenario A + login, per target ───────────────────────────────── */

for (const t of TARGETS) {
  test.describe(t.name, () => {
    test('item 7 autocomplete (login) and keyboard login', async ({ browser }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.addInitScript(INIT);
      await page.goto(`${t.origin}${t.login}`);
      await mounted(page, t);
      await page.locator('input[name=username]').waitFor({ state: 'attached' }); // client-rendered logins (01)
      const fields = await page.evaluate(() =>
        ['username', 'password'].map((name) => {
          const el = document.querySelector(`input[name=${name}]`);
          if (!el) return { name, found: false };
          const r = el.getBoundingClientRect();
          return {
            name,
            found: true,
            tag: el.tagName.toLowerCase(),
            type: el.type,
            autocomplete: el.getAttribute('autocomplete'),
            inForm: el.form !== null,
            readOnly: el.readOnly,
            disabled: el.disabled,
            size: { w: Math.round(r.width), h: Math.round(r.height) },
            visibility: getComputedStyle(el).visibility,
            ariaLabel: el.getAttribute('aria-label'),
            labelledBy: [...(el.labels ?? [])].map((l) => l.textContent),
          };
        }),
      );
      const [user, pass] = fields;
      const usable = (f) => f.found && f.tag === 'input' && !f.readOnly && !f.disabled && f.size.w > 0 && f.size.h > 0 && f.visibility === 'visible';
      const ok = usable(user) && usable(pass) && user.autocomplete === 'username' && pass.type === 'password' && pass.autocomplete === 'current-password';
      put(t, 'autocomplete', ok ? 'PASS' : 'FAIL', {
        automated: 'attributes and element type of the login inputs',
        fields,
        notTested: 'Real password-manager autofill (browser built-in, 1Password, Bitwarden…) is NOT TESTED: manual script in docs/phase0-a11y.md.',
      });

      // Keyboard login from page load: Tab to each field, type, Enter.
      const order = [];
      for (let i = 0; i < 12; i += 1) {
        await page.keyboard.press('Tab');
        const d = await focused(page);
        if (order.some((o) => o.key === d.key) && d.key !== 'body') break;
        order.push({ key: d.key, role: d.aria ?? d.tag });
      }
      await page.goto(`${t.origin}${t.login}`);
      await mounted(page, t);
      const csrf = page.locator('input[name=_csrf]');
      if ((await csrf.count()) > 0) await waitFor(() => csrf.inputValue(), (v) => Boolean(v));
      const u = await tabTo(page, (d) => d.name === 'username', { max: 15 });
      if (u.reached) await page.keyboard.type('demo');
      const p = await tabTo(page, (d) => d.name === 'password', { max: 15 });
      if (p.reached) await page.keyboard.type('luxel-demo');
      await page.keyboard.press('Enter');
      const left = await waitFor(async () => new URL(page.url()).pathname, (path) => !path.endsWith('/login'), 8000);
      put(t, 'keyboardLogin', u.reached && p.reached && left.ok ? 'PASS' : 'FAIL', {
        tabOrder: order.map((o) => o.role),
        submitButtonInTabOrder: order.some((o) => /button/.test(o.role) && /Entrar/.test(o.role)),
        usernameReachedAfterTabs: u.reached ? u.presses : null,
        passwordReachedAfterTabs: p.reached ? p.presses : null,
        submittedWith: 'Enter in the Contraseña field',
        landedOn: left.value,
      });
      await context.close();
    });

    test('items 1 + 2: keyboard-only task, Tab order and visible focus', async ({ browser }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.addInitScript(INIT);
      await login(page, t);
      await openTransfer(page, t); // from page load, nothing focused

      const order = await tabOrderWithFocus(page, `${t.name}-transfer`);
      const focusStops = order.stops.filter((s) => s.focus);
      const focusOk = focusStops.length > 0 && focusStops.every((s) => s.focus.visible);
      put(t, 'focusVisible', focusStops.length === 0 ? 'FAIL' : focusOk ? 'PASS' : 'FAIL', {
        method:
          t.renderer === 'canvas'
            ? 'screenshot diff of each focused control region (+8 px) against the unfocused page; the focus ring is painted on the interaction canvas'
            : 'computed outline/box-shadow focused vs unfocused, plus the same screenshot diff',
        threshold: 'visible when the number of pixels that change with contrast >= 3:1 is at least the control perimeter in CSS px (an operational threshold of this harness, not a WCAG test)',
        stops: focusStops.map((s) => ({ role: s.role, tag: s.tag, name: s.name, ...s.focus })),
        unfocusedScreenshot: order.unfocusedScreenshot,
        note: focusStops.length === 0 ? 'No control on the page ever received keyboard focus.' : undefined,
      });

      // The task, from a fresh load, with Tab / Shift+Tab / typing / Enter / Space only.
      await openTransfer(page, t);
      const steps = [];
      const r1 = await tabTo(page, (d) => d.name === 'recipient', { max: 25 });
      steps.push({ goal: 'Destinatario', reached: r1.reached, tabs: r1.presses, focused: r1.element.aria });
      if (r1.reached) await page.keyboard.type('Teclado uno');
      const r2 = await tabTo(page, (d) => d.name === 'amount', { max: 25 });
      steps.push({ goal: 'Monto', reached: r2.reached, tabs: r2.presses, focused: r2.element.aria });
      if (r2.reached) await page.keyboard.type('12.34');
      const r3 = await tabTo(page, isAuthorize, { max: 25 });
      steps.push({ goal: 'Autorizar Pago button', reached: r3.reached, tabs: r3.presses, focused: r3.element.aria });
      await markPaint(page);
      let submittedWith;
      if (r3.reached) {
        await page.keyboard.press('Enter');
        submittedWith = 'Enter on the Autorizar Pago button';
      } else {
        const back = await tabTo(page, (d) => d.name === 'amount', { max: 25 });
        if (back.reached) await page.keyboard.press('Enter');
        submittedWith = back.reached ? 'Enter in the Monto field (the button is not in the Tab order)' : 'could not submit';
      }
      const confirmation = await waitFor(() => message(page, t), (m) => (m ?? '').includes(OK_CONFIRM('Teclado uno', '12.34')));
      await page.waitForTimeout(400);
      const focusAfterSubmit = (await focused(page)).aria ?? (await focused(page)).tag;

      await markPaint(page);
      // Some implementations clear both fields after a success: type both again.
      const r4a = await tabTo(page, (d) => d.name === 'recipient', { max: 25 });
      steps.push({ goal: 'Destinatario (second task)', reached: r4a.reached, tabs: r4a.presses, focused: r4a.element.aria });
      if (r4a.reached) {
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.type('Teclado dos');
      }
      const r4 = await tabTo(page, (d) => d.name === 'amount', { max: 25 });
      steps.push({ goal: 'Monto (invalid amount)', reached: r4.reached, tabs: r4.presses, focused: r4.element.aria });
      if (r4.reached) {
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.type('abc');
      }
      const r5 = await tabTo(page, isAuthorize, { max: 25 });
      let submittedInvalidWith;
      if (r5.reached) {
        await page.keyboard.press('Space');
        submittedInvalidWith = 'Space on the Autorizar Pago button';
      } else {
        const back = await tabTo(page, (d) => d.name === 'amount', { max: 25 });
        if (back.reached) await page.keyboard.press('Enter');
        submittedInvalidWith = back.reached ? 'Enter in the Monto field (the button is not in the Tab order)' : 'could not submit';
      }
      const error = await waitFor(() => message(page, t), (m) => (m ?? '').includes(BAD_AMOUNT));
      await page.waitForTimeout(400);
      const focusAfterError = (await focused(page)).aria ?? (await focused(page)).tag;
      const shot = saveShot(`${t.name}-keyboard-end`, await screenshot(page));

      const ok = r1.reached && r2.reached && confirmation.ok && error.ok;
      put(t, 'keyboard', ok ? 'PASS' : 'FAIL', {
        tabOrderFromLoad: order.stops.map((s) => s.role ?? s.element),
        buttonInTabOrder: order.stops.some((s) => isAuthorize({ tag: s.tag, aria: s.role, text: '' })),
        steps,
        submittedWith,
        confirmationRead: confirmation.ok ? OK_CONFIRM('Teclado uno', '12.34') : `not read (last: ${confirmation.value})`,
        focusAfterSubmit,
        submittedInvalidWith,
        errorRead: error.ok ? (error.value.match(/Ingresa un monto válido[^.]*\./)?.[0] ?? BAD_AMOUNT) : `not read (last: ${error.value})`,
        focusAfterError,
        readHow: t.kind === 'pure' ? 'painted text (fillText log): what a sighted keyboard user sees' : 'DOM text of the message region',
        screenshot: shot,
      });
      await context.close();
    });

    test('items 3 + 4: names in the accessibility tree, messages exposed and visible', async ({ browser }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.addInitScript(INIT);
      await login(page, t);
      await page.waitForTimeout(300);
      const tree = await page.locator('body').ariaSnapshot();
      const count = (role, name) => page.getByRole(role, { name, exact: true }).count();
      const names = {
        heading: await page.getByRole('heading', { name: 'Transferencia Segura' }).count(),
        destinatario: await count('textbox', 'Destinatario'),
        monto: await count('textbox', 'Monto'),
        autorizarPago: await count('button', 'Autorizar Pago'),
      };
      const lines = tree.split('\n');
      const labelLine = lines.findIndex((l) => l.includes('Saldo disponible'));
      const moneyLine = lines.findIndex((l) => MONEY.test(l));
      const balanceExposed = labelLine >= 0 && moneyLine >= 0 && Math.abs(moneyLine - labelLine) <= 1;
      const businessTextInTree = ['Transferencia Segura', 'Saldo disponible', 'Destinatario', 'Monto', 'Autorizar Pago'].filter((s) => tree.includes(s));
      const domText = await page.evaluate(() => document.body.textContent.replace(/\s+/g, ' ').trim().slice(0, 300));
      const namesOk = names.heading >= 1 && names.destinatario >= 1 && names.monto >= 1 && names.autorizarPago >= 1 && balanceExposed;
      put(t, 'names', namesOk ? 'PASS' : 'FAIL', {
        method: 'Playwright ARIA snapshot (accessible role + name as Chromium computes them) and getByRole(name, exact)',
        countsByRoleAndName: names,
        balance: { exposed: balanceExposed, lines: [lines[labelLine], lines[moneyLine]].filter(Boolean) },
        businessTextInTree,
        ariaTree: tree.split('\n').slice(0, 30),
        visibleDomText: domText,
        note: t.profile === 'pure' ? 'Pure mounts no semantic bridge and does not require a screen reader: this is information, not a Pure failure.' : undefined,
      });

      const liveAtLoad = await rememberLiveRegions(page);
      await markPaint(page);
      await page.locator('input[name=recipient]').fill('Lector');
      await page.locator('input[name=amount]').fill('3.21');
      await submitByClick(page, t);
      const conf = await waitFor(() => message(page, t), (m) => (m ?? '').includes(OK_CONFIRM('Lector', '3.21')));
      const confExposure = await exposure(page, OK_CONFIRM('Lector', '3.21'));
      const confVisible = await messageVisibility(page, t, OK_CONFIRM('Lector', '3.21'), `${t.name}-message-confirmation`);

      await markPaint(page);
      await page.locator('input[name=recipient]').fill('Lector');
      await page.locator('input[name=amount]').fill('abc');
      await submitByClick(page, t);
      const err = await waitFor(() => message(page, t), (m) => (m ?? '').includes(BAD_AMOUNT));
      const errExposure = await exposure(page, BAD_AMOUNT);
      const errVisible = await messageVisibility(page, t, BAD_AMOUNT, `${t.name}-message-error`);

      const announced = (e) => e.inDom && !e.ariaHidden && e.live !== null && (e.live.presentAtLoad || e.live.role === 'alert' || e.role === 'alert');
      put(t, 'messagesExposed', conf.ok && err.ok && announced(confExposure) && announced(errExposure) ? 'PASS' : 'FAIL', {
        method: 'the message text is in the DOM / ARIA tree, not aria-hidden, inside an aria-live region present before the message or in a role=alert node',
        liveRegionsAtLoad: liveAtLoad,
        confirmation: { shown: conf.ok, ...confExposure },
        error: { shown: err.ok, ...errExposure },
        notTested: 'Whether NVDA / VoiceOver actually announce them is NOT TESTED (item 9).',
      });
      put(t, 'messagesVisible', conf.ok && err.ok && confVisible.ok && errVisible.ok ? 'PASS' : 'FAIL', {
        confirmation: confVisible,
        error: errVisible,
        threshold: 'DOM: text contrast >= 4.5:1 against its effective background; both: the message region has a 1st–99th percentile luminance contrast >= 3:1 (not a flat colour)',
      });
      await context.close();
    });

    test('item 5: 200 % zoom without loss of content', async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: ZOOM.width, height: ZOOM.height }, deviceScaleFactor: ZOOM.deviceScaleFactor });
      const page = await context.newPage();
      await page.addInitScript(INIT);
      await login(page, t);
      await page.waitForTimeout(500);
      const env = await page.evaluate(() => ({ innerWidth, innerHeight, devicePixelRatio, clientWidth: document.documentElement.clientWidth }));

      const required = ['Transferencia Segura', 'Saldo disponible', 'Destinatario', 'Monto', 'Autorizar Pago'];
      const want = [...required, 'MONEY', OK_CONFIRM('Zoom', '2.00'), BAD_AMOUNT];
      const check = async (label) => {
        const layout = await page.evaluate((wanted) => {
          const vw = document.documentElement.clientWidth;
          const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
          const texts = [];
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const s = (n.textContent ?? '').replace(/\s+/g, ' ').trim();
            if (!s) continue;
            const el = n.parentElement;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') continue;
            const transparent = /rgba\(.*,\s*0\)$/.test(cs.color) || cs.color === 'transparent';
            const range = document.createRange();
            range.selectNodeContents(n);
            const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
            if (!rects.length) continue;
            const r = { left: Math.min(...rects.map((x) => x.left)), right: Math.max(...rects.map((x) => x.right)), top: Math.min(...rects.map((x) => x.top)), bottom: Math.max(...rects.map((x) => x.bottom)) };
            let clippedBy = null;
            for (let a = el; a && a !== document.body; a = a.parentElement) {
              const as = getComputedStyle(a);
              if (as.overflowX === 'visible' && as.overflowY === 'visible') continue;
              const ar = a.getBoundingClientRect();
              if (r.left < ar.left - 1 || r.right > ar.right + 1 || r.top < ar.top - 1 || r.bottom > ar.bottom + 1) {
                clippedBy = `${a.tagName.toLowerCase()}${a.className ? `.${String(a.className).split(' ')[0]}` : ''}`;
                break;
              }
            }
            texts.push({ text: s.slice(0, 90), outsideX: r.left < -1 || r.right > vw + 1, clippedBy, transparent });
          }
          const inputs = [...document.querySelectorAll('input:not([type=hidden]), button')].map((el) => {
            const r = el.getBoundingClientRect();
            return { name: el.getAttribute('name') ?? el.textContent.trim().slice(0, 30), left: Math.round(r.left), right: Math.round(r.right), outsideX: r.left < -1 || r.right > vw + 1 };
          });
          // Required strings, per element (a message with inline <strong> spans several text nodes).
          const required = wanted.map((w) => {
            let best = null;
            for (const el of document.body.querySelectorAll('*')) {
              if (el.closest('[data-luxel-surface]')) continue; // canvas targets are checked from the paint log
              const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
              if (w === 'MONEY' ? /^-?\$[\d,]+\.\d{2}$/.test(text) : text.includes(w)) best = el;
            }
            if (!best) return { text: w === 'MONEY' ? 'balance amount' : w, found: false };
            const range = document.createRange();
            range.selectNodeContents(best);
            const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
            const r = rects.length ? { left: Math.min(...rects.map((x) => x.left)), right: Math.max(...rects.map((x) => x.right)), top: Math.min(...rects.map((x) => x.top)), bottom: Math.max(...rects.map((x) => x.bottom)) } : null;
            let clippedBy = null;
            for (let a = best; r && a && a !== document.body; a = a.parentElement) {
              const as = getComputedStyle(a);
              if (as.overflowX === 'visible' && as.overflowY === 'visible') continue;
              const ar = a.getBoundingClientRect();
              if (r.left < ar.left - 1 || r.right > ar.right + 1 || r.top < ar.top - 1 || r.bottom > ar.bottom + 1) {
                clippedBy = a.tagName.toLowerCase();
                break;
              }
            }
            return { text: w === 'MONEY' ? 'balance amount' : w, found: Boolean(r), outsideX: r ? r.left < -1 || r.right > vw + 1 : null, clippedBy, box: r && { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top + scrollY) } };
          });
          return { vw, scrollWidth, horizontalScroll: scrollWidth > vw + 1, texts, controls: inputs, required };
        }, want);
        const shot = saveShot(`${t.name}-zoom200-${label}`, await page.screenshot({ fullPage: true }));
        return { ...layout, screenshot: shot };
      };

      const atLoad = await check('load');
      await markPaint(page);
      await page.locator('input[name=recipient]').fill('Zoom');
      await page.locator('input[name=amount]').fill('2.00');
      await submitByClick(page, t);
      const conf = await waitFor(() => message(page, t), (m) => (m ?? '').includes(OK_CONFIRM('Zoom', '2.00')));
      const atConf = await check('confirmation');
      const paintedConf = await page.evaluate(() => window.__luxelTest.fill.slice(window.__luxelTest.mark).join(' '));
      await markPaint(page);
      await page.locator('input[name=recipient]').fill('Zoom');
      await page.locator('input[name=amount]').fill('abc');
      await submitByClick(page, t);
      const err = await waitFor(() => message(page, t), (m) => (m ?? '').includes(BAD_AMOUNT));
      const atErr = await check('error');
      const paintedErr = await page.evaluate(() => window.__luxelTest.fill.slice(window.__luxelTest.mark).join(' '));

      const evidence = { emulation: `viewport ${ZOOM.width}×${ZOOM.height} CSS px, deviceScaleFactor ${ZOOM.deviceScaleFactor} (= ${BASE_VIEWPORT.width}×${BASE_VIEWPORT.height} at 200 %)`, measuredEnvironment: env, confirmationShown: conf.ok, errorShown: err.ok };
      let ok;
      if (t.renderer === 'dom') {
        const visibleTexts = [...atLoad.texts, ...atConf.texts, ...atErr.texts].filter((x) => !x.transparent);
        // Each required string from the state where it is on screen (load, confirmation or error).
        const findings = want.map((_, i) => [atLoad, atConf, atErr].map((c) => c.required[i]).find((x) => x.found) ?? atErr.required[i]);
        const anyLost = visibleTexts.filter((x) => x.outsideX || x.clippedBy);
        ok = conf.ok && err.ok && !atLoad.horizontalScroll && !atConf.horizontalScroll && !atErr.horizontalScroll && findings.every((f) => f.found && !f.outsideX && !f.clippedBy) && anyLost.length === 0;
        Object.assign(evidence, {
          horizontalScroll: { load: atLoad.horizontalScroll, confirmation: atConf.horizontalScroll, error: atErr.horizontalScroll, scrollWidth: atErr.scrollWidth, viewport: atErr.vw },
          requiredTexts: findings,
          textsOutsideOrClipped: anyLost,
          controlsOutside: atErr.controls.filter((c) => c.outsideX),
          screenshots: [atLoad.screenshot, atConf.screenshot, atErr.screenshot],
        });
      } else {
        const geometry = await page.evaluate(() => {
          const canvases = [...document.querySelectorAll('[data-luxel-surface] canvas')].map((c) => {
            const r = c.getBoundingClientRect();
            return { cssWidth: r.width, cssHeight: r.height, left: r.left, right: r.right, top: r.top + scrollY, backingWidth: c.width, backingHeight: c.height };
          });
          return { canvases };
        });
        const layout = canvasLayout('secure-transfer');
        const c0 = geometry.canvases[0];
        const scale = c0.cssWidth / layout.width;
        const canvasBox = await page.locator('[data-luxel-surface] canvas').nth(1).boundingBox();
        const aligned = await page.evaluate(
          ({ slots, scale, origin }) =>
            [...document.querySelectorAll('[data-luxel-surface] [data-zone]')].map((el) => {
              const zone = el.dataset.zone;
              const slot = slots[zone]?.box;
              const r = el.getBoundingClientRect();
              const expected = slot ? { x: origin.x + slot.x * scale, y: origin.y + slot.y * scale, w: slot.w * scale, h: slot.h * scale } : null;
              const inside = expected ? r.left >= expected.x - 1 && r.top >= expected.y - 1 && r.right <= expected.x + expected.w + 1 && r.bottom <= expected.y + expected.h + 1 : false;
              return { zone, tag: el.tagName.toLowerCase(), inside, box: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }, slot: expected && { x: Math.round(expected.x), y: Math.round(expected.y), w: Math.round(expected.w), h: Math.round(expected.h) } };
            }),
          { slots: layout.slots, scale, origin: { x: canvasBox.x, y: canvasBox.y } },
        );
        const painted = await page.evaluate(() => window.__luxelTest.fill.join(' '));
        const paintedRequired = [...required, 'Saldo disponible'].map((s) => ({ text: s, painted: painted.includes(s) }));
        const canvasInside = geometry.canvases.every((c) => c.left >= -1 && c.right <= env.clientWidth + 1);
        const sharp = geometry.canvases.every((c) => Math.abs(c.backingWidth - c.cssWidth * env.devicePixelRatio) <= 1);
        ok =
          conf.ok &&
          err.ok &&
          !atErr.horizontalScroll &&
          canvasInside &&
          sharp &&
          aligned.every((a) => a.inside) &&
          paintedRequired.every((p) => p.painted) &&
          paintedConf.includes(OK_CONFIRM('Zoom', '2.00')) &&
          paintedErr.includes(BAD_AMOUNT);

        // A live zoom change on an already loaded page (the renderer re-reads DPR and size).
        const live = await browser.newContext({ viewport: BASE_VIEWPORT });
        const lp = await live.newPage();
        await lp.addInitScript(INIT);
        await login(lp, t);
        await lp.waitForTimeout(300);
        const cdp = await live.newCDPSession(lp);
        const before = await lp.evaluate(() => [...document.querySelectorAll('[data-luxel-surface] canvas')].map((c) => ({ backing: c.width, css: c.getBoundingClientRect().width })));
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: ZOOM.width, height: ZOOM.height, deviceScaleFactor: ZOOM.deviceScaleFactor, mobile: false });
        await lp.waitForTimeout(600);
        const after = await lp.evaluate(() => ({ dpr: devicePixelRatio, canvases: [...document.querySelectorAll('[data-luxel-surface] canvas')].map((c) => ({ backing: c.width, css: c.getBoundingClientRect().width })) }));
        const liveShot = saveShot(`${t.name}-zoom200-live-change`, await lp.screenshot({ fullPage: true }));
        await live.close();
        const liveOk = after.canvases.every((c) => Math.abs(c.backing - c.css * after.dpr) <= 1);
        ok = ok && liveOk;

        Object.assign(evidence, {
          horizontalScroll: { load: atLoad.horizontalScroll, confirmation: atConf.horizontalScroll, error: atErr.horizontalScroll, scrollWidth: atErr.scrollWidth, viewport: atErr.vw },
          canvas: { layoutWidth: layout.width, cssWidth: c0.cssWidth, scale: Number(scale.toFixed(3)), effectiveTextZoom: `${Math.round(200 * scale)} %`, insideViewport: canvasInside, backingStoreMatchesDpr: sharp, canvases: geometry.canvases },
          nativeAndBridgeAlignedToSlots: aligned,
          paintedRequired,
          paintedMessages: { confirmation: paintedConf.includes(OK_CONFIRM('Zoom', '2.00')), error: paintedErr.includes(BAD_AMOUNT) },
          liveZoomChange: { method: 'CDP Emulation.setDeviceMetricsOverride on a loaded 1280×900 page', before, after, backingStoreFollows: liveOk, screenshot: liveShot },
          paintedTextClipping: 'Canvas text is laid out in layout units, so wrapping/clipping at 200 % is identical to 100 %; the full message strings are in the fillText log.',
          screenshots: [atLoad.screenshot, atConf.screenshot, atErr.screenshot],
        });
      }
      put(t, 'zoom200', ok ? 'PASS' : 'FAIL', evidence);
      await context.close();
    });

    test('item 6: forced-colors (emulated)', async ({ browser }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.addInitScript(INIT);
      await login(page, t);
      await page.locator('input[name=recipient]').fill('Contraste');
      await page.locator('input[name=amount]').fill('abc');
      await submitByClick(page, t);
      await waitFor(() => message(page, t), (m) => (m ?? '').includes(BAD_AMOUNT));
      await page.waitForTimeout(300);
      const fills0 = await page.evaluate(() => window.__luxelTest.fill.length);
      const normalShot = await screenshot(page);
      const normalPath = saveShot(`${t.name}-forced-off`, normalShot);
      await page.emulateMedia({ forcedColors: 'active' });
      await page.waitForTimeout(600);
      const matches = await page.evaluate(() => matchMedia('(forced-colors: active)').matches);
      const fills1 = await page.evaluate(() => window.__luxelTest.fill.length);
      const forcedShot = await screenshot(page);
      const forcedPath = saveShot(`${t.name}-forced-on`, forcedShot);
      const system = new Set(Object.values(systemColors));

      const probes = { out: {}, bridge: [] };
      for (const text of ['Transferencia Segura', 'Saldo disponible', 'Destinatario', 'Monto', BAD_AMOUNT]) {
        const h = await deepest(page, text, { outsideSurface: true });
        probes.out[text] = h ? { tag: await h.evaluate((n) => n.tagName.toLowerCase()), ...(await h.evaluate(STYLE_PROBE)) } : null;
        await h?.dispose();
      }
      for (const name of ['recipient', 'amount']) {
        const l = page.locator(`input[name=${name}]`).first();
        probes.out[`input:${name}`] = (await l.count()) ? { tag: 'input', ...(await l.evaluate(STYLE_PROBE)) } : null;
      }
      const button = page.locator('button', { hasText: 'Autorizar' }).first();
      probes.out['button:Autorizar Pago'] = (await button.count())
        ? { tag: 'button', ...(await button.evaluate(STYLE_PROBE)), inCanvasBridge: await button.evaluate((b) => Boolean(b.closest('[data-luxel-surface]'))) }
        : null;
      probes.bridge = await page.evaluate(() =>
        [...document.querySelectorAll('[data-luxel-surface] [data-zone]:not(input)')].map((el) => ({ zone: el.dataset.zone, tag: el.tagName.toLowerCase(), color: getComputedStyle(el).color, text: (el.textContent ?? '').slice(0, 40) })),
      );

      let ok;
      const evidence = { emulation: "page.emulateMedia({ forcedColors: 'active' }) after load (runtime change), then a reload", matchMediaForcedColors: matches, systemColors, screenshots: { off: normalPath, on: forcedPath } };
      if (t.renderer === 'dom') {
        const canvasColor = parseColor(systemColors.Canvas);
        const textChecks = Object.entries(probes.out)
          .filter(([k]) => !k.includes(':'))
          .map(([text, p]) => {
            if (!p) return { text, found: false };
            const c = parseColor(p.color);
            const bg = parseColor(p.background) ?? canvasColor;
            return { text, found: true, color: p.color, background: p.background, isSystemColor: system.has(p.color), contrast: c && bg ? contrast(c, bg) : null };
          });
        const controlChecks = Object.entries(probes.out)
          .filter(([k]) => k.includes(':'))
          .map(([control, p]) => {
            if (!p) return { control, found: false };
            const border = parseColor(p.borderColor);
            const around = parseColor(p.parentBackground) ?? canvasColor;
            const own = parseColor(p.background) ?? around;
            const borderContrast = border && Number.parseFloat(p.borderWidth) > 0 && p.borderStyle !== 'none' ? contrast(border, around) : 1;
            const fillContrast = contrast(own, around);
            const textContrast = contrast(parseColor(p.color), own);
            return { control, found: true, color: p.color, background: p.background, border: `${p.borderWidth} ${p.borderStyle} ${p.borderColor}`, boundaryContrast: Math.max(borderContrast, fillContrast), textContrast, usesSystemColors: system.has(p.color) };
          });
        ok = matches && textChecks.every((x) => x.found && x.isSystemColor && x.contrast >= 4.5) && controlChecks.every((x) => x.found && x.boundaryContrast >= 3 && x.usesSystemColors);
        Object.assign(evidence, { texts: textChecks, controls: controlChecks, threshold: 'text: a system colour with contrast >= 4.5:1 on its background; controls: border or fill boundary >= 3:1 against the surrounding background and system-colour text' });
      } else {
        const r = async (zone, useLabel = false) => {
          const s = await slotRect(page, 'secure-transfer', zone);
          const slot = canvasLayout('secure-transfer').slots[zone];
          const box = useLabel ? slot.label : slot.box;
          const scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
          return { x: s.canvas.x + box.x * s.scale + scroll.x, y: s.canvas.y + box.y * s.scale + scroll.y, w: box.w * s.scale, h: box.h * s.scale };
        };
        const regions = {
          title: await r('title'),
          'balance label': await r('balance', true),
          'balance amount': await r('balance'),
          'Destinatario label': await r('recipient', true),
          'Destinatario input (typed text)': await r('recipient'),
          'Monto label': await r('amount', true),
          'Monto input (typed text)': await r('amount'),
          'Autorizar Pago button': await r('authorize'),
          'error message': await r('result'),
        };
        const regionChecks = {};
        for (const [name, rect] of Object.entries(regions)) {
          regionChecks[name] = { forced: await regionStats(analysis, forcedShot, rect), normal: await regionStats(analysis, normalShot, rect) };
        }
        // After a reload with forced colours already active (first paint in forced mode).
        await page.reload();
        await mounted(page, t);
        await page.waitForTimeout(600);
        const reloadShot = await screenshot(page);
        evidence.screenshots.reload = saveShot(`${t.name}-forced-reload`, reloadShot);
        const reloadChecks = {};
        for (const name of ['title', 'balance amount', 'Destinatario label', 'Autorizar Pago button']) {
          reloadChecks[name] = await regionStats(analysis, reloadShot, { ...regions[name], y: regions[name].y });
        }
        const visibleBridge = probes.bridge.filter((b) => b.tag !== 'input' && !/rgba\(.*,\s*0\)$/.test(b.color) && b.color !== 'transparent');
        const inputs = [probes.out['input:recipient'], probes.out['input:amount']].map((p) => p && { color: p.color, isSystemColor: system.has(p.color) });
        ok =
          matches &&
          fills1 > fills0 &&
          Object.values(regionChecks).every((x) => x.forced.contrastP1P99 >= 3) &&
          Object.values(reloadChecks).every((x) => x.contrastP1P99 >= 3) &&
          visibleBridge.length === 0 &&
          inputs.every((i) => i?.isSystemColor);
        Object.assign(evidence, {
          repainted: { fillTextCallsBefore: fills0, fillTextCallsAfter: fills1 },
          slotRegions: regionChecks,
          afterReload: reloadChecks,
          nativeInputs: inputs,
          bridgeTextColorsUnderForcedColors: probes.bridge,
          bridgeTextVisibleUnderForcedColors: visibleBridge,
          threshold: 'each text/control region of the canvas has a 1st–99th percentile luminance contrast >= 3:1 (text present, not one flat colour); native inputs use a system colour; the transparent bridge text stays transparent',
        });
      }
      evidence.notTested = 'Real Windows High Contrast / Contrast themes are NOT TESTED (manual script in docs/phase0-a11y.md).';
      put(t, 'forcedColors', ok ? 'PASS' : 'FAIL', evidence);
      await context.close();
    });

    test('item 8: touch (emulated) completes login and the transfer', async ({ browser }) => {
      const context = await browser.newContext(TOUCH);
      const page = await context.newPage();
      await page.addInitScript(INIT);
      await page.goto(`${t.origin}${t.login}`);
      await mounted(page, t);
      const csrf = page.locator('input[name=_csrf]');
      if ((await csrf.count()) > 0) await waitFor(() => csrf.inputValue(), (v) => Boolean(v));
      const tapButton = async (view, zone) => {
        if (t.kind === 'pure') {
          await page.locator('[data-luxel-surface] canvas').nth(1).scrollIntoViewIfNeeded();
          const r = await slotRect(page, view, zone);
          const c = center(r);
          await page.touchscreen.tap(c.x, c.y);
          return { w: Math.round(r.w), h: Math.round(r.h), how: 'touchscreen.tap at the painted button (canvas hit testing)' };
        }
        const label = MANIFESTS[view].zones.find((z) => z.zoneId === zone).label;
        const b = page.getByRole('button', { name: label }).first();
        const box = await b.boundingBox(); // before the tap: the login button goes away with the navigation
        await b.tap();
        return { w: Math.round(box.width), h: Math.round(box.height), how: 'locator.tap on the button' };
      };
      const tapType = async (name, text) => {
        const input = page.locator(`input[name=${name}]`);
        await input.tap();
        if (await input.evaluate((el) => el.value !== '')) await input.evaluate((el) => el.select());
        await page.keyboard.insertText(text); // a virtual keyboard commits text without key events
        const box = await input.boundingBox();
        return { w: Math.round(box.width), h: Math.round(box.height) };
      };
      const targets = {};
      let error = null;
      let conf = { ok: false };
      let err = { ok: false };
      let loggedIn = { ok: false };
      try {
        targets.username = await tapType('username', 'demo');
        targets.password = await tapType('password', 'luxel-demo');
        targets.entrar = await tapButton('login', 'submit');
        loggedIn = await waitFor(async () => new URL(page.url()).pathname, (p) => !p.endsWith('/login'));
        await openTransfer(page, t);
        targets.destinatario = await tapType('recipient', 'Tactil');
        targets.monto = await tapType('amount', '4.56');
        await markPaint(page);
        targets.autorizarPago = await tapButton('secure-transfer', 'authorize');
        conf = await waitFor(() => message(page, t), (m) => (m ?? '').includes(OK_CONFIRM('Tactil', '4.56')));
        await markPaint(page);
        await tapType('recipient', 'Tactil');
        await tapType('amount', 'abc');
        await tapButton('secure-transfer', 'authorize');
        err = await waitFor(() => message(page, t), (m) => (m ?? '').includes(BAD_AMOUNT));
      } catch (e) {
        error = String(e.message ?? e).split('\n')[0];
      }
      const shot = saveShot(`${t.name}-touch`, await page.screenshot({ fullPage: true }));
      put(t, 'touch', loggedIn.ok && conf.ok && err.ok ? 'PASS' : 'FAIL', {
        emulation: `hasTouch + isMobile, ${TOUCH.viewport.width}×${TOUCH.viewport.height} @${TOUCH.deviceScaleFactor}x; taps via CDP touch events; text via keyboard.insertText`,
        loggedIn: loggedIn.ok,
        confirmationRead: conf.ok,
        errorRead: err.ok ? ((err.value ?? '').match(/Ingresa un monto válido[^.]*\./)?.[0] ?? BAD_AMOUNT) : false,
        tapTargetSizesCssPx: targets,
        error,
        screenshot: shot,
        notTested: 'A physical touch device (iOS / Android, real virtual keyboard) is NOT TESTED.',
      });
      await context.close();
    });

    test('item 9: screen reader', async () => {
      put(t, 'screenReader', 'NOT TESTED', { reason: NOT_TESTED_SR, nvdaWindowsChrome: 'NOT TESTED', voiceOverMacSafari: 'NOT TESTED', voiceOverMacChrome: 'NOT TESTED' });
      expect(loadResults().scenarioA[t.name].screenReader.status).toBe('NOT TESTED');
    });
  });
}

/* ── D-mini (device-panel): the Pure-relevant items, per variant ───── */

const DEVICE = MANIFESTS['device-panel'];
const RESTART_LABEL = DEVICE.zones.find((z) => z.zoneId === 'restart').label;
const RESTART_REFUSED = 'no necesita reinicio';

async function devicePanelText(page, variant) {
  if (variant !== 'visual-pure') return ((await page.locator('[data-zone=result], [data-zone=selected]').allTextContents()).join(' ') ?? '').replace(/\s+/g, ' ');
  return page.evaluate(() => window.__luxelTest.fill.filter((s) => /Seleccionado|reiniciado|en línea: no necesita|Selecciona un/.test(s)).join(' | '));
}

async function deviceMessageVisible(page, variant, text, shotName) {
  const shot = await screenshot(page);
  const path = saveShot(shotName, shot);
  if (variant === 'dom') {
    const handle = await deepest(page, text);
    if (!handle) return { ok: false, found: false, screenshot: path };
    const el = { rect: await handle.evaluate(RECT), style: await handle.evaluate(STYLE_PROBE), role: await handle.evaluate((n) => n.getAttribute('role')) };
    await handle.dispose();
    const ratio = contrast(parseColor(el.style.color), parseColor(el.style.background ?? 'rgb(255, 255, 255)'));
    const stats = await regionStats(analysis, shot, el.rect);
    return { ok: ratio >= 4.5 && stats.contrastP1P99 >= 3, rect: el.rect, role: el.role, textContrast: ratio, pixels: stats, screenshot: path };
  }
  const canvas = page.locator('[data-luxel-surface] canvas').nth(0);
  const box = await canvas.boundingBox();
  const scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
  const layout = canvasLayout('device-panel');
  const scale = box.width / layout.width;
  const slot = layout.slots.result.box;
  const rect = { x: box.x + slot.x * scale + scroll.x, y: box.y + slot.y * scale + scroll.y, w: slot.w * scale, h: slot.h * scale };
  const stats = await regionStats(analysis, shot, rect);
  const painted = await page.evaluate(() => window.__luxelTest.fill.join(' '));
  return { ok: painted.includes(text) && stats.contrastP1P99 >= 3, paintedTextContainsMessage: painted.includes(text), slotPixels: stats, screenshot: path };
}

const DMINI = [
  { variant: 'dom', target: TARGETS.find((t) => t.name === '03-luxel-dom') },
  { variant: 'visual', target: TARGETS.find((t) => t.name === '03-luxel-visual') },
  { variant: 'visual-pure', target: TARGETS.find((t) => t.name === '03-luxel-visual-pure') },
];

for (const { variant, target: t } of DMINI) {
  test.describe(`D-mini ${variant}`, () => {
    test(`D-mini ${variant}: keyboard, Tab order, visible focus`, async ({ browser }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.addInitScript(INIT);
      await login(page, t);
      const url = `${t.origin}/${variant}/device-panel`;
      await page.goto(url);
      await mounted(page, t);
      const sampleIndexes = new Set([0, 1, 2]);
      const order = await tabOrderWithFocus(page, `dmini-${variant}`, { max: 45, sample: (d, index) => sampleIndexes.has(index) || d.zone === 'restart' });
      const focusable = order.stops.filter((s) => s.key);
      const focusStops = focusable.filter((s) => s.focus);
      putD(variant, 'focusVisible', focusStops.length && focusStops.every((s) => s.focus.visible) ? 'PASS' : 'FAIL', {
        sampled: 'the first three Tab stops and the restart button',
        stops: focusStops.map((s) => ({ role: s.role, zone: s.zone, ...s.focus })),
        note: focusStops.length === 0 ? 'No control on the page ever received keyboard focus (the device buttons are painted on the canvas only).' : undefined,
      });

      await page.goto(url);
      await mounted(page, t);
      const device = await tabTo(page, (d) => /DEV-07/.test(`${d.aria ?? ''} ${d.text}`), { max: 45 });
      let selected = { ok: false };
      let restarted = { ok: false };
      let refused = { ok: false };
      let focusAfterRestart = null;
      if (device.reached) {
        await page.keyboard.press('Enter');
        selected = await waitFor(() => devicePanelText(page, variant), (s) => (s ?? '').includes('Seleccionado: DEV-07'));
        const restart = await tabTo(page, (d) => d.zone === 'restart' || new RegExp(RESTART_LABEL).test(d.aria ?? ''), { max: 45 });
        if (restart.reached) {
          await page.keyboard.press('Enter');
          restarted = await waitFor(() => devicePanelText(page, variant), (s) => (s ?? '').includes('DEV-07 reiniciado'));
          await page.waitForTimeout(300);
          const f = await focused(page);
          focusAfterRestart = f.aria ?? f.tag;
          if (f.zone !== 'restart') await tabTo(page, (d) => d.zone === 'restart', { max: 45 });
          await page.keyboard.press('Space');
          refused = await waitFor(() => devicePanelText(page, variant), (s) => (s ?? '').includes(RESTART_REFUSED));
        }
      }
      const visible = refused.ok ? await deviceMessageVisible(page, variant, RESTART_REFUSED, `dmini-${variant}-keyboard-error`) : null;
      putD(variant, 'keyboard', selected.ok && restarted.ok && refused.ok ? 'PASS' : 'FAIL', {
        task: 'select DEV-07 (offline), restart it, restart again and read the refusal — keyboard only',
        focusableCount: focusable.length,
        tabOrderFirstAndLast: [...focusable.slice(0, 3), ...focusable.slice(-2)].map((s) => s.role),
        deviceReachedAfterTabs: device.reached ? device.presses : null,
        selected: selected.ok,
        restarted: restarted.ok,
        focusAfterRestart,
        refusalRead: refused.ok,
        refusalVisible: visible,
        note: variant === 'visual-pure' ? 'In Pure the device and restart buttons are painted only: nothing is focusable.' : undefined,
      });
      await context.close();
    });

    test(`D-mini ${variant}: touch and visible error`, async ({ browser }) => {
      const context = await browser.newContext(TOUCH);
      const page = await context.newPage();
      await page.addInitScript(INIT);
      await login(page, t);
      await page.goto(`${t.origin}/${variant}/device-panel`);
      await mounted(page, t);
      await page.waitForTimeout(300);
      const tapZone = async (zone) => {
        if (variant !== 'visual-pure') {
          const el = page.locator(/^d\d\d$/.test(zone) ? `[data-zone=devices][data-key=${zone}]` : `[data-zone=${zone}]`).first();
          await el.tap();
          const b = await el.boundingBox();
          return { w: Math.round(b.width), h: Math.round(b.height) };
        }
        const canvas = page.locator('[data-luxel-surface] canvas').nth(1);
        await canvas.scrollIntoViewIfNeeded();
        const r = await slotRect(page, 'device-panel', zone);
        const c = center(r);
        await page.touchscreen.tap(c.x, c.y);
        return { w: Math.round(r.w), h: Math.round(r.h) };
      };
      const sizes = {};
      let error = null;
      let selected = { ok: false };
      let restarted = { ok: false };
      let refused = { ok: false };
      try {
        sizes.device = await tapZone('d14');
        selected = await waitFor(() => devicePanelText(page, variant), (s) => (s ?? '').includes('Seleccionado: DEV-14'));
        sizes.restart = await tapZone('restart');
        restarted = await waitFor(() => devicePanelText(page, variant), (s) => (s ?? '').includes('DEV-14 reiniciado'));
        await page.waitForTimeout(300);
        await tapZone('restart');
        refused = await waitFor(() => devicePanelText(page, variant), (s) => (s ?? '').includes(RESTART_REFUSED));
      } catch (e) {
        error = String(e.message ?? e).split('\n')[0];
      }
      const visible = refused.ok ? await deviceMessageVisible(page, variant, RESTART_REFUSED, `dmini-${variant}-touch-error`) : null;
      const canvasScale = variant === 'dom' ? null : await page.locator('[data-luxel-surface] canvas').nth(1).evaluate((c, w) => Number((c.getBoundingClientRect().width / w).toFixed(3)), canvasLayout('device-panel').width);
      putD(variant, 'touch', selected.ok && restarted.ok && refused.ok ? 'PASS' : 'FAIL', {
        task: 'tap DEV-14 (offline), tap restart, tap restart again and read the refusal',
        emulation: `hasTouch + isMobile, ${TOUCH.viewport.width}×${TOUCH.viewport.height} @${TOUCH.deviceScaleFactor}x`,
        selected: selected.ok,
        restarted: restarted.ok,
        refusalRead: refused.ok,
        tapTargetSizesCssPx: sizes,
        canvasScale,
        error,
        notTested: 'A physical touch device is NOT TESTED.',
      });
      putD(variant, 'messagesVisible', visible?.ok ? 'PASS' : 'FAIL', { message: `the refusal "… ${RESTART_REFUSED}"`, ...(visible ?? { reason: 'the refusal was never shown' }) });
      await context.close();
    });
  });
}

/* ── ADR-078 (0.6.0): the link for a start that fails, per Luxel variant ───── */

// Unlike the checklist items above, these are rules of the framework and are asserted: the link every document
// carries is out of the accessibility tree while the page is healthy, and is an ordinary named link, inside a
// polite live region that was in the document from the start, once it is shown. What a screen reader says when it
// appears is NOT TESTED (no screen reader is run here; see item 9).
const START_AGAIN = '[data-luxel-context] ~ [aria-live="polite"] > a';
const START_AGAIN_TEXT = 'Volver a cargar la página';

for (const { variant, target: t } of DMINI) {
  test.describe(`start again ${variant}`, () => {
    test(`ADR-078 ${variant}: the link is absent from the accessibility tree while hidden, present by role and name when shown, in a live region of the document`, async ({ browser }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      // The harness reads the Pure profile's balance from the painted text: its recorder, as in the items above.
      await page.addInitScript(INIT);
      await login(page, t);
      // Healthy page: in the document, not rendered, and not in the tree by role or in the snapshot.
      await expect(page.locator(START_AGAIN)).toHaveCount(1);
      await expect(page.locator(START_AGAIN)).toBeHidden();
      expect(await page.getByRole('link', { name: START_AGAIN_TEXT }).count()).toBe(0);
      expect(await page.locator('body').ariaSnapshot()).not.toContain(START_AGAIN_TEXT);
      await page.close();

      // The same page with the core module failing to load: nothing of the framework runs.
      const broken = await context.newPage();
      await broken.route(/\/_luxel\/r\/luxel-core\.[0-9a-f]+\.js$/, (route) => route.abort('failed'));
      const response = await broken.goto(`${t.origin}${t.page}`);
      // The live region and the link are the server's markup: there before any script could add them.
      expect(await response.text()).toContain(`<div aria-live="polite"><a href="${t.page}">${START_AGAIN_TEXT}</a></div>`);
      expect(await broken.getByRole('link', { name: START_AGAIN_TEXT }).count()).toBe(0);
      expect(await broken.locator('body').ariaSnapshot()).not.toContain(START_AGAIN_TEXT);
      const link = broken.getByRole('link', { name: START_AGAIN_TEXT, exact: true });
      await expect(link).toHaveCount(1, { timeout: 12_000 });
      expect(await broken.evaluate(() => performance.now())).toBeGreaterThanOrEqual(8000);
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href', t.page);
      expect(await link.evaluate((a) => a.parentElement.getAttribute('aria-live'))).toBe('polite');
      expect(await broken.locator('body').ariaSnapshot()).toContain(`link "${START_AGAIN_TEXT}"`);
      expect(await broken.locator('[data-luxel-context]').first().getAttribute('data-luxel-phase')).toBeNull();
      // Reachable by keyboard like any link.
      await link.focus();
      await expect(link).toBeFocused();
      await context.close();
    });
  });
}

test('results file is complete', () => {
  const results = JSON.parse(readFileSync(RESULTS_FILE, 'utf8'));
  for (const t of TARGETS) {
    for (const item of ['autocomplete', 'keyboardLogin', 'keyboard', 'focusVisible', 'names', 'messagesExposed', 'messagesVisible', 'zoom200', 'forcedColors', 'touch', 'screenReader']) {
      expect(results.scenarioA[t.name]?.[item]?.status, `${t.name} ${item}`).toMatch(/^(PASS|FAIL|NOT TESTED)$/);
    }
  }
  for (const { variant } of DMINI) for (const item of ['keyboard', 'focusVisible', 'touch', 'messagesVisible']) expect(results.deviceMini[variant]?.[item]?.status, `${variant} ${item}`).toMatch(/^(PASS|FAIL|NOT TESTED)$/);
});
