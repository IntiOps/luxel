# Incident response

What an operator of `luxel-host` does when something is compromised. Every procedure here is
covered by a test: `tests/security/incident.test.mjs` (key rotation, session revocation, a revoked
or wrongly signed build) and `tests/security/provenance.test.mjs` (revoking a running build on
three nodes). Sprint 11, ADR-048.

The four things an operator can change are independent:

| Lever | What it invalidates | Who is affected |
|---|---|---|
| View keys (`LUXEL_VIEW_KEYS`) | View tokens and form tokens signed with a dropped key | Open pages reload their state once (no one is signed out) |
| Sessions (`SessionStore`) | The sessions you end | Those users sign in again |
| Builds (`luxel revoke <digest>`) | Every page, state, event and token of that build, on every node | Nodes running it stop serving (503) until a new build is deployed |
| Containment (`luxel contain …`, from 0.6.0) | Nothing. It refuses, from each node's next poll: every declared write (`read-only`), one event, or one view | Whoever uses what was contained gets a 403 with a fixed text; everything else keeps working; `luxel release` restores it without a restart |
| Signing keys (`LUXEL_PROVENANCE_KEYS`) | Starting any build signed with a dropped key | Nothing running; the next restart of such a build fails |

## 1. A view key leaked

A view key lets someone mint view tokens and form tokens. A token alone grants nothing: the session
cookie, the CSRF token, Origin and Fetch Metadata are still checked, and a token is bound to the
view, the build and (for view tokens) the session.

1. Generate a key: `head -c 32 /dev/urandom | base64`.
2. Deploy node by node with `LUXEL_VIEW_KEYS=k2:<new>,k1:<old>`. The new key signs, both verify.
3. As soon as every node runs it, deploy node by node with `LUXEL_VIEW_KEYS=k2:<new>`. A page still
   holding a k1 token gets `TOKEN_INVALID`, reloads its state with the same session and goes on.
   After a leak, do not wait for tokens to expire.

Test: "incident 1". A k1 token is refused under `k2` alone, and the same session reloads and works.

## 2. Sessions must end

- **One user** (a stolen session, a fired employee): `sessionStore.revokeUser(userId)` ends every
  session of that user on every node that shares the store. The next request is anonymous: a page
  redirects to sign in, and a state request is refused. Test: "incident 2".
- **Everyone**: with `@luxel-framework/postgres`, delete the rows of the `luxel_session` table (the store
  keeps no session id, only its hash, so nothing else needs cleaning). With the memory store,
  restart the nodes. With a delegated store, the app's backend revokes its own sessions.
- Sessions do not depend on the view keys: rotating keys signs no one out, and ending sessions
  does not require a key rotation.

## 3. A bad build was deployed

A build is named by its **digest**, the SHA-256 of its signed provenance. `luxel sign` and
`luxel verify` print it, and every host logs its first 12 characters in `luxel.start`.

