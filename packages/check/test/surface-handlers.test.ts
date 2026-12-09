import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { surfaceHandlerProof } from '../src/surface.js';

const handler = `async (_input, ctx) => {
      const page = Number(/^p(\\d{1,2})$/.exec(ctx.param)?.[1] ?? 0);
      const p = contactPage(ctx.message, ctx.session.userId, page);
      if (page < 1) return ctx.reject("NOT_FOUND", ctx.message.missing());
      return ctx.update(p.values).version(p.version);
    }`;
const bundle = `
import { screenDefinitions } from "@luxel-framework/server";
import { screen as screen2 } from "@luxel-framework/server/screen";
var s2 = screen2({ state: {} });
var contacts_screen_default = s2.define({
  events: {
    contactPage: s2.event({ param: local() }, ${handler})
  }
});
var __luxelScreens = screenDefinitions({ "contacts": contacts_screen_default });
export { __luxelScreens };
`;

test('surface proof checks the bundled screen handler and requires the registered source', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-surface-proof-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, 'events.mjs');
  const events = { 'contact.page': {} };
  writeFileSync(path, bundle);
  const prove = () => surfaceHandlerProof(dir, 'events.mjs');
  const definition = { view: 'contacts', event: 'contact.page', handler: Function(`return (${handler})`)(), screen: true };
  assert.equal(prove()('contacts', events), true);
  assert.equal(prove()('contacts', events, [definition]), true);
  assert.equal(prove()('contacts', events, [{ ...definition, handler: () => ({}) }]), false);
  assert.equal(prove()('contacts', events, [{ ...definition, screen: false }]), false);
  assert.equal(prove()('contacts', events, []), false);

  for (const replacement of [
    'async (_input, ctx) => ctx.signIn({ userId: "demo" })',
    'async (_input, ctx) => ctx["sign" + "In"]({ userId: "demo" })',
    'async () => ({ signIn: { userId: "demo" } })',
    'customHandler',
  ]) {
    writeFileSync(path, bundle.replace(handler, replacement));
    assert.equal(prove()('contacts', events), false, replacement);
  }
});

test('surface proof refuses unsupported slash and string tokens in bundled handlers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-surface-proof-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, 'events.mjs');
  const events = { 'contact.page': {} };
  const cases: [string, string][] = [
    ['quotes in separate regex literals', `/"/.test(name);\nif (name === 'x') return 0;\n/"/.test(name);`],
    ['reviewer payload: fromCharCode sign-in hidden between regex quotes', `/"/.test(name);\nif (name === 'x') return ctx[String.fromCharCode(115, 105, 103, 110, 73, 110)]({ userId: email });\n/"/.test(name);`],
    ['regex after {', '/x/.test(name);'],
    ['regex after ;', 'observe(name); /x/.test(name);'],
    ['regex after !', '!/x/.test(name);'],
    ['regex after ?', 'name ? /x/.test(name) : false;'],
    ['regex after &&', 'name && /x/.test(name);'],
    ['regex after typeof', 'typeof /x/;'],
    ['regex after a control header', 'if (name) /x/.test(name);'],
    ['regex after a restricted statement', 'label: while (name) { break label\n/x/.test(name); }'],
    ['LF in a double-quoted string', 'observe("first\nsecond");'],
    ['CR in a single-quoted string', "observe('first\rsecond');"],
    ['U+2028 in a quoted string', 'observe("first\u2028second");'],
    ['U+2029 in a quoted string', 'observe("first\u2029second");'],
    ['escaped line terminator in a quoted string', 'observe("first\\\nsecond");'],
    ['line terminator in a template literal', 'observe(`first\nsecond`);'],
    ['non-LF line terminator in a line comment', '// comment\u2028observe(name);'],
  ];
  for (const [name, statement] of cases) {
    await t.test(name, () => {
      const replacement = `async ({ name }, ctx) => { ${statement}\nreturn ctx; }`;
      writeFileSync(path, bundle.replace(handler, () => replacement));
      assert.equal(surfaceHandlerProof(dir, 'events.mjs')('contacts', events), false);
    });
  }
  await t.test('regex after ( stays accepted (JS also reads a regular expression there)', () => {
    const replacement = `async ({ name }, ctx) => { observe(/x/.test(name), [/y/], /z/.test(name)); const ok = /w/.test(name);\nreturn ctx; }`;
    writeFileSync(path, bundle.replace(handler, () => replacement));
    assert.equal(surfaceHandlerProof(dir, 'events.mjs')('contacts', events), true);
  });
  await t.test('division after an identifier, number, string, ) or ]', () => {
    const replacement = `async ({ value, values }, ctx) => {
      observe(value / 2, 8 / 2, "12" / 2, (8) / 2, values[0] / 2);
      return ctx;
    }`;
    writeFileSync(path, bundle.replace(handler, () => replacement));
    assert.equal(surfaceHandlerProof(dir, 'events.mjs')('contacts', events), true);
  });
});
