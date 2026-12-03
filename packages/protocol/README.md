# @luxel-framework/protocol

The Visual State Atlas (VSA) protocol types and validators shared by Luxel servers and the browser
runtime.

## Install

Follow [Getting started](../../docs/guide/getting-started.md) to install the local tarballs.
The scaffolded app includes this package.

## Example

```ts
import { validateMessage } from '@luxel-framework/protocol';

const result = validateMessage(JSON.parse(body));
if (!result.ok) console.error(result.errors);
```

See [Concepts](../../docs/guide/concepts.md) for how Luxel uses the protocol and the
[VSA specification](../../docs/spec/vsa-0.9.md) for the wire format.
