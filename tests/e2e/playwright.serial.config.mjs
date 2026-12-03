// The timing-sensitive E2E specs (IDLE, F6), one worker, after the parallel ones (Sprint 6, Step 7).
import { defineConfig } from '@playwright/test';
import base, { SERIAL } from './playwright.config.mjs';

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: SERIAL,
  workers: 1,
  reporter: [['list'], ['json', { outputFile: '.results/e2e-serial.json' }]],
});
