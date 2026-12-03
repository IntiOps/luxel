# @luxel-framework/postgres

Optional PostgreSQL adapters for sharing Luxel host state across nodes.

## Install

After packing Luxel as described in [Tooling](../../docs/guide/tooling.md), install the adapter
and its PostgreSQL client in your app.

```sh
npm install /path/to/.packs/luxel-framework-postgres-0.1.0-beta.1.tgz pg
```

## Example

```js
// server/bindings.mjs
import pg from 'pg';
import { createPgSessionStore } from '@luxel-framework/postgres';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
export const sessionStore = createPgSessionStore({ pool });
```

See [Sessions](../../docs/guide/sessions.md) for shared adapters and the
[API reference](../../docs/guide/reference/api.md) for their options.
