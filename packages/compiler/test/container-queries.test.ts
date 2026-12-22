// 0.2.3: container SIZE queries are authored CSS and need nothing from the framework. These tests
// prove that `container-type`, `container-name`, the `container` shorthand and `@container (…)` come
// out of the CSS extraction with the same meaning, in the whole page CSS and in its first-paint part
// (the same extraction, with the first paint's vocabulary and no interactive rule).
//
// Container STYLE queries (`@container style(…)`, `if(style(…))`) are not supported and not claimed:
// the last test records what the extractor does with one today, so a change of it is seen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addHtml, emptyVocabulary, viewCss } from '../src/css.js';
import { inlineProjects, view } from './inline-project.js';

function page(stylesheet: string, options: { interactive?: boolean } = {}): Promise<string> {
  const vocabulary = emptyVocabulary();
  addHtml(vocabulary, '<section class="sheet"><table class="table"><tbody><tr><td class="cell"></td></tr></tbody></table></section>');
  return viewCss([stylesheet], vocabulary, options);
}

test('container-type, container-name and the container shorthand are kept as declared', async () => {
  assert.equal(
    await page('.sheet { container-type: inline-size; container-name: sheet; }\n.table { container: grid / size; display: grid; }\n.absent { container-type: inline-size; }'),
    '.sheet{container-type:inline-size;container-name:sheet}.table{container:grid / size;display:grid}',
  );
});

test('@container size queries keep their condition and their name; their rules are pruned by selector like those of @media', async () => {
  const css = `
    @container (min-width: 40rem) { .cell { display: table-cell; } .absent { color: red; } }
    @container sheet (min-width: 30em) and (max-width: 60em) { .cell { padding: 4px; } }
    @container sheet (width >= 400px) { .cell { color: green; } }
    @container (min-height: 10rem) or (orientation: landscape) { .table { display: block; } }
    @container sheet (inline-size > 30em) { .absent { color: red; } }
  `;
  assert.equal(
    await page(css),
    '@container (min-width: 40rem){.cell{display:table-cell}}' +
      '@container sheet (min-width: 30em) and (max-width: 60em){.cell{padding:4px}}' +
      '@container sheet (width >= 400px){.cell{color:green}}' +
      '@container (min-height: 10rem) or (orientation: landscape){.table{display:block}}',
  );
});

test('@container nests in @media, @supports and @layer, and the other way round', async () => {
  const css = `
    @media (min-width: 600px) { @container sheet (min-width: 20rem) { .table { display: block; } } }
    @supports (container-type: inline-size) { @container (min-width: 20rem) { .cell { color: green; } } }
    @layer app { @container (max-width: 20rem) { .cell { padding: 0; } } }
    @container sheet (min-width: 20rem) { @media (prefers-reduced-motion: reduce) { .cell { transition: none; } } }
  `;
  assert.equal(
    await page(css),
    '@media(min-width:600px){@container sheet (min-width: 20rem){.table{display:block}}}' +
      '@supports (container-type: inline-size){@container (min-width: 20rem){.cell{color:green}}}' +
      '@layer app{@container (max-width: 20rem){.cell{padding:0}}}' +
      '@container sheet (min-width: 20rem){@media(prefers-reduced-motion:reduce){.cell{transition:none}}}',
  );
});

test('the first-paint CSS keeps the container and its size queries, and drops only the interactive rules inside them', async () => {
  const css = `
    :root { --gap: 4px; --unused: 1px; }
    .sheet { container: sheet / inline-size; }
    @container sheet (min-width: 30em) { .cell:hover { color: blue; } .cell { padding: var(--gap); } }
  `;
  assert.equal(await page(css), ':root{--gap: 4px}.sheet{container:sheet / inline-size}@container sheet (min-width: 30em){.cell:hover{color:#00f}.cell{padding:var(--gap)}}');
  assert.equal(await page(css, { interactive: false }), ':root{--gap: 4px}.sheet{container:sheet / inline-size}@container sheet (min-width: 30em){.cell{padding:var(--gap)}}');
});

test('a whole build: the page CSS of a view carries its container and its size query', async () => {
  const build = inlineProjects('container-queries');
  const built = await build(
    view('<Stack as="section" className="sheet"><Collection bind="rows" itemKey="id" maxItems={5} className="cards">{(r) => <Text className="card">{r.label}</Text>}</Collection></Stack>'),
    '.sheet{container-type:inline-size;container-name:sheet}\n.cards{display:grid;grid-template-columns:1fr}\n@container sheet (min-width: 40rem){.cards{grid-template-columns:1fr 1fr}.absent{color:red}}\n',
  );
  assert.equal(built.result.ok, true, built.text);
  assert.equal(built.css(), '.sheet{container-type:inline-size;container-name:sheet}.cards{display:grid;grid-template-columns:1fr}@container sheet (min-width: 40rem){.cards{grid-template-columns:1fr 1fr}}');
});

test('not supported, recorded as it is today: a custom property read only by a container style query is pruned as unread', async () => {
  const css = ':root { --dense: 1; }\n@container style(--dense: 1) { .cell { padding: 0; } }';
  // The rule passes through (the group is not parsed), but the property it asks about is gone, so the
  // query never matches. Style queries are out of scope (docs/guide/views.md); this is not a claim.
  assert.equal(await page(css), '@container style(--dense: 1){.cell{padding:0}}');
});
