// Sprint 12.3 (ADR-061): the checks made on a handler's own text (LUXEL-E055, E056, E057; Sprint 11,
// ADR-049 and ADR-050, red team RT-4) hold for handlers written in a screen file. There the build
// reads the text of the function as the bundler wrote it (returned by the confined process that
// evaluates the screens), not server/events.ts. Each case is the fixture app plus one screen with
// one mistake; each has a control: the same screen without the mistake builds.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { buildProject } from '@luxel-framework/compiler';

const ROOT = join(import.meta.dirname, '..', '..');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-screen-handler-checks');
mkdirSync(TMP, { recursive: true });
after(() => rmSync(TMP, { recursive: true, force: true }));

const screen = ({ route = '', load = "s.load(anyone(), async () => ({ title: 'Probe' }))", policy = 'anyone()', handler }) => `
import { anyone, input, screen } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { title: { type: 'text', maxLength: 40 } } });
export default s.define({
  ${route}
  subject: 'none',
  lockScope: 'user',
  load: ${load},
  events: { go: s.event({ policy: ${policy}, ${policy === READ ? '' : "target: 'own',"} inputs: { name: input({ maxLength: 40, required: true }) } }, ${handler}) },
  view: ({ state, events }) => (
    <View title="Probe" dataClass="public">
      <Text id="t" bind={state.title} />
      <Stack as="form">
        <Field for={events.go.inputs.name} label="Name" />
        <Action id="a" event={events.go} status="st">Go</Action>
      </Stack>
      <Status id="st" />
    </View>
  ),
});
`;

async function build(source) {
  const root = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, root, { recursive: true });
  writeFileSync(join(root, 'src', 'screens', 'probe.screen.tsx'), source);
  return buildProject({ root });
}
const errors = (result) => result.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code}: ${d.message}`).join('\n');

const READ = "anyone({ effect: 'read' })";
const SIGN_IN = "route: { identity: 'name', accountLimit: 'handler' },";
for (const [code, what, wrong, right] of [
  ['LUXEL-E055', 'a read that reads ctx.eventId', { policy: READ, handler: "async (_input, ctx) => ctx.reject('VALIDATION', String(ctx.eventId))" }, { policy: READ, handler: "async (_input, ctx) => ctx.reject('VALIDATION', 'no')" }],
  ['LUXEL-E055', 'a read that takes eventId out of the context by destructuring', { policy: READ, handler: "async (_input, { eventId, reject }) => reject('VALIDATION', String(eventId))" }, { policy: 'anyone()', handler: "async (_input, { eventId, reject }) => reject('VALIDATION', String(eventId))" }],
  ['LUXEL-E055', 'a read that holds an SQL statement that writes', { policy: READ, handler: "async (_input, ctx) => ctx.reject('VALIDATION', 'UPDATE accounts SET balance = 0 WHERE id = $1'.length > 0 ? 'no' : 'never')" }, { policy: READ, handler: "async (_input, ctx) => ctx.reject('VALIDATION', 'SELECT balance FROM accounts WHERE id = $1'.length > 0 ? 'no' : 'never')" }],
  ['LUXEL-E056', 'a static load that reads the session', { load: "s.staticLoad(async (ctx) => ({ title: String(ctx?.session?.userId ?? '') }))", handler: "async (_input, ctx) => ctx.reject('VALIDATION', 'no')" }, { load: "s.staticLoad(async () => ({ title: 'Probe' }))", handler: "async (_input, ctx) => ctx.reject('VALIDATION', 'no')" }],
  ['LUXEL-E057', "a sign-in that never reads ctx.throttled under accountLimit: 'handler'", { route: SIGN_IN, load: "s.staticLoad(async () => ({ title: 'Probe' }))", policy: READ, handler: "async ({ name }, ctx) => ctx.signIn({ userId: name, roles: ['user'] }).navigate('contacts')" }, { route: SIGN_IN, load: "s.staticLoad(async () => ({ title: 'Probe' }))", policy: READ, handler: "async ({ name }, ctx) => (ctx.throttled ? ctx.reject('VALIDATION', 'wait') : ctx.signIn({ userId: name, roles: ['user'] }).navigate('contacts'))" }],
]) {
  test(`${code} on a screen: ${what} is a build error; without it the screen builds`, async () => {
    const refused = await build(screen(wrong));
    assert.equal(refused.ok, false, 'the build accepted it');
    assert.ok(refused.diagnostics.some((d) => d.code === code), errors(refused));
    assert.equal(refused.files.size, 0);
    const control = await build(screen(right));
    assert.equal(control.ok, true, errors(control));
  });
}
