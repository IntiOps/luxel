// Sprint 12 (SEC-MARKUP, ADR-054): the structural markup check against the full corpus.
//
//   1. Every real template the compiler produces is accepted unchanged: the lab (examples/03-luxel),
//      the create-luxel template and the compiler's test project, through the check, the projector
//      (luxel-host) and luxel check.
//   2. Every vector is refused wherever static markup can carry it (the page template, inside an
//      allowed start tag, a collection item part, a number-list child, the slot map alone): the
//      Sprint 11 S11-8 bypasses, the Sprint 7 mXSS corpus written as markup, and public vectors
//      (foreign content, "/" between attributes, unquoted values, case, character references,
//      comments and bogus comments, end tags with attributes, raw-text elements, URL schemes, base,
//      meta, forms, namespace confusion).
//   3. The same vectors as DATA (texts, input values, option labels of the lab's views) are
//      neutralized: the filled page passes the check and has exactly the tree of a benign fill.
//   4. Unit behaviour of the check: character references are decoded as the tokenizer decodes them
//      (in both directions), the literal-tree rule, the allowlists.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { checkProject } from '@luxel-framework/check';
import { checkMarkup, checkProjectionTemplate, checkSlotMapMarkup, HTML_ELEMENTS, inspectMarkup, markupShape, SVG_ELEMENTS } from '@luxel-framework/check/markup';
import { buildProject } from '@luxel-framework/compiler';
import { compileProjection, fillProjection } from '@luxel-framework/gateway';
import { validateSlotMap } from '@luxel-framework/protocol/ext';
import { templateApp } from '../helpers/template-app.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const LAB = join(ROOT, 'examples', '03-luxel');
const results = { accepted: {}, refused: { vectors: 0, positions: 0 }, neutralized: { values: 0, views: 0, fills: 0 } };

/* ── the corpus ── */

// Sprint 11 S11-8 (tests/security/critical/projector.test.mjs): the patterns' cases and the bypasses.
const S11_8 = [
  '<SCRIPT>x</SCRIPT>',
  '<a onclick="x">',
  '<a onclick ="x">',
  '<a\tonMouseOver\n= "x">',
  '<a href="JavaScript:x">',
  '<svg/onload=x>',
  '<img src="x"/onerror=x>',
  '<a href="java\tscript:x">',
  '<a href="java script:x">',
  '<a href="javascript&colon;x">',
  '<a href="java&#x09;script:x">',
  '<a href="&#106;avascript:x">',
  '<a href="x&Tab;y">',
  '<a href="x&NewLine;y">',
  '<iframe src="x">',
  '<object data="x">',
  '<embed src="x">',
  '<base href="x">',
  '<meta charset="x">',
  '<link rel="x">',
  '<style>x</style>',
  '<b>java\tscript:</b>',
  '<b>javascript&colon;</b>',
  '<b>&#106;</b>',
  '<b>&Tab;</b>',
];

// Sprint 7 mXSS corpus (tests/security/mxss.test.mjs), verbatim.
const MXSS = [
  '</script><script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '"><svg onload=alert(1)>',
  "' onmouseover='alert(1)",
  'javascript:alert(1)',
  '&lt;b&gt;entity&amp;',
  '&#x3C;script&#x3E;',
  '<!-- comment -->',
  ']]><![CDATA[',
  'line separator paragraph',
  '{{luxel:runtime}}',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a template-injection payload, on purpose.
  '${constructor.constructor("alert(1)")()}',
  '‮bidi override',
  'emoji 🙂 ñ á ü',
  '</p></div></main><p>',
  'data-s="0"',
  "$' $` $& $$ replacement patterns",
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
  '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
  '<svg><style><img src=x onerror=alert(1)></style></svg>',
  '<template><script>alert(1)</script></template>',
  '</template><img src=x onerror=alert(1)>',
  '</textarea></title></option></select><img src=x onerror=alert(1)>',
  '<!--><img src=x onerror=alert(1)>-->',
  '<a href="javascript:alert(1)">x</a>',
  '\u0000<script>',
];
/** mXSS values that are not markup at all (plain text): refused nowhere as static text, neutralized as data. */
const MXSS_TEXT = new Set([
  "' onmouseover='alert(1)",
  'javascript:alert(1)',
  '&lt;b&gt;entity&amp;',
  '&#x3C;script&#x3E;',
  'line separator paragraph',
  '{{luxel:runtime}}',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the same payload as above.
  '${constructor.constructor("alert(1)")()}',
  '‮bidi override',
  'emoji 🙂 ñ á ü',
  'data-s="0"',
  "$' $` $& $$ replacement patterns",
]);

