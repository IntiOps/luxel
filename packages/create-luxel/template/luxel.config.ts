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
    // 9.35 KiB: the heaviest page (core + collection, 9 189 B) plus the module a page loads at start when its
    // load leaves a value pending (368 B): 9 557 B. With less, such a page is answered whole (ADR-073).
    jsBudgetKiB: 9.35,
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
//   LUXEL_PROVENANCE_KEYS=k1:<public key>  production serves only a signed build (see the guide's signing step)
// For more than one node (LUXEL_NODES=3), bind a shared sessionStore, rateLimiter, revocations and
// eventStore in server/bindings.mjs. Use a shared loadRateLimiter if you set one. Static views
// need replayGuard and publicRateLimiter, public sign-in views need publicRateLimiter, and
// public non-static views need anonymousRateLimiter and sessionStartLimiter. If you add dynamic
// surfaces, bind a shared surfaceStore too. Put TLS in front (the session cookie is __Host-… and
// Secure) and run `npm run build` in your deploy pipeline.
