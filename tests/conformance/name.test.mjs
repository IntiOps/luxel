// Sprint 11 (H-RENAME): the framework is Luxel. Its old name may appear, in any case, only in the
// historical files of scripts/history-exceptions.txt; this fails on any other tracked path or text
// that holds it (local, untracked test outputs are not the repository's).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { readExceptions } from '../../scripts/rename-to-luxel.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const OLD = /aegis/i;

test('the old name appears only in the historical files', () => {
  const exceptions = readExceptions(join(ROOT, 'scripts', 'history-exceptions.txt'));
  const files = execFileSync('git', ['ls-files', '-z', '--cached'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const found = [];
  for (const path of files) {
    if (exceptions.isWhole(path)) continue;
    const literals = exceptions.literalsFor(path);
    // The checkout's own location (a local test result may record absolute paths) is not content.
    const strip = (s) => [ROOT, ...literals].reduce((acc, l) => acc.split(l).join(''), s);
    if (OLD.test(strip(path))) found.push(`${path} (path)`);
    const abs = join(ROOT, path);
    if (!existsSync(abs) || !statSync(abs).isFile()) continue;
    const buf = readFileSync(abs);
    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (OLD.test(strip(lines[i]))) {
        found.push(`${path}:${i + 1}`);
        break;
      }
    }
  }
  assert.deepEqual(found, []);
});

test('the check sees the old name when it is there', () => {
  const exceptions = readExceptions(join(ROOT, 'scripts', 'history-exceptions.txt'));
  assert.equal(exceptions.isWhole('packages/runtime/src/core/context.ts'), false);
  assert.equal(exceptions.isWhole('docs/sprints/sprint-10-report.md'), true);
  assert.deepEqual(exceptions.literalsFor('CLAUDE.md'), ['Aegis pasó a llamarse Luxel', 'a branch in the private pilot repository', 'migration-aegis-to-luxel']);
  assert.ok(OLD.test('AeGiS'));
});

test('a tree renamed with --keep leaves each kept literal as it is (a backend route the app does not own)', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'luxel-keep-'));
  try {
    mkdirSync(join(dir, 'server'));
    writeFileSync(join(dir, 'server', 'bindings.mjs'), "fetch(`${url}/aegis-api/v1/${path}`); const c = 'pilot_aegis'; import '@aegis/gateway';\n");
    const script = join(ROOT, 'scripts', 'rename-to-luxel.mjs');
    const out = execFileSync(process.execPath, [script, '--keep', '/aegis-api/v1', dir], { encoding: 'utf8' });
    assert.match(out, /changed 1 file/);
    assert.equal(readFileSync(join(dir, 'server', 'bindings.mjs'), 'utf8'), "fetch(`${url}/aegis-api/v1/${path}`); const c = 'pilot_luxel'; import '@luxel/gateway';\n");
    for (const bad of [[script, dir, '--keep'], [script, '--git', '--keep', 'x'], [script, dir, '--keep', '--dry']]) {
      assert.throws(() => execFileSync(process.execPath, bad, { stdio: 'pipe' }), /usage|Command failed/, bad.join(' '));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
