import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

for (const [path, section] of [
  ['../../docs/adr/ADR-068-stale-version-on-writes.md', /^26\. [\s\S]*?(?=\n\n)/m],
  ['../../docs/guide/upgrading-0.2.0-beta.1.md', /^5\. \*\*P4:[\s\S]*?(?=\n\n)/m],
]) {
  test(`P4: ${path.split('/').at(-1)} documents both row-locking reads refused by the READ ONLY check`, () => {
    const check = read(path).match(section)?.[0] ?? '';
    assert.match(check, /READ ONLY/);
    assert.match(check, /`SELECT \.\.\. FOR UPDATE`/);
    assert.match(check, /`SELECT \.\.\. FOR SHARE`/);
  });
}

test('P4: the C14 gap distinguishes read events from version-checked writes without lock', () => {
  const row = read('../../GAPS.md').split('\n').find((line) => line.startsWith('| (S12.3, C14, OPEN,')) ?? '';
  assert.ok(/a read event is answered whatever version the page had/i.test(row), 'the C14 gap describes reads');
  assert.ok(/a write without `lock` must match the view's current load version/i.test(row), 'the C14 gap describes the write check');
});
