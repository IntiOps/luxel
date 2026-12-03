// Sprint 10: the create-luxel template as a test app. Copied into a temporary directory, its
// node_modules a link to the repository's (the workspace packages, as built), and built with the
// luxel CLI. What a user gets from create-luxel, without npm install (H-CREATE does the real install).
// Sprint 12.3: the template is written as screen files; its older form is the fixture classic-app.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const ROOT = join(import.meta.dirname, '..', '..');
export const TEMPLATE = join(ROOT, 'packages', 'create-luxel', 'template');
export const CLASSIC = join(ROOT, 'tests', 'fixtures', 'classic-app');
export const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');

/** A fresh copy of `source`, its node_modules a link to the repository's; `build: true` runs `luxel build` in it. */
function appFrom(source, build) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-template-'));
  cpSync(source, dir, { recursive: true });
  renameSync(join(dir, '_gitignore'), join(dir, '.gitignore'));
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'dir');
  if (build) {
    const result = spawnSync(process.execPath, [CLI, 'build'], { cwd: dir, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`luxel build failed in ${source}:\n${result.stderr}`);
  }
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A fresh copy of the template (screen files, clean paths); `build: true` runs `luxel build` in it. */
export function templateApp({ build = true } = {}) {
  return appFrom(TEMPLATE, build);
}

/**
 * Sprint 12.3: a fresh copy of the template in its older form (tests/fixtures/classic-app: view files,
 * server/contract.ts, server/events.ts, id addresses). For the tests whose subject is that form: they
 * edit those files or assert those addresses.
 */
export function classicApp({ build = true } = {}) {
  return appFrom(CLASSIC, build);
}
