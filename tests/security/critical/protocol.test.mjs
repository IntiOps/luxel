// Sprint 11 (H-MUTATION): the VSA 0.9 protocol package, exactly: every lexical rule at its bounds
// (ids, item keys, event ids, tokens, versions, names), plain text (markup, controls, bidi, length),
// links, the JSON reviver (forbidden keys at any depth, prototype-less objects) and the size limit,
// the recovery each error code demands, the compact state checks (lean.ts), and the event wire in
// both directions: request shapes (read vs write, event id, inputs, rows, param) and answers (ops,
// states, items, extras, errors), each refusal with its exact path and message, in the gateway's
// verbose form and in the shipped core's terse form.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CAPABILITY_NAME,
  checkDynamicState,
  composeMessage,
  decodeEventAnswer,
  decodeEventRequest,
  ENUM_ATTRS,
  ERROR_CODES,
  errorRecoveryProblem,
  EVENT_ID,
  EVENT_NAME,
  EXTENSION_FIELD,
  EXTENSION_KEY,
  encodeErrorResponse,
  encodeEventRequest,
  encodeEventResponse,
  FIELD_NAME,
  FORBIDDEN_KEYS,
  hasForbiddenScheme,
  ID,
  ITEM_KEY,
  isErrorCode,
  isInt,
  isZoneState,
  itemProblem,
  LEGACY_VIEW_TOKEN_HEADER,
  LIMITS,
  NUMBER_AFFIX,
  NUMBER_ATTRS,
  PROTOCOL_VERSION,
  parseJson,
  placeholderCount,
  plainTextProblem,
  readRequestHead,
  revive,
  SEMVER,
  SEMVER_RANGE,
  TOKEN,
  urlProblem,
  VIEW_TOKEN_HEADER,
  zoneStateProblem,
} from '../../../packages/protocol/dist/src/index.js';

const V = '0.9.0';
const EID = 'abcdefghij_-0123';
const TOK = 'tok.en_-'.padEnd(24, 'x');
const fail = (path, message) => ({ ok: false, errors: [{ path, message }] });
/**
 * The shipped core folds refusal reasons (globalThis.__LUXEL_TERSE__, ADR-037): to "" where the caller reads
 * `ok`, and to the mark "!" where the caller reads "is there a problem?" (the lean checks, ADR-071). Every
 * check still runs and every path stays; plainTextProblem keeps its reasons.
 */
function terse(fn) {
  globalThis.__LUXEL_TERSE__ = true;
  try {
    return fn();
  } finally {
    delete globalThis.__LUXEL_TERSE__;
  }
}
/** A lean check's reason as the shipped core returns it: the grammar's reasons stay, any other is the mark "!". */
const mark = (reason) => (/^(contains |longer than )/.test(reason) ? reason : '!');
/** "<path> <reason>" as the shipped core returns it. */
const marked = (problem) => {
  const at = problem.indexOf(' ');
  return `${problem.slice(0, at)} ${mark(problem.slice(at + 1))}`;
};

/* ------------------------------------------------------------------ */
/* Lexical grammar (spec §2.1)                                         */
/* ------------------------------------------------------------------ */

test('constants: version, headers, limits, forbidden keys, attribute lists', () => {
  assert.equal(PROTOCOL_VERSION, V);
  assert.equal(VIEW_TOKEN_HEADER, 'Avt');
  assert.equal(LEGACY_VIEW_TOKEN_HEADER, 'X-Luxel-View');
  assert.deepEqual([...FORBIDDEN_KEYS].sort(), ['__proto__', 'constructor', 'prototype']);
  assert.deepEqual({ ...LIMITS }, {
    maxMessageBytes: 65_536,
    maxTextLength: 2048,
    maxTokenLength: 1024,
    maxZones: 256,
    maxOps: 256,
    maxEvents: 64,
    maxFields: 32,
    maxCapabilities: 64,
    maxInputLength: 512,
    maxItems: 512,
    maxTexts: 256,
    maxRowSlots: 16,
    maxEnumValues: 8,
    maxExtensions: 8,
    maxExtensionDepth: 40,
    maxExtensionEntries: 256,
  });
  assert.deepEqual([...NUMBER_ATTRS], ['x', 'y', 'width', 'height', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'viewBox']);
  assert.deepEqual([...ENUM_ATTRS], ['class', 'data-state']);
});

/** [regex, accepted, refused] */
const RULES = {
  ID: [ID, ['a', 'a-1', 'a'.repeat(63), 'z9'], ['', 'A', '1a', '-a', 'a_b', 'a.b', 'a'.repeat(64), 'xA', 'a!', ' a', 'a ']],
  ITEM_KEY: [ITEM_KEY, ['a', '0', '0abc', 'a_b-c', 'a'.repeat(32)], ['', '_a', '-a', 'A', 'aB', 'a.b', 'a'.repeat(33), 'a b', 'a#']],
  EVENT_ID: [EVENT_ID, ['A'.repeat(16), EID, 'z'.repeat(64)], ['A'.repeat(15), 'z'.repeat(65), `${'a'.repeat(15)}.`, `${'a'.repeat(15)}+`, `${'a'.repeat(16)} `, ` ${'a'.repeat(16)}`]],
  TOKEN: [TOKEN, ['a'.repeat(16), TOK, 'a.b_c-D'.padEnd(1024, '9')], ['a'.repeat(15), 'a'.repeat(1025), `${'a'.repeat(16)}!`, `${'a'.repeat(16)}=`, `+${'a'.repeat(16)}`]],
  SEMVER: [SEMVER, ['0.0.0', '0.9.0', '10.20.30', '123456789.0.1'], ['', '1.0', '01.0.0', '1.00.0', '1.0.01', 'v1.0.0', '1.0.0-rc', '1234567890.0.0', '1.0.0 ', 'a1.0.0']],
  SEMVER_RANGE: [
    SEMVER_RANGE,
    ['1.2.3', '^1.2.3', '~0.0.0', '12.0.0', '1.12.0', '1.0.12', '1.0.5', '1.0.123', '1.0.123456789', '123456789.123456789.123456789'],
    ['', '^01.0.0', 'x1.0.0', '1.0.0x', '>=1.0.0', '^^1.0.0', '1.0.1234567890', '1.0', '1.0.0.0', '1.a.0'],
  ],
  EVENT_NAME: [EVENT_NAME, ['a', 'a1', 'a.b', 'a.b-c', 'a.b.c.d.e'], ['', 'A', '1a', 'Xa', 'a!', 'a.B', 'a.b.c.d.e.f', 'a.', '.a', 'a-b', 'a..b']],
  CAPABILITY_NAME: [CAPABILITY_NAME, ['a', 'render.canvas', 'a.b.c.d.e'], ['', 'Xa', 'a!', 'a.b.c.d.e.f', 'a.B', 'a.']],
  FIELD_NAME: [FIELD_NAME, ['a', 'aB1', `a${'B'.repeat(31)}`], ['', 'Ab', '1a', '_a', 'a_', 'a-b', `a${'B'.repeat(32)}`, 'Xa', 'a!']],
  EXTENSION_KEY: [
    EXTENSION_KEY,
    ['a@1', 'render.canvas@1', 'a.b.c.d.e@1', 'a@12', 'a@1234', 'a@9000'],
    ['a', '@1', 'a@0', 'a@01', 'a@12345', 'a.b.c.d.e.f@1', 'Xa@1', 'a@1x', 'a@1 ', 'a@', 'A@1'],
  ],
  EXTENSION_FIELD: [EXTENSION_FIELD, ['a', 'a_-B9', `a${'b'.repeat(63)}`], ['', 'Xa', '1a', '_a', 'a!', 'a.b', `a${'b'.repeat(64)}`]],
  NUMBER_AFFIX: [NUMBER_AFFIX, ['', ' ', '1 2.-', '1'.repeat(32)], ['x', 'a1', '1a', '1'.repeat(33), '1,2', '1e5']],
};

for (const [name, [regex, accepted, refused]] of Object.entries(RULES)) {
  test(`grammar ${name}: accepted and refused at its bounds`, () => {
    for (const v of accepted) assert.equal(regex.test(v), true, `${name} accepts ${JSON.stringify(v)}`);
    for (const v of refused) assert.equal(regex.test(v), false, `${name} refuses ${JSON.stringify(v)}`);
  });
}

/* ------------------------------------------------------------------ */
/* Plain text and links (spec §2.2)                                    */
/* ------------------------------------------------------------------ */

test('plainTextProblem: every forbidden range at its edges, markup, length', () => {
  const refused = [0x0000, 0x0001, 0x0008, 0x000b, 0x000c, 0x000d, 0x001f, 0x007f, 0x0080, 0x009f, 0x2028, 0x2029, 0x202a, 0x202b, 0x202d, 0x202e, 0x2066, 0x2067, 0x2069];
  const allowed = [0x0009, 0x000a, 0x0020, 0x007e, 0x00a0, 0x2027, 0x202f, 0x2065, 0x206a, 0x200e, 0xfeff];
  for (const c of refused) assert.equal(plainTextProblem(`a${String.fromCharCode(c)}b`), 'contains control characters', c.toString(16));
  for (const c of allowed) assert.equal(plainTextProblem(`a${String.fromCharCode(c)}b`), null, c.toString(16));
  for (const m of ['<a', '<Z', '</', '<!', '<?', 'x<b>y', '<!--']) assert.equal(plainTextProblem(m), 'contains markup', m);
  for (const m of ['5 < 10', '< saldo', '<1', '<', 'a<', '<-', '<>', '<<']) assert.equal(plainTextProblem(m), null, m);
  assert.equal(plainTextProblem('x'.repeat(2048)), null);
  assert.equal(plainTextProblem('x'.repeat(2049)), 'longer than 2048 characters');
  assert.equal(plainTextProblem('abc', 3), null);
  assert.equal(plainTextProblem('abcd', 3), 'longer than 3 characters');
  // Length first, then markup, then controls.
  assert.equal(plainTextProblem('<b>\u0000', 2), 'longer than 2 characters');
  assert.equal(plainTextProblem('<b>\u0000'), 'contains markup');
});

test('hasForbiddenScheme: case, controls and spaces anywhere in the scheme; only at the start', () => {
  for (const v of ['javascript:x', 'JaVaScRiPt:x', 'data:text/html,x', 'vbscript:x', 'file:///etc', 'blob:x', ' \t java\nscr\u0000ipt:x', 'java\tscr\nipt:x', '\u0001\u0002data:x', 'java\u0080script:x']) {
    assert.equal(hasForbiddenScheme(v), true, JSON.stringify(v));
  }
  for (const v of ['https://x/', '/javascript:x', 'https://x/?javascript:x', 'xjavascript:x', 'javascript', 'java-script:x', 'mailto:x']) {
    assert.equal(hasForbiddenScheme(v), false, JSON.stringify(v));
  }
});

