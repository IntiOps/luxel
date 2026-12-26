// 0.5.0: a header cell says what it heads. `as="th"` is the only way a view writes one; the compiler writes
// `scope` from where the cell is. No new prop.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMarkup, inspectMarkup } from '@luxel-framework/check/markup';
import { inlineProjects, view } from './inline-project.js';

const build = inlineProjects('table-scope');
/** Every header cell's opening tag in the compiled template, in document order. */
const headers = (template: string) => template.match(/<th\b[^>]*>/g) ?? [];

test('as="th" in as="thead": scope="col", on a text and on a container, after the class', async () => {
  const built = await build(
    view(
      '<Stack as="table"><Stack as="thead"><Stack as="tr">' +
        '<Text id="h-name" as="th">Name</Text><Text id="h-amount" as="th" className="amount">Amount</Text><Stack as="th" className="tools"><Text id="h-tools" as="span">Tools</Text></Stack>' +
        '</Stack></Stack>' +
        '<Collection bind="rows" itemKey="id" maxItems={5} as="tbody">{(r) => (<Stack as="tr"><Text as="td">{r.label}</Text></Stack>)}</Collection></Stack>',
    ),
  );
  assert.equal(built.result.ok, true, built.text);
  assert.deepEqual(headers(built.template()), ['<th scope="col" data-zone="h-name">', '<th class="amount" scope="col" data-zone="h-amount">', '<th class="tools" scope="col">']);
  assert.equal(checkMarkup(built.template()), null);
});

test('as="th" in the item of a collection, or in as="tbody": scope="row"', async () => {
  const built = await build(
    view(
      '<Stack as="table">' +
        '<Collection bind="rows" itemKey="id" maxItems={5} as="tbody">{(r) => (<Stack as="tr"><Text as="th">{r.label}</Text><Text as="td">{r.label}</Text></Stack>)}</Collection>' +
        '<Stack as="tbody"><Stack as="tr"><Text id="total-h" as="th">Total</Text><Text id="total-v" as="td">3</Text></Stack></Stack></Stack>',
    ),
  );
  assert.equal(built.result.ok, true, built.text);
  // The static row is in the template; the item's row is in the slot map (the projector fills it per item).
  assert.deepEqual(headers(built.template()), ['<th scope="row" data-zone="total-h">']);
  const item = [...built.result.files.entries()].filter(([name]) => name.endsWith('.json')).map(([, body]) => (body as Buffer).toString('utf8')).find((text) => text.includes('<th'));
  assert.ok(item, 'the item template is in a compiled file');
  assert.deepEqual(item.match(/<th\b[^>]*?>/g), ['<th scope=\\"row\\" data-f=\\"t0\\">'], 'the row header of an item');
  assert.equal(checkMarkup(built.template()), null);
  // Cells that are not headers are written as before.
  assert.doesNotMatch(built.template().replace(/<th\b[^>]*>/g, ''), /scope=/);
});

test('a row cannot be written outside as="thead" or as="tbody" (the build refuses it), so every header cell that builds has a scope', async () => {
  const built = await build(view('<Stack as="table"><Stack as="tr"><Text id="h-a" as="th">A</Text><Text id="v-a" as="td">1</Text></Stack></Stack>'));
  assert.equal(built.result.ok, false);
  assert.match(built.text, /LUXEL-E022/);
});

test('the markup check: scope is "col" or "row" on a header cell, and nothing else anywhere', () => {
  const ok = (html: string) => inspectMarkup(html, { context: 'tbody' }).problem;
  assert.equal(ok('<tr><th scope="row">x</th></tr>'), null);
  assert.equal(ok('<tr><th scope="col">x</th></tr>'), null);
  assert.match(ok('<tr><th scope="rowgroup">x</th></tr>') ?? '', /scope/);
  assert.match(ok('<tr><td scope="row">x</td></tr>') ?? '', /scope/);
});
