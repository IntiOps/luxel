# create-luxel

Scaffolds a Luxel app written as screen files: one file per screen, with its state, its handlers and
its view.

## Install

The current release is a beta, `0.2.0-beta.1` (npm dist-tag `beta`). Nothing to install first:

```sh
npm create luxel@beta my-app
cd my-app
npm install
npm run dev
```

## From a source checkout

Working from a checkout of the Luxel repository, pack the framework locally first
([Getting started](../../docs/guide/getting-started.md), step 2), then create the app and install its
dependencies from the local tarballs:

```sh
node packages/create-luxel/bin.mjs ../my-app --packages "$PWD/.packs"
cd ../my-app
npm install
npm run dev
```

See [Tooling](../../docs/guide/tooling.md) for scaffold options and generated scripts.