test('urlProblem: every reason, exactly', () => {
  assert.equal(urlProblem('/'), null);
  assert.equal(urlProblem('/a/b?c=d#e'), null);
  assert.equal(urlProblem('https://example.com/x'), null);
  assert.equal(urlProblem('https://example.com/javascript:x'), null);
  assert.equal(urlProblem(`/${'a'.repeat(2047)}`), null);
  assert.equal(urlProblem(`/${'a'.repeat(2048)}`), 'URL too long');
  assert.equal(urlProblem('javascript:alert(1)'), 'forbidden URL scheme');
  assert.equal(urlProblem(' JavaScript:alert(1)'), 'forbidden URL scheme');
  assert.equal(urlProblem('data:text/html,x'), 'forbidden URL scheme');
  for (const v of [' https://example.com', 'https://example.com ', '/a b', '/a\\b', '/a\tb', ' /a', '/a\u007f']) {
    assert.equal(urlProblem(v), 'URL contains whitespace, controls or backslashes', JSON.stringify(v));
  }
  assert.equal(urlProblem('//evil.example'), 'not an absolute path or an https: URL');
  assert.equal(urlProblem('a/b'), 'not an absolute path or an https: URL');
  assert.equal(urlProblem('http://example.com'), 'scheme http: not allowed (only https: or a same-origin path)');
  assert.equal(urlProblem('ftp://example.com'), 'scheme ftp: not allowed (only https: or a same-origin path)');
  assert.equal(urlProblem('https://user@example.com'), 'credentials in URL');
  assert.equal(urlProblem('https://:pw@example.com'), 'credentials in URL');
  assert.equal(urlProblem('https://user:pw@example.com'), 'credentials in URL');
});

/* ------------------------------------------------------------------ */
/* JSON parsing and error codes (spec §2, §6.2)                        */
/* ------------------------------------------------------------------ */

test('parseJson: size limit in UTF-8 bytes, before parsing', () => {
  const ascii = `"${'a'.repeat(65_534)}"`;
  assert.equal(ascii.length, 65_536);
  assert.deepEqual(parseJson(ascii), { ok: true, value: 'a'.repeat(65_534) });
  assert.deepEqual(parseJson(`"${'a'.repeat(65_535)}"`), fail('$', 'larger than 65536 bytes'));
  // Two bytes per "é": the limit counts bytes, not UTF-16 code units.
  assert.deepEqual(parseJson(`"${'é'.repeat(32_767)}"`), { ok: true, value: 'é'.repeat(32_767) });
  assert.deepEqual(parseJson(`"${'é'.repeat(32_768)}"`), fail('$', 'larger than 65536 bytes'));
  // Size first: an oversized text is refused even when it is not JSON.
  assert.deepEqual(parseJson(`{${'x'.repeat(65_536)}`), fail('$', 'larger than 65536 bytes'));
});

test('parseJson: invalid JSON and forbidden keys at any depth, exactly', () => {
  for (const raw of ['', '{', '[1,]', "{'a':1}", 'undefined', 'NaN', '{"a":1}x']) assert.deepEqual(parseJson(raw), fail('$', 'not valid JSON'), raw);
  for (const raw of ['{"__proto__":1}', '{"constructor":{}}', '{"prototype":null}', '{"a":{"b":[{"constructor":1}]}}', '[[{"x":{"__proto__":{"y":1}}}]]', '{"a":[1,{"prototype":2}]}']) {
    assert.deepEqual(parseJson(raw), fail('$', 'forbidden key'), raw);
  }
  // A forbidden name as a value, or as part of a key, is fine.
  assert.equal(parseJson('{"a":"__proto__","constructors":1,"x_prototype":2}').ok, true);
});

test('parseJson: the shipped core refuses the same texts (size, invalid JSON, forbidden keys), reasons folded', () => {
  terse(() => {
    assert.deepEqual(parseJson(`"${'a'.repeat(65_534)}"`), { ok: true, value: 'a'.repeat(65_534) });
    for (const raw of [`"${'a'.repeat(65_535)}"`, `"${'é'.repeat(32_768)}"`, `{${'x'.repeat(65_536)}`]) assert.deepEqual(parseJson(raw), fail('$', ''), raw.slice(0, 20));
    for (const raw of ['', '{', '[1,]', "{'a':1}", 'undefined', 'NaN', '{"a":1}x']) assert.deepEqual(parseJson(raw), fail('$', ''), raw);
    for (const raw of ['{"__proto__":1}', '{"constructor":{}}', '{"prototype":null}', '{"a":{"b":[{"constructor":1}]}}', '[[{"x":{"__proto__":{"y":1}}}]]', '{"a":[1,{"prototype":2}]}']) {
      assert.deepEqual(parseJson(raw), fail('$', ''), raw);
    }
    const parsed = parseJson('{"a":{"b":[{"c":1}]},"x":"__proto__"}');
    assert.equal(parsed.ok, true);
    assert.equal(Object.getPrototypeOf(parsed.value), null);
    assert.equal(Object.getPrototypeOf(parsed.value.a), null);
  });
  assert.equal(globalThis.__LUXEL_TERSE__, undefined);
});

test('parseJson: every object is prototype-less, at any depth; arrays stay arrays', () => {
  const r = parseJson('{"a":{"b":[{"c":1},[{"d":2}]]},"e":[],"f":null,"g":"s","h":0}');
  assert.equal(r.ok, true);
  const v = r.value;
  assert.equal(Object.getPrototypeOf(v), null);
  assert.equal(Object.getPrototypeOf(v.a), null);
  assert.equal(Object.getPrototypeOf(v.a.b[0]), null);
  assert.equal(Object.getPrototypeOf(v.a.b[1][0]), null);
  assert.ok(Array.isArray(v.a.b) && Array.isArray(v.a.b[1]) && Array.isArray(v.e));
  assert.equal(Object.getPrototypeOf(v.a.b), Array.prototype);
  assert.equal(v.f, null);
  assert.equal(v.g, 's');
  assert.equal(v.h, 0);
  assert.deepEqual(Object.keys(v), ['a', 'e', 'f', 'g', 'h']);
  assert.equal(v.a.b[0].c, 1);
  assert.equal('toString' in v, false);
});

test('revive: refuses each forbidden key with a SyntaxError; copies objects without a prototype', () => {
  for (const key of ['__proto__', 'constructor', 'prototype']) assert.throws(() => revive(key, 1), (e) => e instanceof SyntaxError && e.message === 'forbidden key');
  for (const v of [0, 1, '', 's', null, true, false]) assert.equal(revive('k', v), v);
  const arr = [1];
  assert.equal(revive('k', arr), arr);
  const obj = { a: 1 };
  const out = revive('k', obj);
  assert.notEqual(out, obj);
  assert.equal(Object.getPrototypeOf(out), null);
  assert.deepEqual({ ...out }, { a: 1 });
  assert.equal(revive('', 'top'), 'top');
});

test('placeholderCount: dense from {0}, none is 0, gaps are null', () => {
  assert.equal(placeholderCount(''), 0);
  assert.equal(placeholderCount('no placeholders'), 0);
  assert.equal(placeholderCount('{0}'), 1);
  assert.equal(placeholderCount('{0} and {0}'), 1);
  assert.equal(placeholderCount('{1} {0}'), 2);
  assert.equal(placeholderCount('{0}{1}{2}{3}{4}{5}{6}{7}{8}{9}'), 10);
  assert.equal(placeholderCount('{1}'), null);
  assert.equal(placeholderCount('{0} {2}'), null);
  assert.equal(placeholderCount('{10}'), 0, '{10} is text, not a placeholder');
  assert.equal(placeholderCount('{10} {0}'), 1);
  assert.equal(placeholderCount('{a} {}'), 0);
});

test('error codes: the closed list, and the recovery each code demands', () => {
  assert.deepEqual([...ERROR_CODES], [
    'STATE_CONFLICT',
    'TOKEN_EXPIRED',
    'TOKEN_INVALID',
    'INCOMPATIBLE',
    'VALIDATION',
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'RATE_LIMITED',
    'PAYLOAD_TOO_LARGE',
    'INSUFFICIENT_FUNDS',
    'IDEMPOTENCY_MISMATCH',
    'NOT_FOUND',
    'INTERNAL',
    // 2026-12-09 P0.2: D3 adds STALE_VIEW with recovery "none".
    'STALE_VIEW',
  ]);
  for (const code of ERROR_CODES) assert.equal(isErrorCode(code), true, code);
  for (const code of ['', 'NOPE', 'validation', 'TOKEN', 'INTERNAL ', 'toString', 'constructor']) assert.equal(isErrorCode(code), false, code);
  const RECOVERIES = ['none', 'retry', 'refresh', 'full-sync'];
  const demanded = { STATE_CONFLICT: 'refresh', TOKEN_EXPIRED: 'refresh', INCOMPATIBLE: 'full-sync', RATE_LIMITED: 'retry', STALE_VIEW: 'none' };
  for (const code of ERROR_CODES) {
    for (const recovery of RECOVERIES) {
      for (const retry of [true, false]) {
        const expected = demanded[code] && recovery !== demanded[code] ? `must be "${demanded[code]}" for ${code}` : code === 'RATE_LIMITED' && !retry ? 'needs retryAfterMs' : null;
        assert.equal(errorRecoveryProblem(code, recovery, retry), expected, `${code} ${recovery} ${retry}`);
      }
    }
  }
  assert.equal(errorRecoveryProblem('RATE_LIMITED', 'none', false), 'must be "retry" for RATE_LIMITED', 'the recovery is reported before the delay');
});

/* ------------------------------------------------------------------ */
/* Compact state checks (lean.ts, spec §4)                             */
/* ------------------------------------------------------------------ */

test('isInt: safe integers within bounds only', () => {
  assert.equal(isInt(0), true);
  assert.equal(isInt(Number.MAX_SAFE_INTEGER), true);
  assert.equal(isInt(2 ** 53), false);
  assert.equal(isInt(-1), false);
  assert.equal(isInt(1.5), false);
  assert.equal(isInt(Number.NaN), false);
  assert.equal(isInt(Number.POSITIVE_INFINITY), false);
  assert.equal(isInt('1'), false);
  assert.equal(isInt(5, 5, 5), true);
  assert.equal(isInt(4, 5, 10), false);
  assert.equal(isInt(11, 5, 10), false);
  assert.equal(isInt(-3, Number.MIN_SAFE_INTEGER), true);
});

