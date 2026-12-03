# @luxel-framework/compiler

The Luxel compiler turns TSX views into templates, slot maps, and VSA manifests. It also generates
the typed server module for handlers.

## Install

Follow [Getting started](../../docs/guide/getting-started.md) to install the local tarballs.
The scaffolded app includes this package.

## Example

```ts
// luxel.config.ts
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  server: { bindings: 'server/bindings.mjs' },
  variants: { dom: { renderer: 'dom', projection: 'slots' } },
  home: '/dom/home',
});
```

With `src/views/home.view.tsx` in place, run `npx luxel build`. See
[Tooling](../../docs/guide/tooling.md) for build configuration and the
[API reference](../../docs/guide/reference/api.md) for config and contract helpers.
