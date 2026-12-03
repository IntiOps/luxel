# Authoring API 0.1 — independent proposal by Codex (2026-12-02)

> Written by Codex (codex-cli 0.173.0, read-only sandbox, text only, during window 7b) from the frozen criteria and
> the code, **before** seeing the orchestrator's draft (work scheme, "Contrasting opinions", point 4). Unedited.

# Luxel authoring API 0.1

Adopt `*.screen.tsx` as the unit of authoring. A screen declares its state schema, load, event definitions, messages and view. The compiler generates the contract, private server entry and typed references from those declarations. The view runs at build time against symbolic references. The browser receives a compiled projection and the universal runtime. ASEF stays at zero, with no hydration and no browser-side business decisions.

## What an author writes

This rewrites the template’s contacts screen. `screen()` captures the literal schema. The builder methods supply contextual types to each handler. `.finish()` groups the load, events and view without repeating their declarations. The screen ID comes from the filename.

```tsx
// src/screens/contacts.screen.tsx
import {
  screen, text, collection, input, allow, local, scoped, plural,
} from '@luxel/compiler/screen';
import { Action, Collection, Field, Logout, Row, Stack, Status, Text, View } from '@luxel/ui';
import { contactOps } from '../../server/contacts.mjs';

const contacts = screen({
  state: {
    rows: collection({
      key: 'id', maxItems: 5,
      fields: { name: text(), email: text(), added: text() },
    }),
    pages: collection({
      key: 'id', maxItems: 10, pageSize: 'exempt',
      fields: { label: text() },
    }),
    summary: text(),
  },
  messages: {
    added: 'Contact {0} added.',
    removed: 'Contact removed.',
    nameInvalid: 'Enter a name of 1 to 60 characters.',
    emailInvalid: 'Enter a valid email address.',
    pageMissing: 'Page not available.',
    empty: 'No contacts yet. Add the first one above.',
    summary: plural({
      one: '{0} contact · page {1} of {2}',
      other: '{0} contacts · page {1} of {2}',
    }),
  },
});

const member = allow(['user']);
const day = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC',
});

function contactPage(ctx: typeof contacts.types.memberMessages, page: number) {
  const { rows, total, version } =
    contactOps.page(ctx.session.userId, page, contacts.limits.rows);
  const last = Math.max(1, Math.ceil(total / contacts.limits.rows));
  return {
    version, last,
    state: contacts.values({
      rows: rows.map(({ id, name, email, addedAt }) => ({
        id, name, email, added: day.format(addedAt),
      })),
      pages: Array.from({ length: Math.min(last, contacts.limits.pages) }, (_, i) => ({
        id: `p${i + 1}`, label: String(i + 1),
      })),
      summary: total === 0
        ? ctx.message('empty')
        : ctx.plural('summary', total, String(total), String(page), String(last)),
    }),
  };
}

export default contacts.finish({
  load: contacts.load(member, ctx => {
    const p = contactPage(ctx, 1);
    return ctx.snapshot(p.version, p.state);
  }),
  events: {
    add: contacts.event({
      ...member, effect: 'write',
      inputs: {
        name: input.text({ maxLength: 60, required: true }),
        email: input.text({ maxLength: 254, required: true }),
      },
    }, ({ name, email }, ctx) => {
      const cleanName = name.trim();
      const cleanEmail = email.trim().toLowerCase();
      if (!cleanName) return ctx.reject('VALIDATION', ctx.message('nameInvalid'));
      if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/.test(cleanEmail)) {
        return ctx.reject('VALIDATION', ctx.message('emailInvalid'));
      }
      contactOps.add(ctx.session.userId, {
        name: cleanName, email: cleanEmail, addedAt: Date.now(),
      });
      const p = contactPage(ctx, 1);
      return ctx.replace(p.state).version(p.version).success('added', cleanName);
    }),
    page: contacts.event({
      ...member, effect: 'read', param: local(/^p[1-9]\d?$/),
    }, (_, ctx) => {
      const page = Number(ctx.param.slice(1));
      const p = contactPage(ctx, page);
      if (page > p.last) return ctx.reject('NOT_FOUND', ctx.message('pageMissing'));
      return ctx.replace(p.state).version(p.version);
    }),
    remove: contacts.event({
      ...member, effect: 'write', param: scoped('contact', /^c[0-9a-f]{12}$/),
    }, (_, ctx) => {
      contactOps.remove(ctx.session.userId, ctx.param);
      const p = contactPage(ctx, 1);
      return ctx.replace(p.state).version(p.version).success('removed');
    }),
  },
  logout: { ...member, to: 'login' },
  view: ({ state, events, logout }) => (
    <View title="Contacts" dataClass="internal" className="page">
      <Row as="header" className="topbar">
        <Text id="title" as="h1">Contacts</Text>
        <Logout action={logout} className="button button--ghost">Sign out</Logout>
      </Row>
      <Stack as="section" className="card">
        <Text id="add-title" as="h2">Add a contact</Text>
        <Row as="form" className="form form--inline">
          <Field input={events.add.inputs.name} label="Name" autoComplete="off" />
          <Field input={events.add.inputs.email} label="Email" autoComplete="off" />
          <Action id="add" event={events.add} status="result" busyLabel="Adding…"
            onSuccess={{ clear: events.add.inputList, focus: events.add.inputs.name }}
            className="button">Add</Action>
        </Row>
        <Status id="result" errorClassName="notice notice--error"
          successClassName="notice notice--success" />
      </Stack>
      <Stack as="section" className="card">
        <Text bind={state.summary} as="p" className="summary" />
        <Stack as="table" className="table">
          <Stack as="thead">
            <Stack as="tr">
              <Text id="h-name" as="th">Name</Text>
              <Text id="h-email" as="th">Email</Text>
              <Text id="h-added" as="th">Added</Text>
              <Text id="h-actions" as="th">Actions</Text>
            </Stack>
          </Stack>
          <Collection bind={state.rows} as="tbody" label="Contacts">
            {c => (
              <Stack as="tr">
                <Text as="td">{c.name}</Text>
                <Text as="td">{c.email}</Text>
                <Text as="td">{c.added}</Text>
                <Stack as="td">
                  <Action event={events.remove} param={c.id} status="result"
                    className="button button--ghost">Remove</Action>
                </Stack>
              </Stack>
            )}
          </Collection>
        </Stack>
        <Collection bind={state.pages} label="Pages" className="pager">
          {p => (
            <Action event={events.page} param={p.id} status="result"
              className="pager__page">{p.label}</Action>
          )}
        </Collection>
      </Stack>
    </View>
  ),
});
```

