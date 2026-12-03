# ADR-058 — Links: `<Link to="view">`, an address fixed at build time

- Status: accepted (Sprint 12.1, H-LINK).
- Changes the rule, kept since Sprint 7 (LUXEL-E043) and stated in the compiler's hints, that @luxel-framework/ui has no
  links. The other half of that rule stands: an `href` is never a slot.

## Context

Until Sprint 12 a view had no link. Moving between pages was an `<Action>` whose handler returned
`ctx.navigate()`: a server round trip, the runtime required, nothing a crawler can follow. The documentation
site (Sprint 12, H-DOCS-SITE) showed the cost: 320 navigation actions, a reader without JavaScript stuck on
the home page, search engines unable to reach the guide (GAPS.md, Sprint 12).

The reason links were left out is that a URL is the most dangerous attribute an HTML template can hold
(`javascript:`, another origin, an open redirect, a value taken from data). The question is how to have one
without opening any of that.

## Decision

1. **`<Link to="<view id>">text</Link>`** in @luxel-framework/ui. The compiler writes `<a href="<view id>">text</a>`
   with a static text zone (`id`, default `link-<to>`); the browser follows it with no runtime.
2. **The address is a view id, relative to the page.** Pages are served at `/<variant>/<view>`, and one
   compiled template serves every variant, so `href="orders"` from `/dom/home` is `/dom/orders`. A view id
   (`[a-z][a-z0-9-]{0,62}`) cannot contain ":", "/", ".", "?" or "#": no scheme, no host, no path, no query,
   no fragment, no way out of the app or of the variant.
3. **Fixed at build time, checked three times.**
   - The compiler: `to` must be a string literal that is a view id (LUXEL-E011), name a view or page of
     luxel.config served in every variant of the linking view (LUXEL-E059), and never come from data
     (`to={item.x}` is LUXEL-E028; a state path LUXEL-E043). A `<Link>` in a collection's item template is
     LUXEL-E015; `href` on any component is LUXEL-E010; a raw `<a>` is LUXEL-E004.
   - The structural markup check (ADR-054): `<a>` joins the allowlist with one URL-valued attribute,
     `href`, whose value rule is `view` (the view-id grammar). No `target`, `rel`, `ping`, `download`; no
     other element takes `href`; SVG `<a>` stays refused. It runs in `luxel build`, `luxel check` and at
     host start.
   - luxel-host at start-up: every link of every template names a view the host serves, in every variant
     the linking view is served in, or the host does not start.
4. **Never a slot.** The slot-map grammar has no slot that writes `href` (attribute slots write `disabled`
   only; number slots a fixed list of geometry attributes), and the compiler's LUXEL-E043 list keeps
   `href`. The address cannot depend on data or on the request.
5. **Not in the protocol.** The render.dom@1 layout records the link's zone as a `span`: links exist in
   compiled templates only. A page the dynamic module builds from a manifest (an agent's surface, the Canvas
   fallback) has no link. VSA does not change.
6. **A view with no events and no bound state needs no handler.** The site's pages, once their navigation
   is links, have neither; the server package now gives such a view an adapter with an empty load (its load
   policy still applies), as a stateless sign-in form already had.

## Consequences

- The documentation site navigates with plain links: without JavaScript, and a crawler that runs no
  JavaScript reaches all 22 pages and 36 views from the home page (`tests/a11y/site.spec.mjs`).
- A link carries no parameter: opening one record is still an `<Action param={item.id}>` whose handler
  stores the selection and navigates (views have no route parameters; GAPS.md).
- `luxel check` counts a link's zone as a `Text` for `policies.allowedComponents`.
- One protected assertion changed (`tests/security/markup-structural.test.mjs`, "the allowlists: exactly
  what the compiler writes"): `a` is in the element list and `href` is allowed on it, with rule `view`
  only; every other URL-valued attribute is still absent everywhere (Sprint 12.1 report, "Cambios en tests
  de seguridad").

## Amended in Sprint 12.3 (C5, ADR-061 §8, draft)

Point 2 holds between views that keep their id address. A view may now declare a static path; when the
linking view or the target has one, the compiler writes the target's absolute address from the app's route
table instead of a relative view id, and the markup check accepts such an `href` only as an exact member of
that table (a caller that gives no table accepts view ids only, as before). `to` is still a view id, the
address is still fixed at build time and never a slot (points 3 and 4 stand).

## Amendment of point 4: approved, not yet built (2026-12-03)

The owner approved, on 2026-12-03, an amendment of point 4 for row C3 (route parameters and record links):
one typed hole, in item templates only, that writes `href` as a compiler-written route prefix followed by the
item's own key, with the page's checks on every load. The approved text is in
`docs/sprints/12.3-proposals/c3-route-parameters-synthesis.md`, §4
(`docs/sprints/12.3-owner-decisions-2026-12-03c.md`, point 8).

**It is not in force.** C3 is built after the 0.1.0 preview. Until the C3 change and its tests are merged,
point 4 stands as written above: an `href` is never a slot, and nothing in the tree may use the exception.
When C3 merges, point 4 is replaced by the approved text in the same change.