const keys = (n, prefix = 'k') => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

test('zoneStateProblem: every member and its refusal, exactly', () => {
  const ok = [
    { text: 'x'.repeat(2048) },
    { value: 'x'.repeat(512) },
    { overlay: 'x'.repeat(512) },
    { amountCents: Number.MIN_SAFE_INTEGER },
    { amountCents: Number.MAX_SAFE_INTEGER },
    { disabled: false },
    { number: -1.5 },
    { number: Array(512).fill(1) },
    { number: [] },
    { items: [] },
    { items: keys(512).map((key) => ({ key, disabled: true })) },
    ...['idle', 'processing', 'error', 'success'].map((status) => ({ status })),
    { text: 'a', value: 'b', overlay: 'c', amountCents: 1, disabled: true, status: 'idle', number: 2, items: [{ key: 'a', text: 'x' }] },
  ];
  for (const s of ok) assert.equal(zoneStateProblem(s), null, JSON.stringify(s).slice(0, 80));
  const cases = [
    [null, '$ object'],
    [[], '$ object'],
    ['x', '$ object'],
    [Object.create(Array.prototype), '$ object'],
    [{}, '$ empty'],
    [{ zz: 1 }, '$.zz unknown field'],
    [{ toString: 'x' }, '$.toString unknown field'],
    [{ hasOwnProperty: 'x' }, '$.hasOwnProperty unknown field'],
    [JSON.parse('{"__proto__":{"text":"a"}}'), '$.__proto__ unknown field'],
    [{ text: 5 }, '$.text string'],
    [{ text: 'x'.repeat(2049) }, '$.text longer than 2048 characters'],
    [{ text: 'a<b' }, '$.text contains markup'],
    [{ text: '‮' }, '$.text contains control characters'],
    [{ value: 'x'.repeat(513) }, '$.value longer than 512 characters'],
    [{ overlay: 'x'.repeat(513) }, '$.overlay longer than 512 characters'],
    [{ amountCents: 1.5 }, '$.amountCents integer'],
    [{ amountCents: Number.MIN_SAFE_INTEGER - 1 }, '$.amountCents integer'],
    [{ amountCents: '1' }, '$.amountCents integer'],
    [{ disabled: 'yes' }, '$.disabled boolean'],
    [{ disabled: 1 }, '$.disabled boolean'],
    [{ status: 'bogus' }, '$.status one of'],
    [{ status: 'toString' }, '$.status one of'],
    [{ number: Number.POSITIVE_INFINITY }, '$.number number'],
    [{ number: Number.NaN }, '$.number number'],
    [{ number: '1' }, '$.number number'],
    [{ number: [1, Number.NEGATIVE_INFINITY] }, '$.number number'],
    [{ number: Array(513).fill(1) }, '$.number list'],
    [{ items: 'x' }, '$.items list'],
    [{ items: keys(513).map((key) => ({ key, disabled: true })) }, '$.items list'],
    [{ items: [5] }, '$.items[0] object'],
    [{ items: [{ key: 'a', text: 'x' }, { text: 'a', disabled: true }] }, '$.items[1].key required'],
    [{ items: [{ text: 'a' }] }, '$.items[0] empty'],
    [{ items: [{ key: 'a' }] }, '$.items[0] empty'],
    [{ items: [{ key: 'A', text: 'x' }] }, '$.items[0].key item key'],
    [{ items: [{ key: 'a', text: '<b>' }] }, '$.items[0].text contains markup'],
    [{ items: [{ key: 'a', text: 'x' }, { key: 'a', text: 'y' }] }, '$.items duplicate item key'],
    [{ text: 'a', disabled: 'no' }, '$.disabled boolean'],
  ];
  for (const [value, expected] of cases) assert.equal(zoneStateProblem(value), expected, expected);
  // The shipped core (ADR-071): the same states pass, the same problems at the same paths, and the reason is the
  // mark "!", never "" (which the caller would read as "no problem").
  terse(() => {
    for (const s of ok) assert.equal(zoneStateProblem(s), null, JSON.stringify(s).slice(0, 80));
    for (const [value, expected] of cases) assert.equal(zoneStateProblem(value), marked(expected), expected);
    assert.equal(zoneStateProblem({}, '$[1]'), '$[1] !');
    assert.equal(isZoneState({ text: 'a' }), true);
    assert.equal(isZoneState({}), false);
    assert.equal(isZoneState({ zz: 1 }), false);
  });
  assert.equal(zoneStateProblem({ disabled: 0 }, '$.zones.a'), '$.zones.a.disabled boolean');
  assert.equal(zoneStateProblem({}, '$[1]'), '$[1] empty');
  assert.equal(zoneStateProblem({ items: [{ text: 'a', disabled: true }] }, '$[1][0][1]'), '$[1][0][1].items[0].key required');
  assert.equal(isZoneState({ text: 'a' }), true);
  assert.equal(isZoneState({}), false);
  assert.equal(isZoneState({ zz: 1 }), false);
});

test('itemProblem: key required, at least one more member, every slot list bounded', () => {
  const ok = [
    { key: 'a', text: 'x' },
    { key: 'a'.repeat(32), disabled: false },
    { key: '0', text: Array(16).fill('t') },
    { key: 'a', values: Array(16).fill('x'.repeat(512)) },
    { key: 'a', numbers: Array(16).fill(-2.5) },
    { key: 'a', enums: [0, 7, 3] },
    { key: 'a', text: [], values: [], numbers: [], enums: [] },
  ];
  for (const s of ok) assert.equal(itemProblem(s), null, JSON.stringify(s).slice(0, 80));
  const cases = [
    [null, '$ object'],
    [{}, '$.key required'],
    [{ key: 'a' }, '$ empty'],
    [{ text: 'x' }, '$ empty'],
    [{ text: 'x', disabled: true }, '$.key required'],
    [{ key: 'A', text: 'x' }, '$.key item key'],
    [{ key: 'a'.repeat(33), text: 'x' }, '$.key item key'],
    [{ key: 5, text: 'x' }, '$.key item key'],
    [{ key: 'a', toString: 'x' }, '$.toString unknown field'],
    [{ key: 'a', constructor: 'x' }, '$.constructor unknown field'],
    [{ key: 'a', zz: 'x' }, '$.zz unknown field'],
    [{ key: 'a', text: 5 }, '$.text string'],
    [{ key: 'a', text: Array(17).fill('t') }, '$.text list'],
    [{ key: 'a', text: ['x', '<b>'] }, '$.text contains markup'],
    [{ key: 'a', text: 'x'.repeat(2049) }, '$.text longer than 2048 characters'],
    [{ key: 'a', disabled: 'no' }, '$.disabled boolean'],
    [{ key: 'a', values: 'x' }, '$.values list'],
    [{ key: 'a', values: Array(17).fill('x') }, '$.values list'],
    [{ key: 'a', values: ['x'.repeat(513)] }, '$.values longer than 512 characters'],
    [{ key: 'a', values: [5] }, '$.values string'],
    [{ key: 'a', numbers: [Number.POSITIVE_INFINITY] }, '$.numbers number'],
    [{ key: 'a', numbers: ['1'] }, '$.numbers number'],
    [{ key: 'a', numbers: Array(17).fill(1) }, '$.numbers list'],
    [{ key: 'a', enums: [8] }, '$.enums enum'],
    [{ key: 'a', enums: [-1] }, '$.enums enum'],
    [{ key: 'a', enums: [1.5] }, '$.enums enum'],
    [{ key: 'a', enums: Array(17).fill(0) }, '$.enums list'],
  ];
  for (const [value, expected] of cases) assert.equal(itemProblem(value), expected, expected);
  terse(() => {
    for (const s of ok) assert.equal(itemProblem(s), null, JSON.stringify(s).slice(0, 80));
    for (const [value, expected] of cases) assert.equal(itemProblem(value), marked(expected), expected);
    assert.equal(itemProblem({}, '$.x'), '$.x.key !');
    assert.equal(itemProblem({ key: 'a' }, '$.x'), '$.x !');
  });
  assert.equal(itemProblem({}, '$.x'), '$.x.key required');
  assert.equal(itemProblem({ key: 'a' }, '$.x'), '$.x empty');
});

const DS = () => ({ vsa: V, type: 'DynamicState', viewId: 'shop', stateVersion: 0, viewToken: TOK, zones: { title: { text: 'a' } } });

test('checkDynamicState: every member required, closed, each refusal with its path and message', () => {
  const good = DS();
  assert.deepEqual(checkDynamicState(good), { ok: true, value: good });
  assert.equal(checkDynamicState(good).value, good);
  assert.deepEqual(checkDynamicState({ ...good, zones: {} }).ok, true);
  for (const k of ['vsa', 'type', 'viewId', 'stateVersion', 'viewToken', 'zones']) {
    const d = DS();
    delete d[k];
    assert.deepEqual(checkDynamicState(d), fail(`$.${k}`, 'required'), k);
  }
  const cases = [
    [null, '$', 'object'],
    ['x', '$', 'object'],
    [{ ...good, zz: 1 }, '$.zz', 'unknown field'],
    [{ ...good, vsa: '1.0' }, '$.vsa', 'version'],
    [{ ...good, vsa: 9 }, '$.vsa', 'version'],
    [{ ...good, type: 'EventRequest' }, '$.type', 'type'],
    [{ ...good, viewId: 'Shop' }, '$.viewId', 'id'],
    [{ ...good, viewId: 5 }, '$.viewId', 'id'],
    [{ ...good, stateVersion: -1 }, '$.stateVersion', 'integer'],
    [{ ...good, stateVersion: 0.5 }, '$.stateVersion', 'integer'],
    [{ ...good, viewToken: 'short' }, '$.viewToken', 'token'],
    [{ ...good, viewToken: ['x'.repeat(20)] }, '$.viewToken', 'token'],
    [{ ...good, zones: [] }, '$.zones', 'object'],
    [{ ...good, zones: null }, '$.zones', 'object'],
    [{ ...good, zones: Object.fromEntries(keys(257, 'z').map((z) => [z, { text: 'a' }])) }, '$.zones', 'too many'],
    [{ ...good, zones: { Title: { text: 'a' } } }, '$.zones.Title', 'invalid key'],
    [{ ...good, zones: { constructor: { text: 'a' } } }, '$.zones.constructor', 'invalid key'],
    [{ ...good, zones: { prototype: { text: 'a' } } }, '$.zones.prototype', 'invalid key'],
    [{ ...good, zones: JSON.parse('{"__proto__":{"text":"a"}}') }, '$.zones.__proto__', 'invalid key'],
    [{ ...good, zones: { a: { text: 5 } } }, '$.zones.a.text', 'string'],
    [{ ...good, zones: { a: { text: 'x'.repeat(2049) } } }, '$.zones.a.text', 'longer than 2048 characters'],
    [{ ...good, zones: { a: {} } }, '$.zones.a', 'empty'],
    [{ ...good, zones: { a: { items: [{ text: 'x', disabled: false }] } } }, '$.zones.a.items[0].key', 'required'],
  ];
  for (const [value, path, message] of cases) assert.deepEqual(checkDynamicState(value), fail(path, message), `${path} ${message}`);
  // The shipped core (ADR-071): the same documents pass and the same ones are refused at the same paths.
  terse(() => {
    assert.deepEqual(checkDynamicState(good), { ok: true, value: good });
    for (const k of ['vsa', 'type', 'viewId', 'stateVersion', 'viewToken', 'zones']) {
      const d = DS();
      delete d[k];
      assert.deepEqual(checkDynamicState(d), fail(`$.${k}`, '!'), k);
    }
    // Three rules take their reason when the module loads, before this test sets the flag, so here they keep it.
    // The shipped build folds them at build time; tests/fuzz/diff.mjs runs that build against the gateway's decoders.
    const atLoad = new Set(['version', 'id', 'token']);
    for (const [value, path, message] of cases) {
      assert.deepEqual(checkDynamicState(value), fail(path, atLoad.has(message) ? message : mark(message)), `${path} ${message}`);
    }
  });
  assert.equal(checkDynamicState({ ...good, zones: Object.fromEntries(keys(256, 'z').map((z) => [z, { text: 'a' }])) }).ok, true);
});

