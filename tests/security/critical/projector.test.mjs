// Sprint 11 (H-MUTATION): the slot projector, checked exactly (whole HTML strings, exact error
// messages), so that a change to projector.ts is caught by a test: text and attribute escaping, the
// resume block's JSON escaping (no <, >, &, U+2028, U+2029) and round trip, every FORBIDDEN pattern
// (whitespace variants included) in templates and in compiled slot markup, the slot marker with 10+
// slots, every slot kind (text, attr with and without value, status, number, numbers, select,
// collection with every item hole), finite numbers, item keys, enumerated values, and what goes into
// the resume block (token, CSRF, properties no slot shows) and what never does (a text in a slot).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileProjection, escapeText, fillProjection, scriptJson } from '../../../packages/gateway/dist/src/projector.js';

const TOKEN = 'tok.1';
const CSRF = 'csrf-1';
// Built from code points: the escapes the projector writes, and the separators it must escape.
const BS = String.fromCharCode(92);
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const U = (hex) => `${BS}u${hex}`;
const map = (slots, viewId = 'v') => ({ type: 'SlotMap', viewId, slots: slots.map((s, i) => ({ slot: i, path: `${s.zone}.x`, ...s })) });
const state = (zones) => ({ vsa: '0.5.0', type: 'DynamicState', viewId: 'v', stateVersion: 7, viewToken: TOKEN, zones });
const run = (template, slots, zones, fill, resumeId = 'r') => fillProjection(compileProjection(template, map(slots)), state(zones), CSRF, resumeId, fill);
// The resume block as the projector must write it (t and c are plain ASCII, so JSON is enough).
const resume = (z) => `<script type="application/json" id="r">${JSON.stringify({ v: 7, t: TOKEN, c: CSRF, ...(z ? { z } : {}) })}</script>`;
const compileError = (template, slots, message) => assert.throws(() => compileProjection(template, map(slots)), (e) => e instanceof Error && e.message === message, message);
const fillError = (template, slots, zones, message, fill) => assert.throws(() => run(template, slots, zones, fill), (e) => e instanceof Error && e.message === message, message);

const TEXT = { zone: 'a', kind: 'text', escape: 'text' };
const TEXT_T = '<main><p data-zone="a" data-s="0">fallback</p></main>';

// ---------------------------------------------------------------- escaping

test('escapeText: &, <, > escaped, & first; quotes untouched (text context)', () => {
  assert.equal(escapeText('a&b<c>d"e\'f'), 'a&amp;b&lt;c&gt;d"e\'f');
  assert.equal(escapeText('&lt;'), '&amp;lt;');
  assert.equal(escapeText(''), '');
});

test('scriptJson: nothing in it can close the element; JSON.parse gives the value back', () => {
  const value = { s: `</script><!--&${LS}${PS}"${BS}`, n: 1 };
  const out = scriptJson(value);
  assert.equal(out, `{"s":"${U('003c')}/script${U('003e')}${U('003c')}!--${U('0026')}${U('2028')}${U('2029')}${BS}"${BS}${BS}","n":1}`);
  assert.doesNotMatch(out, new RegExp(`[<>&${LS}${PS}]`));
  assert.deepEqual(JSON.parse(out), value);
  assert.equal(scriptJson(LS), `"${U('2028')}"`);
  assert.equal(scriptJson(PS), `"${U('2029')}"`);
  assert.equal(scriptJson('<>&'), `"${U('003c')}${U('003e')}${U('0026')}"`);
});

// ---------------------------------------------------------------- compile: forbidden content

