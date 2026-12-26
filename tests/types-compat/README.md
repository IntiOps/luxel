# Public types compatibility

A program written for the previous release must keep compiling, or the release says that it does not.
`npm run test:types-compat` (after a build) runs two checks; a third runs with the `create-luxel` check.

## 1. Exports (`declarations.test.mjs`, `scripts/types-compat.mjs`)

For each published package: what a program can import from each entry point (the `exports` map), in the built
tree, against the same in the previous release's tarball from npm.

**The type checker compares.** For every export that both versions have, a generated probe file, compiled by
`tsc`, assigns the old version's export to the new one's and the new one's to the old one's, with the same type
arguments:

```ts
function t<S, M>(o: Old.Complete<S, M>, n: New.Complete<S, M>) {
  let a = n; let b = o;
  a = o; // a value of the old type, where the new one is asked for
  b = n; // a value of the new type, where the old one is asked for
}
```

| Verdict | Means | Needs an entry |
|---|---|---|
| equivalent | Both assignments compile, for every type argument. Members in another order, a renamed parameter, a helper type inlined, an optional member more | no |
| breaks | A program written for the previous release can stop compiling. A type: either assignment fails (a program may build a value of it, or read one), or the old type arguments are no longer accepted. A value (function, constant, class): the new one is not usable where the old one was | yes, and it says `"yes"` |
| compatible | A value whose new type is usable wherever the old one was, but is not the same (a function that accepts more) | yes |
| it cannot say | A namespace; or the **control** fails: the same probe between the old version and a second copy of it. Then the declaration's text decides: a changed text needs an entry | if the text changed |

An **added** export or `exports` entry needs an entry, and so does a **removed** one (which is always `"yes"`).
In a package where the checker could not say for some export, or whose `exports` map has a `*` pattern, a changed
or removed declaration that is not itself a compared export needs an entry too (`<file> <name>`): it may be what
that export is made of.

```sh
node scripts/types-compat.mjs             # the changes, the checker's verdict and message, what the allowlist covers
node scripts/types-compat.mjs --entries   # the unlisted ones, as allowlist entries to complete
node scripts/types-compat.mjs --baseline 0.3.1
```

- **The previous release** is the newest release section of `CHANGELOG.md` older than the version in the package
  manifests.
- **The tarballs** are fetched once (`npm pack`) into `node_modules/.cache/luxel-types-baseline/`. Without network
  and without that cache the test fails and names the tarball it could not fetch. It never passes by comparing
  nothing.
- **An entry of `allowlist.json`:**

  | Field | |
  |---|---|
  | `package`, `declaration`, `kind` | As the tool prints them: `declaration` is `<entry point> <export>` (`./screen Complete`), `kind` is `added`, `changed` or `removed` |
  | `hash` | Of that exact change (the two texts and the checker's verdict): a declaration that changes again needs a new entry |
  | `reason` | One line: what changed and why |
  | `breaksPreviousPrograms` | `"yes"` or `"no"`: can a program written for the previous release stop compiling? Where the checker computed that it can, `"no"` is refused |
  | `approvedBy` | Required for `"yes"`: who accepted the break |

  An entry that matches no change fails, and so does an allowlist whose `baseline` is not the previous release:
  after a release, its entries are removed.
- **Review.** The reviewer reads the checker's message and the two texts the tool prints, not only the reason. A
  `"yes"` is a breaking change: the maintainer who releases accepts it, never its author alone; it goes in the
  changelog under "Behaviour to review in an existing app", and a frozen program records it (below).

## 2. Programs of the released versions (`programs.test.mjs`)

`programs/<version>/` holds consumer programs written from that version's public documentation. They are
**frozen** (`programs.sha256`): a program is never edited to follow a later version. Each is type-checked against
the published packages of its own version, and against the current tree.

A break that was accepted is one entry of `expected-errors.json`: the program, the line, the error code, the
version that broke it, the reason, who accepted it. Any other error fails; an entry whose error no longer happens
fails too. **A break is never made green by editing or deleting a program.**

After a release, add `programs/<that version>/` from its documentation, and its lines in `programs.sha256`
(`cd programs && shasum -a 256 */*.ts */*.tsx | LC_ALL=C sort -k2 > ../programs.sha256`).

## 3. The consumer app, from the packed tarballs

`examples/bench/create-luxel-check.mjs` type-checks the starter, then makes a second app with
`tests/fixtures/consumer-app` copied over it and every tarball installed, and runs `npm run typecheck` and
`npm run build` there. That fixture follows the current version: it is edited when the API changes.

What this technique cannot see is listed in `GAPS.md`, "Public types compatibility".