/* ------------------------------------------------------------------ */
/* Messages (spec §2.3)                                                */
/* ------------------------------------------------------------------ */

test('composeMessage: index, arguments, placeholders, composed markup, exact paths', () => {
  const T = ['Hi {0}', 'plain', '{0}{1}', '{0} {1} {2} {3} {4} {5} {6} {7} {8} {9} {10}'];
  assert.deepEqual(composeMessage(T, [0, 'Ana']), { ok: true, value: 'Hi Ana' });
  assert.deepEqual(composeMessage(T, [1]), { ok: true, value: 'plain' });
  assert.deepEqual(composeMessage(T, [2, 'a', 'b']), { ok: true, value: 'ab' });
  assert.deepEqual(composeMessage(T, [0, 'x'.repeat(512)]), { ok: true, value: `Hi ${'x'.repeat(512)}` });
  for (const ref of ['x', 5, null, [], [-1], [256], [1.5], ['0'], {}]) assert.deepEqual(composeMessage(T, ref), fail('$', 'message'), JSON.stringify(ref));
  assert.deepEqual(composeMessage(T, [255]), fail('$', 'no message 255'));
  assert.deepEqual(composeMessage(T, [4]), fail('$', 'no message 4'));
  assert.deepEqual(composeMessage(undefined, [0]), fail('$', 'no message 0'));
  assert.deepEqual(composeMessage(T, [0, 5]), fail('$[0]', 'string'));
  assert.deepEqual(composeMessage(T, [2, 'a', null]), fail('$[1]', 'string'));
  assert.deepEqual(composeMessage(T, [1, 'x']), fail('$[0]', 'argument not in the message'));
  assert.deepEqual(composeMessage(T, [0, 'a', 'b']), fail('$[1]', 'argument not in the message'));
  assert.deepEqual(composeMessage(T, [0, 'x'.repeat(513)]), fail('$[0]', 'longer than 512 characters'));
  assert.deepEqual(composeMessage(T, [0, '<b>']), fail('$[0]', 'contains markup'));
  assert.deepEqual(composeMessage(T, [0, '⁦']), fail('$[0]', 'contains control characters'));
  assert.deepEqual(composeMessage(T, [0]), fail('$', 'composed message missing argument'));
  assert.deepEqual(composeMessage(T, [2, 'a']), fail('$', 'composed message missing argument'));
  assert.deepEqual(composeMessage(T, [2, '<', 'b>']), fail('$', 'composed message contains markup'));
  const eleven = Array.from({ length: 11 }, (_, i) => `a${i}`);
  assert.deepEqual(composeMessage(T, [3, ...eleven]), fail('$[10]', 'argument not in the message'));
  assert.deepEqual(composeMessage(T, [3, ...eleven.slice(0, 10)]), { ok: true, value: 'a0 a1 a2 a3 a4 a5 a6 a7 a8 a9 {10}' });
  assert.deepEqual(composeMessage(['x'.repeat(2046) + '{0}'], [0, 'abc']), fail('$', 'composed message longer than 2048 characters'));
  assert.deepEqual(composeMessage(T, [7], '$.m'), fail('$.m', 'no message 7'));
  assert.deepEqual(composeMessage(T, [0, 1], '$.m'), fail('$.m[0]', 'string'));
});

test('composeMessage: the shipped core composes the same messages and refuses the same ones at the same paths', () => {
  const T = ['Hi {0}', 'plain', '{0}{1}', '{0} {1} {2} {3} {4} {5} {6} {7} {8} {9} {10}'];
  const eleven = Array.from({ length: 11 }, (_, i) => `a${i}`);
  terse(() => {
    assert.deepEqual(composeMessage(T, [0, 'Ana']), { ok: true, value: 'Hi Ana' });
    assert.deepEqual(composeMessage(T, [1]), { ok: true, value: 'plain' });
    assert.deepEqual(composeMessage(T, [2, 'a', 'b']), { ok: true, value: 'ab' });
    assert.deepEqual(composeMessage(T, [0, 'x'.repeat(512)]), { ok: true, value: `Hi ${'x'.repeat(512)}` });
    assert.deepEqual(composeMessage(T, [3, ...eleven.slice(0, 10)]), { ok: true, value: 'a0 a1 a2 a3 a4 a5 a6 a7 a8 a9 {10}' });
    for (const ref of ['x', 5, null, [], [-1], [256], [1.5], ['0'], {}]) assert.deepEqual(composeMessage(T, ref), fail('$', ''), JSON.stringify(ref));
    for (const ref of [[255], [4]]) assert.deepEqual(composeMessage(T, ref), fail('$', ''), JSON.stringify(ref));
    assert.deepEqual(composeMessage(undefined, [0]), fail('$', ''));
    assert.deepEqual(composeMessage(T, [0, 5]), fail('$[0]', ''));
    assert.deepEqual(composeMessage(T, [2, 'a', null]), fail('$[1]', ''));
    // An argument the message does not use: the mark, never "" (which would read as "no problem").
    assert.deepEqual(composeMessage(T, [1, 'x']), fail('$[0]', '!'));
    assert.deepEqual(composeMessage(T, [0, 'a', 'b']), fail('$[1]', '!'));
    assert.deepEqual(composeMessage(T, [3, ...eleven]), fail('$[10]', '!'));
    // The grammar's reasons stay.
    assert.deepEqual(composeMessage(T, [0, 'x'.repeat(513)]), fail('$[0]', 'longer than 512 characters'));
    assert.deepEqual(composeMessage(T, [0, '<b>']), fail('$[0]', 'contains markup'));
    assert.deepEqual(composeMessage(T, [0, '⁦']), fail('$[0]', 'contains control characters'));
    // The composed text: a missing argument, markup that only exists once composed, the length.
    assert.deepEqual(composeMessage(T, [0]), fail('$', ''));
    assert.deepEqual(composeMessage(T, [2, 'a']), fail('$', ''));
    assert.deepEqual(composeMessage(T, [2, '<', 'b>']), fail('$', ''));
    assert.deepEqual(composeMessage(['x'.repeat(2046) + '{0}'], [0, 'abc']), fail('$', ''));
    assert.deepEqual(composeMessage(T, [7], '$.m'), fail('$.m', ''));
    assert.deepEqual(composeMessage(T, [0, 1], '$.m'), fail('$.m[0]', ''));
  });
  assert.equal(globalThis.__LUXEL_TERSE__, undefined);
});

/* ------------------------------------------------------------------ */
/* Requests (spec §5)                                                  */
/* ------------------------------------------------------------------ */

test('readRequestHead: legacy objects, shape, version, view id, exactly', () => {
  const legacy = (vsa) => ({ ok: false, legacy: true, vsa, errors: [{ path: '$', message: 'not a 0.6 request (an object)' }] });
  assert.deepEqual(readRequestHead({ vsa: '0.5.0', type: 'EventRequest' }), legacy('0.5.0'));
  assert.deepEqual(readRequestHead(Object.assign(Object.create(null), { vsa: '0.4.1' })), legacy('0.4.1'));
  for (const vsa of [undefined, 5, '0.5', '01.0.0', ['0.5.0'], { toString: () => '0.5.0' }]) assert.deepEqual(readRequestHead({ vsa }), legacy(null), JSON.stringify(vsa));
  assert.deepEqual(readRequestHead({}), legacy(null));
  const shape = fail('$', 'a request is [vsa, viewId, event, eventId?, stateVersion, inputs, param?]');
  for (const v of [null, 'x', 5, [], [V, 'shop', 0, 1], [V, 'shop', 0, EID, 1, [], 'k', 'x', 'y']]) assert.deepEqual(readRequestHead(v), shape, JSON.stringify(v));
  const five = [V, 'shop', 0, 1, []];
  assert.deepEqual(readRequestHead(five), { ok: true, value: { vsa: V, viewId: 'shop', body: five } });
  const eight = [V, 'shop', 0, EID, 1, [], 'k', 'x'];
  assert.deepEqual(readRequestHead(eight), { ok: true, value: { vsa: V, viewId: 'shop', body: eight } });
  for (const vsa of [5, '0.9', '0.9.0.1', 'v0.9.0', ['0.9.0']]) assert.deepEqual(readRequestHead([vsa, 'shop', 0, 1, []]), fail('$[0]', 'must be a version x.y.z'), JSON.stringify(vsa));
  for (const id of [5, 'Shop', '', 'a'.repeat(64), ['shop']]) assert.deepEqual(readRequestHead([V, id, 0, 1, []]), fail('$[1]', 'must be a view id'), JSON.stringify(id));
  assert.equal(readRequestHead([V, 'a'.repeat(63), 0, 1, []]).ok, true);
});