const PATTERNS = [
  ['<SCRIPT>x</SCRIPT>', '/<script\\b/i'],
  ['<a onclick="x">', '/[\\s/]on[a-z]+\\s*=/i'],
  ['<a onclick ="x">', '/[\\s/]on[a-z]+\\s*=/i'],
  ['<a\tonMouseOver\n= "x">', '/[\\s/]on[a-z]+\\s*=/i'],
  ['<a href="JavaScript:x">', '/j\\s*a\\s*v\\s*a\\s*s\\s*c\\s*r\\s*i\\s*p\\s*t\\s*:/i'],
  // Sprint 11 (found while killing mutants): a handler after "/", a scheme split by whitespace or
  // hidden by character references; any reference the compiler never writes.
  ['<svg/onload=x>', '/[\\s/]on[a-z]+\\s*=/i'],
  ['<img src="x"/onerror=x>', '/[\\s/]on[a-z]+\\s*=/i'],
  ['<a href="java\tscript:x">', '/j\\s*a\\s*v\\s*a\\s*s\\s*c\\s*r\\s*i\\s*p\\s*t\\s*:/i'],
  ['<a href="java script:x">', '/j\\s*a\\s*v\\s*a\\s*s\\s*c\\s*r\\s*i\\s*p\\s*t\\s*:/i'],
  ['<a href="javascript&colon;x">', '/&#|&(colon|tab|newline);/i'],
  ['<a href="java&#x09;script:x">', '/&#|&(colon|tab|newline);/i'],
  ['<a href="&#106;avascript:x">', '/&#|&(colon|tab|newline);/i'],
  ['<a href="x&Tab;y">', '/&#|&(colon|tab|newline);/i'],
  ['<a href="x&NewLine;y">', '/&#|&(colon|tab|newline);/i'],
  ['<iframe src="x">', '/<iframe\\b/i'],
  ['<object data="x">', '/<object\\b/i'],
  ['<embed src="x">', '/<embed\\b/i'],
  ['<base href="x">', '/<base\\b/i'],
  ['<meta charset="x">', '/<meta\\b/i'],
  ['<link rel="x">', '/<link\\b/i'],
  ['<style>x</style>', '/<style\\b/i'],
];

test('compile: every FORBIDDEN pattern refuses the template, with the exact message', () => {
  // Sprint 12 (SEC-MARKUP, ADR-054; Cambios en tests de seguridad): the regexes are gone; the structural
  // check refuses every vector and its message starts "template v: forbidden markup:".
  for (const [bad] of PATTERNS) assert.throws(() => compileProjection(`<div>${bad}</div>${TEXT_T}`, map([TEXT])), /^Error: template v: forbidden markup: /, bad);
});

test('compile: look-alikes that are not forbidden pass (word boundaries, an attribute name ending in on…)', () => {
  for (const ok of ['<p class="one"></p>', '<p>javascript</p>']) {
    const p = compileProjection(`<div>${ok}</div>${TEXT_T}`, map([TEXT]));
    assert.equal(fillProjection(p, state({}), CSRF, 'r'), `<div>${ok}</div>${TEXT_T}${resume()}`);
  }
  // Sprint 12 (SEC-MARKUP; Cambios en tests de seguridad): elements and attributes outside the allowlist are
  // refused even when no pattern named them (an unknown element, an unknown data-* attribute).
  for (const bad of ['<scripts></scripts>', '<p data-onclick="x"></p>', '<links></links>']) assert.throws(() => compileProjection(`<div>${bad}</div>${TEXT_T}`, map([TEXT])), /^Error: template v: forbidden markup: /, bad);
});

test('compile: forbidden markup in a collection item part or a number-list child is refused, naming the slot', () => {
  const coll = (parts) => ({ zone: 'l', kind: 'collection', maxItems: 2, item: { parts } });
  const T2 = `${TEXT_T}<ul data-zone="l" data-s="1"></ul>`;
  // Sprint 12 (SEC-MARKUP; Cambios en tests de seguridad): the message names the structural check and the slot.
  const SLOT1 = /^Error: template v: forbidden markup: .*(slot 1|slots\[1\])/;
  for (const [bad] of PATTERNS) {
    assert.throws(() => compileProjection(T2, map([TEXT, coll(['<li data-key="', { h: 'key' }, `">${bad}</li>`])])), SLOT1, bad);
    assert.throws(() => compileProjection(T2, map([TEXT, { zone: 'l', kind: 'numbers', children: [['<span>', '</span>'], [`<span>${bad}`, '</span>']] }])), SLOT1, bad);
  }
  // The close half of a child is checked too.
  assert.throws(() => compileProjection(T2, map([TEXT, { zone: 'l', kind: 'numbers', children: [['<span>', '</span><script>']] }])), SLOT1);
  // Holes are not markup: an enum hole's class values are escaped where written, not pattern-checked.
  const ok = compileProjection(T2, map([TEXT, coll(['<li class="', { h: 'enum', i: 0, values: ['a'] }, '">', { h: 'text', i: 0 }, '</li>'])]));
  assert.equal(ok.parts.length, 5);
  // Only the static strings are checked: a hole is typed data and is never turned into a string
  // (here one whose string form would be forbidden markup).
  const hole = { h: 'text', i: 0, toString: () => '<script>' };
  assert.equal(compileProjection(T2, map([TEXT, coll(['<li>', hole, '</li>'])])).parts.length, 5);
});

// ---------------------------------------------------------------- compile: markers and structure

