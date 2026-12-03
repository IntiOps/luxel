# Sprints 13–14 — progress log

Continuous log of the Sprints 13–14 brief ("LUXEL — SPRINTS 13 y 14 (v0.2.0 y v0.3.0), en segundo plano"):
what was done, by whom (the local model or Claude), the tests, doubts, and decisions left for the owner.

## 2026-12-02

### Step 0 (Claude)

- The "Sprint 12" commit (`ae3b26b`) and `docs/sprints/sprint-12-report.md` exist. Read: the report,
  `docs/claims.md`, `GAPS.md`, `docs/gate-2-decision.md`, ADR-054 to ADR-057 (and the earlier ADRs as needed).
- Gate: SEC-MARKUP VERIFIED, SEC-S12 VERIFIED, Sprint 12 regression VERIFIED (security suite 347/347). Not
  refuted, not open: the sprints may start.
- `docs/criteria-phase3a.md`: the brief's table "Criterios congelados de los Sprints 13–14" and the Sprint 12
  rules 3–5, verbatim (`827a690`); freeze date and commit (`869e20c`). Not modified after.
- Identity unchanged: the browser computes and decides nothing and receives no app code (ASEF = 0).
- Local model (the implementer): no LLM server was running on the benchmark machine (A6000: 334 MiB used, 0 %; no
  llama-server, vLLM or Ollama process in the Ubuntu or second-distribution distributions). Found installed: an Ollama
  service on Windows (`ollama.exe`, running, no model loaded at the time), a llama-server binary inside other
  projects' containers and work directories (not ours; not touched), and a small `m.gguf` test file. To check
  before Sprint 13 starts: which models Ollama has, whether one is a code model usable through its
  OpenAI-compatible API on port 11434, and whether it can be pinned away from ComfyUI's GPU use.

### Paused for Sprint 12.1 (owner's request)

The owner asked for a short Sprint 12.1 before continuing (a `<Link>` component, the inline-CSS limit measured
and chosen by ADR, H-NEXT-RSC's LCP again), with its own frozen criteria (`docs/criteria-phase2e.md`). The
Sprints 13–14 criteria above do not change. Work resumes here after the "Sprint 12.1" commit.

### Added by the owner (2026-12-02), first in the Sprints 13–14 queue

Found while building the website with Luxel and reviewing how far an app can restyle its screens. Recorded
here; their criteria are written and frozen in a new criteria file before anything is measured
(`docs/criteria-phase3a.md` stays as frozen).

1. **Bug: the CSS extractor drops `:root` rules and the custom properties no kept rule reads with `var()`.**
   Theming with design tokens (`:root { --brand: … }`) breaks silently; the website had to declare its
   variables on `html`. Fix with a regression test (tokens on `:root`, read by a kept rule, by a rule of
   another stylesheet of the same page, and inside `@media (prefers-color-scheme: dark)`).
2. **Theming, documented and tested end to end.** A guide (`docs/guide/theming.md`) and an example: one
   token file, light and dark, every component restyled through `className`, `labelClassName`,
   `stateClasses`, `columnClassName` and `barClassName`; what is not possible and why (`style` is
   LUXEL-E010; classes from data are LUXEL-E028; no client component or chart libraries, ASEF = 0).
   A generated stylesheet (for example Tailwind's output) as one of the project's `styles`: to be tried and
   reported, not assumed.
3. **More chart components in the same model** (the server computes the scale and the values; the browser
   only draws): line, area and sparkline first (GAPS.md, "Charts are fixed components"). A new hypothesis
   with its criteria (bytes, ASEF = 0, accessibility: values as text, the structural markup check).

Before these: the owner asked to release the first version of Luxel (0.1.0) once Sprint 12.1 closes
(`docs/release-checklist.md`).