const ROW = { texts: 0, inputs: [{ inputType: 'text', maxLength: 3, required: false }, { inputType: 'text', required: false }], numbers: [], enums: [], actions: [] };
const M = {
  viewId: 'shop',
  events: [
    { event: 'cart.save', fields: [{ name: 'title', type: 'text' }, { name: 'note', type: 'text' }] },
    { event: 'cart.peek', read: true, fields: [{ name: 'query', type: 'text' }] },
    { event: 'cart.pick', fields: [], param: { type: 'key', collection: 'rows' } },
    { event: 'cart.look', read: true, fields: [], param: { type: 'key', collection: 'rows' } },
    { event: 'cart.rows', fields: [{ name: 'rows', type: 'rows' }] },
    { event: 'cart.ghost', fields: [{ name: 'ghost', type: 'rows' }] },
    { event: 'cart.flat', fields: [{ name: 'query', type: 'rows' }] },
    { event: 'cart.bag', fields: [{ name: 'bag', type: 'rows' }] },
    { event: 'cart.list', fields: [{ name: 'list', type: 'rows' }] },
    { event: 'cart.scan', read: true, fields: [{ name: 'rows', type: 'rows' }] },
    { event: 'cart.money', fields: [{ name: 'title', type: 'money' }] },
  ],
  zones: [
    { zoneId: 'title', input: { inputType: 'text', maxLength: 5, required: true } },
    { zoneId: 'query' },
    { zoneId: 'rows', collection: { itemKind: 'row', maxItems: 2, row: ROW } },
    { zoneId: 'bag', collection: { itemKind: 'row', row: { ...ROW, inputs: [{ inputType: 'text', maxLength: 3, required: false }] } } },
    { zoneId: 'list', collection: { itemKind: 'text', maxItems: 5 } },
    { zoneId: 'big', input: { inputType: 'text', maxLength: 4096, required: true } },
  ],
};
// No default for the token: an absent header (undefined) must reach the decoder as such.
const decodeWith = (body, token, manifest) => {
  const head = readRequestHead(body);
  return head.ok ? decodeEventRequest(head.value, manifest, token) : head;
};
const decode = (body, token, manifest = M) => decodeWith(body, token === undefined ? TOK : token, manifest);
const request = (fields) => ({ ok: true, value: { vsa: V, type: 'EventRequest', viewId: 'shop', viewToken: TOK, ...fields } });

test('decodeEventRequest: a write and a read, decoded exactly', () => {
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['Ana', 'n']]), request({ eventId: EID, event: 'cart.save', stateVersion: 3, payload: { title: 'Ana', note: 'n' } }));
  assert.deepEqual(decode([V, 'shop', 1, 0, ['q']]), request({ event: 'cart.peek', stateVersion: 0, payload: { query: 'q' } }));
  assert.equal('eventId' in decode([V, 'shop', 1, 0, ['q']]).value, false, 'a read has no event id');
  assert.deepEqual(decode([V, 'shop', 2, EID, 3, [], 'a-1']), request({ eventId: EID, event: 'cart.pick', stateVersion: 3, payload: {}, param: 'a-1' }));
  assert.deepEqual(decode([V, 'shop', 3, 7, [], 'k_9']), request({ event: 'cart.look', stateVersion: 7, payload: {}, param: 'k_9' }));
  assert.deepEqual(decode([V, 'shop', 10, EID, 1, ['12.5']]), request({ eventId: EID, event: 'cart.money', stateVersion: 1, payload: { title: '12.5' } }));
  assert.deepEqual(decode([V, 'shop', 0, EID, Number.MAX_SAFE_INTEGER, ['', '']]).value.stateVersion, Number.MAX_SAFE_INTEGER);
  // The version and view come from the head; another vsa is the gateway's to judge (INCOMPATIBLE).
  assert.equal(decode(['0.7.1', 'shop', 1, 0, ['q']]).value.vsa, '0.7.1');
});

test('decodeEventRequest: view, event index, shape per read/write, exactly', () => {
  assert.deepEqual(decode([V, 'shop', 1, 0, ['q']], TOK, { ...M, viewId: 'other' }), fail('$[1]', 'manifest of another view'));
  for (const event of [-1, 64, 65, 1.5, '0', null, Number.MAX_SAFE_INTEGER]) assert.deepEqual(decode([V, 'shop', event, 0, ['q']]), fail('$[2]', 'must be an event index'), String(event));
  for (const event of [11, 63]) assert.deepEqual(decode([V, 'shop', event, 0, ['q']]), fail('$[2]', 'no such event in this view'), String(event));
  const writeShape = fail('$', 'a request is [vsa, viewId, event, eventId, stateVersion, inputs, param?] for a write');
  const readShape = fail('$', 'a request is [vsa, viewId, event, stateVersion, inputs, param?] for a read');
  assert.deepEqual(decode([V, 'shop', 0, 3, ['a', 'b']]), writeShape, 'a write of 5 elements (no event id)');
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['a', 'b'], 'k', 'x']), writeShape);
  assert.deepEqual(decode([V, 'shop', 1, EID, 0, ['q'], 'k']), readShape, 'a read of 7 elements');
  assert.deepEqual(decode([V, 'shop', 1, 0, ['q'], 'k', 'x', 'y']), readShape);
  // {M-REQ-2}: a read carrying an event id, and a write without one.
  assert.deepEqual(decode([V, 'shop', 1, EID, 0, ['q']]), fail('$[3]', 'must be a state version'));
  assert.deepEqual(decode([V, 'shop', 0, 3, ['a', 'b'], 'k']), fail('$[3]', 'must be an event id ([A-Za-z0-9_-]{16,64})'));
  for (const eid of ['a'.repeat(15), 'a'.repeat(65), `${'a'.repeat(15)}.`, `${'a'.repeat(15)}+`, null, 1234567890123456]) {
    assert.deepEqual(decode([V, 'shop', 0, eid, 3, ['a', 'b']]), fail('$[3]', 'must be an event id ([A-Za-z0-9_-]{16,64})'), String(eid));
  }
  for (const eid of ['a'.repeat(16), 'Z_-'.repeat(21).slice(0, 64)]) assert.equal(decode([V, 'shop', 0, eid, 3, ['a', 'b']]).ok, true, eid);
  for (const sv of [-1, 1.5, '3', 2 ** 53, null]) {
    assert.deepEqual(decode([V, 'shop', 0, EID, sv, ['a', 'b']]), fail('$[4]', 'must be a state version'), `write ${sv}`);
    assert.deepEqual(decode([V, 'shop', 1, sv, ['q']]), fail('$[3]', 'must be a state version'), `read ${sv}`);
  }
});

test('decodeEventRequest: the view token travels in Avt and is a token', () => {
  for (const t of [undefined, '', 'a'.repeat(15), 'a'.repeat(1025), `${'a'.repeat(16)}!`, `${TOK}, ${TOK}`, [TOK], 5]) {
    assert.deepEqual(decodeWith([V, 'shop', 1, 0, ['q']], t, M), fail('Avt', 'must be a token'), String(t).slice(0, 40));
    assert.deepEqual(decodeWith([V, 'shop', 0, EID, 0, ['a', 'b']], t, M), fail('Avt', 'must be a token'));
  }
  assert.equal(decode([V, 'shop', 1, 0, ['q']], 'a'.repeat(16)).ok, true);
  assert.equal(decode([V, 'shop', 1, 0, ['q']], 'a'.repeat(1024)).value.viewToken, 'a'.repeat(1024));
});

test('decodeEventRequest: inputs, each bounded by its zone and by 512, exactly', () => {
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, 'ab']), fail('$[5]', "must hold the event's 2 input(s)"));
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['a']]), fail('$[5]', "must hold the event's 2 input(s)"));
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['a', 'b', 'c']]), fail('$[5]', "must hold the event's 2 input(s)"));
  assert.deepEqual(decode([V, 'shop', 1, 0, []]), fail('$[4]', "must hold the event's 1 input(s)"));
  assert.deepEqual(decode([V, 'shop', 1, 0, { length: 1, 0: 'q' }]), fail('$[4]', "must hold the event's 1 input(s)"));
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['abcde', '']]).value.payload, { title: 'abcde', note: '' });
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['abcdef', '']]), fail('$[5][0]', 'longer than 5 characters'));
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, [5, '']]), fail('$[5][0]', 'an input is a string'));
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['a', ['b']]]), fail('$[5][1]', 'an input is a string'));
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['<b>', '']]), fail('$[5][0]', 'contains markup'));
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['a', '‮']]), fail('$[5][1]', 'contains control characters'));
  // A field with no zone and a zone with no input declaration: 512.
  assert.equal(decode([V, 'shop', 0, EID, 3, ['a', 'n'.repeat(512)]]).ok, true);
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['a', 'n'.repeat(513)]]), fail('$[5][1]', 'longer than 512 characters'));
  assert.equal(decode([V, 'shop', 1, 0, ['q'.repeat(512)]]).ok, true);
  assert.deepEqual(decode([V, 'shop', 1, 0, ['q'.repeat(513)]]), fail('$[4][0]', 'longer than 512 characters'));
  assert.deepEqual(decode([V, 'shop', 1, 0, [5]]), fail('$[4][0]', 'an input is a string'));
  // A zone that declares more than 512 is still capped at 512.
  const big = { ...M, events: [{ event: 'big', fields: [{ name: 'big', type: 'text' }] }] };
  assert.equal(decode([V, 'shop', 0, EID, 3, ['b'.repeat(512)]], TOK, big).ok, true);
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['b'.repeat(513)]], TOK, big), fail('$[5][0]', 'longer than 512 characters'));
});

test('decodeEventRequest: the parameter, required where declared and refused elsewhere', () => {
  assert.deepEqual(decode([V, 'shop', 2, EID, 3, []]), fail('$[6]', 'must be an item key'));
  for (const p of ['BAD', '', 'a'.repeat(33), 5, ['a'], '_a']) assert.deepEqual(decode([V, 'shop', 2, EID, 3, [], p]), fail('$[6]', 'must be an item key'), String(p));
  assert.equal(decode([V, 'shop', 2, EID, 3, [], 'a'.repeat(32)]).value.param, 'a'.repeat(32));
  assert.deepEqual(decode([V, 'shop', 3, 7, []]), fail('$[5]', 'must be an item key'));
  assert.deepEqual(decode([V, 'shop', 3, 7, [], 'NO']), fail('$[5]', 'must be an item key'));
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['a', 'b'], 'k']), fail('$[6]', 'this event takes no parameter'));
  assert.deepEqual(decode([V, 'shop', 1, 0, ['q'], 'k']), fail('$[5]', 'this event takes no parameter'));
  assert.deepEqual(decode([V, 'shop', 0, EID, 3, ['a', 'b'], null]), fail('$[6]', 'this event takes no parameter'), 'even null');
  assert.equal('param' in decode([V, 'shop', 0, EID, 3, ['a', 'b']]).value, false);
});