test('compile: markers not in the map, repeated, or missing; unterminated tags and elements', () => {
  compileError('<p data-zone="a" data-s="3">x</p>', [TEXT], 'template v: marker data-s="3" is not in the slot map');
  compileError('<p data-zone="a" data-s="0">x</p><p data-zone="a" data-s="0">y</p>', [TEXT], 'template v: marker data-s="0" is repeated');
  compileError('<p data-zone="a" data-s="0"', [TEXT], 'template v: unterminated tag at slot 0');
  compileError('<p data-zone="a" data-s="0" disabled', [{ zone: 'a', kind: 'attr', attr: 'disabled', escape: 'boolean' }], 'template v: unterminated tag at slot 0');
  compileError('<p data-zone="a" data-s="0">x', [TEXT], 'template v: unterminated element at slot 0');
  compileError(TEXT_T, [TEXT, TEXT, { ...TEXT, zone: 'b' }], 'template v: 2 slot(s) of the map have no marker');
  compileError('<p>x</p>', [TEXT], 'template v: 1 slot(s) of the map have no marker');
  // The view id in the message is the map's.
  assert.throws(() => compileProjection('<p data-s="0">x', map([TEXT], 'other-view')), { message: 'template other-view: unterminated element at slot 0' });
});

test('compile: an attr slot needs no closing element; its content is kept as static markup', () => {
  const ATTR = { zone: 'go', kind: 'attr', attr: 'disabled', escape: 'boolean' };
  assert.equal(run('<input data-zone="go" data-s="0">', [ATTR], {}), `<input data-zone="go" data-s="0">${resume()}`);
  assert.equal(run('<input data-zone="go" data-s="0">', [ATTR], { go: { disabled: true } }), `<input data-zone="go" data-s="0" disabled>${resume()}`);
  const p = compileProjection('<button data-s="0">Go</button>!', map([ATTR]));
  assert.deepEqual(p.parts, ['<button data-s="0"', { slot: map([ATTR]).slots[0], part: 'attrs' }, '>Go</button>!']);
  assert.equal(p.viewId, 'v');
});

test('compile: the parts of a text slot are the static chunks and one content hole with its fallback', () => {
  const m = map([TEXT]);
  const p = compileProjection(TEXT_T, m);
  assert.deepEqual(p, { viewId: 'v', map: m, parts: ['<main><p data-zone="a" data-s="0">', { slot: m.slots[0], part: 'content', fallback: 'fallback' }, '</p></main>'] });
});

test('compile: a template with 12 slots (two-digit markers) fills every slot', () => {
  const slots = Array.from({ length: 12 }, (_, i) => ({ zone: `z${i}`, kind: 'text', escape: 'text' }));
  const template = slots.map((_, i) => `<span data-s="${i}">f${i}</span>`).join('');
  const zones = Object.fromEntries(slots.map((_, i) => [`z${i}`, { text: `t${i}` }]));
  assert.equal(run(template, slots, zones), `${slots.map((_, i) => `<span data-s="${i}">t${i}</span>`).join('')}${resume()}`);
  assert.equal(run(template, slots, {}), `${template}${resume()}`);
});

test('compile: the fallback runs from just after the tag end to the next "<"', () => {
  // A "<" right before the tag end is not the content's end.
  // Sprint 12 (SEC-MARKUP; Cambios en tests de seguridad): an unquoted `x=<` is a parse error the structural
  // check refuses; the same "<" sits in a quoted aria-label of a select, whose content is its options.
  const SEL = { zone: 's', kind: 'select' };
  assert.equal(run('<select data-zone="s" data-s="0" aria-label="a<b"></select>', [SEL], { s: { items: [{ key: 'k', text: 'T' }] } }), `<select data-zone="s" data-s="0" aria-label="a<b"><option value="k">T</option></select>${resume()}`);
  assert.equal(run('<select data-zone="s" data-s="0" aria-label="a<b"></select>', [SEL], {}), `<select data-zone="s" data-s="0" aria-label="a<b"></select>${resume()}`);
});

// ---------------------------------------------------------------- text slots

test('text: escaped as text, replaces the fallback; the fallback stays when the zone has no text', () => {
  assert.equal(run(TEXT_T, [TEXT], { a: { text: '<b>&"x"\'' } }), `<main><p data-zone="a" data-s="0">&lt;b&gt;&amp;"x"'</p></main>${resume()}`);
  assert.equal(run(TEXT_T, [TEXT], { a: { text: '' } }), `<main><p data-zone="a" data-s="0"></p></main>${resume()}`);
  assert.equal(run(TEXT_T, [TEXT], {}), `${TEXT_T}${resume()}`);
  assert.equal(run(TEXT_T, [TEXT], { a: {} }), `${TEXT_T}${resume()}`);
});

