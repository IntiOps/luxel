import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  server: { bindings: 'server/bindings.mjs' },
  styles: ['src/styles.css'],
  views: { index: { path: '/', public: true }, detail: { path: '/detail', public: true } },
  variants: { dom: { renderer: 'dom', projection: 'slots' } },
});