// Public vectors (OWASP XSS filter evasion, PortSwigger cheat sheet, mXSS literature), each a
// whole piece of markup.
const PUBLIC = [
  // foreign content
  '<svg onload=alert(1)>',
  '<svg/onload=alert(1)>',
  '<SvG/OnLoAd=alert(1)>',
  '<svg><script>alert(1)</script></svg>',
  '<svg><style>@import "//x"</style></svg>',
  '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>',
  '<svg><use href="data:image/svg+xml,&lt;svg&gt;"></use></svg>',
  '<svg><animate onbegin=alert(1) attributeName=x dur=1s></animate></svg>',
  '<svg><set attributeName="href" to="javascript:alert(1)"></set></svg>',
  '<svg><foreignObject><img src=x onerror=alert(1)></foreignObject></svg>',
  '<svg><rect width="1" height="1" style="fill:red"></rect></svg>',
  '<svg><rect width="1" height="1" fill="url(https://evil.example/#x)"></rect></svg>',
  '<svg><![CDATA[<img src=x onerror=alert(1)>]]></svg>',
  '<svg><rect width="1" height="1"/></svg>',
  '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
  '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
  '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">',
  '<svg></p><style><a id="</style><img src=1 onerror=alert(1)>">',
  '<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>',
  // elements and attributes
  '<img src=x onerror=alert(1)>',
  '<IMG SRC=x ONERROR=alert(1)>',
  '<img src="x"/onerror=alert(1)>',
  '<img src=x onerror=alert(1)//',
  '<p onclick=alert(1)>x</p>',
  '<p/onclick="alert(1)">x</p>',
  '<p class="a"/onclick="alert(1)">x</p>',
  '<p class="a"onclick="alert(1)">x</p>',
  '<P OnClIcK="alert(1)">x</P>',
  "<p class='a' onmouseover='alert(1)'>x</p>",
  '<p class=a onclick=alert(1)>x</p>',
  '<p style="background:url(javascript:alert(1))">x</p>',
  '<p is="x-y">x</p>',
  '<div id="x">x</div>',
  '<details open ontoggle=alert(1)>',
  '<input autofocus onfocus=alert(1)>',
  '<input type="image" src="x">',
  '<input type="hidden" name="x" value="y">',
  '<button type="submit" form="other">x</button>',
  '<button formaction="javascript:alert(1)">x</button>',
  '<form action="https://evil.example/"><button>x</button></form>',
  '<form method="post" action="javascript:alert(1)"></form>',
  '<form method="get"></form>',
  '<select><option>x</option><img src=x onerror=alert(1)></select>',
  '<table><img src=x onerror=alert(1)><tr><td>x</td></tr></table>',
  '<p><div>x</div></p>',
  '<b><i>x</b></i>',
  '<ſcript>alert(1)</ſcript>',
  // raw-text, RCDATA and legacy elements
  '<SCRIPT>alert(1)</SCRIPT>',
  '<ScRiPt>alert(1)</sCrIpT>',
  '<script >alert(1)</script >',
  '<script/x>alert(1)</script>',
  '<script type="application/json">{}</script>',
  '<style>*{color:red}</style>',
  '<STYLE>x</STYLE>',
  '<template><script>alert(1)</script></template>',
  '<template><img src=x onerror=alert(1)></template>',
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>',
  '<noembed><img title="</noembed><img src=x onerror=alert(1)>"></noembed>',
  '<xmp><img title="</xmp><img src=x onerror=alert(1)>"></xmp>',
  '<plaintext><img src=x onerror=alert(1)>',
  '<textarea><img title="</textarea><img src=x onerror=alert(1)>"></textarea>',
  '<title><img title="</title><img src=x onerror=alert(1)>"></title>',
  '<iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<object data="javascript:alert(1)"></object>',
  '<embed src="javascript:alert(1)">',
  '<base href="https://evil.example/">',
  '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
  '<link rel="stylesheet" href="https://evil.example/x.css">',
  // URL schemes (a link or a source attribute, with whitespace, controls and references)
  '<a href="javascript:alert(1)">x</a>',
  '<a href="  javascript:alert(1)">x</a>',
  '<a href="\u0001javascript:alert(1)">x</a>',
  '<a href="\u0000javascript:alert(1)">x</a>',
  '<a href=" &#14;  javascript:alert(1)">x</a>',
  '<a href="ja\nvascript:alert(1)">x</a>',
  '<a href="&#x6a;avascript:alert(1)">x</a>',
  '<a href="&#106avascript:alert(1)">x</a>',
  '<a href="&#x6aavascript:alert(1)">x</a>',
  '<a href="javascript&colon;alert(1)">x</a>',
  '<a href="java&Tab;script:alert(1)">x</a>',
  '<a href="java&NewLine;script:alert(1)">x</a>',
  '<a href="data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;">x</a>',
  '<a href="vbscript:msgbox(1)">x</a>',
  '<img src="data:image/svg+xml,&lt;svg onload=alert(1)&gt;">',
  // comments, bogus comments, processing instructions, CDATA, doctypes
  '<!-- -->',
  '<!-- --><img src=x onerror=alert(1)>',
  '<! ><img src=x>',
  '<!--><img src=x onerror=alert(1)>-->',
  '<!---><img src=x onerror=alert(1)>-->',
  '<?xml version="1.0"?>',
  '<![CDATA[<img src=x onerror=alert(1)>]]>',
  '<!DOCTYPE html>',
  // end tags with attributes, stray end tags
  '</p/onclick=x>',
  '</p onclick=x>',
  '<p>x</p onclick="alert(1)">',
  '</div>',
  // character references in text and values that are not valid on their own
  '<p>&notit;</p>',
  '<p>&#0;</p>',
  '<p>&#x110000;</p>',
];

