// The specs written to run in every engine, in Firefox and in WebKit (Chromium runs them with the suites they
// belong to: playwright.config.mjs and ../a11y/playwright.config.mjs, both Chromium only).
// Needs `npm run db:up` and `npm run build` first. Run with `npm run test:e2e:engines`, or one engine with
// `npm run test:e2e:engines -- --project=firefox`.
//
// To add a spec here it must hold in the three engines. A spec that signs in gets its origin from tls-front.mjs:
// WebKit stores no Secure cookie over http://127.0.0.1, so there the host is served through a TLS front (Caddy;
// Docker or a `caddy` binary). A spec that cannot hold in an engine says so itself, at its test.skip.
import { defineConfig } from '@playwright/test';

export const ENGINE_SPECS = ['e2e/container-queries.spec.mjs', 'e2e/reads-supersede.spec.mjs', 'e2e/reads-cancel.spec.mjs', 'e2e/reads-zones.spec.mjs', 'e2e/load-parts.spec.mjs', 'a11y/collection-label.spec.mjs'];

export default defineConfig({
  testDir: '..',
  testMatch: ENGINE_SPECS.map((spec) => `**/${spec}`),
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { headless: true, viewport: { width: 1280, height: 900 }, actionTimeout: 10_000, navigationTimeout: 20_000 },
  projects: [
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
