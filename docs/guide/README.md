# The Luxel guide

**Compile once. Project information. Not application code.** Luxel is a framework for CWP (Compiled
Web Projection); the model is defined in plain words, with how it differs from SSR, in the
[README](../../README.md#what-cwp-is).

Luxel compiles your views once, at build time, into a public HTML template. Per request the server
fills the template's slots with escaped text. The browser runs one shared runtime that contains none
of your code. It resumes the page that is already painted and sends your events to the server. The
server is the only authority: it computes, formats and decides everything.

This guide is for React and Next.js developers who have never seen Luxel.
See [When not to use Luxel](when-not-to-use.md) if your app needs offline work or browser-side code.

## Read in this order

1. [Getting started](getting-started.md): from `create-luxel` to a first view in production.
   ([En español](getting-started.es.md))
2. [Concepts](concepts.md): compiled projection, slots, resume instead of hydration, and why the
   browser computes nothing.
3. [Views](views.md): TSX views, components, typed binds, layout, styles, static data, determinism.
4. [Forms](forms.md): `Field`, `Action`, `Status`, `Select`, and validation on the server.
5. [Collections](collections.md): lists, tables, server pagination, search, row actions, rows with
   inputs, versioned lists.
6. [Charts](charts.md): `Chart` and `Bar`: a section, a scale and values, all from the server.
7. [Server](server.md): `defineLoad`, `defineEvent`, the full `ctx` API, policies, scopes, versions,
   idempotency, the `EventStore`, bindings.
8. [Sessions](sessions.md): session stores, sign-in and sign-out, static public views, rate limits,
   several nodes.
9. [Internationalization](i18n.md): several languages from catalogs, messages and plurals, formatting
   by the host.
10. [Polling](polling.md): refreshing data that changes on the server.
11. [Security](security.md): the security model, and what Luxel does not do.
12. [Production](production.md): commands and environment variables, then the full checklist.
13. [Tooling](tooling.md): `luxel build`, `luxel check`, `luxel dev`, `luxel-host`, `pack:local`,
    `create-luxel`.
14. [Migrating from React](migrating-from-react.md): a mapping table and worked examples from a
    real Next.js app, with the honest cost of the move.
15. [Dynamic surfaces](surfaces.md) describes how to bind runtime-generated UI to a server contract.

## Preview

- [Screens](screens.md): one file per view, with its state, policies, handlers and view (Sprint 12.3;
  not frozen).
- [Testing screens](testing-screens.md): `luxel test`, screen tests without a browser, on the built app
  and the real host (Sprint 12.3; not frozen).
- [Luxel behind a gateway](behind-a-gateway.md): identity from a trusted gateway (Envoy Gateway with
  Keycloak, oauth2-proxy, Cloudflare Access): the forwarded JWT verified on every request, the session
  bound to its subject (Sprint 13.5).
- [Support matrix](support-matrix.md): what gateway identity supports in stage S1-A, and what luxel-host
  refuses at startup (`LUXEL-M001`, `LUXEL-M002`).
- [Upgrading to 0.2.0-alpha.1](upgrading-0.2.0-alpha.1.md): what changes from 0.1.0-beta.2 (gateway
  identity, the support matrix, allowlist logging) and the known gaps of the alpha.
- [Upgrading to 0.2.0-beta.1](upgrading-0.2.0-beta.1.md) from 0.2.0-alpha.1: breaking changes first, the
  PostgreSQL session sweep and rolling upgrades, start-up codes, versions on writes.
- To upgrade from `0.2.0-beta.1`, follow [Upgrading to 0.2.0-beta.2](upgrading-0.2.0-beta.2.md).
- [Upgrading to 0.2.0](upgrading-0.2.0.md) from `0.2.0-beta.2` (with security fixes; see the guide) or from earlier
  releases, with the recommended reverse-proxy settings.

## Release notes

- [Luxel 0.6.0](../release/notes-0.6.0.md)
- [Luxel 0.5.0](../release/notes-0.5.0.md)
- [Luxel 0.4.1](../release/notes-0.4.1.md)
- [Luxel 0.4.0](../release/notes-0.4.0.md)
- [Luxel 0.3.1](../release/notes-0.3.1.md)
- [Luxel 0.3.0](../release/notes-0.3.0.md)
- [Luxel 0.2.3](../release/notes-0.2.3.md)
- [Luxel 0.2.2](../release/notes-0.2.2.md)
- [Luxel 0.2.0](../release/notes-0.2.0.md)
- [Luxel 0.2.0-beta.2](../release/notes-0.2.0-beta.2.md)
- [Luxel 0.2.0-beta.1](../release/notes-0.2.0-beta.1.md)

## Reference

- [API reference](reference/api.md), generated from the types.
- [Start-up codes](reference/start-up-codes.md): every code luxel-host prints when it refuses to start.
- [Typical React mistakes](react-mistakes.md): the mistakes a React developer makes in Luxel, each
  with its diagnostic.
- [Diagnostic catalog](../../packages/compiler/DIAGNOSTICS.md): every `LUXEL-E…` and `LUXEL-W…` code.
- [Deploy checklist](../production.md).
- [What Luxel can claim, with its evidence](../claims.md).

## Status

Luxel is a research framework. Its current release is 0.6.0, a minor release after 0.5.0,
with no external security review. Install it from npm with `npm create luxel@0.6.0`, or from tarballs you pack locally
from a checkout (see [Getting started](getting-started.md)). Nothing in this guide claims that Luxel is production ready,
or WCAG or OWASP conformant.