test('text: a text slot writes no attribute; disabled and other properties go to the resume block, the text never', () => {
  assert.equal(
    run(TEXT_T, [TEXT], { a: { text: 'shown', disabled: true, value: 'v', status: 'idle' } }),
    `<main><p data-zone="a" data-s="0">shown</p></main>${resume({ a: { disabled: true, value: 'v', status: 'idle' } })}`,
  );
});

// ---------------------------------------------------------------- attr slots

const ATTR = { zone: 'go', kind: 'attr', attr: 'disabled', escape: 'boolean' };
const ATTR_T = '<button data-zone="go" data-s="0">Go</button>';
const INPUT = { zone: 'n', kind: 'attr', attr: 'disabled', escape: 'boolean', value: true };
const INPUT_T = '<form><input data-zone="n" data-s="0"></form>';

test('attr: disabled only when === true; the content is kept', () => {
  assert.equal(run(ATTR_T, [ATTR], { go: { disabled: true } }), `<button data-zone="go" data-s="0" disabled>Go</button>${resume()}`);
  assert.equal(run(ATTR_T, [ATTR], { go: { disabled: false } }), `${ATTR_T}${resume()}`);
  assert.equal(run(ATTR_T, [ATTR], { go: { disabled: 'disabled" onfocus="x' } }), `${ATTR_T}${resume()}`);
  assert.equal(run(ATTR_T, [ATTR], {}), `${ATTR_T}${resume()}`);
});

test('attr: without the value flag a value is never written; it goes to the resume block', () => {
  assert.equal(run(ATTR_T, [ATTR], { go: { value: 'x', status: 'idle' } }), `${ATTR_T}${resume({ go: { value: 'x', status: 'idle' } })}`);
});

test('attr with value: the value is escaped as an attribute and never repeated in the resume block', () => {
  assert.equal(run(INPUT_T, [INPUT], { n: { value: 'a"b<c>&d' } }), `<form><input data-zone="n" data-s="0" value="a&quot;b&lt;c&gt;&amp;d"></form>${resume()}`);
  assert.equal(run(INPUT_T, [INPUT], { n: { value: 'x', disabled: true } }), `<form><input data-zone="n" data-s="0" disabled value="x"></form>${resume()}`);
  assert.equal(run(INPUT_T, [INPUT], { n: { value: '' } }), `${INPUT_T}${resume()}`);
  assert.equal(run(INPUT_T, [INPUT], { n: { value: 5 } }), `${INPUT_T}${resume()}`);
  assert.equal(run(INPUT_T, [INPUT], {}), `${INPUT_T}${resume()}`);
  assert.equal(run(INPUT_T, [INPUT], { n: { value: 'x', text: 't' } }), `<form><input data-zone="n" data-s="0" value="x"></form>${resume({ n: { text: 't' } })}`);
});

// ---------------------------------------------------------------- status slots

const STATUS = { zone: 'res', kind: 'status', escape: 'text', message: { el: 'p', error: 'notice notice--error', success: 'notice ok' } };
const STATUS_T = '<div data-zone="res" data-s="0"></div>';
const status = (zone, slot = STATUS) => run(STATUS_T, [slot], { res: zone });
const inStatus = (inner) => `<div data-zone="res" data-s="0">${inner}</div>`;

test('status: error and success messages, with their classes; only an error carries role="alert"', () => {
  assert.equal(status({ status: 'error', text: '<x>&"' }), `${inStatus('<p class="notice notice--error" role="alert">&lt;x&gt;&amp;"</p>')}${resume()}`);
  assert.equal(status({ status: 'success', text: 'done' }), `${inStatus('<p class="notice ok">done</p>')}${resume()}`);
  const bare = { ...STATUS, message: { el: 'p' } };
  assert.equal(status({ status: 'success', text: 'done' }, bare), `${inStatus('<p>done</p>')}${resume()}`);
  assert.equal(status({ status: 'error', text: 'bad' }, bare), `${inStatus('<p role="alert">bad</p>')}${resume()}`);
  // The class is escaped as an attribute value.
  const quoted = { ...STATUS, message: { el: 'p', error: 'a"b<' } };
  assert.equal(status({ status: 'error', text: 'bad' }, quoted), `${inStatus('<p class="a&quot;b&lt;" role="alert">bad</p>')}${resume()}`);
});

