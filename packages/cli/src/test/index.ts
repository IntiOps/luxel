// @luxel-framework/cli/test: screen tests without a browser (Sprint 12.3, criterion D4, ADR-061 §5).
//
//   import { open, test } from '@luxel-framework/cli/test';
//
//   test('adding a contact shows it and its message', async (t) => {
//     const page = await open('contacts', { as: { userId: 'u1', roles: ['user'] } });
//     page.fill({ Name: 'Ada Lovelace', Email: 'ada@example.com' });
//     await page.press('Add');
//     t.equal(page.status(), 'Contact Ada Lovelace added.');
//     t.deepEqual(page.rows('Contacts').map((r) => r.cells[0]), ['Ada Lovelace']);
//   });
//
// The tests run against the BUILT app (`luxel build` first; `luxel test` refuses an old build), on the
// real host started on loopback for the test process, with the app's own bindings (its in-memory
// stores, when that is what they are). Runner: node:test.
import assert from 'node:assert/strict';
import { after, test as nodeTest, type TestContext } from 'node:test';
import type { SessionPrincipal } from '@luxel-framework/gateway';
import { refuseProduction, ScreenTestError } from './app.js';
import { closeHost, openSession, testHost } from './host.js';
import { Page, type ScreenRef, screenId } from './page.js';

export { ScreenTestError } from './app.js';
export { type ActionModel, type FieldModel, Page, type PressResult, type RowModel, type ScreenRef, type ZoneSelector } from './page.js';

export interface OpenOptions {
  /**
   * Open the page signed in as this principal: the harness asks the app's own session store for a
   * session (it skips the sign-in screen, not one check after it). Tests only: the harness does not
   * run with LUXEL_ENV=production.
   */
  as?: SessionPrincipal;
  /** The variant (URL prefix) to open; default: the app's first Luxel DOM variant with slot projection. */
  variant?: string;
}

/**
 * Opens a screen as a browser would: GET its page from the host (redirects followed, so a screen
 * that needs a session lands on the sign-in screen) and resume it. `page.screen` says where it is.
 */
export async function open(screen: ScreenRef, options: OpenOptions = {}): Promise<Page> {
  refuseProduction();
  const id = screenId(screen);
  const host = await testHost();
  const view = host.config.views[id];
  if (!view) throw new ScreenTestError(`the app has no screen "${id}" (it has: ${Object.keys(host.config.views).join(', ')})`);
  const usable = Object.entries(host.config.variants).filter(([name, variant]) => variant.renderer === 'dom' && variant.projection === 'slots' && (!view.variants || view.variants.includes(name)));
  const variant = options.variant ?? usable[0]?.[0];
  if (variant === undefined || !usable.some(([name]) => name === variant)) {
    throw new ScreenTestError(`screen "${id}" has no ${options.variant ? `variant "${options.variant}" that is` : 'variant'} rendered by Luxel DOM with slot projection (luxel test reads filled pages)`);
  }
  const page = new Page(host, variant, options.as ? await openSession(host, options.as) : undefined);
  await page.goto(id);
  return page;
}

/** Stops the test process's host. Registered to run after the file's last test; callable by hand outside node:test. */
export const close = closeHost;

// One host per test file (node:test runs each file in its own process): stopped when its tests end,
// so the process can exit.
after(() => closeHost());

/** What a screen test asserts with: node:assert's strict functions, and node:test's own context. */
export interface ScreenTest {
  equal: typeof assert.equal;
  notEqual: typeof assert.notEqual;
  deepEqual: typeof assert.deepEqual;
  ok: typeof assert.ok;
  match: typeof assert.match;
  rejects: typeof assert.rejects;
  throws: typeof assert.throws;
  fail: typeof assert.fail;
  /** node:test's context (t.context.diagnostic, t.context.skip, sub-tests). */
  context: TestContext;
}

/** node:test's `test`, with the assertions at hand. */
export function test(name: string, fn: (t: ScreenTest) => void | Promise<void>): Promise<void> {
  return nodeTest(name, (context) =>
    fn({ equal: assert.equal, notEqual: assert.notEqual, deepEqual: assert.deepEqual, ok: assert.ok, match: assert.match, rejects: assert.rejects, throws: assert.throws, fail: assert.fail, context }),
  );
}
