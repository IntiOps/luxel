# Security policy

## Reporting a vulnerability

Please report security problems **privately**, not in a public issue.

- Use GitHub's private vulnerability reporting: **"Report a vulnerability"** on the Security tab of
  https://github.com/IntiOps/luxel (direct link: https://github.com/IntiOps/luxel/security/advisories/new).
- Do not open a public issue, discussion or pull request for it.

Include what you found, the version or commit, and how to reproduce it (requests, a script or a
failing test). If you have a fix in mind, describe it, but please don't open a public pull request
for it.

## What to expect

| Step | Target |
|---|---|
| Acknowledgement | within 3 working days |
| First assessment (severity, scope) | within 10 working days |
| Fix of a critical or high severity issue | within 30 days of the assessment, with a regression test |
| Coordinated disclosure | when a fix is released, or 90 days after the report, whichever is first, unless agreed otherwise |

Every confirmed issue is recorded in `docs/security/CHANGELOG.md`: what it was, its root cause, the
fix and the test that keeps it from coming back. We credit reporters who want to be credited.

## Scope

In scope: the framework packages in `packages/` (`@luxel-framework/runtime`, `@luxel-framework/protocol`,
`@luxel-framework/gateway` / `luxel-host`, `@luxel-framework/server`, `@luxel-framework/compiler`, `@luxel-framework/check`, `@luxel-framework/ui`,
`@luxel-framework/postgres`, `@luxel-framework/cli`, `create-luxel` and its template), and the VSA protocol as specified
in `docs/spec/vsa-0.9.md`.

Out of scope: the comparison lab's baseline apps (`examples/01`–`05`, other than `03-luxel` as a
user of the framework), the measurement scripts, denial of service by volume, and anything that needs
control of the user's browser or of the host machine (see "What Luxel does NOT protect" in
`docs/security/threat-model.md`).

## Supported versions

| Version | Security fixes |
|---|---|
| 0.5.x (current line) | yes |
| earlier 0.x releases | no; upgrade to 0.5.x |
| earlier commits | no |

Luxel 0.5.0 is deployed with compile-time and startup controls, including `luxel check`,
unsafe-production startup refusal, gateway-JWT verification, integrated rate limiting, typed server
handlers and signed build provenance. The absence of an external audit is an open assurance task;
it does not replace or disable these controls.

Published packages carry npm provenance; the release workflow also signs the template app's build manifest with Sigstore
(`.github/workflows/release.yml`).

## For reviewers

`docs/security/review-pack/` gathers the threat model, the specification, the attack matrix and how
to run every suite.
