// H-TAMPER (L1 and L2 attacker scripts) across 01–05 (03 in its three variants).
// Chromium only. Needs `npm run db:up` and `npm run build` first.
// An attack that succeeds is a measurement, not a test failure: the
// assertions in tamper.spec.mjs only guard the harness itself.
import { defineConfig } from '@playwright/test';

// One id per invocation, shared by the runner and every (re)started worker.
process.env.TAMPER_SESSION ??= Date.now().toString(36);

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['json', { outputFile: '.results/tamper-report.json' }]],
  use: { browserName: 'chromium', headless: true, viewport: { width: 1280, height: 900 } },
});
