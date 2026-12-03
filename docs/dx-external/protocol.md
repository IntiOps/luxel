# H-DX-EXTERNAL — protocol (Sprint 10)

**Hypothesis (docs/criteria-phase2b.md):** a React developer from outside the project builds one view
with a form and a table in ≤ 2 hours, with ≤ 2 interventions, using only the documentation.
**The session is run by the project owner. The verdict is the owner's.** Nothing here was run in
Sprint 10; until a session takes place the criterion is PENDING.

## Participant

- Writes React (hooks, forms, fetching) professionally for at least a year; has used Next.js or a
  similar framework.
- Has never used Luxel, has not read this repository and has not been told how Luxel works beyond
  the one-line description below.
- Not a member of the project. Note how the participant was recruited (in `observations.md`).

## Before the session (owner, ~20 min)

1. On the participant's machine (or a clean VM): Node.js ≥ 22.12, npm, Git, a browser, an editor.
2. Give the participant a folder with `guide/` (a copy of `docs/guide/`) and `packs/` (the output of
   `npm run pack:local` at the Sprint 10 commit). Do not give access to the repository.
3. Prepare `timesheet.md` (copy it) and `observations.md` (copy it), and a screen recording if the
   participant agrees (consent in writing; the recording is not published).
4. Check that `npx playwright install chromium` can download (or pre-install it).

## What the participant is told (read it, do not improvise)

> Luxel is a framework where views are written in TSX and compiled once; the server fills the
> pages and handles every event; the browser runs no application code. Please build the view in
> `task.md` using only the guide in `guide/` and the packages in `packs/`. Think aloud if you can. You
> may ask me for help at any time; I will note it. You have up to two hours.

## During the session (owner)

- Start the clock when the participant opens the guide. Stop it when the done criteria in `task.md`
  are met, or at 2 h.
- **Intervention** = any help beyond "keep going": an answer, a hint, pointing at a page, fixing a
  command, or the participant reading the framework's code. Record each one in `timesheet.md` with
  the time, what was asked, what was said and why it was needed.
- Do not volunteer help. If the participant is stuck for 10 minutes and asks nothing, ask "what are
  you trying to do?" — that question does not count as an intervention; any hint that follows does.
- Note every place where the participant hesitated in the guide, every diagnostic they read and
  whether it helped (`observations.md`).

## Done (the owner checks)

- `npm run build` passes (`luxel check: ok — 0 error(s)`).
- The view works in the browser as `task.md` describes (the owner tries it).
- The participant's E2E test for the view passes (`npm run test:e2e`), or — if they did not write
  one — the owner marks "E2E: not written" (the criterion asks for the view, the test is extra).

## Verdict (owner)

- VERIFIED if done within 2 h and with ≤ 2 interventions; REFUTED otherwise. Record it in
  `observations.md` with the times and the list of interventions, and copy it into the next sprint's
  report. One session is one data point: write it as such.
