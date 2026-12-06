import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { normalizeModes } from './pack-local.mjs';

test('packing normalizes either build order to the same file and directory modes', (t) => {
  const root = mkdtempSync(join(import.meta.dirname, '.pack-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binDir = join(root, 'bin');
  const libDir = join(root, 'lib');
  const bin = join(binDir, 'cli.js');
  const nonBin = join(libDir, 'cli.js');
  mkdirSync(binDir);
  mkdirSync(libDir);
  const files = [bin, nonBin];
  writeFileSync(bin, '#!/usr/bin/env node\n');
  writeFileSync(nonBin, 'export {};\n');

  const data = () => files.map((path) => [readFileSync(path, 'utf8'), statSync(path).mtimeMs]);
  const original = data();
  for (const nonBinMode of [0o755, 0o644]) {
    for (const dir of [root, binDir, libDir]) chmodSync(dir, 0o700);
    chmodSync(bin, 0o644);
    chmodSync(nonBin, nonBinMode);

    normalizeModes(root, { fixture: './bin/cli.js' });

    const modes = [root, binDir, libDir, bin, nonBin].map((path) => statSync(path).mode & 0o777);
    assert.deepEqual(modes, [0o755, 0o755, 0o755, 0o755, 0o644]);
    assert.deepEqual(data(), original);
  }
});