The `contact` scope remains in app-wide bindings and uses the same store instance as the handlers. Keep the in-memory module as an external runtime import and give it checked declarations or migrate it to strictly checked TypeScript. `maxItems` bounds every collection. C14 exempts the pager from the app’s `pageSize` check only. Both compiler and host still enforce the collection and global bounds.

## Split before bundling

1. Parse and bind the screen with TypeScript. Recognize framework calls by resolved symbol. Extract metadata with a closed grammar of literals, bounded regex literals, framework constructors and immutable aliases to those forms. This generates canonical contract data before handler checking. Event input schemas come from declarations. The analyzer checks the compiled form against those schemas, including missing, duplicate or foreign fields and required params.
2. Construct a virtual view entry from the view callback, generated reference tables and its verified view dependencies. Pass **that entry** to the existing esbuild and execution path, then expand and analyze it with `compile-view.ts`. Phase 1 permits framework UI, static literal data and local view helpers whose full dependency graph can be verified under the same rules. Check resolved real paths and symbols transitively before esbuild runs. Reject side-effect imports, dynamic imports, `require`, unapproved package barrels, mixed-purpose helpers and references to server declarations. A server-only import, even an unused one, never enters the view bundle. Type-only imports have no runtime evaluation.
3. Generate handler registration and `.luxel` types from the same normalized contract. Compile server code without importing it. Keep app runtime modules external to generated entries or transpile them as separate private modules with a single runtime identity. A module containing a literal secret must stay an external deployment input, outside the compiler’s output inventory. Production secrets should come from runtime environment or secret stores. The host imports the server entry and bindings at startup. `luxel check` reads build output as data and never starts the host.

Only the generated view entry and its admitted dependencies execute during screen compilation. Use declarative config for screen projects, with the same extraction grammar, so config cannot independently import the server graph. Keep existing executable config loading for legacy-only projects. Reject an unresolved dependency, unsupported metadata expression or ambiguous boundary with a located fix. Fail before publishing output and preserve the last successful dev build.

Compose esbuild’s **in-memory** view source map with the virtual entry’s map to the author’s file. Instrument item-field expressions with mapped spans, including shorthand children and action params. Use those spans for analyzer diagnostics and mapped exceptions for callback failures. Discard the maps after diagnostics. D6 requires exact line and column for the entire item-template corpus, including failures without a useful stack.

Only schema-approved projection data enters public output. Message templates are explicitly authored public copy. Publish from the served-file inventory, with no source bundles, maps or `sourcesContent`, private contract, handler entry or bindings. For D1(b), build and check a screen importing an external module that writes a sentinel file at startup and exports a unique secret marker. Assert that the file is absent and the marker is absent across the whole output inventory, including private generated files. Also reject direct and transitive attempts to use the imported secret in the view. This boundary covers imported secrets. It does not infer that an author intentionally pasted sensitive text into public copy.

## References, handler types and diagnostics

At build time, state accessors are frozen, branded descriptors carrying screen identity, path and slot kind. Consuming primitives lower them to existing slot addresses. Collection callbacks receive per-collection item descriptors, including the key. The analyzer checks their ownership and valid use before lowering. `Action` consumes a generated event reference. `Field` and transitions consume input references owned by that event. Typed props cover other binding consumers, including chart scale and columns. New screens reject legacy string paths.