test('decodeEventRequest: rows, against the row template of the collection, exactly', () => {
  const rows = (value, event = 4) => decode([V, 'shop', event, EID, 3, [value]]);
  const R = '$[5][0]';
  const ok = (value) => request({ eventId: EID, event: 'cart.rows', stateVersion: 3, payload: { rows: value } });
  assert.deepEqual(rows([['a', 'abc', 'x']]), ok([['a', 'abc', 'x']]));
  assert.deepEqual(rows([]), ok([]));
  assert.deepEqual(rows([['a', '', ''], ['b-2', 'z', 'y'.repeat(512)]]), ok([['a', '', ''], ['b-2', 'z', 'y'.repeat(512)]]));
  const collection = 'rows of a row collection, at most maxItems';
  assert.deepEqual(rows([['a', '', ''], ['b', '', ''], ['c', '', '']]), fail(R, collection));
  for (const v of ['x', null, 5, { 0: ['a', '', ''] }]) assert.deepEqual(rows(v), fail(R, collection), JSON.stringify(v));
  const shape = 'a row is [key, ...2 value(s)]';
  assert.deepEqual(rows([['a', 'abc']]), fail(`${R}[0]`, shape));
  assert.deepEqual(rows([['a', 'x', 'y', 'z']]), fail(`${R}[0]`, shape));
  assert.deepEqual(rows([['a', 'x', 'y'], 'abc']), fail(`${R}[1]`, shape), 'a string of the right length is not a row');
  assert.deepEqual(rows([5]), fail(`${R}[0]`, shape));
  assert.deepEqual(rows([[]]), fail(`${R}[0]`, shape));
  const key = 'a unique item key';
  assert.deepEqual(rows([[5, 'a', 'b']]), fail(`${R}[0][0]`, key), 'a number that looks like a key');
  assert.deepEqual(rows([['A', 'a', 'b']]), fail(`${R}[0][0]`, key));
  assert.deepEqual(rows([['', 'a', 'b']]), fail(`${R}[0][0]`, key));
  assert.deepEqual(rows([[['a'], 'a', 'b']]), fail(`${R}[0][0]`, key));
  assert.deepEqual(rows([['a', 'x', 'y'], ['a', 'x', 'y']]), fail(`${R}[1][0]`, key));
  assert.deepEqual(rows([['a', 'abcd', 'x']]), fail(`${R}[0][1]`, 'longer than 3 characters'));
  assert.deepEqual(rows([['a', 'x', 'y'.repeat(513)]]), fail(`${R}[0][2]`, 'longer than 512 characters'));
  assert.deepEqual(rows([['a', 5, 'x']]), fail(`${R}[0][1]`, 'string'));
  assert.deepEqual(rows([['a', 'x', ['y']]]), fail(`${R}[0][2]`, 'string'));
  assert.deepEqual(rows([['a', 'x', 'y'], ['b', '<b>', 'y']]), fail(`${R}[1][1]`, 'contains markup'));
  assert.deepEqual(rows([['a', 'x', '\u0000']]), fail(`${R}[0][2]`, 'contains control characters'));
  // No zone, a zone without a collection, a collection without a row: never rows.
  assert.deepEqual(rows([], 5), fail(R, collection));
  assert.deepEqual(rows([], 6), fail(R, collection));
  assert.deepEqual(rows([], 8), fail(R, collection));
  // A collection without maxItems takes no rows.
  assert.equal(rows([], 7).ok, true);
  assert.deepEqual(rows([['a', 'x']], 7), fail(R, collection));
  // A read's rows sit one place left.
  assert.deepEqual(decode([V, 'shop', 9, 3, [[['a', 'x']]]]), fail('$[4][0][0]', shape));
  assert.deepEqual(decode([V, 'shop', 9, 3, [[['a', 'x', 'y']]]]), request({ event: 'cart.scan', stateVersion: 3, payload: { rows: [['a', 'x', 'y']] } }));
});

test('encodeEventRequest: write with event id, read without, param only where declared', () => {
  assert.equal(encodeEventRequest(M, { event: 'cart.save', eventId: EID, stateVersion: 3, payload: { title: 'A' } }), JSON.stringify([V, 'shop', 0, EID, 3, ['A', '']]));
  assert.equal(encodeEventRequest(M, { event: 'cart.peek', eventId: EID, stateVersion: 2, payload: { query: 'q' } }), JSON.stringify([V, 'shop', 1, 2, ['q']]));
  assert.equal(encodeEventRequest(M, { event: 'cart.pick', eventId: EID, stateVersion: 1, payload: {}, param: 'k' }), JSON.stringify([V, 'shop', 2, EID, 1, [], 'k']));
  assert.equal(encodeEventRequest(M, { event: 'cart.pick', eventId: EID, stateVersion: 1, payload: {} }), JSON.stringify([V, 'shop', 2, EID, 1, []]));
  assert.equal(encodeEventRequest(M, { event: 'cart.look', stateVersion: 1, payload: {}, param: 'k' }), JSON.stringify([V, 'shop', 3, 1, [], 'k']));
  assert.equal(encodeEventRequest(M, { event: 'cart.save', eventId: EID, stateVersion: 3, payload: { title: 'A', note: 'B' }, param: 'k' }), JSON.stringify([V, 'shop', 0, EID, 3, ['A', 'B']]));
  assert.equal(encodeEventRequest(M, { event: 'cart.rows', eventId: EID, stateVersion: 3, payload: { rows: [['a', 'x', 'y']] } }), JSON.stringify([V, 'shop', 4, EID, 3, [[['a', 'x', 'y']]]]));
  assert.throws(() => encodeEventRequest(M, { event: 'nope', stateVersion: 0, payload: {} }), (e) => e instanceof Error && !(e instanceof TypeError) && e.message === 'no event nope');
  // {M-REQ-6}: what the runtime encodes is exactly what the gateway decodes.
  for (const r of [
    { event: 'cart.save', eventId: EID, stateVersion: 3, payload: { title: 'Ana', note: 'n' } },
    { event: 'cart.peek', stateVersion: 0, payload: { query: 'q' } },
    { event: 'cart.pick', eventId: EID, stateVersion: 3, payload: {}, param: 'a-1' },
    { event: 'cart.look', stateVersion: 7, payload: {}, param: 'k' },
  ]) {
    assert.deepEqual(decode(JSON.parse(encodeEventRequest(M, r))), request(r), r.event);
  }
});

/* ------------------------------------------------------------------ */
/* Answers (spec §6)                                                   */
/* ------------------------------------------------------------------ */

const ADDR = ['title', 'query', 'rows'];
const VIEW = { viewId: 'shop', addresses: ADDR, texts: ['Hi {0}', 'plain', '{0}{1}'], zones: new Set(ADDR) };
const PVIEW = { viewId: 'shop', texts: ['Hi {0}'], zones: new Set(ADDR) };
const success = (stateVersion, ops, extras = {}, eventId = EID) => ({
  ok: true,
  value: { kind: 'success', response: { vsa: V, type: 'EventResponse', viewId: 'shop', eventId, stateVersion, delta: { vsa: V, type: 'Delta', viewId: 'shop', stateVersion, ops }, replayed: false, ...extras } },
});

test('encodeEventResponse: every op, every state member, index and path addressing, extras', () => {
  const ops = [
    { op: 'set', zoneId: 'title', state: { text: [0, 'Ana'], disabled: true, status: 'processing', value: 'v', amountCents: -5, overlay: 'o', number: [1, 2], items: [{ key: 'a', text: 'x', disabled: false, values: ['1'], numbers: [2.5], enums: [7] }, { key: 'b', disabled: true }] } },
    { op: 'clear', zoneId: 'query' },
    { op: 'item', zoneId: 'rows', key: 'a', state: { text: ['x', 'y'], disabled: false, values: ['1'], numbers: [2], enums: [0] } },
    { op: 'remove', zoneId: 'rows', key: 'b' },
    { op: 'insert', zoneId: 'rows', key: 'c', state: { text: 'z' }, after: '' },
    { op: 'move', zoneId: 'rows', key: 'd', after: 'a' },
  ];
  const wireOps = [
    [0, { t: [0, 'Ana'], d: true, s: 'p', v: 'v', a: -5, o: 'o', n: [1, 2], l: [{ k: 'a', t: 'x', d: false, v: ['1'], n: [2.5], e: [7] }, { k: 'b', d: true }] }],
    [1],
    [2, 'a', { t: ['x', 'y'], d: false, v: ['1'], n: [2], e: [0] }],
    [2, 'b', 0],
    [2, 'c', { t: 'z' }, ''],
    [2, 'd', 0, 'a'],
  ];
  assert.equal(encodeEventResponse({ stateVersion: 4, ops }, ADDR), JSON.stringify([4, wireOps]));
  assert.equal(
    encodeEventResponse({ stateVersion: 4, ops }),
    JSON.stringify([4, wireOps.map(([a, ...rest]) => [ADDR[a], ...rest])]),
  );
  assert.equal(encodeEventResponse({ stateVersion: 0, ops: [], viewToken: TOK, navigate: 'next', replayed: true }), JSON.stringify([0, [], { t: TOK, n: 'next', r: 1 }]));
  assert.equal(encodeEventResponse({ stateVersion: 0, ops: [], navigate: 'next' }), JSON.stringify([0, [], { n: 'next' }]));
  assert.equal(encodeEventResponse({ stateVersion: 0, ops: [], replayed: true }), JSON.stringify([0, [], { r: 1 }]));
  assert.equal(encodeEventResponse({ stateVersion: 0, ops: [], viewToken: TOK }), JSON.stringify([0, [], { t: TOK }]));
  assert.equal(encodeEventResponse({ stateVersion: 0, ops: [], replayed: false, viewToken: '', navigate: '' }), '[0,[]]');
  for (const [status, s] of [['idle', 'i'], ['processing', 'p'], ['error', 'e'], ['success', 's']]) {
    assert.equal(encodeEventResponse({ stateVersion: 1, ops: [{ op: 'set', zoneId: 'title', state: { status } }] }, ADDR), JSON.stringify([1, [[0, { s }]]]));
  }
  // Each member alone, so that none is dropped or invented.
  const one = (state) => JSON.parse(encodeEventResponse({ stateVersion: 1, ops: [{ op: 'set', zoneId: 'title', state }] }, ADDR))[1][0][1];
  assert.deepEqual(one({ disabled: false }), { d: false });
  assert.deepEqual(one({ value: '' }), { v: '' });
  assert.deepEqual(one({ amountCents: 0 }), { a: 0 });
  assert.deepEqual(one({ overlay: '' }), { o: '' });
  assert.deepEqual(one({ number: 0 }), { n: 0 });
  assert.deepEqual(one({ text: '' }), { t: '' });
  assert.deepEqual(one({ items: [] }), { l: [] });
  const item = (state) => JSON.parse(encodeEventResponse({ stateVersion: 1, ops: [{ op: 'item', zoneId: 'rows', key: 'a', state }] }, ADDR))[1][0][2];
  assert.deepEqual(item({ disabled: true }), { d: true });
  assert.deepEqual(item({ values: [] }), { v: [] });
  assert.deepEqual(item({ numbers: [] }), { n: [] });
  assert.deepEqual(item({ enums: [] }), { e: [] });
  assert.deepEqual(item({ text: '' }), { t: '' });
  assert.throws(
    () => encodeEventResponse({ stateVersion: 1, ops: [{ op: 'clear', zoneId: 'nope' }] }, ADDR),
    (e) => e instanceof Error && !(e instanceof TypeError) && e.message === 'zone nope has no address in this view',
  );
  assert.throws(() => encodeEventResponse({ stateVersion: 1, ops: [{ op: 'clear', zoneId: 'toString' }] }, ADDR), /zone toString has no address in this view/);
  // Round trip: what the gateway encodes, the runtime decodes back.
  const decoded = decodeEventAnswer(VIEW, JSON.parse(encodeEventResponse({ stateVersion: 4, ops, viewToken: TOK, navigate: 'next', replayed: true }, ADDR)), EID);
  assert.deepEqual(decoded.value.response.delta.ops[0], { op: 'set', zoneId: 'title', state: { text: 'Hi Ana', disabled: true, status: 'processing', value: 'v', amountCents: -5, overlay: 'o', number: [1, 2], items: [{ key: 'a', text: 'x', disabled: false, values: ['1'], numbers: [2.5], enums: [7] }, { key: 'b', disabled: true }] } });
});