/** Vectors that are attributes: written inside an allowed start tag. */
const ATTRIBUTES = [
  'onclick=alert(1)',
  '/onclick=alert(1)',
  'OnClIcK="alert(1)"',
  'onclick = "alert(1)"',
  "onmouseover='alert(1)'",
  'style="color:red"',
  'href="javascript:alert(1)"',
  'src="x"',
  'srcdoc="&lt;script&gt;"',
  'formaction="javascript:alert(1)"',
  'action="https://evil.example/"',
  'xlink:href="javascript:alert(1)"',
  'data-luxel-manifest="/x.json"',
  'data-luxel-gateway="https://evil.example/"',
  'id="x"',
  'name="x"',
  'tabindex="0" autofocus onfocus="alert(1)"',
  'class="a" class="b"',
  'class="A"',
  'class="a"/',
  'popover popovertarget="x"',
];

const ALL = [...new Set([...S11_8, ...MXSS.filter((v) => !MXSS_TEXT.has(v)), ...PUBLIC])];

/* ── helpers ── */

const TEXT_SLOT = { slot: 0, zone: 'a', kind: 'text', path: 'a.text', escape: 'text' };
const mapOf = (slots) => ({ type: 'SlotMap', viewId: 'v', slots: slots.map((s, i) => ({ ...s, slot: i })) });
const TEXT_T = '<p data-zone="a" data-s="0">f</p>';
const collection = (parts) => ({ zone: 'l', kind: 'collection', path: 'l.items', maxItems: 2, item: { parts } });
const numbers = (children) => ({ zone: 'n', kind: 'numbers', path: 'n.number', children });

/** compileProjection must refuse, with a forbidden-markup message (a structural refusal, not an accident). */
function refuses(template, slots, what) {
  assert.throws(
    () => compileProjection(template, mapOf(slots)),
    (e) => e instanceof Error && e.message.startsWith('template v: ') && e.message.includes('forbidden markup'),
    `${what}: accepted ${JSON.stringify(template)}`,
  );
  results.refused.positions += 1;
}

/* ── 1. real templates are accepted unchanged ── */

