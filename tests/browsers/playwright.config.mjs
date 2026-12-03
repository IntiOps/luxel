// Sprint 11 (SEC-STATIC-REVIEW, ADR-049): the static login in the three engines Playwright ships.
// Needs `npm run build` and `npx playwright install chromium firefox webkit`.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  workers: 1,
  timeout: 90_000,
  reporter: [['list'], ['json', { outputFile: '.results/browsers.json' }]],
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', headless: true } },
    { name: 'firefox', use: { browserName: 'firefox', headless: true } },
    { name: 'webkit', use: { browserName: 'webkit', headless: true } },
  ],
});
