import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  server: { bindings: 'server/bindings.mjs' },
  styles: ['src/theme.css'],
  views: { preview: { public: true, static: true, styles: ['src/preview.css'] } },
  variants: { dom: { renderer: 'dom', projection: 'slots' } },
  home: '/dom/preview',
});
