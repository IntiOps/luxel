# The compiler's intermediate representation

Status: describes `@luxel-framework/compiler` 0.1.0-beta.1 and VSA 0.9 (Sprint 11). ADR-048 (provenance) and
`docs/spec/vsa-0.9.md` refer to it.

`luxel build` turns the app's TSX views, its contract (`server/contract.ts`) and its configuration
(`luxel.config.ts`) into files. Every later step reads these files and never the sources: the
host, `luxel check`, `luxel sign` and the provenance check. None of the files holds user data or a
secret, and the same inputs always give the same bytes (H-COMPILE-DET, Sprint 5; reproduced on two
machines in Sprint 11).

## The artifacts

All paths are relative to the output directory (`outDir`, where `luxel.config.json` is written).

| Artifact | Path | Public? | What it is |
|---|---|---|---|
| Template | `assets/<view>.<hash12>.html` (DOM) or `.svg` (Visual) | yes, `/_luxel/a/…` | The view painted once at build time, with every hole of data marked by `data-s="<index>"` (an attribute, a text or a whole element). It contains no script, no inline handler and no user data. |
| Slot map | `assets/<view>.slots.<hash12>.json` | yes | `{"type":"SlotMap","viewId":…,"slots":[{slot, zone, kind, attr?, path, escape}]}`: one stable index per hole, the zone it belongs to, its kind (`text`, `attr`, `rows`…), the state path the server fills it from, and the escaping that applies (`text`, `boolean`, `url`…). The host fills only these holes, and only with escaped text. |
| Manifest | `manifests/<view>.json` (served as `/_luxel/m/<view>.<hash12>.json`) | yes | The VSA `StaticManifest`: view id, capabilities it requires, zones, events (name, fields, `effect`: read or write), message templates, and the extensions (`projection.slots@1` points at the template and the slot map). References to assets are written `asset:<name>` and resolved by the host. The served bytes are the validated, resolved manifest; the browser fetches it with Subresource Integrity. |
| Stylesheets | `assets/<view>.page.<hash12>.css`, shared ones by name | yes | The view's CSS, pruned to the selectors its template uses (ADR-034); critical CSS is inlined in the page by the host. |
| Page shell | `pages/<view>.html` | through the host | The document around the template (title, language, the context element with its `data-luxel-*` attributes). The host adds the runtime's import map, the CSP and, per request, the filled template. |
| Host configuration | `luxel.config.json` | no | Views, variants, assets, policies, the bindings module, the runtime package. Validated field by field by `luxel-host` (unknown fields refused). |
| Server contract | `.luxel/events.json` | no, never served | Per view: the state paths bound to each zone, the events with their policies (roles, effect, `refs`), the messages. The gateway enforces it. |
| Handlers bundle | `.luxel/events.mjs` | no | The app's `defineEvent`/`defineLoad` handlers, bundled by esbuild. The app's own `.mjs`/`.js` modules stay imports (one instance, Sprint 10 S10-4). |
| Handler types | `.luxel/server.ts` | no | The types `defineEvent`/`defineLoad` are checked against. |
| Build report | `.luxel/build.json` | no | `{compiler, vsa, files: {path: "sha256-<base64>"}}`: the hash of every artifact above. |
| Provenance | `.luxel/provenance.json`, `.luxel/provenance.sig` | no | Written by `luxel sign`, not by the build (ADR-048, below). |

## Content hashes

- Every public asset carries the first 12 hex characters of the SHA-256 of its bytes in its name.
  A changed byte is a new URL, which is why public files are served `immutable`.
- `build.json` holds the full SHA-256 (base64) of every artifact, public or not.
- The host computes the SHA-256 of what it actually serves: the manifests after `asset:`
  references are resolved, the runtime modules, and the static pages it fills at start-up.
  `luxel sign` records those hashes too, as `served`, because they are what the browser receives.
- The runtime modules are not part of the app's build. Each one has the same hash in every app
  (decision 15), listed in `@luxel-framework/runtime/dist/runtime-manifest.json` and written into each
  page's CSP and import map.

## Provenance (ADR-048)

`luxel sign` writes `provenance.json` as canonical JSON (sorted keys, no spaces) with these fields:

```text
format    "luxel-provenance/1"
compiler  the compiler version          vsa       the protocol version
runtime   { version, modules: { <name>: "sha256-…" } }
files     the build report's files (path → sha256)
served    URL → sha256 of the served bytes, and "static:<variant>/<view>" → sha256 of each static page
sbom      CycloneDX 1.5 from the app's package-lock.json (name, version, purl, hash); no timestamp
```

`provenance.sig` holds `{"alg":"ed25519","kid":…,"sig":<base64url>}` over those exact bytes.
The **build digest** is the SHA-256 (hex) of `provenance.json`. It is the build's name in logs,
in revocations, and inside the MAC of every view and form token.

## What the IR never contains

- User data: the templates hold placeholders; the server fills them per request.
- Secrets: values the exposure scan finds (H-EXPOSURE) fail the build (LUXEL-E038).
- Executable code for the browser: no `<script>`, no `on*` attribute, no `javascript:` URL. The
  only scripts a page loads are the universal runtime modules (ASEF = 0).
- Server state paths in public files (LUXEL-E027): the bound paths stay in `.luxel/events.json`.
- A URL. The one address a template may hold is a link's (Sprint 12.1, ADR-058): `<a href="<view id>">`
  from `<Link to>`, an id of a view the app serves, relative to the page. It is written by the compiler,
  never a slot (no slot can write `href`), checked by the structural markup check (`href` only on `<a>`,
  only a view id) and by luxel-host at start-up (a view it serves, in the same variants). The render.dom@1
  layout records the link's zone as a `span`: a page built from a manifest has no links.
  Since Sprint 12.3 (C15) a second one: `<form method="post" action="/_luxel/logout">` from `<Logout>`, the
  framework's sign-out route, a constant (the structural check accepts `action` on `<form>` only, with that
  one value). Where the browser goes after signing out is not in the template: the build writes it into
  the host config (`logout`), and luxel-host refuses to start when a template has the form and the config
  has no destination. Its zone is a `span` in the render.dom@1 layout too.
