// The reproducible-build script never builds a source tree left by another run under a new commit's
// name (found in Sprint 12.1: the work directory of Sprint 12 was reused and reported as the new commit).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const SCRIPT = join(import.meta.dirname, 'reproducible-build.mjs');

test('a work directory that holds a tree of an unrecorded or another commit is refused before anything is built', () => {
  const work = mkdtempSync(join(tmpdir(), 'luxel-repro-test-'));
  try {
    mkdirSync(join(work, 'src'));
    const unrecorded = spawnSync(process.execPath, [SCRIPT, 'HEAD', '--work', work], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(unrecorded.status, 1);
    assert.match(unrecorded.stderr, /already holds a source tree of an unrecorded commit/);
    writeFileSync(join(work, 'COMMIT'), `${'0'.repeat(40)}\n`);
    const other = spawnSync(process.execPath, [SCRIPT, 'HEAD', '--work', work], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(other.status, 1);
    assert.match(other.stderr, /already holds a source tree of 0000000/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
