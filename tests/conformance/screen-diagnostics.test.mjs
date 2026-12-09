// Sprint 12.3 (ADR-061): what the build says about a screen whose declaration and view do not agree
// (LUXEL-E061: a string where an accessor belongs; LUXEL-E062: events and inputs declared against
// what the view sends). Each case is the fixture app plus one screen with one mistake; the control
// is the same screen without it.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { buildProject } from '@luxel-framework/compiler';

const ROOT = join(import.meta.dirname, '..', '..');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-screen-diagnostics');
mkdirSync(TMP, { recursive: true });
after(() => rmSync(TMP, { recursive: true, force: true }));

const screen = ({ events = "add: s.event({ target: 'own', policy: anyone(), inputs: { name: input({ type: 'text', maxLength: 40 }) } }, async (_input, ctx) => ctx.reject('VALIDATION', 'no'))", body = '<Field for={events.add.inputs.name} label="Name" /><Action id="a" event={events.add} status="st">Add</Action>' } = {}) => `
import { anyone, input, screen } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { title: { type: 'text', maxLength: 40 } } });
export default s.define({
  subject: 'none',
  lockScope: 'view',
  load: s.load(anyone(), async () => ({ title: 'Probe' })),
  events: { ${events} },
  view: ({ state, events }) => (
    <View title="Probe" dataClass="public">
      <Text id="t" bind={state.title} />
      <Stack as="form">
        ${body}
      </Stack>
      <Status id="st" />
    </View>
  ),
});
`;

async function build(source, more = {}) {
  const root = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, root, { recursive: true });
  for (const [file, text] of Object.entries(more)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  writeFileSync(join(root, 'src', 'screens', 'probe.screen.tsx'), source);
  return buildProject({ root });
}
const codes = (result) => result.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code}: ${d.message}`);

test('control: the probe screen builds', async () => {
  const result = await build(screen());
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 1));
});

const handler = "async (_input, ctx) => ctx.reject('VALIDATION', 'no')";
for (const [what, source, code, message] of [
  ['a state path written as a string', screen({ body: '<Text id="u" bind="title" /><Field for={events.add.inputs.name} label="Name" /><Action id="a" event={events.add} status="st">Add</Action>' }), 'LUXEL-E061', /names its state with an accessor/],
  ['an event written as a string', screen({ body: '<Field for={events.add.inputs.name} label="Name" /><Action id="a" event="add" status="st">Add</Action>' }), 'LUXEL-E061', /names its events with an accessor/],
  ['a field named with a string', screen({ body: '<Field name="name" label="Name" /><Action id="a" event={events.add} status="st">Add</Action>' }), 'LUXEL-E061', /an input is declared with its event/],
  ['an event that no action sends', screen({ events: `add: s.event({ target: 'own', policy: anyone(), inputs: { name: input({ type: 'text', maxLength: 40 }) } }, ${handler}), other: s.event({ target: 'own', policy: anyone() }, ${handler})` }), 'LUXEL-E062', /"other" is declared, but no action of the view sends it/],
  ['an input that no field fills', screen({ events: `add: s.event({ target: 'own', policy: anyone(), inputs: { name: input({ type: 'text', maxLength: 40 }), note: input({ type: 'text', maxLength: 40 }) } }, ${handler})` }), 'LUXEL-E062', /Input "note" of event "add" is declared/],
  ['two event keys with one name on the wire', screen({ events: `signOut: s.event({ target: 'own', policy: anyone() }, ${handler}), 'sign.out': s.event({ target: 'own', policy: anyone() }, ${handler})`, body: '<Action id="a" event={events.signOut} status="st">Out</Action>' }), 'LUXEL-E062', /have the same name on the wire \("sign\.out"\)/],
]) {
  test(`${code}: ${what} is a build error`, async () => {
    const result = await build(source);
    assert.equal(result.ok, false, 'the build accepted it');
    assert.ok(result.diagnostics.some((d) => d.code === code && message.test(d.message)), codes(result).join('\n'));
    assert.equal(result.files.size, 0);
  });
}

test('a misuse written in a component the screen imports is reported at its line in that file', async () => {
  const helper = [
    "import { Text } from '@luxel-framework/ui';",
    '// A component that asks for data while the view is compiled.',
    'export function Rate() {',
    "  void fetch('https://example.invalid/rate');",
    '  return <Text id="rate">1.00</Text>;',
    '}',
    '',
  ].join('\n');
  const source = screen({ body: '<Rate /><Field for={events.add.inputs.name} label="Name" /><Action id="a" event={events.add} status="st">Add</Action>' }).replace("import { anyone", "import { Rate } from '../parts/rate.js';\nimport { anyone");
  const result = await build(source, { 'src/parts/rate.tsx': helper });
  assert.equal(result.ok, false, 'the build accepted it');
  const found = result.diagnostics.find((d) => d.code === 'LUXEL-E052');
  assert.ok(found, codes(result).join('\n'));
  assert.deepEqual({ file: found.file, line: found.line }, { file: 'src/parts/rate.tsx', line: 4 });
  // Control: the same component without the call builds.
  const control = await build(source, { 'src/parts/rate.tsx': helper.replace("  void fetch('https://example.invalid/rate');\n", '') });
  assert.equal(control.ok, true, codes(control).join('\n'));
});

test('a misuse that happens only when the view runs again is reported with its own code, next to LUXEL-E026', async () => {
  const helper = [
    "import { Text } from '@luxel-framework/ui';",
    'let calls = 0;',
    'export function Rate() {',
    '  calls += 1;',
    "  if (calls === 2) void fetch('https://example.invalid/rate');",
    '  return <Text id="rate">1.00</Text>;',
    '}',
    '',
  ].join('\n');
  const source = screen({ body: '<Rate /><Field for={events.add.inputs.name} label="Name" /><Action id="a" event={events.add} status="st">Add</Action>' }).replace("import { anyone", "import { Rate } from '../parts/rate.js';\nimport { anyone");
  const result = await build(source, { 'src/parts/rate.tsx': helper });
  assert.equal(result.ok, false, 'the build accepted it');
  const errors = result.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code).sort();
  assert.deepEqual(errors, ['LUXEL-E026', 'LUXEL-E052'], codes(result).join('\n'));
  assert.equal(result.diagnostics.find((d) => d.code === 'LUXEL-E052').file, 'src/parts/rate.tsx');
});

