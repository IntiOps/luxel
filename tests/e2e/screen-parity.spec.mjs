// Sprint 12.3, criterion D4 ("parity with the E2E on the same cases"): the cases of the fixture app
// (tests/fixtures/screen-app/tests/cases.mjs) in a browser. The screen tests run the same table on
// the page model with @luxel-framework/cli/test (tests/fixtures/screen-app/tests/contacts.test.mjs, run by
// tests/conformance/luxel-test.test.mjs); here each step is what a person does in Chromium and each
// expectation is read from the document. A case that passes in one runner and fails in the other is
// a difference between the page model and the browser.
//
// One luxel-host for the file, one node, the app's in-memory stores (as the screen tests have one
// host per test file); the cases run in the table's order. The host is started with spawn, not
// through luxel-host.mjs: the fixture keeps its data in the process, so it is never a cluster.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { cases } from '../fixtures/screen-app/tests/cases.mjs';
import { HOST, screenApp } from '../helpers/screen-app.mjs';
import { port } from './ports.mjs';

const PORT = port(189);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const VARIANT = 'dom';
let app;
let host;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  app = screenApp();
  const { LUXEL_ENV: _unset, ...env } = process.env;
  host = spawn(process.execPath, [HOST, join(app.dir, 'luxel.config.json')], {
    cwd: app.dir,
    env: { ...env, PORT: String(PORT), LUXEL_VIEW_KEYS: `parity:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('host did not start');
});

test.afterAll(() => {
  host?.kill();
  app?.remove();
});

/** The compiled view of the page shown: where a collection's label and the status zone's id are (the DOM page does not print a collection's label). */
const manifests = new Map();
async function manifestOf(page) {
  const url = await page.locator('[data-luxel-context]').first().getAttribute('data-luxel-manifest');
  if (!manifests.has(url)) manifests.set(url, await (await page.request.get(`${ORIGIN}${url}`)).json());
  return manifests.get(url);
}
async function collection(page, label) {
  const zone = (await manifestOf(page)).zones.find((z) => z.kind === 'collection' && z.label === label);
  expect(zone, `the view has a collection labelled "${label}"`).toBeTruthy();
  const list = page.locator(`[data-zone="${zone.zoneId}"]:not([data-key])`);
  return { kind: zone.collection.itemKind, list, items: list.locator(':scope > [data-key]') };
}

async function runSteps(page, steps) {
  for (const step of steps) {
    if (step.open) {
      await page.goto(`${ORIGIN}/${VARIANT}/${step.open}`);
    } else if (step.fill) {
      for (const [label, value] of Object.entries(step.fill)) await page.getByLabel(label, { exact: true }).fill(value);
    } else if (step.press) {
      await page.getByRole('button', { name: step.press, exact: true }).click();
    } else if (step.pressIn) {
      const { kind, list, items } = await collection(page, step.pressIn.collection);
      if (kind === 'action') await list.getByRole('button', { name: step.pressIn.row, exact: true }).click();
      else await items.filter({ has: page.getByText(step.pressIn.row, { exact: true }) }).getByRole('button', { name: step.pressIn.action, exact: true }).click();
    } else if (step.expect) {
      const { screen, title, status, text = {}, field = {}, rows = {} } = step.expect;
      // The screen first: after a navigation, everything else is read from the page arrived at.
      if (screen !== undefined) await expect(page).toHaveURL(`${ORIGIN}/${VARIANT}/${screen}`);
      if (title !== undefined) await expect(page).toHaveTitle(title);
      if (status !== undefined) {
        const zones = (await manifestOf(page)).zones.filter((z) => z.kind === 'status');
        expect(zones.length, 'the view has one status zone').toBe(1);
        await expect(page.locator(`[data-zone="${zones[0].zoneId}"]`)).toHaveText(status);
      }
      for (const [id, value] of Object.entries(text)) await expect(page.locator(`[data-zone="${id}"]`)).toHaveText(value);
      for (const [label, value] of Object.entries(field)) await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
      for (const [label, expected] of Object.entries(rows)) {
        const { kind, items } = await collection(page, label);
        await expect(items).toHaveCount(expected.length);
        for (const [index, cells] of expected.entries()) {
          // A plain item is its own text; a row has one element per text slot, in order.
          const shown = kind === 'row' ? items.nth(index).locator('[data-f^="t"], [data-f*=" t"]') : items.nth(index);
          for (const [cell, value] of cells.entries()) await expect(kind === 'row' ? shown.nth(cell) : shown).toHaveText(value);
        }
      }
    } else {
      throw new Error(`unknown step ${JSON.stringify(step)}`);
    }
  }
}

for (const { name, steps } of cases) {
  test(name, async ({ page }) => {
    await runSteps(page, steps);
  });
}
