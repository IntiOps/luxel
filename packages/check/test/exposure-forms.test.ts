// 0.2.0-beta.1 (review of D2): the exposure checks read a public file in every form a client can
// receive it. A value written with the escapes of the file's format is the same value in the browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodingsOf, findExposuresIn, lineColumn, publicForms } from '../src/exposure.js';
import { DEFAULT_POLICIES } from '../src/policies.js';

const ctx = { serverPaths: ['demo.heading'], policies: { ...DEFAULT_POLICIES, exposure: { serverOnly: ['luxel_accounts'], internalHosts: ['*.internal'] } }, env: {} };
const codes = (file: string, text: string) => findExposuresIn(file, text, ctx).map((f) => `${f.code}${f.decoded ? ` (${f.decoded})` : ''}`);

/** [file, the text with the value encoded, the decodings that must show it]. Each has a control: the same text without the value. */
const ENCODED: [string, string, string][] = [
  // CSS escapes: an identifier, a string, a hex escape with and without its white space, six digits, upper case.
  ['a.css', String.raw`:root:active-view-transition :where(main){view-transition-name:demo\.heading}`, 'CSS escapes'],
  ['a.css', String.raw`.panel::after{content:"demo\2e heading"}`, 'CSS escapes'],
  ['a.css', String.raw`.panel::after{content:"demo\2Eheading"}`, 'CSS escapes'],
  ['a.css', String.raw`.demo\00002eheading{color:red}`, 'CSS escapes'],
  ['a.css', String.raw`.\64 emo\.headin\67{color:red}`, 'CSS escapes'],
  ['a.css', `.panel::after{content:"demo.hea\\\nding"}`, 'CSS escapes'],
  // A URL in a stylesheet: percent-encoding, alone and under a CSS escape.
  ['a.css', '.panel{background:url("/x?demo%2Eheading")}', 'percent-encoding'],
  ['a.css', String.raw`.panel{background:url(/x?demo\25 2Eheading)}`, 'CSS escapes, then percent-encoding'],
  // Markup: numeric and named references, with and without ";", and CSS inside it.
  ['a.html', '<p>demo&#46;heading</p>', 'character references'],
  ['a.html', '<p>demo&#x2e;heading</p>', 'character references'],
  ['a.html', '<p>demo&#x2Eheading</p>', 'character references'],
  ['a.html', '<p title="demo&period;heading">x</p>', 'character references'],
  ['a.svg', '<svg><text>demo&#0046;heading</text></svg>', 'character references'],
  ['a.svg', String.raw`<svg><style>.demo\.heading{fill:red}</style></svg>`, 'CSS escapes'],
  ['a.svg', '<svg><style>.demo&#92;.heading{fill:red}</style></svg>', 'character references, then CSS escapes'],
  ['a.html', '<a href="/x?demo%2eheading">x</a>', 'percent-encoding'],
  // JSON: \uXXXX, and markup held in a string.
  ['a.json', String.raw`{"label":"demo\u002eheading"}`, 'JSON escapes'],
  ['a.json', '{"label":"demo&#46;heading"}', 'character references'],
  ['a.json', String.raw`{"label":"demo\u0026#46;heading"}`, 'JSON escapes, then character references'],
  // A file of another kind is read with every decoding.
  ['a.txt', String.raw`demo\.heading`, 'CSS escapes'],
];

test('a server state path written with the escapes of the file format is found (LUXEL-E027)', () => {
  for (const [file, text, decoded] of ENCODED) {
    assert.deepEqual(codes(file, text), [`LUXEL-E027 (${decoded})`], `${file}: ${text}`);
    const control = text.replace('demo', 'memo').replace(String.raw`\64 emo`, 'memo');
    assert.deepEqual(codes(file, control), [], `control ${file}: ${control}`);
  }
});

test('the text as written is still read first, and reported without a decoding', () => {
  assert.deepEqual(codes('a.css', '.x::after{content:"demo.heading"}'), ['LUXEL-E027']);
  assert.deepEqual(codes('a.html', '<p>demo.heading</p>'), ['LUXEL-E027']);
  // One finding per detector: the form as written wins over a decoded one.
  assert.deepEqual(codes('a.css', String.raw`.x::after{content:"demo.heading demo\.heading"}`), ['LUXEL-E027']);
});

test('every detector reads the decoded forms, not only the state paths', () => {
  assert.deepEqual(codes('a.css', String.raw`.luxel\5f accounts{color:red}`), ['LUXEL-E027 (CSS escapes)']);
  assert.deepEqual(codes('a.html', '<p>api&#46;payments&#46;internal</p>'), ['LUXEL-E037 (character references)']);
  assert.deepEqual(codes('a.json', String.raw`{"k":"AKIA\u0049OSFODNN7EXAMPLE"}`), ['LUXEL-E036 (JSON escapes)']);
  assert.deepEqual(findExposuresIn('a.css', '/* x */', { ...ctx, env: { DATABASE_URL: 'postgres://lab:Sup3rS3cret!@db.lab.local:5432/bank' } }), []);
  const env = findExposuresIn('a.css', String.raw`.x::after{content:"lab:Sup3rS3cret\21 @db.lab.local:5432/bank"}`, { ...ctx, policies: DEFAULT_POLICIES, env: { DATABASE_URL: 'lab:Sup3rS3cret!@db.lab.local:5432/bank' } });
  assert.deepEqual(env.map((f) => `${f.code} ${f.decoded}`), ['LUXEL-E038 CSS escapes']);
});

test('a decoded finding points at the place in the text as written', () => {
  const text = `.a{color:red}\n.b::after{content:"x demo\\2e heading"}`;
  const [finding] = findExposuresIn('a.css', text, ctx);
  assert.ok(finding);
  assert.equal(text.slice(finding.index, finding.index + 4), 'demo');
  assert.deepEqual(lineColumn(text, finding.index), { line: 2, column: 22 });
  // Two decodings: the index is composed back through both.
  const markup = '<svg>\n<style>.x&#92;.y,.demo&#92;.heading{fill:red}</style></svg>';
  const [second] = findExposuresIn('a.svg', markup, ctx);
  assert.ok(second);
  assert.equal(markup.slice(second.index, second.index + 4), 'demo');
});

test('escapes are decoded as the parser of the format reads them', () => {
  const form = (file: string, text: string) => publicForms(file, text).at(-1)?.text;
  // CSS: zero, a surrogate and a number above U+10FFFF are U+FFFD; one white space ends a hex escape.
  assert.equal(form('a.css', String.raw`\0 \d800 \110000 \41  b\
c`), '\ufffd\ufffd\ufffdA bc');
  // HTML: legacy names without ";", an unknown name left as written, windows-1252 numbers.
  assert.equal(form('a.html', '&amp &ampx; &unknown; &#128; &#0; &lowbar;'), '& &x; &unknown; \u20ac \ufffd _');
  // Percent-encoding is read as UTF-8; a byte that is not UTF-8 does not hide the ones next to it.
  assert.equal(form('a.css', 'caf%C3%A9 %2E%FF'), 'caf\u00e9 .\ufffd');
  // A form is added only when a step decodes something.
  assert.equal(publicForms('a.css', '.a{color:red}').length, 1);
  assert.deepEqual(decodingsOf('x.page.CSS'), ['CSS escapes', 'percent-encoding']);
});