1. `luxel revoke <digest>` (with `DATABASE_URL` and the app's bindings) adds it to the shared
   revocation list (`createPgRevocationList`).
2. Within one poll (`LUXEL_REVOCATION_POLL_MS`, default 5 s) every node running that build answers
   **503 to everything**, `/healthz` included, so the balancer takes it out. It serves no page, no
   state, no event, and issues no token. It logs `luxel.revoked`.
3. A revoked build refuses to start again (`not starting: LUXEL-S064 (build-revoked)`).
4. Deploy a fixed build. Its tokens differ from the revoked build's: the build digest is inside
   every token's MAC, so a node of another build also refuses the revoked build's tokens.

With one node and no shared list, set `LUXEL_REVOKED_BUILDS=<digest>[,<digest>…]` and restart the
node. A node only starts when its own build is not on the list.

Test: provenance.test.mjs, "a revoked build stops accepting its view and form tokens on every node".
On three nodes of one build, a form token and a view token held before the revocation, a fresh form
token request and `/healthz` all get 503 on every node one second later. A node of another build
answers `TOKEN_INVALID` to the revoked build's tokens, and keeps serving.

## 4. A signing key leaked

Someone with the signing key can sign a build that hosts will accept, if they can also put it on
the hosts.

1. `luxel keygen --kid <new>` makes a new pair. Store the signing key in your secret store.
2. Set `LUXEL_PROVENANCE_KEYS=<new>:<pub>,<old>:<pub>` on every host, then sign the current build
   with the new key and deploy it.
3. Remove the old key from `LUXEL_PROVENANCE_KEYS`. From then on, a build signed with it does not
   start (`signed by key "<old>", which is not in LUXEL_PROVENANCE_KEYS`).
4. Revoke the digests of the builds signed with the old key that may still run (step 3 of §3):
   removing a key stops restarts, not running processes.

Test: "incident 3". During the rotation both keys verify; once the old key is dropped, the build
signed with it is refused; signed again with the new key, it starts.

A node that cannot read the revocation list keeps serving with the last list it read, says so
(`luxel.control.list`, reason `list-unreadable`; `/healthz` stays 200 with `controls: stale`), and
past `LUXEL_CONTROL_STALE_MAX_MS` (default 5 minutes) refuses every declared write until it can
read again (a sign-in the app declares a read is not a write and is still accepted). It still serves reads and pages: an isolated node of a revoked build is not stopped by
the revocation. Take it out at the balancer.

Say who revoked: `luxel revoke <digest> --actor <label>`. The list records the store's time, the
database role and the label (`unset` without one). `--actor` will become required.

## 5. Something is being abused and the build is sound

Containment (ADR-075, first delivery in 0.6.0) refuses part of the app on every node without a
deploy and without a restart. It needs the `containment` binding
(`createPgContainmentList({ pool })`) and the tables created once by an operator role
(`luxel contain --init`): see [the production guide](../guide/production.md#containment).

| Level | Command | What is refused |
|---|---|---|
| Read-only | `luxel contain read-only` | Every event the manifest declares a write, on every view. Reads and pages are served as before. **It does not keep anyone out**: a sign-in the app declares a read (the starter template's) still works |
| One event | `luxel contain event <view> <event>` | That event of that view, read or write. The view's other events are untouched. **This is how new sign-ins are stopped**: contain the sign-in event |
| One view | `luxel contain view <view>` | The view's page, its state, its events and its parts |

1. Run the command from an operator's machine or job, never from a host: the built app, the app's
   bindings and the **operator's** `DATABASE_URL`. `--actor <label>` is required.
   `luxel contain read-only --actor ana --ref INC-42 --for 2h`
   `--for` (`30s`, `30m`, `2h`, `1d`) makes the entry expire by the store's clock; without it the
   entry stays until released. Names are checked against the build's manifests (`--any-build`
   skips the check, for a name another build declares). A name outside the grammar of a view id
   or an event name is refused always, and so is a reserved name (`luxel.load`: contain the view).
   To stop new sign-ins while the sessions that exist keep working, contain the sign-in event:
   `luxel contain event login session.login --actor ana --ref INC-42` (the view and the event as
   your app names them). It is refused on every node, also when it is sent as a static form,
   whose token is not spent.
2. Read the answer. It prints the entry id (`c-…`) and `nodes: seen, applied, pending, unknown,
   missing` (`--json` for a machine), and its exit code says where the change stands:

   | Exit | Meaning |
   |---|---|
   | 0 | Written. At least one node was seen and every node seen applied it (none missing against `--nodes <n>`) |
   | 1 | It failed. Nothing was written |
   | 2 | Usage (a missing `--actor`, an unknown option). Nothing was written |
   | 3 | Nothing to change: the same entry is active, or there was nothing to release |
   | 4 | Written, **not everywhere yet**: a node seen has not applied it within `--wait`, or fewer nodes than `--nodes <n>` were seen |
   | 5 | **Written, not confirmed**: no node was seen within `--wait`. The entry is in the list; nothing says a host applies it. Check that the hosts run 0.6.0 or later and read this list |

   `luxel contain --list` uses 0, 4 and 5 the same way about the last change (it writes nothing).
   A node applies an entry at its next read of the list, at most one `LUXEL_REVOCATION_POLL_MS`
   (default 5 s) later; the command waits `--wait` ms (default 15 000). A node counts as seen
   while its confirmation is younger than a minute; a node that stops in order stops counting at
   once.
3. Check: `luxel contain --list` shows the active entries, what is left of each, and the nodes.
   On each node, `luxel.containment` logs `containment-applied` with the entry id and the field
   `control` (`read-only`, `event` or `view`; the line's `level` is its severity), and each refused
   request logs `luxel.request` with code `CONTAINED`, a reason (`contained-read-only`,
   `contained-event`, `contained-view`, `contained-stale`) and the entry id.
4. What a user sees: the action answers HTTP 403, code `CONTAINED`, with the fixed text
   "Esta acción no está disponible temporalmente." in the view's status zone. A contained view's
   page answers 403 with the same text. Controls are not disabled beforehand.
   A page that was already open when its view was contained keeps what it shows; its next event
   shows the text, and its poll, if it has one, is refused at every interval. If that page's load
   left values pending (a load in parts) and its automatic read is refused, the text is shown in
   the load's alert with the link "Reload the page" under it, and the link gives the refused page.
   Under `read-only`, and past the stale ceiling, a load in parts, its automatic read and a poll
   work as before: they are reads.
5. Revert: `luxel release <entry-id> --actor <label>`, or `luxel release --all --actor <label>`.
   Nodes restore the behaviour at their next poll, with no restart.
6. Audit: every `contain`, `release` and `expire` is a row of `luxel_containment_log` with the
   store's time, the database role (`session_user`), the actor label and the reference. The host's
   role cannot write it.

What containment does not do:

- A write admitted before a node applied the entry commits. Nothing is rolled back.
- Read-only goes by each event's declaration in the manifest and by nothing else. A sign-in the
  app declares a read (the starter template's) is not refused by it: read-only does not stop new
  sign-ins. Contain the sign-in event for that (step 1). An app that declares its sign-in a write
  has it refused under read-only like any other write.
- Containing the sign-in event stops that event. It does not stop a visitor session, nor a
  session opened by the identity gate ("no new sessions" is a later level).
- It does not end sessions (section 2) and does not stop a build (section 3).
- An `event` or `view` entry does not refuse the same data reached another way. A view's
  reserved read (`luxel.load`) is one such way, and the command refuses that name: contain the
  view.
- A static public page already in a shared cache is still served there (purge it); its form is
  refused at the event. A node older than 0.6.0 reads no list: nothing is refused there.
- A node that cannot read the list keeps its last list; past `LUXEL_CONTROL_STALE_MAX_MS` it
  refuses every declared write (reason `contained-stale`) until the list is readable again. A
  malformed row in the list is the same case: a node applies nothing of a read that holds one.
  The command and the table's constraint keep such a row from being saved; if `/healthz` says
  `controls: stale` while the store answers, look for a row written by hand, remove it and run
  `luxel contain --init` again (it puts the constraint back).
- A node's confirmation is the node's own statement. A node killed without an orderly stop reads as
  pending for up to a minute.

Tests: `tests/security/critical/containment.test.mjs` (each level, the order of checks, the fixed
answer, the stale ceiling), `tests/security/critical/containment-exact.test.mjs` (the exact formats,
messages, clock and log lines of the list and its poll), `tests/security/containment.test.mjs` (the hosted app: pages, `/healthz`,
logs), `tests/cluster/containment.test.mjs` (three nodes and PostgreSQL: convergence within one
poll, the roles, the confirmations, expiry, release without restart),
`tests/security/containment-050.test.mjs` and `tests/e2e/containment-050.spec.mjs` (a load in
parts, its automatic read and a poll under each level), `tests/e2e/containment.spec.mjs` (what the
DOM and the Visual renderer paint).

## 6. What this does not cover

- A compromised host machine: whoever controls the process can serve anything. Provenance proves
  what was built is what starts; it does not protect a running process from its own operator.
- The app's database and its credentials, the app's backend, the TLS terminator.
- Keyless signing and a public transparency log (Sigstore): Sprint 12.