/** Every view of a built app: its template and slot map, through the check and the projector. */
function acceptApp(name, dir) {
  const config = JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8'));
  let views = 0;
  for (const [viewId, view] of Object.entries(config.views)) {
    if (!view.manifest) continue;
    const manifest = JSON.parse(readFileSync(join(dir, view.manifest), 'utf8'));
    const ext = manifest.extensions?.['projection.slots@1'];
    if (!ext) continue;
    const template = readFileSync(join(dir, config.assets[ext.template.slice(6)]), 'utf8');
    const map = JSON.parse(readFileSync(join(dir, config.assets[ext.map.slice(6)]), 'utf8'));
    assert.equal(validateSlotMap(map, manifest).ok, true, `${name}/${viewId}: slot map grammar`);
    assert.equal(checkProjectionTemplate(template, map).problem, null, `${name}/${viewId}: the structural check`);
    assert.deepEqual(checkSlotMapMarkup(map), [], `${name}/${viewId}: the slot map's markup`);
    const projection = compileProjection(template, map);
    // Unchanged: the projector's static chunks put back together are the template, byte for byte.
    assert.equal(projection.parts.map((p) => (typeof p === 'string' ? p : p.part === 'content' ? p.fallback : '')).join(''), template, `${name}/${viewId}: unchanged`);
    views += 1;
  }
  assert.ok(views > 0, `${name}: no view checked`);
  const report = checkProject({ dir });
  assert.deepEqual(report.diagnostics.filter((d) => d.severity === 'error'), [], `${name}: luxel check`);
  results.accepted[name] = views;
  return views;
}

test('accepted: every view of the lab (examples/03-luxel), as built', () => {
  assert.equal(acceptApp('examples/03-luxel', LAB), 10);
});

test('accepted: the create-luxel template, built with luxel build', () => {
  const app = templateApp();
  try {
    acceptApp('create-luxel', app.dir);
  } finally {
    app.remove();
  }
});

test("accepted: the compiler's test project (its view of every feature; the others are its error corpus)", async () => {
  const result = await buildProject({ root: join(ROOT, 'packages', 'compiler', 'test', 'project'), only: ['features'] });
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join('; '));
  let views = 0;
  for (const [path, bytes] of result.files) {
    const m = /^assets\/(.+)\.slots\.[0-9a-f]{12}\.json$/.exec(path);
    if (!m) continue;
    const template = [...result.files].find(([p]) => new RegExp(`^assets/${m[1]}\\.[0-9a-f]{12}\\.html$`).test(p))?.[1];
    assert.ok(template, `${m[1]}: its template`);
    const map = JSON.parse(bytes.toString('utf8'));
    assert.equal(checkProjectionTemplate(template.toString('utf8'), map).problem, null, `${m[1]}`);
    compileProjection(template.toString('utf8'), map);
    views += 1;
  }
  assert.equal(views, 1);
  results.accepted['compiler/test/project'] = views;
});

/* ── 2. every vector is refused as static markup ── */

test('refused: every vector in the page template', () => {
  for (const v of ALL) refuses(`<div>${v}</div>${TEXT_T}`, [TEXT_SLOT], 'template');
  for (const v of ALL) refuses(`${TEXT_T}${v}`, [TEXT_SLOT], 'template, top level');
  results.refused.vectors = ALL.length + ATTRIBUTES.length;
});

test('refused: every attribute vector inside an allowed start tag', () => {
  for (const a of ATTRIBUTES) {
    refuses(`<p class="a" ${a}>x</p>${TEXT_T}`, [TEXT_SLOT], 'attribute');
    refuses(`<p data-zone="a" data-s="0" ${a}>f</p>`, [TEXT_SLOT], 'attribute on the slot element');
    refuses(`<svg class="a" ${a}><g data-zone="n" data-s="0"></g></svg>`, [numbers([['<rect height="', '"></rect>']])], 'attribute on svg');
  }
});

test('refused: every vector in a collection item part and in a number-list child (projector and slot map)', () => {
  for (const v of [...ALL, ...ATTRIBUTES.map((a) => `<span class="a" ${a}>x</span>`)]) {
    const item = collection(['<li data-zone="l" data-key="', { h: 'key' }, `">${v}`, { h: 'text', i: 0 }, '</li>']);
    refuses('<ul data-zone="l" data-s="0"></ul>', [item], 'item part');
    assert.ok(checkSlotMapMarkup(mapOf([item])).length > 0, `slot map item: accepted ${JSON.stringify(v)}`);
    const child = numbers([['<rect height="', `"></rect>${v}`]]);
    refuses('<svg><g data-zone="n" data-s="0"></g></svg>', [child], 'number-list child');
    assert.ok(checkSlotMapMarkup(mapOf([child])).length > 0, `slot map child: accepted ${JSON.stringify(v)}`);
  }
});