test('encodeErrorResponse: optional members only when given', () => {
  assert.equal(encodeErrorResponse({ code: 'VALIDATION', message: 'no', recovery: 'none' }), '{"e":"VALIDATION","m":"no","r":"none"}');
  assert.equal(encodeErrorResponse({ code: 'STATE_CONFLICT', message: [1, 'x'], recovery: 'refresh', stateVersion: 0 }), '{"e":"STATE_CONFLICT","m":[1,"x"],"r":"refresh","v":0}');
  assert.equal(encodeErrorResponse({ code: 'RATE_LIMITED', message: 'slow', recovery: 'retry', retryAfterMs: 0 }), '{"e":"RATE_LIMITED","m":"slow","r":"retry","w":0}');
  assert.equal(encodeErrorResponse({ code: 'RATE_LIMITED', message: 'slow', recovery: 'retry', stateVersion: 2, retryAfterMs: 500 }), '{"e":"RATE_LIMITED","m":"slow","r":"retry","v":2,"w":500}');
});

test('decodeEventAnswer: a success with every op kind, decoded exactly', () => {
  const answer = [
    7,
    [
      [0, { t: [0, 'Ana'], d: true, s: 'p', v: 'val', a: -5, o: 'ov', n: [1, 2], l: [{ k: 'a', t: 'x' }, { k: 'b', t: ['p', [1]], d: false, v: ['1'], n: [2.5], e: [7] }] }],
      [1],
      [2, 'a', { t: ['x', [0, 'y']], d: false, v: ['1'], n: [2.5], e: [7] }],
      [2, 'b', 0],
      [2, 'c', { t: [0, 'z'] }, ''],
      [2, 'd', 0, 'a'],
      [2, 'e', { d: true }, 'c'],
    ],
    { t: TOK, n: 'next', r: 1 },
  ];
  assert.deepEqual(
    decodeEventAnswer(VIEW, answer, EID),
    success(
      7,
      [
        { op: 'set', zoneId: 'title', state: { text: 'Hi Ana', disabled: true, status: 'processing', value: 'val', amountCents: -5, overlay: 'ov', number: [1, 2], items: [{ key: 'a', text: 'x' }, { key: 'b', text: ['p', 'plain'], disabled: false, values: ['1'], numbers: [2.5], enums: [7] }] } },
        { op: 'clear', zoneId: 'query' },
        { op: 'item', zoneId: 'rows', key: 'a', state: { text: ['x', 'Hi y'], disabled: false, values: ['1'], numbers: [2.5], enums: [7] } },
        { op: 'remove', zoneId: 'rows', key: 'b' },
        { op: 'insert', zoneId: 'rows', key: 'c', state: { text: 'Hi z' }, after: '' },
        { op: 'move', zoneId: 'rows', key: 'd', after: 'a' },
        { op: 'insert', zoneId: 'rows', key: 'e', state: { disabled: true }, after: 'c' },
      ],
      { replayed: true, viewToken: TOK, navigate: 'next' },
    ),
  );
  for (const [s, status] of [['i', 'idle'], ['p', 'processing'], ['e', 'error'], ['s', 'success']]) {
    assert.deepEqual(decodeEventAnswer(VIEW, [1, [[0, { s }]]], EID), success(1, [{ op: 'set', zoneId: 'title', state: { status } }]));
  }
  assert.deepEqual(decodeEventAnswer(VIEW, [0, []], 'x'), success(0, [], {}, 'x'), 'an empty op list is a poll');
  assert.deepEqual(decodeEventAnswer(VIEW, [0, [], {}], EID), success(0, []));
  assert.deepEqual(decodeEventAnswer(PVIEW, [3, [['rows'], ['title', { t: [0, 'A'] }]]], EID), success(3, [{ op: 'clear', zoneId: 'rows' }, { op: 'set', zoneId: 'title', state: { text: 'Hi A' } }]));
  // Two items of one zone, and the same key in two zones, are distinct ops.
  assert.equal(decodeEventAnswer(VIEW, [1, [[2, 'a', 0], [2, 'b', 0], [1, 'a', 0]]], EID).ok, true);
  // Bounds: 256 ops, a retry delay of an hour.
  const many = Array.from({ length: 257 }, (_, i) => `z${i}`);
  const bigView = { viewId: 'shop', addresses: many, zones: new Set(many) };
  assert.equal(decodeEventAnswer(bigView, [1, many.slice(0, 256).map((_, i) => [i])], EID).ok, true);
  assert.deepEqual(decodeEventAnswer(bigView, [1, many.map((_, i) => [i])], EID), fail('$[1]', 'ops'));
});

