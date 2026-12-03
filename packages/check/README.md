# @luxel-framework/check

The library behind `luxel check`. It checks built Luxel projects and dynamic surfaces.

## Install

Follow [Getting started](../../docs/guide/getting-started.md) to install the local tarballs.
The scaffolded app includes this package.

## Example

```ts
import { checkProject } from '@luxel-framework/check';

const report = checkProject({ dir: process.cwd() });
console.log(report.ok);
```

See [Tooling](../../docs/guide/tooling.md) for check modes and diagnostics.
