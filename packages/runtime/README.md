# @luxel-framework/runtime

Luxel's shared browser runtime resumes the page the server painted, applies server updates, and sends
events back to the server.

## Install

Follow [Getting started](../../docs/guide/getting-started.md) to install the local tarballs.
The scaffolded app includes this package.

## Example

Configure a view in `luxel.config.ts`. The `runtime` setting selects the package the host serves.

```ts
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  runtime: '@luxel-framework/runtime',
  server: { bindings: 'server/bindings.mjs' },
  variants: { dom: { renderer: 'dom', projection: 'slots' } },
  home: '/dom/home',
});
```

See [Concepts](../../docs/guide/concepts.md) for resume and runtime modules.
