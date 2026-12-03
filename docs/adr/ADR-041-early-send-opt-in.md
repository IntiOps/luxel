# ADR-041 — Early send per view, off by default

- Status: accepted (Sprint 9, 2026-11-30; Gate 2 decision). Amends ADR-033.
- Changes: `packages/compiler/src/config.ts` (`views.<id>.stream`), `packages/compiler/src/build.ts`,
  `packages/gateway/src/host.ts` (`HostView.stream`, app default `stream`, default false).

## Decision

Early send is an option per view in `aegis.config` (`stream: true`), off by default. Off: the page is
sent whole after the data is read, and a failure answers 500 with no detail (as before Sprint 8).
On: ADR-033 (a failure after the first byte ends the page with the compiled generic error state,
status 200, logged). `AEGIS_STREAM=0|1` still overrides every view for measurements and is refused
in production. Claim 17 becomes "optional" (docs/claims.md).
