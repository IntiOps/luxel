// Public types, part 1 (tests/types-compat/README.md): what a program can import from the entry points of the ten
// packages, in the built tree, against the previous released version's tarballs from npm. The type checker is
// asked, for each export both versions have, whether each version's is assignable to the other's. An added,
// changed or removed export must be in allowlist.json, with the hash of that exact change, a one-line reason and
// whether a program written for the previous version can stop compiling (where the checker computed that it can,
// the entry must say so). The comparison and its rules are scripts/types-compat.mjs; without the tarballs (no
// network, empty cache) this test fails.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ALLOWLIST, checkAllowlist, diffAgainstBaseline, packages } from '../../scripts/types-compat.mjs';

test('public exports: every addition, change and removal since the previous release is in the allowlist', (t) => {
  const result = diffAgainstBaseline();
  const { problems, covered } = checkAllowlist(result, JSON.parse(readFileSync(ALLOWLIST, 'utf8')));
  const v = result.verdicts;
  t.diagnostic(`against ${result.baseline}: ${result.probed} exports of ${packages().length} packages asked of the type checker (${v.equivalent} equivalent, ${v.breaks} break, ${v.compatible} compatible, ${v.unknown} it cannot say); ${result.compared} declarations as text; ${covered.length} listed change(s), ${problems.length} problem(s)`);
  for (const c of covered) t.diagnostic(`listed: ${c.package} ${c.key} (${c.kind}${c.computed ? `, computed: ${c.computed}` : ''}; a previous program can stop compiling: ${c.entry.breaksPreviousPrograms})`);
  assert.ok(result.probed > 500 && v.equivalent > 500, `only ${result.probed} exports were compared by the type checker (${v.equivalent} equivalent): the built tree is incomplete, or the probe is broken`);
  assert.ok(v.unknown < result.probed / 20, `the type checker could not compare ${v.unknown} of ${result.probed} exports: the probe lost its grip (scripts/types-compat.mjs)`);
  assert.deepEqual(problems, [], `${problems.length} problem(s). See them with their text: node scripts/types-compat.mjs; an entry to complete for each: node scripts/types-compat.mjs --entries`);
});
