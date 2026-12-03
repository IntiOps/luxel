# @luxel-framework/gateway

Luxel's HTTP gateway and `luxel-host` command. It serves compiled views and dispatches browser
events to server handlers.

## Install

Follow [Getting started](../../docs/guide/getting-started.md) to install the local tarballs.
The scaffolded app includes this package.

## Example

Validate the configuration and artifacts produced by `luxel build`.

```sh
npx luxel-host luxel.config.json --check
```

See [Tooling](../../docs/guide/tooling.md), [Sessions](../../docs/guide/sessions.md), and the
[API reference](../../docs/guide/reference/api.md).
