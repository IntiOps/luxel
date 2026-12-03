// Your app's configuration. `luxel build` reads it; nothing here reaches the browser.
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  lang: 'en',
  titleSuffix: ' · Luxel app',
  // Build outputs go next to this file (they are in .gitignore): luxel.config.json, manifests/,
  // pages/, assets/ and .luxel/ (server-only).
  outDir: '.',
  // The screens are src/screens/<view id>.screen.tsx: each one declares its own state, messages,
  // policies, handlers, view and route. The build generates the contract from them.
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
  // There is no `home`: the screen that declares the path "/" (contacts) is the home page.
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

// ── Production (docs/guide/production.md) ────────────────────────────────────────────────────
// Nothing to change here. In production set, in the environment, never in the code:
//   LUXEL_ENV=production                  the host refuses to start with an unsafe setup
//   LUXEL_VIEW_KEYS=k1:<32+ random bytes, base64>   from your secret store, the same on every node
//   LUXEL_PROVENANCE_KEYS=k1:<public key>  production serves only a build signed with `npm run sign`
//                                          (LUXEL_SIGNING_KEY stays in your pipeline; `npx luxel keygen`)
// and, for more than one node (LUXEL_NODES=3), shared stores in server/bindings.mjs: sessions,
// rate limits, the replay guard and the revocation list in PostgreSQL (@luxel-framework/postgres). Put TLS in front (the session
// cookie is __Host-…; Secure) and run `npm run build` in your deploy pipeline.
