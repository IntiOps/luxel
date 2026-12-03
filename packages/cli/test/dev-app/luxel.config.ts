import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  lang: 'es',
  outDir: 'out',
  server: { bindings: 'server/bindings.mjs' },
  views: { hello: { public: true } },
  variants: { dom: { renderer: 'dom', projection: 'slots' } },
  home: '/dom/hello',
});
