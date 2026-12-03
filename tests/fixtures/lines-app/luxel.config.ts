// A one-view app with form rows (Sprint 12.3, C14): a row collection with inputs, at most 5 lines,
// whose rows the browser holds and sends with the events that declare them (`fields={['lines']}`).
// tests/security/s12-3-collection-bound-rows.test.mjs builds it and serves it.
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  lang: 'en',
  outDir: '.',
  server: {
    bindings: 'server/bindings.mjs',
    contract: 'server/contract.ts',
    events: 'server/events.ts',
  },
  styles: ['src/styles.css'],
  views: {
    sheet: { public: true },
  },
  variants: {
    dom: { renderer: 'dom', projection: 'slots' },
  },
  home: '/dom/sheet',
  policies: {
    maxCollectionItems: 50,
    maxRows: 50,
    allowedEvents: 'contract',
    publicMaxDataClass: 'public',
  },
});