The authoring signatures infer directly from literal declarations for editor feedback. Generated private types instantiate the same schema-to-context mappings from the normalized contract, and build checks registrations against them under strict TypeScript. `ctx.set` accepts a reference and its corresponding value, `ctx.replace` and `ctx.snapshot` require a complete state, and `contacts.values` brands the checked state with its screen identity. Handler results carry that identity invariantly, even when two screens have identical fields. Text accepts strings and correctly scoped message refs. Plural keys and argument tuples come from the catalog. Collection values include the supported `disabled?: boolean` item flag and carry it through validation and rendering. Populate `Session.displayName` from the session principal in every context. A role-gated load or event receives a non-null `userId` only after the runtime verifies authentication and roles. Static loads have no session.

Strict negative fixtures must fail for an unknown state path, wrong value type, unknown event, missing required state or item field, and another screen’s result with an identical shape. Add fixtures for plural keys and arity, `disabled`, and `Session.displayName`. Build lint rejects explicit and leaked `any`, unsafe assertions, and TypeScript suppression directives in the demo and template handler dependency graphs, including helpers. Reserve `@ts-expect-error` for type fixtures.

Rename must work from the schema declaration through accessor, row and input uses. Test actual editor rename locations and rebuild the result. TypeScript may lose rename provenance through generic mapped types. Where it does, ship a language-service rename hook driven by resolved schema symbols before freezing the API. Include the demo’s zero-string-path count and a one-file filter diff in acceptance.

For D5, share a diagnostic registry between analysis, policy checks and dev. Every protocol `LIMITS` entry, CSS budget, page-size limit and rate-limit configuration gets a code, source span and concrete fix. Run incremental diagnostics on editor buffer changes during `luxel dev`, with CLI output for saved changes. Cover every listed limit and its suggestion in the corpus. For D13, use a development-only file-backed session store outside served paths, with restricted permissions and atomic updates. Verify that a handler edit and host restart preserve the session.

## `luxel test`

Run against the last successful build and fail on missing, stale or mismatched artifacts. Load its private server entry and bindings with isolated fixture stores. Drive the production request and event pipeline in process, with real view tokens, session, Origin and CSRF checks. Read the compiled manifest, template and slot map, apply actual deltas to a test projection, and resolve assertions through emitted slot mappings and concrete template targets.

```ts
import { test, expect } from '@luxel/test';
import { screens } from '../.luxel/test-types.js';

test('adding a contact displays the row and confirmation', async ({ app }) => {
  const c = screens.contacts;
  const page = await app.open(c, { user: 'alice', roles: ['user'] });
  await page.send(c.events.add, { name: 'Ada', email: 'ada@example.net' });
  expect(page.rows(c.state.rows)).toContainEqual(
    expect.objectContaining({ name: 'Ada', email: 'ada@example.net' }),
  );
  expect(page.text(c.state.summary)).toBe('1 contact · page 1 of 1');
  expect(page.status('result')).toBe('Contact Ada added.');
});
```

Each asserted field must be visible through the compiled item template. Missing or ambiguous targets fail explicitly, even if the handler returned the expected value. Cover demo search, page, validation and create with the same cases as E2E. Remove each bound zone in turn and require the suite to catch 100% of mutants. An independent coverage check should flag emitted zones without assertions. Use one process, one artifact load, precompiled tests and fresh in-memory fixtures per case. Measure the full post-build invocation against the ≤ 1 s target, report compilation separately, and report the PostgreSQL run separately without that target.

## Routes, security and migration

Keep `luxel.config.ts` for app-wide deployment, styles, variants, bindings, policy ceilings and the C5 route table. Screen-local options move to screen declarations. Existing five-file apps retain their loader and generated API. A mixed app uses declarative config, with legacy entries explicitly configured and distinct screen IDs. Move one view at a time and reject duplicate IDs, routes and handler registrations.

Compile routes into the host’s existing page dispatcher. Reject collisions at check time and return 404 for unknown paths. A detail screen declares parameter grammar and resource scope once. Its generated route reference gives `<Link>` typed params. A row link gets its final escaped URL from the server projection. The host validates grammar, load policy and scope before loading in the same read transaction. The pilot detail link performs zero writes. Page URLs use ordinary GET navigation through the existing dispatcher. Business events and `<Logout>` use the existing POST endpoint. Logout compiles to a same-origin form with the normal Origin and CSRF checks, works without JS, and revokes the session server-side before redirecting.

New loads and events deny by default. Public access requires an explicit declaration. Scope checks precede handlers inside the relevant transaction. Missing scope functions fail startup. Foreign and absent IDs receive the same response. Local refs are limited to non-resource selectors and still get grammar and range checks. The single-file risks are mistaken dependency classification, source-map disclosure and stale pairings of a template with a server entry. Check the resolved graph, keep maps ephemeral, and tie private and public build inventories to one fingerprint.

I would reject loading the full module and relying on tree shaking, because module initializers and transitive imports can run before the compiler has established the boundary. I would also reject inferring the contract from handler returns or rendered JSX. Conditional returns and unused bindings would make the authorization and state schema depend on implementation details. The open questions are editor rename fidelity, exact item-source mapping and measured test startup time. Rewrite the demo and template, record D1–D4 results, and run the outside-author session covering writing a screen, adding a filter and testing it. Fix or record its findings before freezing the ADR. No measurements or tests were run for this proposal.