test('status: no message without text or for another status; the unshown status and text go to the resume block', () => {
  assert.equal(status({ status: 'error', text: '' }), `${inStatus('')}${resume({ res: { status: 'error', text: '' } })}`);
  assert.equal(status({ status: 'success' }), `${inStatus('')}${resume({ res: { status: 'success' } })}`);
  assert.equal(status({ status: 'idle', text: 'busy' }), `${inStatus('')}${resume({ res: { status: 'idle', text: 'busy' } })}`);
  assert.equal(status({ status: 'pending' }), `${inStatus('')}${resume({ res: { status: 'pending' } })}`);
  assert.equal(status({ text: 'orphan' }), `${inStatus('')}${resume({ res: { text: 'orphan' } })}`);
  assert.equal(status({ status: 'success', text: 'ok', disabled: true }), `${inStatus('<p class="notice ok">ok</p>')}${resume({ res: { disabled: true } })}`);
});

// ---------------------------------------------------------------- number and numbers slots

const NUM = { zone: 'p', kind: 'number', attr: 'width' };
const NUM_T = '<svg><rect data-zone="p" data-s="0" height="4"></rect></svg>';

test('number: written inside its attribute, with the fixed text around it; nothing without a number', () => {
  assert.equal(run(NUM_T, [NUM], { p: { number: 42 } }), `<svg><rect data-zone="p" data-s="0" height="4" width="42"></rect></svg>${resume()}`);
  assert.equal(run(NUM_T, [NUM], { p: { number: -0.5 } }), `<svg><rect data-zone="p" data-s="0" height="4" width="-0.5"></rect></svg>${resume()}`);
  assert.equal(run(NUM_T, [{ ...NUM, pre: '0 0 ', post: ' 10' }], { p: { number: 7 } }), `<svg><rect data-zone="p" data-s="0" height="4" width="0 0 7 10"></rect></svg>${resume()}`);
  assert.equal(run(NUM_T, [{ ...NUM, pre: 'a' }], { p: { number: 7 } }), `<svg><rect data-zone="p" data-s="0" height="4" width="a7"></rect></svg>${resume()}`);
  assert.equal(run(NUM_T, [{ ...NUM, post: 'b' }], { p: { number: 7 } }), `<svg><rect data-zone="p" data-s="0" height="4" width="7b"></rect></svg>${resume()}`);
  assert.equal(run(NUM_T, [NUM], {}), `${NUM_T}${resume()}`);
  assert.equal(run(NUM_T, [NUM], { p: {} }), `${NUM_T}${resume()}`);
});

test('number: a number slot writes no disabled; disabled goes to the resume block, the number never', () => {
  assert.equal(run(NUM_T, [NUM], { p: { number: 3, disabled: true } }), `<svg><rect data-zone="p" data-s="0" height="4" width="3"></rect></svg>${resume({ p: { disabled: true } })}`);
});

test('number: not a finite number is refused', () => {
  for (const bad of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, '42', null, true]) fillError(NUM_T, [NUM], { p: { number: bad } }, 'number p: not a finite number');
});

// Sprint 12 (SEC-MARKUP; Cambios en tests de seguridad): the children the compiler writes (SVG rects), not
// <i style> and <b data-v>, which the structural check refuses.
const NUMS = { zone: 'bars', kind: 'numbers', children: [['<rect height="', '"></rect>'], ['<rect width="', '"></rect>']] };
const NUMS_T = '<svg><g data-zone="bars" data-s="0"></g></svg>';
const inBars = (inner) => `<svg><g data-zone="bars" data-s="0">${inner}</g></svg>`;

test('numbers: one child per value from fixed markup; a missing value is 0', () => {
  assert.equal(run(NUMS_T, [NUMS], { bars: { number: [10, 2.5] } }), `${inBars('<rect height="10"></rect><rect width="2.5"></rect>')}${resume()}`);
  assert.equal(run(NUMS_T, [NUMS], { bars: { number: [5] } }), `${inBars('<rect height="5"></rect><rect width="0"></rect>')}${resume()}`);
  assert.equal(run(NUMS_T, [NUMS], { bars: { number: 9 } }), `${inBars('<rect height="0"></rect><rect width="0"></rect>')}${resume()}`);
  assert.equal(run(NUMS_T, [NUMS], {}), `${inBars('<rect height="0"></rect><rect width="0"></rect>')}${resume()}`);
  assert.equal(run(NUMS_T, [NUMS], { bars: { number: [1, 2], text: 't' } }), `${inBars('<rect height="1"></rect><rect width="2"></rect>')}${resume({ bars: { text: 't' } })}`);
});

test('numbers: not a finite number is refused', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '1', null]) fillError(NUMS_T, [NUMS], { bars: { number: [1, bad] } }, 'numbers bars: not a finite number');
});

