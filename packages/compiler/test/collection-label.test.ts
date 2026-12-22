// 0.2.3: a <Collection label> is the accessible name of the list the compiler writes (GAPS, S10 and
// S12.3 D4: it was in the manifest only). No new prop: `label` is the one <Collection> already has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMarkup } from '@luxel-framework/check/markup';
import { inlineProjects, view } from './inline-project.js';

const build = inlineProjects('collection-label');
const item = '{(r) => <Text>{r.label}</Text>}';
const list = (props: string) => view(`<Collection bind="rows" itemKey="id" maxItems={5} ${props}>${item}</Collection>`);
/** The opening tag of the collection's list in the compiled template. */
const opening = (template: string) => /<[a-z]+[^>]*data-zone="rows"[^>]*>/.exec(template)?.[0];

test('<Collection label>: the label is the aria-label of the list element; a list that is a <div> is a group', async () => {
  const cases: [string, string][] = [
    ['label="Pages"', '<div role="group" aria-label="Pages" data-zone="rows" data-s="0">'],
    ['label="Pages" className="pager"', '<div class="pager" role="group" aria-label="Pages" data-zone="rows" data-s="0">'],
    ['label="Steps" as="ol"', '<ol aria-label="Steps" data-zone="rows" data-s="0">'],
    ['label="Items" as="ul"', '<ul aria-label="Items" data-zone="rows" data-s="0">'],
  ];
  for (const [props, expected] of cases) {
    const built = await build(list(props));
    assert.equal(built.result.ok, true, `${props}: ${built.text}`);
    assert.equal(opening(built.template()), expected, props);
    // The compiled template still passes the structural check the build and the host apply.
    assert.equal(checkMarkup(built.template()), null, props);
    // The manifest carries the label as before (a screen test finds the collection by it).
    const label = /label="([^"]*)"/.exec(props)?.[1];
    assert.equal(built.manifest().zones.find((z) => z.zoneId === 'rows')?.label, label, props);
  }
});

test('<Collection label> on a table body names the row group', async () => {
  const built = await build(
    view('<Stack as="table"><Collection bind="rows" itemKey="id" maxItems={5} as="tbody" label="Agencies">{(r) => (<Stack as="tr"><Text as="td">{r.label}</Text></Stack>)}</Collection></Stack>'),
  );
  assert.equal(built.result.ok, true, built.text);
  assert.equal(opening(built.template()), '<tbody aria-label="Agencies" data-zone="rows" data-s="0">');
  assert.equal(checkMarkup(built.template()), null);
});

test('<Collection> without a label, or with an empty one: the list is written as before, with no name and no role', async () => {
  for (const props of ['', 'label=""', 'className="pager"', 'as="ul"']) {
    const built = await build(list(props));
    assert.equal(built.result.ok, true, `${props}: ${built.text}`);
    const tag = props === 'as="ul"' ? 'ul' : 'div';
    assert.equal(opening(built.template()), `<${tag}${props === 'className="pager"' ? ' class="pager"' : ''} data-zone="rows" data-s="0">`, props);
    assert.doesNotMatch(built.template(), /aria-label|role=/, props);
  }
});

test('<Collection label>: the name is written as escaped attribute text, never as markup', async () => {
  const built = await build(list(`label={'Tom & "Jerry" > 1'}`));
  assert.equal(built.result.ok, true, built.text);
  assert.equal(opening(built.template()), '<div role="group" aria-label="Tom &amp; &quot;Jerry&quot; &gt; 1" data-zone="rows" data-s="0">');
  assert.equal(checkMarkup(built.template()), null);
});
