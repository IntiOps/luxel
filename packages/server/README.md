# @luxel-framework/server

Server-side handlers for loading view state and handling events in Luxel.

## Install

Follow [Getting started](../../docs/guide/getting-started.md) to install the local tarballs.
The scaffolded app includes this package.

## Example

In a view whose contract declares a `home.title` state path, load it using the typed module generated
by `luxel build`.

```ts
import { defineLoad, views } from '../.luxel/server.js';

export const homeLoad = defineLoad(views.home, async () => ({
  'home.title': 'Welcome',
}));
```

See [Server](../../docs/guide/server.md) and the [API reference](../../docs/guide/reference/api.md).
