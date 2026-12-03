// SEC-S7 corpus (Sprint 7, Step 3): views that aim data at an attribute no slot may write.
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  outDir: '.out',
  server: { bindings: 'server/bindings.mjs', contract: 'server/contract.ts' },
  variants: { dom: { renderer: 'dom', projection: 'slots' } },
  home: '/dom/control',
});
