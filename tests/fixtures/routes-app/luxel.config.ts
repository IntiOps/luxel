// The route-table fixture (Sprint 12.3, C5): a small site whose screens declare clean paths.
//   /                       home.screen.tsx
//   /pricing                pricing.screen.tsx
//   /docs/getting-started   getting-started.screen.tsx   (a nested path)
//   /sign-in                login.screen.tsx
//   /account                account.screen.tsx           (signed in, role "user")
//   /admin/reports          reports.screen.tsx           (signed in, role "admin")
//   /dom/status             status.screen.tsx            (no path: it keeps its id address)
// There is no `home`: the screen at "/" is the home.
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  lang: 'en',
  titleSuffix: ' · Routes',
  outDir: '.',
  server: {
    bindings: 'server/bindings.mjs',
  },
  styles: ['src/styles.css'],
  variants: {
    dom: { renderer: 'dom', projection: 'slots' },
  },
  policies: {
    jsBudgetKiB: 9,
    allowedEvents: 'contract',
    publicMaxDataClass: 'public',
  },
});