/** [answer, path, message, terse message ("" or the mark "!" where the core folds the reason)] */
const REFUSED = [
  [5, '$', 'answer is', ''],
  [null, '$', 'answer is', ''],
  [[1], '$', 'answer is', ''],
  [[1, [], {}, 4], '$', 'answer is', ''],
  [[-1, []], '$[0]', 'state version', ''],
  [[1.5, []], '$[0]', 'state version', ''],
  [['1', []], '$[0]', 'state version', ''],
  [[1, 'x'], '$[1]', 'ops', ''],
  [[1, { 0: [0] }], '$[1]', 'ops', ''],
  [[1, [5]], '$[1][0]', 'op', ''],
  [[1, [[]]], '$[1][0]', 'op', ''],
  [[1, [[0, 1, 2, 3, 4]]], '$[1][0]', 'op', ''],
  [[1, [[0], 7]], '$[1][1]', 'op', ''],
  [[1, [[9]]], '$[1][0][0]', 'by index', ''],
  [[1, [[-1]]], '$[1][0][0]', 'by index', ''],
  [[1, [['title']]], '$[1][0][0]', 'by index', ''],
  [[1, [[0, 5]]], '$[1][0][1]', 'object', ''],
  [[1, [[0, [1]]]], '$[1][0][1]', 'object', ''],
  [[1, [[0, { zz: 1 }]]], '$[1][0][1].zz', 'unknown field', ''],
  [[1, [[0, { text: 'a' }]]], '$[1][0][1].text', 'unknown field', ''],
  [[1, [[0, { toString: 'a' }]]], '$[1][0][1].toString', 'unknown field', ''],
  [[1, [[0, { s: 'x' }]]], '$[1][0][1].s', 'status', ''],
  [[1, [[0, { s: 'idle' }]]], '$[1][0][1].s', 'status', ''],
  [[1, [[0, { s: ['i'] }]]], '$[1][0][1].s', 'status', ''],
  [[1, [[0, { s: 'toString' }]]], '$[1][0][1].s', 'status', ''],
  [[1, [[0, { l: 'x' }]]], '$[1][0][1].l', 'list', ''],
  [[1, [[0, { l: { 0: {} } }]]], '$[1][0][1].l', 'list', ''],
  [[1, [[0, { l: [{ k: 'a', t: 'x' }, 5] }]]], '$[1][0][1].l[1]', 'object', ''],
  [[1, [[0, { l: [{ k: 'a', zz: 1 }] }]]], '$[1][0][1].l[0].zz', 'unknown field', ''],
  [[1, [[0, { l: [{ k: 'a', key: 'b' }] }]]], '$[1][0][1].l[0].key', 'unknown field', ''],
  // ADR-071: a lean check's reason is the mark "!" (never "", which its caller would read as "no problem") and a
  // message composition's reason is "" (an argument the message does not use: "!"). The shared grammar
  // (plainTextProblem) keeps its reasons.
  [[1, [[0, { t: '<b>' }]]], '$[1][0][1].text', 'contains markup', 'contains markup'],
  [[1, [[0, { d: 'y' }]]], '$[1][0][1].disabled', 'boolean', '!'],
  [[1, [[0, {}]]], '$[1][0][1]', 'empty', '!'],
  [[1, [[0, { t: [9] }]]], '$[1][0][1].t', 'no message 9', ''],
  [[1, [[0, { t: [0, 'a', 'b'] }]]], '$[1][0][1].t[1]', 'argument not in the message', '!'],
  [[1, [[0, { l: [{ k: 'a', t: ['x', [9]] }] }]]], '$[1][0][1].l[0].t[1]', 'no message 9', ''],
  [[1, [[0, { l: [{ k: 'a', t: 'x' }, { k: 'a', t: 'y' }] }]]], '$[1][0][1].items', 'duplicate item key', '!'],
  [[1, [[0, { l: [{ t: 'x', d: true }] }]]], '$[1][0][1].items[0].key', 'required', '!'],
  [[1, [[0, { l: [{ t: 'x' }] }]]], '$[1][0][1].items[0]', 'empty', '!'],
  [[1, [[0, { n: Number.POSITIVE_INFINITY }]]], '$[1][0][1].number', 'number', '!'],
  [[1, [[0, 'BAD', { t: 'a' }]]], '$[1][0][1]', 'item key', ''],
  [[1, [[0, 5, { t: 'a' }]]], '$[1][0][1]', 'item key', ''],
  [[1, [[0, 'a', 5]]], '$[1][0][2]', 'object', ''],
  [[1, [[0, 'a', 1]]], '$[1][0][2]', 'object', ''],
  [[1, [[0, 'a', { k: 'b', t: 'x' }]]], '$[1][0][2].k', 'unknown field', ''],
  [[1, [[0, 'a', { k: 'a', t: 'x' }, 'b']]], '$[1][0][2].k', 'unknown field', ''],
  [[1, [[0, 'a', { zz: 1 }]]], '$[1][0][2].zz', 'unknown field', ''],
  [[1, [[0, 'a', {}]]], '$[1][0][2]', 'empty', '!'],
  [[1, [[0, 'a', { d: 'y' }]]], '$[1][0][2].disabled', 'boolean', '!'],
  [[1, [[0, 'a', { t: ['x', [9]] }]]], '$[1][0][2].t[1]', 'no message 9', ''],
  [[1, [[0, 'a', { t: [9] }]]], '$[1][0][2].t', 'no message 9', ''],
  [[1, [[0, 'a', { t: 'x <b> y' }]]], '$[1][0][2].text', 'contains markup', 'contains markup'],
  [[1, [[0, 'a', 0, 'B']]], '$[1][0][3]', 'position', ''],
  [[1, [[0, 'a', 0, 5]]], '$[1][0][3]', 'position', ''],
  [[1, [[0, 'a', { t: 'x' }, null]]], '$[1][0][3]', 'position', ''],
  [[1, [[0], [0]]], '$[1]', 'more than one op', ''],
  [[1, [[0], [0, { t: 'x' }]]], '$[1]', 'more than one op', ''],
  [[1, [[2, 'a', 0], [2, 'a', { t: 'x' }]]], '$[1]', 'more than one op', ''],
  [[1, [[0], [0, 'a', 0]]], '$[1]', 'item ops mixed', ''],
  [[1, [[0, 'a', 0], [0, { t: 'x' }]]], '$[1]', 'item ops mixed', ''],
  [[1, [], 5], '$[2]', 'extra', ''],
  [[1, [], null], '$[2]', 'extra', ''],
  [[1, [], [1]], '$[2]', 'extra', ''],
  [[1, [], { t: 'short' }], '$[2].t', 'extra', ''],
  [[1, [], { n: 'Bad' }], '$[2].n', 'extra', ''],
  [[1, [], { n: TOK, t: 'next' }], '$[2].n', 'extra', ''],
  [[1, [], { r: 2 }], '$[2].r', 'extra', ''],
  [[1, [], { r: true }], '$[2].r', 'extra', ''],
  [[1, [], { zz: 1 }], '$[2].zz', 'extra', ''],
  // Errors.
  [{ e: 'VALIDATION', m: 'x', r: 'none', zz: 1 }, '$.zz', 'unknown field', ''],
  [{ e: 'VALIDATION', m: 'x', r: 'none', code: 'X' }, '$.code', 'unknown field', ''],
  [{ e: 'bad', m: 'x', r: 'none' }, '$.e', 'code', ''],
  [{ e: 'BAD1', m: 'x', r: 'none' }, '$.e', 'code', ''],
  [{ e: '1BAD', m: 'x', r: 'none' }, '$.e', 'code', ''],
  [{ e: '', m: 'x', r: 'none' }, '$.e', 'code', ''],
  [{ e: 'A'.repeat(33), m: 'x', r: 'none' }, '$.e', 'code', ''],
  [{ e: ['VALIDATION'], m: 'x', r: 'none' }, '$.e', 'code', ''],
  [{ m: 'x', r: 'none' }, '$.e', 'code', ''],
  [{ e: 'VALIDATION', r: 'none' }, '$.m', 'message', ''],
  [{ e: 'VALIDATION', m: [9], r: 'none' }, '$.m', 'no message 9', ''],
  [{ e: 'VALIDATION', m: [0, 5], r: 'none' }, '$.m[0]', 'string', ''],
  [{ e: 'VALIDATION', m: 'x'.repeat(513), r: 'none' }, '$.m', 'longer than 512 characters', 'longer than 512 characters'],
  [{ e: 'VALIDATION', m: [0, 'x'.repeat(510)], r: 'none' }, '$.m', 'longer than 512 characters', 'longer than 512 characters'],
  [{ e: 'VALIDATION', m: 'a <b>', r: 'none' }, '$.m', 'contains markup', 'contains markup'],
  [{ e: 'VALIDATION', m: 'a‮b', r: 'none' }, '$.m', 'contains control characters', 'contains control characters'],
  [{ e: 'VALIDATION', m: 'x', r: 'sometimes' }, '$.r', 'recovery', ''],
  [{ e: 'VALIDATION', m: 'x' }, '$.r', 'recovery', ''],
  [{ e: 'VALIDATION', m: 'x', r: 'none', v: -1 }, '$.v', 'state version', ''],
  [{ e: 'VALIDATION', m: 'x', r: 'none', v: 1.5 }, '$.v', 'state version', ''],
  [{ e: 'VALIDATION', m: 'x', r: 'none', v: null }, '$.v', 'state version', ''],
  [{ e: 'RATE_LIMITED', m: 'x', r: 'retry', w: 3_600_001 }, '$.w', 'retry delay', ''],
  [{ e: 'RATE_LIMITED', m: 'x', r: 'retry', w: -1 }, '$.w', 'retry delay', ''],
  [{ e: 'RATE_LIMITED', m: 'x', r: 'retry', w: 1.5 }, '$.w', 'retry delay', ''],
  [{ e: 'RATE_LIMITED', m: 'x', r: 'retry', w: '5' }, '$.w', 'retry delay', ''],
];

test('decodeEventAnswer: every refusal with its exact path and message (gateway form)', () => {
  for (const [answer, path, message] of REFUSED) assert.deepEqual(decodeEventAnswer(VIEW, answer, EID), fail(path, message), `${JSON.stringify(answer).slice(0, 80)} → ${path} ${message}`);
});

test('decodeEventAnswer: the shipped core refuses the same answers at the same paths, reasons folded', () => {
  terse(() => {
    for (const [answer, path, , message] of REFUSED) assert.deepEqual(decodeEventAnswer(VIEW, answer, EID), fail(path, message), `${JSON.stringify(answer).slice(0, 80)} → ${path}`);
    assert.deepEqual(decodeEventAnswer(PVIEW, [1, [['zz']]], EID), fail('$[1][0][0]', ''));
  });
  assert.equal(globalThis.__LUXEL_TERSE__, undefined);
});

test('decodeEventAnswer: addressing by path (views without addresses)', () => {
  for (const a of ['zz', 'Title', 0, 'toString', ['title']]) assert.deepEqual(decodeEventAnswer(PVIEW, [1, [[a]]], EID), fail('$[1][0][0]', 'by path'), JSON.stringify(a));
  // An address by path is a string, whatever else the zone set might hold.
  assert.deepEqual(decodeEventAnswer({ ...PVIEW, zones: new Set([null, true, 'title']) }, [1, [[null]]], EID), fail('$[1][0][0]', 'by path'));
  assert.deepEqual(decodeEventAnswer({ ...PVIEW, zones: new Set([null, true, 'title']) }, [1, [[true]]], EID), fail('$[1][0][0]', 'by path'));
  assert.deepEqual(decodeEventAnswer(VIEW, [1, [[3]]], EID), fail('$[1][0][0]', 'by index'));
  assert.deepEqual(decodeEventAnswer(VIEW, [1, [['0']]], EID), fail('$[1][0][0]', 'by index'));
});

test('decodeEventAnswer: an error answer, decoded exactly', () => {
  const error = (fields) => ({ ok: true, value: { kind: 'error', error: { vsa: V, type: 'ErrorResponse', ...fields } } });
  assert.deepEqual(decodeEventAnswer(VIEW, { e: 'VALIDATION', m: 'x'.repeat(512), r: 'none' }, EID), error({ code: 'VALIDATION', message: 'x'.repeat(512), recovery: 'none' }));
  assert.deepEqual(decodeEventAnswer(VIEW, { e: 'STATE_CONFLICT', m: [0, 'Ana'], r: 'refresh', v: 0 }, EID), error({ code: 'STATE_CONFLICT', message: 'Hi Ana', recovery: 'refresh', stateVersion: 0 }));
  assert.deepEqual(decodeEventAnswer(VIEW, { e: 'RATE_LIMITED', m: 'slow', r: 'retry', w: 3_600_000, v: 9 }, EID), error({ code: 'RATE_LIMITED', message: 'slow', recovery: 'retry', stateVersion: 9, retryAfterMs: 3_600_000 }));
  assert.deepEqual(decodeEventAnswer(VIEW, { e: 'RATE_LIMITED', m: 'slow', r: 'retry', w: 0 }, EID), error({ code: 'RATE_LIMITED', message: 'slow', recovery: 'retry', retryAfterMs: 0 }));
  for (const r of ['none', 'retry', 'refresh', 'full-sync']) assert.equal(decodeEventAnswer(VIEW, { e: 'X', m: '', r }, EID).value.error.recovery, r);
  // The browser checks a code by its form only (spec §6.2, M-ERR-2).
  assert.equal(decodeEventAnswer(VIEW, { e: 'A'.repeat(32), m: 'x', r: 'none' }, EID).value.error.code, 'A'.repeat(32));
  assert.equal(decodeEventAnswer(VIEW, { e: '_', m: 'x', r: 'none' }, EID).value.error.code, '_');
  const parsed = parseJson('{"e":"VALIDATION","m":"x","r":"none"}');
  assert.equal(decodeEventAnswer(VIEW, parsed.value, EID).value.kind, 'error', 'a prototype-less object is an error answer');
});

test('decodeEventAnswer: a programming error (a broken view) is thrown, never reported as a refusal', () => {
  assert.throws(() => decodeEventAnswer({ viewId: 'shop', texts: [5], zones: new Set() }, { e: 'X', m: [0], r: 'none' }, EID), TypeError);
  assert.throws(() => decodeEventAnswer({ viewId: 'shop', zones: null }, [1, [['title']]], EID), TypeError);
});
