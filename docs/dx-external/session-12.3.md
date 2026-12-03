# Outsider session — Sprint 12.3, Phase 1 (authoring API 0.1)

`docs/criteria-12.3.md`, Phase 1: "a session with one person outside the project (docs/dx-external protocol:
write a screen, add a filter, test it) **before** the ADR 'authoring API 0.1' is frozen, its findings fixed or
recorded in the ADR; then the ADR is frozen". This file is that session's guide. It follows `protocol.md`
(Sprint 10) and changes only what the Phase 1 scope changes.

- **Status: PREPARED, NOT RUN.** The owner gives the participant's name and the date. ADR-061 stays DRAFT until
  the session has taken place and its findings are fixed or recorded in the ADR.
- **The session is run by the project owner.** What it finds is the owner's to judge. The session is one data
  point and is reported as one.
- **It is not the exit gate.** Row S3 (an outsider creates, modifies, tests and deploys a screen without help,
  target 3–5 people) is measured at the end of Phase 4, with deployment. This session has no deployment step
  and its purpose is to find what is wrong with the authoring API while it can still change.

## What this session must tell us

1. Can a developer who has never seen Luxel write a screen file from the guide alone?
2. Is "add a filter" a change in one file with nothing declared twice (row D1 a), in the participant's hands and
   not only in ours?
3. Does `luxel test` let the participant check a behaviour without a browser (row D4)?
4. Which names, errors and guide pages made the participant stop (rows D5, D6)?

The frozen criteria of D1–D4 are measured by their own tests and counts, not by this session. The session
feeds the ADR.

## Participant

As `protocol.md`: writes React professionally for at least a year, has used Next.js or a similar framework, has
never used Luxel, has not read this repository, is not a member of the project. Record how the participant was
recruited.

## Before the session (owner, about 30 minutes)

1. A clean machine or VM: Node.js ≥ 22.12 (a version whose permission model the build accepts: the build
   refuses to compile screens without it, LUXEL-E063), npm, Git, a browser, an editor with TypeScript support.
2. A folder for the participant with `guide/` (a copy of `docs/guide/`) and `packs/` (the output of
   `npm run pack:local` at the commit under test). No access to the repository.
3. Copies of `timesheet-12.3.md` and `observations.md`; a screen recording if the participant agrees in writing
   (not published).
4. Write the commit, the machine, the operating system and the Node version in the time sheet.
5. Run the pre-flight below on that machine, as the owner, and delete the app it created.

### Pre-flight (the owner runs it once; every line must hold on the commit under test)

This list exists because the guide was written while the API was still moving. A line that does not hold is
fixed in the framework or the guide **before** the session, never explained to the participant.

- [ ] `npm create luxel` from `packs/` gives an app written as screen files (`src/screens/*.screen.tsx`).
- [ ] `npm run dev` serves it and a change to a screen file is seen after a reload.
- [ ] `npm run build` ends with `luxel check: ok`.
- [ ] `npm test` (the template's `luxel test` suite) passes without a browser.
- [ ] `guide/screens.md` describes the template's own files (same imports, same helper names).
- [ ] The three parts of `task-12.3.md` can be done by the owner following the guide only.

## What the participant is told (read it, do not improvise)

> Luxel is a framework where a screen is one TSX file: what the server keeps for it, the events it accepts and
> what it shows. Screens are compiled once; the server fills the pages and handles every event; the browser
> runs no application code. Please do the three parts of `task-12.3.md` using only the guide in `guide/` and
> the packages in `packs/`. Think aloud if you can. You may ask me for help at any time; I will note it. You
> have up to two hours.

## During the session

As `protocol.md` (the clock, what counts as an intervention, the ten-minute question). In addition, note:

- every file the participant opens or edits for part 2 (the filter), in order;
- every name the participant writes twice, or looks for a second place to write;
- every diagnostic read, its code, and whether the participant fixed the cause from its text alone;
- every time the participant reaches for the browser to check something `luxel test` could have checked, and
  the reverse.

## Done (the owner checks each part separately)

1. **Screen:** `npm run build` passes and the screen works in the browser as the task says.
2. **Filter:** the filter works in the browser; `git diff --stat` of that part is recorded as it is (the
   number of files is an observation here, not a pass mark).
3. **Test:** the participant's `luxel test` case passes, and fails when the owner removes the binding it
   covers (the owner makes that edit after the clock stops, then restores it).

## What is recorded, and where it goes

- `timesheet-12.3.md` and `observations.md`, filled in during the session.
- A list of findings, each with: what happened, where (guide page, diagnostic code, API name), how long it
  cost, and the participant's words.
- Each finding is then either **fixed** (with its commit) or **recorded in ADR-061** with the reason it stays.
  Only after that list is closed does the owner decide whether the ADR is frozen.
- The sprint report copies the times, the number of interventions and the findings. One session: no
  percentage, no "developers find".

## What this session cannot show

One participant, one task, one machine, two hours, with the owner in the room. It does not measure learning
over days, team use, a large app, deployment or an upgrade. It says nothing about developers who do not come
from React.
