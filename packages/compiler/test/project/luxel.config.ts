import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  lang: 'es',
  server: { bindings: './server/bindings.mjs' },
  variants: { dom: { renderer: 'dom', projection: 'slots' } },
  home: '/dom/features',
});
