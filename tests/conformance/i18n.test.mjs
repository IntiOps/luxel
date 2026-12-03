// H-I18N-BASE, build side (Sprint 7): a missing translation is a compiler error (LUXEL-E049), and so
// is a translated template with other placeholders. The rest (lang, texts, keys on the wire, the
// same runtime) is tests/e2e/sprint7.spec.mjs.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildProject } from '@luxel-framework/compiler';

const APP = join(import.meta.dirname, '..', '..', 'examples', '03-luxel');

function withCatalog(edit) {
  // A copy of the app inside the examples workspace, so it resolves its packages as the app does.
  const dir = mkdtempSync(join(APP, '..', '.tmp-i18n-'));
  for (const entry of ['luxel.config.ts', 'src', 'server', 'i18n', 'package.json', 'tsconfig.json']) cpSync(join(APP, entry), join(dir, entry), { recursive: true });
  const file = join(dir, 'i18n', 'en.json');
  writeFileSync(file, JSON.stringify(edit(JSON.parse(readFileSync(file, 'utf8')))));
  return dir;
}

test('H-I18N-BASE: the complete catalog builds; a missing translation or a changed placeholder fails with LUXEL-E049', async () => {
  for (const [name, edit, ok] of [
    ['complete', (c) => c, true],
    ['a missing fixed text', ({ 'Total del año': _, ...c }) => c, false],
    ['a missing message', ({ 'Periodo no disponible.': _, ...c }) => c, false],
    ['a placeholder lost', (c) => ({ ...c, '{0} agencias con cobranza en {1}': '{0} agencies with collections' }), false],
  ]) {
    const dir = withCatalog(edit);
    try {
      const result = await buildProject({ root: dir, outDir: join(dir, '.out') });
      assert.equal(result.ok, ok, `${name}: ${result.diagnostics.map((d) => d.code).join(',')}`);
      if (!ok) assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E049' && d.data?.length), `${name}: LUXEL-E049 naming the text as data`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
