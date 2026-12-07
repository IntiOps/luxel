import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('P4 M2 r3: the beta.1 release documents describe S049 rolling back the offending write', async (t) => {
  for (const file of ['CHANGELOG.md', 'docs/release/notes-0.2.0-beta.1.md']) {
    await t.test(file, () => {
      const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').replace(/\s+/g, ' ');
      assert.deepEqual(
        {
          describesRollback: source.includes('`LUXEL-S049` rolls back the write, frees its event ID, and leaves the previous version available to later writes'),
          describesLaterRefusals: /makes? later writes fail with `LUXEL-S049`/.test(source),
        },
        { describesRollback: true, describesLaterRefusals: false },
      );
    });
  }
});
