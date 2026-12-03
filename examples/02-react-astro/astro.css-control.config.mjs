// Sprint 7 fairness control (ADR-023): 02-react-astro-css, built with
// `astro build --config astro.css-control.config.mjs` into dist-css/. The original
// configuration (astro.config.ts) is imported unchanged; this only adds:
//   - per-page pruned CSS (css-control.mjs), which Astro inlines and hashes into its CSP;
//   - assetsInlineLimit 4097: Astro inlines when a stylesheet is `< assetsInlineLimit` bytes, so
//     this is exactly the "at most 4 096 B" rule ADR-015 adopted for Luxel (Astro's default,
//     4096, would only inline up to 4 095 B). The app imports no other asset it could inline.
import { fileURLToPath } from 'node:url';
import { mergeConfig } from 'astro/config';
import base from './astro.config';
import { cssControl } from './css-control.mjs';
import { streaming } from './streaming.mjs';
import { writeDocumentHeaders } from '../shared/css-control/csp.mjs';

// Sprint 8, Step 2: the control variant also streams (streaming.mjs): /secure-transfer, /dashboard
// and /transactions read their data inside a child component, so the head leaves before the read.

export default mergeConfig(base, {
  outDir: './dist-css',
  build: { inlineStylesheets: 'auto' },
  // Sprint 8 (ADR-030): the control variant sends Luxel's Cross-Origin-Opener-Policy too.
  integrations: [{ name: 'luxel-css-control:document-headers', hooks: { 'astro:build:done': () => writeDocumentHeaders(fileURLToPath(new URL('./dist-css', import.meta.url))) } }],
  vite: {
    build: { assetsInlineLimit: 4097 },
    plugins: [streaming({ root: fileURLToPath(new URL('.', import.meta.url)) }), ...cssControl({ root: fileURLToPath(new URL('.', import.meta.url)) })],
  },
});