test('refused: holes in a context their escaping does not protect', () => {
  const ul = '<ul data-zone="l" data-s="0"></ul>';
  // A text hole inside an attribute (text escaping leaves quotes), a value hole unquoted or
  // single-quoted, a key hole as an attribute name, a disabled hole in text is harmless but a text
  // hole in a tag is not.
  for (const parts of [
    ['<li data-zone="l" data-key="', { h: 'key' }, '" class="', { h: 'text', i: 0 }, '">x</li>'],
    ['<li data-zone="l" data-key=', { h: 'key' }, '>x</li>'],
    ["<li data-zone=\"l\" data-key='", { h: 'key' }, "'>x</li>"],
    ['<li data-zone="l" data-key="k" ', { h: 'key' }, '>x</li>'],
    ['<li data-zone="l" data-key="', { h: 'key' }, '"><input value=', { h: 'value', i: 0 }, '></li>'],
    ['<li data-zone="l" data-key="', { h: 'key' }, '" ', { h: 'text', i: 0 }, '>x</li>'],
    ['<li data-zone="l" data-key="', { h: 'key' }, '"><span class=', { h: 'enum', i: 0, values: ['a'] }, '>x</span></li>'],
  ]) {
    refuses(ul, [collection(parts)], 'hole context');
    assert.ok(checkSlotMapMarkup(mapOf([collection(parts)])).length > 0, JSON.stringify(parts));
  }
  refuses('<svg><g data-zone="n" data-s="0"></g></svg>', [numbers([['<rect height=', '></rect>']])], 'number hole unquoted');
});

test('refused: the projector and the parser must split the template at the same points', () => {
  // A ">" inside a quoted value: the projector would write the attribute hole inside the value.
  const attr = { zone: 'go', kind: 'attr', path: 'go.disabled', attr: 'disabled', escape: 'boolean' };
  assert.doesNotThrow(() => compileProjection('<input data-zone="go" data-s="0" placeholder="a b">', mapOf([attr])), 'control');
  refuses('<input data-zone="go" data-s="0" placeholder="a>b">', [attr], 'a ">" in a value');
  // A marker inside an attribute value, a marker the regex cannot see, a content slot with markup.
  refuses('<input placeholder=\' data-s="0"\'><span>x</span>', [TEXT_SLOT], 'a marker inside a value');
  refuses('<p data-zone="a" data-s="0">f</p><p data-zone="b" DATA-S="1">g</p>', [TEXT_SLOT], 'an uppercase marker');
  refuses('<p data-zone="a" data-s="0">f<span>g</span></p>', [TEXT_SLOT], 'a content slot holding an element');
});

/* ── 3. as data, every vector is neutralized ── */

const labConfig = JSON.parse(readFileSync(join(LAB, 'luxel.config.json'), 'utf8'));
const labAsset = (name) => readFileSync(join(LAB, labConfig.assets[name]), 'utf8');
const LAB_VIEWS = Object.keys(labConfig.assets)
  .filter((name) => name.endsWith('.slots.json'))
  .map((name) => name.slice(0, -'.slots.json'.length));

/** A state with `v` in every text, input value and option label of the view (as the projector fills). */
function stateWith(map, v) {
  const zones = {};
  const fill = {};
  for (const slot of map.slots) {
    zones[slot.zone] ??= {};
    const zone = zones[slot.zone];
    if (slot.kind === 'text') zone.text = v;
    else if (slot.kind === 'attr') Object.assign(zone, { disabled: true, ...(slot.value ? { value: v } : {}) });
    else if (slot.kind === 'status') Object.assign(zone, { status: 'error', text: v });
    else if (slot.kind === 'number') zone.number = 7;
    else if (slot.kind === 'numbers') zone.number = slot.children.map((_, i) => i);
    else if (slot.kind === 'select') Object.assign(zone, { items: [{ key: 'k1', text: v }, { key: 'k2', text: v }], value: 'k2' });
    else if (slot.kind === 'collection') {
      const holes = slot.item.parts.filter((p) => typeof p !== 'string');
      const count = (h) => Math.max(0, ...holes.filter((p) => p.h === h).map((p) => p.i + 1));
      const selects = new Set(holes.filter((p) => p.h === 'options').map((p) => p.i));
      const values = Math.max(count('value'), count('options'));
      // 2026-12-09 P0.2: The restart collection permits only one item.
      zone.items = ['a1', 'a2'].slice(0, Math.min(2, slot.maxItems)).map((key) => ({ key, text: Array.from({ length: count('text') }, () => v), values: Array.from({ length: values }, (_, i) => (selects.has(i) ? 'k1' : v)), numbers: Array.from({ length: count('number') }, () => 3), enums: Array.from({ length: count('enum') }, () => 0), disabled: true }));
      fill[slot.zone] = { options: [{ key: 'k1', text: v }, { key: 'k2', text: v }] };
    }
  }
  return { zones, fill };
}

