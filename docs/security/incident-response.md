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

## 5. What this does not cover

- A compromised host machine: whoever controls the process can serve anything. Provenance proves
  what was built is what starts; it does not protect a running process from its own operator.
- The app's database and its credentials, the app's backend, the TLS terminator.
- Keyless signing and a public transparency log (Sigstore): Sprint 12.
