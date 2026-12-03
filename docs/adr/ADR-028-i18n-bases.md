# ADR-028 — Bases of several languages: catalogs, one build per language, keys on the wire

- Status: accepted (Sprint 7, 2026-11-30). Full multi-language (several languages at once, the
  choice of language, right to left) is Sprint 9 or 10.
- Changes:
  - `@aegis/compiler`: `i18n: { source, languages, catalogs?, views }` and `locale` in
    `aegis.config.ts`; every fixed text goes through one hook (`tr` in `analyze.ts`); the source
    catalog `i18n/<source>.json` is a build output; `<view>-<lang>` views; `AEGIS-E049`;
  - `@aegis/server`: `intlFormatters` (money from integer cents, dates, quantities, by language);
    `ctx.plural` (the server picks the variant with `Intl.PluralRules`); framework refusals as
    keys when the contract declares `aegis.*` messages;
  - `packages/gateway/src/host.ts`: `locale`, `lang` and `contract` per view;
  - the lab: `cobranza` built in es and en (`examples/03-aegis/i18n/en.json`).

## Decision

1. **Catalogs keyed by the source text** (gettext style). The compiler records every fixed text of
   a view it translates (title, static text, labels, placeholders, busy labels, chart and list
   labels, row texts, runtime messages, and the contract's message templates) into
   `i18n/es.json`, sorted. Each target language's catalog must have every key; a missing one, or a
   template whose placeholders differ from the source's, fails the build with `AEGIS-E049`, which
   carries the text as data.
2. **One build per language.** `cobranza-en` is compiled from the same `.view.tsx` with the English
   texts: its own template, manifest and per-view CSS, `<html lang="en-US">`, and the handlers of
   `cobranza` (the host binds it to that contract view). The runtime modules are the same files
   (their hash takes no input from any app).
3. **Values formatted by the host.** Services return raw values (cents, ISO dates, numbers); the
   host formats them with `Intl` in the page's language and the app's currency. A view without a
   declared language keeps the app's own money format (Scenario A's text is unchanged).
4. **Keys and arguments, never phrases.** Messages travel as `[index, ...args]` into the page's own
   templates; plurals are keys per category (`agencies.one`, `agencies.other`), chosen by the
   server; the framework's own refusals are keys when the contract declares them.

## Consequences

- A translated view is a separate set of public files; its size equals the source view's.
- Business data (agency names) is data: it is not translated.
- Errors the gateway answers before it knows the view (rate limit, origin, size, CSRF) are still
  phrases in the host's language; listed in GAPS.md for the full multi-language sprint.
