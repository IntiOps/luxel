// A one-view app in the older authoring form (server/contract.ts, server/events.ts) with two tables
// (Sprint 12.3, C14): the 12 months of a year, exempt from the page size where the collection is
// declared, and a paginated table that is not. tests/security/s12-3-collection-exemption.test.mjs
// builds it, checks it and serves it; the same test writes the screen form of it.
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
    report: { public: true },
  },
  variants: {
    dom: { renderer: 'dom', projection: 'slots' },
  },
  home: '/dom/report',
  policies: {
    maxCollectionItems: 50,
    pageSize: 10,
    allowedEvents: 'contract',
    publicMaxDataClass: 'public',
  },
});
