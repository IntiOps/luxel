import node from '@astrojs/node';
import react from '@astrojs/react';
import { defineConfig } from 'astro/config';
import { handleAppRequest } from '../shared/server/api.mjs';

// Server output: every page is rendered per request, after the middleware
// (src/middleware.ts) has checked the session. React runs on the client only
// where a page needs interactivity (islands); everything else is HTML + forms.
//
// The Node adapter runs in middleware mode: shared/server/server.mjs serves the
// static assets, the auth + data API and the login/logout forms (the same code
// as the SPA), and hands page requests to Astro's handler.
export default defineConfig({
  output: 'server',
  // Astro's CSP: a <meta> with the hashes of every script and style Astro emits.
  // frame-ancestors (not allowed in <meta>) comes from the server's header.
  security: {
    csp: {
      directives: [
        "default-src 'none'",
        "img-src 'self'",
        "font-src 'self'",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'self'",
        "require-trusted-types-for 'script'",
        "trusted-types 'none'",
      ],
      scriptDirective: { resources: ["'self'"] },
      styleDirective: { resources: ["'self'"] },
    },
  },
  adapter: node({ mode: 'middleware' }),
  integrations: [
    react(),
    {
      // One self-contained server bundle, so the runtime image ships no
      // node_modules. Build only: Vite's dev module runner cannot inline
      // React's CommonJS ("module is not defined").
      name: 'luxel-self-contained-server-bundle',
      hooks: {
        'astro:config:setup': ({ command, updateConfig }) => {
          // pg stays external: it is loaded lazily, only when DATABASE_URL is set, and
          // bundling its optional native binding breaks the build.
          if (command === 'build') updateConfig({ vite: { ssr: { noExternal: true, external: ['pg'] } } });
        },
      },
    },
  ],
  vite: {
    build: { target: 'es2022' },
    plugins: [
      {
        // `astro dev`: the same API and form handlers as production.
        name: 'luxel-example-api',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (!handleAppRequest(req, res)) next();
          });
        },
      },
    ],
  },
});
