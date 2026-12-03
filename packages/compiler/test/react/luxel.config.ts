// Sprint 10 (H-ERRORS): the React-mistakes corpus. One view per typical mistake of a developer who
// comes from React; each file says what it expects on its first lines.
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  lang: 'en',
  server: { bindings: './server/bindings.mjs' },
  variants: { dom: { renderer: 'dom', projection: 'slots' } },
  home: '/dom/r01-use-state',
});