// ---------------------------------------------------------------- select slots

const SELECT = { zone: 's', kind: 'select' };
const SELECT_T = '<select data-zone="s" data-s="0"></select>';

test('select: disabled in the tag, then its options escaped, the value selected', () => {
  const items = [{ key: 'a', text: 'A<&' }, { key: 'b', text: 'B' }, { key: 'c' }, { key: 'd', text: ['x'] }];
  assert.equal(
    run(SELECT_T, [SELECT], { s: { items, value: 'b', disabled: true } }),
    `<select data-zone="s" data-s="0" disabled><option value="a">A&lt;&amp;</option><option value="b" selected>B</option><option value="c"></option><option value="d"></option></select>${resume()}`,
  );
  assert.equal(
    run(SELECT_T, [SELECT], { s: { items: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }] } }),
    `<select data-zone="s" data-s="0"><option value="a">A</option><option value="b">B</option></select>${resume()}`,
  );
  assert.equal(run(SELECT_T, [SELECT], {}), `${SELECT_T}${resume()}`);
  assert.equal(run(SELECT_T, [SELECT], { s: { value: 'a', status: 'idle' } }), `${SELECT_T}${resume({ s: { status: 'idle' } })}`);
});

test('select: the value flag acts only on attr slots; a select never gets a value attribute', () => {
  assert.equal(
    run(SELECT_T, [{ ...SELECT, value: true }], { s: { items: [{ key: 'a', text: 'A' }], value: 'a' } }),
    `<select data-zone="s" data-s="0"><option value="a" selected>A</option></select>${resume()}`,
  );
});

test('select: an invalid option key is refused, never written', () => {
  for (const key of ['B', 'a b', 'a"', '', '<k>']) fillError(SELECT_T, [SELECT], { s: { items: [{ key, text: 'x' }] } }, 'select s: invalid item key');
});

// ---------------------------------------------------------------- collection slots

const ROW = [
  // Sprint 12 (SEC-MARKUP; Cambios en tests de seguridad): <strong> and an SVG rect, elements the compiler writes.
  '<li data-key="', { h: 'key' }, '" class="', { h: 'enum', i: 0, values: ['row', 'row row--hot'] }, '"><span>', { h: 'text', i: 0 }, '</span><strong>', { h: 'text', i: 1 },
  '</strong><input value="', { h: 'value', i: 0 }, '"><svg><rect height="', { h: 'number', i: 0 }, '"></rect></svg><select>', { h: 'options', i: 1 }, '</select><button', { h: 'disabled' }, '>x</button></li>',
];
const COLL = { zone: 'list', kind: 'collection', maxItems: 2, item: { parts: ROW } };
const COLL_T = '<ul data-zone="list" data-s="0"></ul>';
const FILL = { list: { options: [{ key: 'a', text: 'A&' }, { key: 'b', text: '<B>' }] } };
const OPTS = '<option value="a">A&amp;</option><option value="b">&lt;B&gt;</option>';
const TEMPLATE = `<template><li data-key="" class="row"><span></span><strong></strong><input value=""><svg><rect height="0"></rect></svg><select>${OPTS}</select><button>x</button></li></template>`;
const inList = (inner) => `<ul data-zone="list" data-s="0">${inner}</ul>`;

test('collection: the inert item template, then every item with every hole filled and escaped', () => {
  const items = [
    { key: 'k1', text: ['t<1', 't2&'], values: ['v"1<', 'b'], numbers: [3.5], enums: [1], disabled: true },
    { key: 'k2', text: 'solo' },
  ];
  assert.equal(
    run(COLL_T, [COLL], { list: { items } }, FILL),
    inList(
      `${TEMPLATE}<li data-key="k1" class="row row--hot"><span>t&lt;1</span><strong>t2&amp;</strong><input value="v&quot;1&lt;"><svg><rect height="3.5"></rect></svg><select><option value="a">A&amp;</option><option value="b" selected>&lt;B&gt;</option></select><button disabled>x</button></li>` +
        `<li data-key="k2" class="row"><span>solo</span><strong></strong><input value=""><svg><rect height="0"></rect></svg><select>${OPTS}</select><button>x</button></li>`,
    ) + resume(),
  );
});

test('collection: explicit zero values and a disabled false', () => {
  const items = [{ key: 'k0', text: [], values: [], numbers: [0], enums: [0], disabled: false }];
  assert.equal(
    run(COLL_T, [COLL], { list: { items } }, FILL),
    inList(`${TEMPLATE}<li data-key="k0" class="row"><span></span><strong></strong><input value=""><svg><rect height="0"></rect></svg><select>${OPTS}</select><button>x</button></li>`) + resume(),
  );
});

