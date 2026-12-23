// Where the provenance harness (tests/security/provenance-fixture.mjs: serviceFixture) can run.
// It starts the host as a non-root service user (uid 65534) from a root-owned directory under /var/lib, as a
// production install does. That needs root and a Linux file system layout. On Linux the tests are never skipped:
// without root they fail and say so (CI and scripts/gate.mjs run them as root). Anywhere else they are skipped with
// this reason, so a run on a developer's macOS has no failure that someone must know to ignore.
export const SERVICE_HARNESS_SKIP =
  process.platform === 'linux'
    ? false
    : `the provenance harness starts the host as a non-root service user from a root-owned directory under /var/lib: it needs Linux and root (this is ${process.platform}); runs in CI and on a Linux host`;
