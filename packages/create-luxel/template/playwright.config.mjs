// End-to-end test of the built app with luxel-host, as it runs in production (one node).
import { randomBytes } from 'node:crypto';
import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 4410);

export default defineConfig({
  testDir: 'tests',
  // Only the browser spec: tests/*.test.mjs are the screen tests (`npm test`, no browser).
  testMatch: '**/*.spec.mjs',
  timeout: 30_000,
  use: { baseURL: `http://localhost:${PORT}`, browserName: 'chromium' },
  webServer: {
    command: 'npx luxel-host luxel.config.json',
    url: `http://localhost:${PORT}/healthz`,
    reuseExistingServer: false,
    // A fresh key per run: luxel-host never generates one itself.
    env: { PORT: String(PORT), LUXEL_VIEW_KEYS: `e2e:${randomBytes(32).toString('base64')}` },
  },
});