test('collection: no fill, or a fill for another zone, writes no options', () => {
  const bare = TEMPLATE.replace(OPTS, '');
  assert.equal(run(COLL_T, [COLL], {}), inList(bare) + resume());
  assert.equal(run(COLL_T, [COLL], {}, { other: { options: [{ key: 'z', text: 'Z' }] } }), inList(bare) + resume());
  assert.equal(run(COLL_T, [COLL], { list: { items: [{ key: 'k1', values: ['', 'a'] }] } }, {}), inList(`${bare}<li data-key="k1" class="row"><span></span><strong></strong><input value=""><svg><rect height="0"></rect></svg><select></select><button>x</button></li>`) + resume());
});

test('collection: an empty or absent list writes only the template; maxItems is inclusive', () => {
  assert.equal(run(COLL_T, [COLL], {}, FILL), inList(TEMPLATE) + resume());
  assert.equal(run(COLL_T, [COLL], { list: {} }, FILL), inList(TEMPLATE) + resume());
  assert.equal(run(COLL_T, [COLL], { list: { items: [] } }, FILL), inList(TEMPLATE) + resume());
  const two = run(COLL_T, [COLL], { list: { items: [{ key: 'a' }, { key: 'b' }] } });
  assert.equal(two.match(/<li data-key="[ab]"/g)?.length, 2);
  fillError(COLL_T, [COLL], { list: { items: [{ key: 'a' }, { key: 'b' }, { key: 'c' }] } }, 'collection list: 3 items, the slot map allows 2');
});

test('collection: invalid keys (item or option), out-of-range enums and non-finite numbers are refused', () => {
  for (const key of ['K1', 'a b', 'k"1', '', '-a', 'a'.repeat(33)]) fillError(COLL_T, [COLL], { list: { items: [{ key }] } }, 'collection list: invalid item key');
  fillError(COLL_T, [COLL], { list: { items: [{ key: 'k' }] } }, 'collection list: invalid item key', { list: { options: [{ key: 'X', text: 'x' }] } });
  fillError(COLL_T, [COLL], { list: { items: [{ key: 'k', enums: [2] }] } }, 'collection list: enumerated value out of range');
  fillError(COLL_T, [COLL], { list: { items: [{ key: 'k', enums: [-1] }] } }, 'collection list: enumerated value out of range');
  for (const bad of [Number.POSITIVE_INFINITY, Number.NaN, '3', null]) fillError(COLL_T, [COLL], { list: { items: [{ key: 'k', numbers: [bad] }] } }, 'collection list: not a finite number');
});

test('collection: an enum value is escaped as an attribute', () => {
  const slot = { ...COLL, item: { parts: ['<li class="', { h: 'enum', i: 0, values: ['a"<&'] }, '"></li>'] } };
  assert.equal(run(COLL_T, [slot], { list: { items: [{ key: 'k' }] } }), inList('<template><li class="a&quot;&lt;&amp;"></li></template><li class="a&quot;&lt;&amp;"></li>') + resume());
});

test('collection: an unknown hole writes nothing', () => {
  const slot = { ...COLL, item: { parts: ['<li>', { h: 'url', i: 0 }, '</li>'] } };
  assert.equal(run(COLL_T, [slot], { list: { items: [{ key: 'k', text: 'x' }] } }), inList('<template><li></li></template><li></li>') + resume());
});

test('collection: items without a disabled hole keep their disabled, by key, in the resume block', () => {
  const slot = { ...COLL, maxItems: 3, item: { parts: ['<li data-key="', { h: 'key' }, '">', { h: 'text', i: 0 }, '</li>'] } };
  const items = [{ key: 'a', disabled: false, text: 'A' }, { key: 'b', text: 'B' }, { key: 'c', disabled: true, text: 'C' }];
  assert.equal(
    run(COLL_T, [slot], { list: { items, status: 'idle' } }),
    inList('<template><li data-key=""></li></template><li data-key="a">A</li><li data-key="b">B</li><li data-key="c">C</li>') +
      resume({ list: { status: 'idle', items: [{ key: 'a', disabled: false }, { key: 'c', disabled: true }] } }),
  );
  // No item with a disabled: nothing in the block.
  assert.equal(run(COLL_T, [slot], { list: { items: [{ key: 'a', text: 'A' }] } }), inList('<template><li data-key=""></li></template><li data-key="a">A</li>') + resume());
  // A zone with only other properties and no items.
  assert.equal(run(COLL_T, [slot], { list: { status: 'idle' } }), inList('<template><li data-key=""></li></template>') + resume({ list: { status: 'idle' } }));
});

