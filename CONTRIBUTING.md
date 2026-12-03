# Contributing to Luxel

Thank you for your interest. Luxel is a beta (0.1.0-beta.1) with no external security review yet; issues that show
where it is wrong are as welcome as code.

## Before you start

- **Security problems are never reported in a public issue or pull request.** Follow
  [SECURITY.md](SECURITY.md).
- Read [`docs/claims.md`](docs/claims.md) and [`docs/security/threat-model.md`](docs/security/threat-model.md):
  they say what Luxel claims and what it does not.
- For anything larger than a fix, open an issue first and describe the problem, not only the
  solution. Changes to the protocol (`docs/spec/`), the runtime or the security model are discussed
  in an issue before any code.

## The rules a change must keep

These are checked by tests; a pull request that needs to break one starts as an issue.

- **The browser computes nothing and decides nothing.** Totals, pages, searches, chart values,
  formats and versions are the server's. The shipped DOM modules contain no arithmetic operator
  (`tests/conformance/no-client-compute.test.mjs`). A need that does not fit goes to `GAPS.md`.
- **No app code in the browser (ASEF = 0).** Every runtime module is universal: its build reads no
  app input and it has the same hash in every app.
- **No hydration, no components per request**: the server fills slots, the runtime resumes.
- **Closed protocol grammar**: unknown fields are refused, no HTML travels, overlays are text.
- **No browser storage** for context data, and no permanent `requestAnimationFrame`.
- **Money in integers** (cents), never floats. **No secrets in the code**: keys come from the
  environment.
- `@luxel-framework/runtime` and `luxel-host` keep **zero third-party run-time dependencies**.
- Do not disable or skip a failing test; document it. Do not invent results: what was not measured is
  NOT MEASURED, what was not tested is NOT TESTED.
- No claim of "production ready", WCAG or OWASP conformance without evidence.

## Development

You need Node.js 22.12 or later and Docker (PostgreSQL for the security, session and E2E suites).

```sh
npm ci
npx tsc -b && npm run bundle -w @luxel-framework/runtime
npm --prefix examples ci          # after the first build, so the luxel binaries are linked
npm run build
npm run db:up                     # PostgreSQL on 127.0.0.1:54329 (a local development password)
npm run lint
npm run test:unit
npm run test:conformance
npm run test:security
npx playwright install --with-deps chromium
npm run test:e2e
```

Add a test with every change: a unit test for a function, a security test for a refusal, an E2E test
for behaviour in the browser. Measurements go through `examples/bench` and apply to every
implementation of the lab, not only to Luxel.

## Developer Certificate of Origin (DCO)

Luxel uses the [Developer Certificate of Origin 1.1](https://developercertificate.org/) instead of a
contributor license agreement. By signing off a commit you certify the following:

```text
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

Every commit of a pull request carries a `Signed-off-by` line with your real name and an email you
can be reached at:

```text
Signed-off-by: Your Name <you@example.com>
```

`git commit -s` adds it. To sign off commits you already made: `git rebase --signoff main`.
Contributions are licensed under the [Apache License 2.0](LICENSE), like the rest of the project.

## Pull requests

- One topic per pull request; a description of what changed and why, and how you tested it.
- `npm run lint`, `npm run test:unit` and the suites your change touches pass locally. CI runs lint,
  unit, conformance, security and E2E (`.github/workflows/ci.yml`).
- A change that moves a measured number updates `docs/claims.md` only with a new measurement and its
  conditions.
- Be kind and specific in reviews. The [Code of Conduct](CODE_OF_CONDUCT.md) applies everywhere in
  the project.
