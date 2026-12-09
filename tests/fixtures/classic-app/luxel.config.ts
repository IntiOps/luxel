// Your app's configuration. `luxel build` reads it; nothing here reaches the browser.
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  lang: 'en',
  titleSuffix: ' · Luxel app',
  // Build outputs go next to this file (they are in .gitignore): luxel.config.json, manifests/,
  // pages/, assets/ and .luxel/ (server-only).
  outDir: '.',
  server: {
    bindings: 'server/bindings.mjs',
    contract: 'server/contract.ts',
    events: 'server/events.ts',
  },
  styles: ['src/styles.css'],
  messages: {
    network: 'Could not reach the server. Check your connection and try again.',
    unexpected: 'Something went wrong. Reload the page.',
  },
  views: {
    // A static public view: one page for everyone, no session until the login succeeds
    // (docs/guide/sessions.md). `identity` names the input the login rate limit counts per account.
    login: { public: true, static: true, identity: 'username' },
    contacts: { loginView: 'login' },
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
    allowedComponents: ['Text', 'Field', 'Select', 'Action', 'Status', 'Collection', 'Chart'],
    publicMaxDataClass: 'public',
  },
});

// ── Production (docs/guide/production.md) ────────────────────────────────────────────────────
// Nothing to change here. In production set, in the environment, never in the code:
//   LUXEL_ENV=production                  the host refuses to start with an unsafe setup
//   LUXEL_VIEW_KEYS=k1:<32+ random bytes, base64>   from your secret store, the same on every node
//   LUXEL_PROVENANCE_KEYS=k1:<public key>  production serves only a build signed with `npm run sign`
//                                          (LUXEL_SIGNING_KEY stays in your pipeline; `npx luxel keygen`)
// and, for more than one node (LUXEL_NODES=3), shared stores in server/bindings.mjs: sessions,
// rate limits, the replay guard, the revocation list and the event store in PostgreSQL (@luxel-framework/postgres). Put TLS in front (the session
// cookie is __Host-…; Secure) and run `npm run build` in your deploy pipeline.
