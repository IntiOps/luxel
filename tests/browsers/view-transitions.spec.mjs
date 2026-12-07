import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { freePorts } from '../helpers/free-port.mjs';
import { prepareTransitionsApps, serveTransitionsApp } from './helpers/transitions-app.mjs';

let scratch;
let enabled;
let disabled;
let modules;

test.beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'luxel-browser-transitions-'));
  const builds = await prepareTransitionsApps(scratch);
  modules = builds.modules;
  const [enabledPort, disabledPort] = await freePorts(2);
  enabled = await serveTransitionsApp(builds.enabled, enabledPort);
  disabled = await serveTransitionsApp(builds.disabled, disabledPort);
});

test.afterAll(async () => {
  await Promise.all([enabled?.stop(), disabled?.stop()]);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function expectView(page, response, view, path) {
  expect(response?.status(), path).toBe(200);
  expect(response.request().redirectedFrom(), path).toBeNull();
  await expect(page).toHaveURL(`${enabled.origin}${path}`);
  await page.waitForLoadState('load');
  const context = page.locator(`[data-luxel-context][data-luxel-view="${view}"]`);
  await expect(context.locator('.panel')).toHaveCSS('padding-top', '16px');
  const stylesheet = page.locator(`head link[rel="stylesheet"][href^="/_luxel/a/luxel-view-transitions-${view}."]`);
  await expect(stylesheet).toHaveCount(1);
  expect(await stylesheet.evaluate((link) => Boolean(link.sheet)), `${view} transition stylesheet loaded`).toBe(true);
  await expect(context).toHaveAttribute('data-luxel-phase', 'mounted');
}

async function observeReveal(page) {
  return page.evaluate(async () => {
    // pagereveal is dispatched before the first rendering update's animation frame callbacks.
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    const { reveal, finished } = window.__luxelTransitionTest;
    const result = await reveal;
    await finished;
    return {
      revealed: Boolean(reveal),
      ran: result?.ran ?? false,
      name: result?.name ?? null,
      error: result?.error ?? null,
    };
  });
}

for (const reducedMotion of ['no-preference', 'reduce']) {
  const title = reducedMotion === 'reduce'
    ? 'reduced-motion navigation loads both views without a transition'
    : 'navigation loads both views with a native transition where supported';
  test(title, async ({ page, browser }, testInfo) => {
    await page.emulateMedia({ reducedMotion });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.addInitScript(() => {
      // Test observation only. The fixture opts in and names its elements through CSS.
      const observation = { violations: [], reveal: null, finished: null };
      window.__luxelTransitionTest = observation;
      document.addEventListener('securitypolicyviolation', (event) => {
        observation.violations.push(`${event.effectiveDirective} ${event.blockedURI}`);
      });
      window.addEventListener('pagereveal', (event) => {
        const transition = event.viewTransition;
        if (!transition) {
          observation.reveal = Promise.resolve({ ran: false });
          return;
        }
        // The compiled name applies only while the transition is active. Read it once the
        // browser has captured the destination, before waiting for the animation to finish.
        observation.reveal = transition.ready.then(
          () => {
            const panel = document.querySelector('.panel');
            return { ran: true, name: panel && getComputedStyle(panel).getPropertyValue('view-transition-name') };
          },
          (error) => ({ ran: true, error: String(error) }),
        );
        observation.finished = transition.finished;
      }, { once: true });
    });
    const expectNoErrors = async (path) => {
      expect(await page.evaluate(() => window.__luxelTransitionTest.violations), `${path} CSP violations`).toEqual([]);
      expect(errors, `${path} console and page errors`).toEqual([]);
    };

    const home = await page.goto(`${enabled.origin}/`);
    await expectView(page, home, 'index', '/');
    const { supportsTransitions, prefersReducedMotion } = await page.evaluate(() => ({
      supportsTransitions: 'onpagereveal' in window
        && 'CSSViewTransitionRule' in window
        && CSS.supports('view-transition-name', 'hero'),
      prefersReducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    }));
    const engine = `${testInfo.project.name} ${browser.version()}`;
    testInfo.annotations.push({ type: 'engine', description: engine });
    testInfo.annotations.push({ type: 'cross-document support', description: String(supportsTransitions) });
    expect(prefersReducedMotion).toBe(reducedMotion === 'reduce');
    await expectNoErrors('/');

    const expectedTransition = supportsTransitions && !prefersReducedMotion;
    for (const { name, view, path } of [
      { name: 'Detail', view: 'detail', path: '/detail' },
      { name: 'Home', view: 'index', path: '/' },
    ]) {
      const link = page.getByRole('link', { name, exact: true });
      await expect(link).toHaveAttribute('href', path);
      const [response] = await Promise.all([
        page.waitForResponse((response) => response.url() === `${enabled.origin}${path}` && response.request().isNavigationRequest()),
        link.click(),
      ]);
      await expectView(page, response, view, path);
      const observed = await observeReveal(page);
      const outcome = observed.ran ? `view transition (${observed.name ?? observed.error})` : 'plain page load';
      testInfo.annotations.push({ type: 'navigation', description: `${engine} ${reducedMotion} → ${path}: ${outcome}` });
      if (supportsTransitions) expect(observed.revealed, `${path} pagereveal`).toBe(true);
      expect(observed.ran, `${path} view transition`).toBe(expectedTransition);
      expect(observed.error, `${path} transition readiness`).toBeNull();
      if (expectedTransition) expect(observed.name, `${path} transition name`).toBe('hero');
      await expectNoErrors(path);
    }
  });
}

test('transition opt-in preserves the document CSP and served runtime module hashes', async ({ request }) => {
  for (const path of ['/', '/detail']) {
    const [on, off] = await Promise.all([enabled, disabled].map(({ origin }) => request.get(`${origin}${path}`, { maxRedirects: 0 })));
    expect(on.status(), path).toBe(200);
    expect(off.status(), path).toBe(200);
    expect(await on.text()).toContain('luxel-view-transitions-');
    expect(await off.text()).not.toContain('luxel-view-transitions-');
    const policy = off.headers()['content-security-policy'];
    expect(policy).toContain("default-src 'none'");
    expect(on.headers()['content-security-policy'], path).toBe(policy);
  }

  for (const { file, sha256 } of Object.values(modules)) {
    for (const { origin } of [enabled, disabled]) {
      const response = await request.get(`${origin}/_luxel/r/${file}`, { maxRedirects: 0 });
      expect(response.status(), file).toBe(200);
      expect(createHash('sha256').update(await response.body()).digest('hex'), file).toBe(sha256);
    }
  }
});