/** C0 and C1 controls other than tab, line feed, form feed and carriage return. */
const isControl = (c) => {
  const code = c.codePointAt(0);
  return (code < 0x20 && ![0x09, 0x0a, 0x0c, 0x0d].includes(code)) || (code >= 0x7f && code <= 0x9f);
};
const body = (html) => html.slice(0, html.lastIndexOf('<script type="application/json" id="r">'));

test('neutralized: every vector as data in every text, value and label of the lab views keeps the benign tree', () => {
  const values = [...new Set([...MXSS, ...ALL, ...ATTRIBUTES])];
  for (const view of LAB_VIEWS) {
    const map = JSON.parse(labAsset(`${view}.slots.json`));
    const projection = compileProjection(labAsset(`${view}.html`), map);
    const fillWith = (v) => {
      const { zones, fill } = stateWith(map, v);
      return body(fillProjection(projection, { vsa: '0.9.0', type: 'DynamicState', viewId: view, stateVersion: 1, viewToken: 't', zones }, 'c', 'r', fill));
    };
    const benign = inspectMarkup(fillWith('benign value'), { filled: true, values: false });
    assert.equal(benign.problem, null, `${view}: the benign fill`);
    const shape = markupShape(benign.fragment);
    for (const v of values) {
      const hostile = inspectMarkup(fillWith(v), { filled: true, values: false });
      // A NUL or a control character in a text is a parse error, not a change of the tree (the NUL is
      // dropped, a control character kept as text); the protocol refuses both in texts anyway. The
      // tree, compared below, is what matters.
      const control = [...v].some(isControl) && /^parse error "(unexpected-null-character|control-character-in-input-stream)"/.test(hostile.problem ?? '');
      if (!control) assert.equal(hostile.problem, null, `${view}: ${JSON.stringify(v)} as data`);
      assert.equal(markupShape(hostile.fragment), shape, `${view}: ${JSON.stringify(v)} changed the tree`);
      results.neutralized.fills += 1;
    }
    results.neutralized.views += 1;
  }
  results.neutralized.values = values.length;
});

/* ── 4. the check itself ── */

test('character references are decoded as the tokenizer decodes them, in both directions', () => {
  // Decoded to an allowed value: accepted (the source is not pattern-matched).
  assert.equal(checkMarkup('<button type="sub&#x6d;it">x</button>'), null);
  assert.equal(checkMarkup('<p class="&#x61;b">x</p>'), null);
  assert.equal(checkMarkup('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>'), null, 'escaped markup is text');
  // Decoded to a refused value: refused.
  assert.match(checkMarkup('<input type="&#x68;idden">'), /value "hidden" of "type"/);
  assert.match(checkMarkup('<form method="&#x67;et"></form>'), /value "get" of "method"/);
  assert.match(checkMarkup('<p class="&#x41;">x</p>'), /value "A" of "class"/);
  // A reference without its semicolon is a parse error.
  assert.match(checkMarkup('<p>&amp</p>'), /parse error "missing-semicolon-after-character-reference"/);
  // Found by the differential fuzzer: in an attribute, "&amp" followed by a letter is kept as written
  // by the specification, parse5, Firefox and WebKit, and decoded by Chromium 159. Only unambiguous
  // references are accepted: numeric ones and &amp; &lt; &gt; &quot; &apos; &nbsp;, with their ";".
  assert.match(checkMarkup('<input aria-label="&ampacute;x">'), /ambiguous character reference/);
  assert.match(checkMarkup('<input aria-label="a&amp=b">'), /ambiguous character reference/);
  assert.match(checkMarkup('<p>&copy;</p>'), /ambiguous character reference/);
  assert.match(checkMarkup('<p>&#x41</p>'), /parse error|ambiguous character reference/);
  assert.equal(checkMarkup('<input aria-label="&amp;&lt;&gt;&quot;&apos;&nbsp;&#65;&#x42; & ;">'), null);
});

