# @luxel-framework/cli

The `luxel` command for building, checking, and developing Luxel apps.

## Install

Follow [Getting started](../../docs/guide/getting-started.md) to install the local tarballs.
The scaffolded app includes this package.

## Example

From a configured app directory, build the app and check the output.

```sh
npx luxel build
npx luxel check
```

See [Tooling](../../docs/guide/tooling.md) for commands and options.

## Screen tests (preview)

`@luxel-framework/cli/test` exports `open` and `test` for testing a screen of the built app without a browser,
and `luxel test` runs them. See [Testing screens](../../docs/guide/testing-screens.md).
