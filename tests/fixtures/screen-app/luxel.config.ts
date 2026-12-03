// Your app's configuration. `luxel build` reads it; nothing here reaches the browser.
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  lang: 'en',
  titleSuffix: ' · Luxel app',
  // Build outputs go next to this file (they are in .gitignore): luxel.config.json, manifests/,
  // pages/, assets/ and .luxel/ (server-only).
  outDir: '.',
  // Screens live in src/screens/<id>.screen.tsx: each one declares its own state, events and route.
  server: {
    bindings: 'server/bindings.mjs',
  },
  styles: ['src/styles.css'],
  messages: {
    network: 'Could not reach the server. Check your connection and try again.',
    unexpected: 'Something went wrong. Reload the page.',
  },
  variants: {
    dom: { renderer: 'dom', projection: 'slots' },
  },
  home: '/dom/contacts',
  // Checked by `luxel check` on every build (docs/guide/security.md).
  policies: {
    jsBudgetKiB: 9,
    maxCollectionItems: 50,
    pageSize: 10,
    maxPayloadBytes: 16 * 1024,
    allowedEvents: 'contract',
    allowedComponents: ['Text', 'Field', 'Select', 'Action', 'Status', 'Collection', 'Chart', 'Logout'],
    publicMaxDataClass: 'public',
  },
});

