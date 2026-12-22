// A small project written to disk and built, for tests that need the whole build (the template, the
// manifest and the page's CSS) of one view. Not a test file: the tests that use it name what they check.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after } from 'node:test';
import { buildProject, formatText } from '../src/index.js';

const PACKAGE = join(import.meta.dirname, '..', '..');

/** A view of the project: `body` inside its <View>. Its state is `rows` (key `id`, a text `label`); its event, `x.go`. */
export const view = (body: string) => `
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';
export default () => (
  <View title="Home" dataClass="internal">
    <Text id="t" as="h1">Home</Text>
    ${body}
  </View>
);
`;

/** Builds a one-view project in a directory of its own under `test/.tmp-<name>`, removed after the tests. */
export function inlineProjects(name: string) {
  const tmp = join(PACKAGE, 'test', `.tmp-${name}`);
  mkdirSync(tmp, { recursive: true });
  after(() => rmSync(tmp, { recursive: true, force: true }));
  return async (source: string, css?: string) => {
    const root = mkdtempSync(join(tmp, 'app-'));
    mkdirSync(join(root, 'src', 'views'), { recursive: true });
    mkdirSync(join(root, 'server'), { recursive: true });
    if (css !== undefined) writeFileSync(join(root, 'src', 'styles.css'), css);
    writeFileSync(
      join(root, 'luxel.config.ts'),
      `import { defineConfig } from '@luxel-framework/compiler/config';\nexport default defineConfig({ lang: 'en', server: { bindings: './server/bindings.mjs' },${css === undefined ? '' : " styles: ['src/styles.css'],"} variants: { dom: { renderer: 'dom', projection: 'slots' } }, views: { home: {} }, home: '/dom/home' });\n`,
    );
    writeFileSync(join(root, 'server', 'bindings.mjs'), 'export const views = [];\nexport const resolveSession = () => null;\n');
    writeFileSync(
      join(root, 'server', 'contract.ts'),
      "import { allow, collection, defineContract, text } from '@luxel-framework/compiler/config';\nexport default defineContract({ home: { subject: 'none', lockScope: 'user', load: allow(['user']), state: { rows: collection({ key: 'id', fields: { label: text() } }) }, events: { 'x.go': allow(['user'], { target: 'own' }) } } });\n",
    );
    writeFileSync(join(root, 'src', 'views', 'home.view.tsx'), source);
    const result = await buildProject({ root });
    const file = (pattern: RegExp) => {
      const found = [...result.files.keys()].find((f) => pattern.test(f));
      return found === undefined ? undefined : (result.files.get(found) as Buffer).toString('utf8');
    };
    return {
      result,
      text: formatText(result.diagnostics, root),
      template: () => file(/^assets\/home\.[0-9a-f]{12}\.html$/) ?? '',
      manifest: () => JSON.parse(file(/^manifests\/home\.json$/) ?? '{}') as { zones: { zoneId: string; kind: string; label?: string }[] },
      css: () => file(/^assets\/home\.page\.[0-9a-f]{12}\.css$/) ?? '',
    };
  };
}