test('the literal-tree rule: implied, ignored, moved or unclosed elements are refused', () => {
  assert.match(checkMarkup('<table><tr><td>x</td></tr></table>'), /<tbody> was implied/);
  assert.equal(checkMarkup('<table><tbody><tr><td>x</td></tr></tbody></table>'), null);
  assert.match(checkMarkup('<p><div>x</div></p>'), /<p> is not closed by its own end tag/);
  assert.match(checkMarkup('<ul><li>a<li>b</ul>'), /<li> is not closed by its own end tag/);
  assert.match(checkMarkup('<select><span>x</span></select>'), /not in the tree|not where the markup puts it|text inside <select>/);
  assert.match(checkMarkup('<table><tbody><tr><td>x</td></tr></tbody>y</table>'), /not where the markup puts it|text inside/);
  assert.match(checkMarkup('<svg><rect width="1"/></svg>'), /<svg:rect> is not closed by its own end tag/);
  assert.match(checkMarkup('</p>'), /implied/);
  assert.match(checkMarkup('<p>x</p></span>'), /not in the tree/);
  assert.equal(checkMarkup('<input class="a"><span>x</span>'), null, 'a void element has no end tag');
  assert.match(checkMarkup('<input class="a"></input>'), /not in the tree/);
});

test('the allowlists: exactly what the compiler writes', () => {
  // Sprint 12.1 (H-LINK, ADR-058; Cambios en tests de seguridad): <a> from <Link>, the compiler's one
  // navigating element.
  assert.deepEqual(Object.keys(HTML_ELEMENTS).sort(), ['a', 'button', 'div', 'figure', 'footer', 'form', 'h1', 'h2', 'header', 'input', 'label', 'li', 'main', 'ol', 'option', 'output', 'p', 'section', 'select', 'span', 'strong', 'table', 'tbody', 'td', 'template', 'th', 'thead', 'tr', 'ul']);
  assert.deepEqual(Object.keys(SVG_ELEMENTS).sort(), ['g', 'rect', 'svg']);
  // No URL-valued, style, handler or document attribute anywhere, except `href` on <a> whose value must be
  // a view id (Sprint 12.1, ADR-058; Cambios en tests de seguridad).
  const attrs = new Set([...Object.values(HTML_ELEMENTS), ...Object.values(SVG_ELEMENTS)].flatMap((e) => Object.keys(e.attrs)));
  for (const name of attrs) assert.ok(!name.startsWith('on'), name);
  assert.deepEqual(
    [...Object.entries(HTML_ELEMENTS), ...Object.entries(SVG_ELEMENTS)].filter(([, e]) => Object.hasOwn(e.attrs, 'href')).map(([n, e]) => [n, e.attrs.href]),
    [['a', 'view']],
  );
  // Sprint 12.3 (C15; Changes to security tests): `action` left this list for one case, checked exactly:
  // on <form> only, and its only value is the framework's sign-out route (the form of <Logout>).
  assert.deepEqual(
    [...Object.entries(HTML_ELEMENTS), ...Object.entries(SVG_ELEMENTS)].filter(([, e]) => Object.hasOwn(e.attrs, 'action')).map(([n, e]) => [n, e.attrs.action]),
    [['form', ['/_luxel/logout']]],
  );
  for (const name of ['src', 'srcdoc', 'srcset', 'formaction', 'style', 'xlink:href', 'data', 'poster', 'background', 'ping', 'is', 'form']) assert.ok(!attrs.has(name), name);
  // <template> and <option> are the projector's: not in a compiled template.
  assert.match(checkMarkup('<template></template>'), /element <template> is not allowed/);
  assert.equal(checkMarkup('<template></template>', { filled: true }), null);
  assert.match(checkMarkup('<p role="alert">x</p>'), /"role" is not allowed/);
  assert.equal(checkMarkup('<p role="alert">x</p>', { filled: true }), null);
});

