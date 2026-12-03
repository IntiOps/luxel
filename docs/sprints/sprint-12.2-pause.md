# Sprint 12.2 — paused before it started

Date: 2026-12-02. The owner paused Sprint 12.2 and opened Sprint 12.3 ("fix every known shortcoming of Luxel
before publishing v0.1").

## What Sprint 12.2 was

A proposal only, made in conversation on 2026-12-02 after Sprint 12.1's measurements: "developer experience and
the compiled document" (one file per screen, typed bindings, screen tests without a browser, the document model:
head, routes, external links, images, prose, themes; components compiled to the platform: dialogs, menus,
transitions). Its criteria were never written or frozen.

## What was done

Nothing was implemented for Sprint 12.2. No code, no test and no criteria file exist for it; nothing was reverted
or deleted. The only written trace is the Sprints 13–14 progress log (`docs/sprints/sprint-13-14-progress.md`,
"Added by the owner"), which records three of its items (the `:root` extractor bug, theming, more chart components).

Every item of the proposal is carried into Sprint 12.3's inventory (`docs/sprints/12.3-falencias.md`) and plan
(`docs/criteria-12.3.md`).

## What is in progress elsewhere, and where

- **Sprint 12.1 is still open.** Done and committed: H-LINK (`d36f07b`, `9b27813`), the inline-CSS budget mechanism
  (`1fc81cc`), its default 8 KiB Brotli by ADR-059 with window 6's results (`b68538a`), the E2E following the budget
  (`d4571c5`). Running: window 7 on the benchmark machine (the regression after ADR-059 and H-NEXT-RSC-LCP again), started
  18:29 CET, expected to end about 01:00. Left: the server suites (`run-sprint12-1.sh prepare`), the reproducible
  builds, `docs/sprints/sprint-12.1-report.md`, the "Sprint 12.1" commit, the public export and its scans.
- **The public export rehearsal** (from `d4571c5`, outside the repository): 0 findings in the internal-reference
  scanner, gitleaks and trufflehog; the exported tree builds, lint, unit 77/77, conformance 83/83, the ten packages
  pack and `create-luxel` passes from the tarballs. Nothing was pushed; `IntiOps/luxel` exists, private and empty.
- **Sprints 13–14** stay paused after their Step 0 (`docs/criteria-phase3a.md`, frozen).
