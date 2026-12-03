import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { handleAppRequest } from '../shared/server/api.mjs';

/**
 * Mounts the shared auth + data API (and the /login, /logout forms) on
 * `vite dev` and `vite preview`: the same handler the production server
 * (shared/server/server.mjs) uses. Tooling only: nothing here is bundled.
 */
function exampleApi(): Plugin {
  return {
    name: 'luxel-example-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!handleAppRequest(req, res)) next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!handleAppRequest(req, res)) next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), exampleApi()],
  build: {
    target: 'es2022',
    // Keep the gzip report on: it is one of the numbers the benchmark compares.
    reportCompressedSize: true,
  },
});
