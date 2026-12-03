// Sprint 12.3 (D4): the fixture app written as screen files (tests/fixtures/screen-app) as a test
// app. Copied into a temporary directory, its node_modules a link to the repository's (the workspace
// packages, as built), and built with the luxel CLI: what `luxel test` and luxel-host are given.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const ROOT = join(import.meta.dirname, '..', '..');
export const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
export const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
export const HOST = join(ROOT, 'packages', 'gateway', 'dist', 'src', 'cli.js');

/** Runs the luxel CLI in `cwd` (LUXEL_ENV of the caller's shell is not passed on unless `env` sets it). */
export function luxel(args, cwd, env = {}) {
  const { LUXEL_ENV: _unset, ...rest } = process.env;
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...rest, ...env } });
}

/** A fresh copy of the fixture app; `build: true` runs `luxel build` in it. */
export function screenApp({ build = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-screen-app-'));
  cpSync(FIXTURE, dir, { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'dir');
  if (build) {
    const result = luxel(['build'], dir);
    if (result.status !== 0) throw new Error(`luxel build failed in the fixture app:\n${result.stderr}`);
  }
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
