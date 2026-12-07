import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

for (const [path, section] of [
  ['../../docs/adr/ADR-068-stale-version-on-writes.md', /^26\. [\s\S]*?(?=\n\n)/m],
  ['../../docs/guide/upgrading-0.2.0-beta.1.md', /^5\. \*\*P4:[\s\S]*?(?=\n\n)/m],
]) {
  const name = path.split('/').at(-1);
  test(`P4: ${name} documents both row-locking reads refused by the READ ONLY check`, () => {
    const check = read(path).match(section)?.[0] ?? '';
    assert.match(check, /READ ONLY/);
    assert.match(check, /`SELECT \.\.\. FOR UPDATE`/);
    assert.match(check, /`SELECT \.\.\. FOR SHARE`/);
    assert.match(check.replace(/\s+/g, ' '), /locks rows with `SELECT \.\.\. FOR UPDATE` or `SELECT \.\.\. FOR SHARE` fails the write\b/);
  });

  test(`P4: ${name} documents the READ ONLY exceptions for temporary tables and sequences`, () => {
    const check = read(path).match(section)?.[0] ?? '';
    assert.match(check.replace(/\s+/g, ' '), /PostgreSQL exempts temporary tables from its READ ONLY check and permits advancing temporary sequences\./);
  });
}

test('P4: the C14 gap distinguishes read events from version-checked writes without lock', () => {
  const row = read('../../GAPS.md').split('\n').find((line) => line.startsWith('| (S12.3, C14, OPEN,')) ?? '';
  assert.ok(/a read event is answered whatever version the page had/i.test(row), 'the C14 gap describes reads');
  assert.ok(/a write without `lock` must match the view's current load version/i.test(row), 'the C14 gap describes the write check');
});

test('P4: the C14 gap omits the obsolete claim that writes without lock accept any version', () => {
  const row = read('../../GAPS.md').split('\n').find((line) => line.startsWith('| (S12.3, C14, OPEN,')) ?? '';
  assert.doesNotMatch(row, /\ba write without (?:a )?`?lock`? (?:is|are) answered whatever version the page had/i);
});
