// Sprint 12 (H-DOCS-SITE): `luxel check` refinements found by the documentation site, whose texts
// are about the runtime itself. ASEF = 0 is still enforced:
//   - in the shipped runtime module, a text or label without a space ("createElement", "same-origin")
//     is a code token that happens to be named, not app input; the app's ids, event names and titles
//     are still looked for, and every string is when the module is not the shipped file;
//   - a secret assignment whose value is read from the environment (`process.env.…`) is not a secret.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CLI, ROOT, classicApp } from '../helpers/template-app.mjs';

/** A template copy whose node_modules is real: links to the repository's, the runtime optionally a copy. */
function appWith({ runtimeCopy = false } = {}) {
  const app = classicApp({ build: false });
  const nm = join(app.dir, 'node_modules');
  unlinkSync(nm);
  mkdirSync(join(nm, '@luxel-framework'), { recursive: true });
  for (const entry of readdirSync(join(ROOT, 'node_modules'))) if (entry !== '@luxel-framework') symlinkSync(join(ROOT, 'node_modules', entry), join(nm, entry));
  for (const pkg of readdirSync(join(ROOT, 'node_modules', '@luxel-framework'))) {
    if (pkg === 'runtime' && runtimeCopy) {
      mkdirSync(join(nm, '@luxel-framework', 'runtime'));
      cpSync(join(ROOT, 'packages', 'runtime', 'package.json'), join(nm, '@luxel-framework', 'runtime', 'package.json'));
      cpSync(join(ROOT, 'packages', 'runtime', 'dist'), join(nm, '@luxel-framework', 'runtime', 'dist'), { recursive: true });
    } else symlinkSync(join(ROOT, 'node_modules', '@luxel-framework', pkg), join(nm, '@luxel-framework', pkg));
  }
  return app;
}
const edit = (dir, file, from, to) => {
  const path = join(dir, file);
  const text = readFileSync(path, 'utf8');
  assert.ok(text.includes(from), `${file}: ${from}`);
  writeFileSync(path, text.replace(from, to));
};
const check = (dir) => {
  assert.equal(spawnSync(process.execPath, [CLI, 'build'], { cwd: dir, encoding: 'utf8' }).status, 0, 'builds');
  const run = spawnSync(process.execPath, [CLI, 'check', '--json'], { cwd: dir, encoding: 'utf8' });
  return JSON.parse(run.stdout).diagnostics.filter((d) => d.code === 'LUXEL-E031').map((d) => d.message);
};
const HINT = '<Text id="hint" as="p" className="hint">';

test('ASEF: in the shipped runtime, a page text that is a code token is a coincidence; a view title is still looked for', () => {
  const app = appWith();
  try {
    edit(app.dir, 'src/views/login.view.tsx', HINT, '<Text id="token" as="p">createElement</Text>\n        <Text id="token2" as="p">same-origin</Text>\n        ' + HINT);
    assert.deepEqual(check(app.dir), [], 'texts without a space, in the shipped module: no finding');
    edit(app.dir, 'src/views/login.view.tsx', '<View title="Sign in"', '<View title="same-origin"');
    const found = check(app.dir);
    assert.ok(found.some((m) => m.includes('contains the app string "same-origin"')), `a title is an app identifier: ${found.join(' | ')}`);
  } finally {
    app.remove();
  }
});

test('ASEF: a runtime that is not the shipped file is refused, and every app string is looked for in it', () => {
  const app = appWith({ runtimeCopy: true });
  try {
    const dist = join(app.dir, 'node_modules', '@luxel-framework', 'runtime', 'dist');
    const manifest = JSON.parse(readFileSync(join(dist, 'runtime-manifest.json'), 'utf8'));
    const core = join(dist, manifest.modules.core.file);
    writeFileSync(core, `${readFileSync(core, 'utf8')}\n// zzzAppToken9\n`);
    edit(app.dir, 'src/views/login.view.tsx', HINT, '<Text id="token" as="p">zzzAppToken9</Text>\n        ' + HINT);
    const found = check(app.dir);
    assert.ok(found.some((m) => m.includes('is not the shipped universal file (hash differs)')), found.join(' | '));
    assert.ok(found.some((m) => m.includes('contains the app string "zzzAppToken9"')), found.join(' | '));
  } finally {
    app.remove();
  }
});

test('exposure: a secret read from the environment is not a secret; a literal one still is', async () => {
  const { EXPOSURE_PATTERNS } = await import('../../packages/check/dist/src/exposure.js').catch(() => ({}));
  const pattern = (EXPOSURE_PATTERNS ?? []).find?.((p) => p.name === 'password assignment')?.pattern;
  const source = readFileSync(join(ROOT, 'packages', 'check', 'src', 'exposure.ts'), 'utf8');
  const literal = pattern ?? new RegExp(/name: 'password assignment', pattern: \/(.+)\/i \}/.exec(source)[1], 'i');
  assert.equal(literal.test('secret: process.env.SESSION_BACKEND_SECRET'), false);
  assert.equal(literal.test("password: 'hunter2hunter2'"), true);
  assert.equal(literal.test('api_key=AKIAXXXXXXXXXXXX'), true);
});
