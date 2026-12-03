// Phase 0 accessibility checklist (H-CANVAS-A11Y evidence) across 01–05 and 03 ×3,
// plus the Pure-relevant items on D-mini. Chromium only.
// Needs `npm run db:up` and `npm run build` first. Run with `npm run test:a11y`.
// A checklist item failing for an implementation is a finding recorded in
// .results/a11y.json, not a test failure: tests assert only harness integrity.
import { defineConfig } from '@playwright/test';

// One id per run, shared by the runner and its workers (a restarted worker keeps the results so far).
process.env.A11Y_RUN ??= Date.now().toString(36);

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['json', { outputFile: '.results/a11y-report.json' }]],
  use: { browserName: 'chromium', headless: true, viewport: { width: 1280, height: 900 }, actionTimeout: 10_000, navigationTimeout: 20_000 },
});