test('collection: leftovers are taken only for the collection\'s own zone', () => {
  const slot = { ...COLL, item: { parts: ['<li data-key="', { h: 'key' }, '"></li>'] } };
  const T = `${COLL_T}${SELECT_T.replace('data-s="0"', 'data-s="1"')}`;
  const items = [{ key: 'a', disabled: true, text: 'A' }];
  assert.equal(
    run(T, [slot, SELECT], { s: { items }, other: { items } }),
    `${inList('<template><li data-key=""></li></template>')}<select data-zone="s" data-s="1"><option value="a">A</option></select>${resume({ other: { items } })}`,
  );
});

// ---------------------------------------------------------------- the resume block

test('resume: token, stateVersion and CSRF only in the block; zones without a slot go whole; the id is escaped', () => {
  const html = fillProjection(compileProjection(TEXT_T, map([TEXT])), { ...state({ a: { text: 'x' }, free: { text: `</script>${LS}`, n: 1 } }), viewToken: 'T<>&' }, 'C&', 'id"<x');
  assert.equal(
    html,
    `<main><p data-zone="a" data-s="0">x</p></main><script type="application/json" id="id&quot;&lt;x">{"v":7,"t":"T${U('003c')}${U('003e')}${U('0026')}","c":"C${U('0026')}","z":{"free":{"text":"${U('003c')}/script${U('003e')}${U('2028')}","n":1}}}</script>`,
  );
});

test('resume: several slots on one zone merge what they show', () => {
  const T = '<p data-zone="a" data-s="0">f</p><button data-zone="a" data-s="1">b</button>';
  assert.equal(
    run(T, [TEXT, { zone: 'a', kind: 'attr', attr: 'disabled', escape: 'boolean' }], { a: { text: 'x', disabled: true, value: 'v' } }),
    `<p data-zone="a" data-s="0">x</p><button data-zone="a" data-s="1" disabled>b</button>${resume({ a: { value: 'v' } })}`,
  );
});

test('resume: an empty state writes only v, t and c', () => {
  assert.equal(run(TEXT_T, [TEXT], {}), `${TEXT_T}<script type="application/json" id="r">{"v":7,"t":"tok.1","c":"csrf-1"}</script>`);
});

test('slot maps (luxel check and the host): the same bypasses are refused as forbidden markup in an item part', async () => {
  const { validateSlotMap } = await import('../../../packages/protocol/dist/src/ext/projection-slots.js');
  const { checkSlotMapMarkup } = await import('../../../packages/check/dist/src/markup.js');
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../../../examples/03-luxel/assets/', import.meta.url);
  const name = readdirSync(dir).find((n) => /^agencies\.slots\.[0-9a-f]+\.json$/.test(n));
  const real = JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
  const manifest = JSON.parse(readFileSync(new URL('../../../examples/03-luxel/manifests/agencies.json', import.meta.url), 'utf8'));
  assert.equal(validateSlotMap(real, manifest).ok, true, 'the compiled slot map is valid');
  const at = real.slots.findIndex((s) => s.kind === 'collection');
  for (const bad of ['<svg/onload=x>', '<img src="x"/onerror=x>', '<b>java\tscript:</b>', '<b>javascript&colon;</b>', '<b>&#106;</b>', '<b>&Tab;</b>']) {
    const map = structuredClone(real);
    map.slots[at].item.parts[0] = `${map.slots[at].item.parts[0]}${bad}`;
    // Sprint 12 (SEC-MARKUP; Cambios en tests de seguridad): the slot-map grammar checks type and size; the
    // markup is checked structurally by @luxel-framework/check (luxel check and the host run both).
    assert.equal(validateSlotMap(map, manifest).ok, true, `${bad}: the grammar alone`);
    const problems = checkSlotMapMarkup(map);
    assert.equal(problems.length, 1, bad);
    assert.equal(problems[0].path, `$.slots[${at}].item.parts[0]`, bad);
    assert.match(problems[0].message, /^forbidden markup/, bad);
  }
});

test('item keys are strings first: a missing or numeric key is refused, not written as "undefined" or "12"', () => {
  for (const key of [undefined, 12, null, true]) {
    fillError(COLL_T, [COLL], { list: { items: [{ key }] } }, 'collection list: invalid item key');
    fillError(SELECT_T, [SELECT], { s: { items: [{ key, text: 'x' }] } }, 'select s: invalid item key');
  }
});
