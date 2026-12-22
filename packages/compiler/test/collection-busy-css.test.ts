// ADR-071 decision 11 (0.2.3): the list whose read is pending carries aria-busy="true". A rule that
// styles it is authored CSS, and the extractor keeps it for a view that has a collection.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inlineProjects, view } from './inline-project.js';

const build = inlineProjects('collection-busy-css');
const CSS = '.pager{display:flex}\n.pager[aria-busy="true"]{opacity:.6}\n.title[aria-busy="true"]{opacity:.5}\n';

test('a rule on a busy list is kept in a view with a collection, even when the view has no <Action> of its own', async () => {
  const built = await build(view('<Collection bind="rows" itemKey="id" maxItems={5} className="pager">{(r) => <Text>{r.label}</Text>}</Collection>'), CSS);
  assert.equal(built.result.ok, true, built.text);
  assert.equal(built.css(), '.pager{display:flex}.pager[aria-busy=true]{opacity:.6}');
  // The compiled list itself is not marked: the mark is the runtime's, while a read is pending.
  assert.doesNotMatch(built.template(), /aria-busy/);
});

test('control: a view with no collection and no action keeps no aria-busy rule', async () => {
  const built = await build(view('<Text id="x" className="pager">Plain</Text>'), CSS);
  assert.equal(built.result.ok, true, built.text);
  assert.equal(built.css(), '.pager{display:flex}');
});