// 0.2.3 (added, nothing above is changed): a <Collection label> is written as the list's accessible
// name. The allowlist grew by exactly that: `aria-label` (text) on the four list elements, and
// `role="group"`, the one role and on <div> only, for a labelled list that is a <div>.
test('0.2.3, the accessible name of a list: aria-label on the list elements, role="group" on <div> only, no other role', () => {
  const all = [...Object.entries(HTML_ELEMENTS), ...Object.entries(SVG_ELEMENTS)];
  assert.deepEqual(
    all.filter(([, e]) => Object.hasOwn(e.attrs, 'role')).map(([n, e]) => [n, e.attrs.role]),
    [['div', ['group']], ['svg', ['img']]],
  );
  assert.deepEqual(
    all.filter(([, e]) => Object.hasOwn(e.attrs, 'aria-label')).map(([n, e]) => [n, e.attrs['aria-label']]).sort(),
    [['div', 'text'], ['input', 'text'], ['ol', 'text'], ['select', 'text'], ['svg', 'text'], ['tbody', 'text'], ['ul', 'text']],
  );
  // What the compiler writes is accepted.
  assert.equal(checkMarkup('<div class="pager" role="group" aria-label="Pages" data-zone="pages" data-s="0"></div>'), null);
  assert.equal(checkMarkup('<ul aria-label="Items" data-zone="items" data-s="0"></ul>'), null);
  assert.equal(checkMarkup('<ol aria-label="Steps" data-zone="steps" data-s="0"></ol>'), null);
  assert.equal(checkMarkup('<table><tbody aria-label="Agencies" data-zone="rows" data-s="0"></tbody></table>'), null);
  assert.equal(checkMarkup('<div role="group" aria-label="Tom &amp; &quot;Jerry&quot; &gt; 1"></div>'), null);
  // Any other role, and a role anywhere else, is refused.
  for (const role of ['alert', 'button', 'link', 'dialog', 'application', 'presentation', 'none', 'group alert', 'GROUP', ' group', '']) {
    assert.match(checkMarkup(`<div role="${role}"></div>`) ?? '', /role/, `div role="${role}"`);
  }
  for (const markup of ['<ul role="group"></ul>', '<ol role="group"></ol>', '<table><tbody role="group"></tbody></table>', '<section role="group"></section>', '<span role="group">x</span>', '<button type="button" role="group">x</button>']) {
    assert.match(checkMarkup(markup) ?? '', /"role" is not allowed/, markup);
  }
  // A name is still refused where no list is.
  for (const markup of ['<section aria-label="x"></section>', '<p aria-label="x">y</p>', '<span aria-label="x">y</span>', '<button type="button" aria-label="x">y</button>', '<table aria-label="x"></table>']) {
    assert.match(checkMarkup(markup) ?? '', /"aria-label" is not allowed/, markup);
  }
  // The name is attribute text: an ambiguous character reference in it is refused as in any other.
  assert.match(checkMarkup('<div role="group" aria-label="&ampacute;x"></div>') ?? '', /ambiguous character reference/);
});

test('the dependency boundary: the parser is never a dependency of the protocol or the runtime', () => {
  const pkg = (name) => JSON.parse(readFileSync(join(ROOT, 'packages', name, 'package.json'), 'utf8'));
  assert.deepEqual(pkg('protocol').dependencies ?? {}, {});
  assert.deepEqual(pkg('runtime').dependencies, { '@luxel-framework/protocol': 'file:../protocol' });
  assert.equal(pkg('check').dependencies.parse5, '8.1.1', 'pinned exactly');
  for (const dir of ['protocol', 'runtime']) {
    for (const file of readdirSync(join(ROOT, 'packages', dir, 'src'), { recursive: true }).filter((f) => /\.(ts|mjs|js)$/.test(f))) {
      const source = readFileSync(join(ROOT, 'packages', dir, 'src', file), 'utf8');
      assert.ok(!/(from|import\()\s*['"](parse5|entities|@luxel-framework\/check)/.test(source), `packages/${dir}/src/${file} imports the parser`);
    }
  }
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
  assert.match(lock.packages['node_modules/parse5'].integrity, /^sha512-/);
  assert.match(lock.packages['node_modules/entities'].integrity, /^sha512-/);
});

after(() => {
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'markup-structural.json'), `${JSON.stringify(results, null, 2)}\n`);
});
