// Editor support: the TSX type test in test/types type-checks only if every mistake it marks
// as an expected error really is a type error, and every correct line is not.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

test('the editor flags React habits as type errors (onClick, <div>, style, missing dataClass, hooks…)', () => {
  const project = join(import.meta.dirname, '..', '..', 'test', 'types', 'tsconfig.json');
  const tsc = join(require.resolve('typescript/package.json'), '..', 'bin', 'tsc');
  const result = spawnSync(process.execPath, [tsc, '-p', project], { encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});
