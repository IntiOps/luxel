// E2E for Scenario A and D-mini across 01–05 (03 in its variants). Chromium only.
// Needs `npm run db:up` and `npm run build` first.
//
// Sprint 6 (Step 7): spec files run in parallel, each worker with its own ports (ports.mjs); the
// timing-sensitive specs (IDLE in scenario-a, F6 in sprint4-regressions) run afterwards, alone,
// with playwright.serial.config.mjs (npm run test:e2e runs both).
import { defineConfig } from '@playwright/test';
import { CLUSTER, workerLimit } from './ports.mjs';

export const SERIAL = ['scenario-a.spec.mjs', 'sprint4-regressions.spec.mjs'];

// The port plan is checked here, before any worker starts: the base when ports.mjs is loaded (above), the
// number of workers below. A run that cannot keep the plan stops with the reason instead of failing spec by spec.
const WORKERS = Number(process.env.E2E_WORKERS ?? 4);
if (WORKERS > workerLimit(CLUSTER)) {
  throw new Error(`E2E_WORKERS=${WORKERS}: ${CLUSTER ? 'in cluster mode ' : ''}a run has at most ${workerLimit(CLUSTER)} workers, the ones its block of ports holds. See tests/e2e/ports.mjs.`);
}

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  testIgnore: SERIAL,
  workers: WORKERS,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['json', { outputFile: '.results/e2e.json' }]],
  use: { browserName: 'chromium', headless: true, viewport: { width: 1280, height: 900 } },
});
