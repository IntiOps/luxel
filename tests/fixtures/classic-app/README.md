# classic-app (test fixture)

The create-luxel template as it was before it was rewritten as screen files (Sprint 12.3): view files
(`src/views/*.view.tsx`), a hand-written contract (`server/contract.ts`) and handlers
(`server/events.ts`), id addresses (`/dom/login`, `/dom/contacts`) and a sign-out event. This form
keeps working next to screens; the tests that edit these files or assert these addresses run against
this copy (`classicApp()` in `tests/helpers/template-app.mjs`). It is not what `create-luxel` gives:
that is `packages/create-luxel/template/`.
