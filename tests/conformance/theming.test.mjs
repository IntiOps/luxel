import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildProject, formatText } from '@luxel-framework/compiler';

test('C9: a class prop keeps its rules and the light and dark tokens across stylesheets', async () => {
  const root = join(import.meta.dirname, '..', 'fixtures', 'theming-app');
  const result = await buildProject({ root });
  assert.equal(result.ok, true, formatText(result.diagnostics, root));
  const config = JSON.parse(result.files.get('luxel.config.json').toString('utf8'));
  const css = result.files.get(config.assets[config.views.preview.css]).toString('utf8');
  assert.match(css, /^@layer tokens,\s*views;@layer tokens\{/);
  assert.match(css, /:root\{color-scheme:light dark;--surface-base:\s*#eef2ff;--surface:\s*var\(--surface-base\);--day-ink:\s*#172554;--night-ink:\s*#dbeafe\}/);
  assert.match(css, /@media\(prefers-color-scheme:dark\)\{:root\{--surface-base:\s*#172554\}\}/);
  assert.match(css, /@supports[^{]+\{:root\{--day-ink:\s*#1e3a8a\}\}/);
  assert.match(css, /@layer views\{\.theme-card\{background-color:VAR\(--surface\);color:light-dark\(var\(--day-ink\),var\(--night-ink\)\)\}\}/i);
  assert.doesNotMatch(css, /--unused|--off-page|\.off-page/);
});
