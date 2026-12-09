import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LIMITS,
  PROTOCOL_VERSION,
  validateErrorResponse,
  negotiate,
  parseMessage,
  plainTextProblem,
  protocolCompatible,
  satisfies,
  urlProblem,
  validateDynamicState,
  composeMessage,
  decodeEventAnswer,
  decodeEventRequest,
  encodeErrorResponse,
  encodeEventRequest,
  encodeEventResponse,
  readRequestHead,
} from '../src/index.js';

test('satisfies: caret, tilde and exact ranges', () => {
  assert.ok(satisfies('1.4.2', '^1.0.0'));
  assert.ok(!satisfies('2.0.0', '^1.0.0'));
  assert.ok(!satisfies('0.2.0', '^0.1.0'), '0.x: a minor bump breaks');
  assert.ok(satisfies('0.1.9', '^0.1.0'));
  assert.ok(satisfies('1.1.5', '~1.1.0'));
  assert.ok(!satisfies('1.2.0', '~1.1.0'));
  assert.ok(satisfies('1.0.0', '1.0.0'));
  assert.ok(!satisfies('1.0.1', '1.0.0'));
  assert.ok(!satisfies('1.0.0', '>=1.0.0'), 'unsupported operators never match');
});

test('protocolCompatible: same major, and same minor while 0.x', () => {
  assert.ok(protocolCompatible('0.1.0', '0.1.7'));
  assert.ok(!protocolCompatible('0.1.0', '0.2.0'));
  assert.ok(protocolCompatible('1.2.0', '1.9.0'));
  assert.ok(!protocolCompatible('1.0.0', '2.0.0'));
  assert.ok(!protocolCompatible('1.0', '1.0.0'));
});

test('negotiate: missing required blocks, missing optional does not', () => {
  const manifest = {
    requires: [{ name: 'zone.text', version: '^1.0.0' }],
    optional: [{ name: 'zone.overlay', version: '^1.1.0' }],
  };
  const full = negotiate(manifest, [
    { name: 'zone.text', version: '1.3.0' },
    { name: 'zone.overlay', version: '1.1.2' },
  ]);
  assert.deepEqual(full, { ok: true, missingRequired: [], missingOptional: [] });
  const partial = negotiate(manifest, [{ name: 'zone.text', version: '1.0.0' }]);
  assert.equal(partial.ok, true);
  assert.equal(partial.missingOptional.length, 1);
  const none = negotiate(manifest, [{ name: 'zone.text', version: '2.0.0' }]);
  assert.equal(none.ok, false);
});

test('urlProblem: only same-origin paths and https', () => {
  for (const ok of ['/', '/a/b?c=d#e', 'https://example.com/x']) assert.equal(urlProblem(ok), null, ok);
  for (const bad of [
    'javascript:alert(1)',
    ' javascript:alert(1)',
    'java\u0000script:alert(1)',
    'JAVASCRIPT:x',
    'vbscript:x',
    'data:text/html,x',
    'http://example.com',
    '//example.com',
    '/\\example.com',
    'relative/path',
    'https://user:pw@example.com/',
  ]) {
    assert.notEqual(urlProblem(bad), null, JSON.stringify(bad));
  }
});

test('plainTextProblem: markup and control characters', () => {
  assert.equal(plainTextProblem('5 < 10 y 3 > 2'), null);
  assert.notEqual(plainTextProblem('<img src=x onerror=alert(1)>'), null);
  assert.equal(plainTextProblem('< script>'), null, 'not a tag for an HTML parser');
  assert.notEqual(plainTextProblem('</p>'), null);
  assert.notEqual(plainTextProblem('<!-- x -->'), null);
  assert.notEqual(plainTextProblem('a\u0007b'), null);
  assert.notEqual(plainTextProblem('x'.repeat(LIMITS.maxTextLength + 1)), null);
});

test('parseMessage: size limit and JSON errors', () => {
  assert.equal(parseMessage('{').ok, false);
  assert.equal(parseMessage(' '.repeat(LIMITS.maxMessageBytes + 1)).ok, false);
});

test('validators return paths for every error', () => {
  const result = validateDynamicState({ vsa: '0.1.0', type: 'DynamicState', extra: 1 });
  assert.equal(result.ok, false);
  if (result.ok) return;
  const paths = result.errors.map((e: { path: string }) => e.path);
  assert.ok(paths.includes('$.extra'));
  assert.ok(paths.includes('$.viewId'));
});

/* ── VSA 0.6 wire ─────────────────────────────────────────────────── */

const manifest = {
  viewId: 'transfer',
  zones: [
    { zoneId: 'balance', kind: 'money' as const },
    { zoneId: 'recipient', kind: 'input' as const, input: { inputType: 'text' as const, maxLength: 8, required: true } },
    { zoneId: 'amount', kind: 'input' as const, input: { inputType: 'money' as const, maxLength: 16, required: true } },
    { zoneId: 'result', kind: 'status' as const },
    { zoneId: 'devices', kind: 'collection' as const, collection: { itemKind: 'action' as const, maxItems: 4, action: { event: 'device.select' } } },
  ],
  events: [
    { event: 'transfer.submit', fields: [{ name: 'recipient', type: 'text' as const }, { name: 'amount', type: 'text' as const }] },
    { event: 'device.select', fields: [], param: { type: 'key' as const, collection: 'devices' } },
  ],
};
const TOKEN = 'v2.k.tpa0dx.tpa12x.iuyy70P3ASdyCzEPKTjLYQ';
const EID = 'UYxlmyqh64e3Hycwz5NSjA';

test('0.8 request: encode → head → decode, by event and field index; the view token from the header', () => {
  const raw = encodeEventRequest(manifest, { event: 'transfer.submit', eventId: EID, stateVersion: 3, payload: { amount: '1.00', recipient: 'Ana' } });
  assert.equal(raw, `["${PROTOCOL_VERSION}","transfer",0,"${EID}",3,["Ana","1.00"]]`);
  assert.ok(!raw.includes(TOKEN), 'the body never carries the view token');
  const head = readRequestHead(JSON.parse(raw));
  assert.ok(head.ok);
  if (!head.ok) return;
  const decoded = decodeEventRequest(head.value, manifest, TOKEN);
  assert.ok(decoded.ok);
  if (!decoded.ok) return;
  assert.deepEqual(decoded.value.payload, { recipient: 'Ana', amount: '1.00' });
  assert.equal(decoded.value.event, 'transfer.submit');
  assert.equal(decoded.value.viewToken, TOKEN);
  for (const missing of [undefined, '', ['a', 'b'], `${TOKEN}, ${TOKEN}`]) assert.equal(decodeEventRequest(head.value, manifest, missing).ok, false, `header ${JSON.stringify(missing)}`);
  const param = encodeEventRequest(manifest, { event: 'device.select', eventId: EID, stateVersion: 3, payload: {}, param: 'd07' });
  const p = readRequestHead(JSON.parse(param));
  assert.ok(p.ok && decodeEventRequest(p.value, manifest, TOKEN).ok);
});

test('0.8 request: refusals', () => {
  const ok = ['0.8.1', 'transfer', 0, EID, 3, ['Ana', '1.00']];
  const cases: [unknown, string][] = [
    [{ vsa: '0.5.0', type: 'EventRequest' }, 'object'],
    // 0.9 (Sprint 11): a read is 5 elements, so the head accepts 5..8; a shorter one is refused here.
    [ok.slice(0, 4), 'request is'],
    [[...ok, 'x', 'y', 'z'], 'request is'],
    [['0.8', ...ok.slice(1)], '$[0]'],
    [['0.8.1', 'Transfer', ...ok.slice(2)], '$[1]'],
  ];
  for (const [value, expect] of cases) {
    const head = readRequestHead(value);
    assert.equal(head.ok, false, JSON.stringify(value));
    if (!head.ok) assert.ok(JSON.stringify(head.errors).includes(expect), `${JSON.stringify(value)} → ${JSON.stringify(head.errors)}`);
  }
  // A 0.7 request (the token at [5], one element more) reaches the version check: readRequestHead
  // accepts its shape so the gateway can answer INCOMPATIBLE; decoding it as 0.8 fails.
  const legacy = readRequestHead(['0.7.1', 'transfer', 0, EID, 3, TOKEN, ['Ana', '1.00']]);
  assert.ok(legacy.ok && legacy.value.vsa === '0.7.1');
  const body: [unknown[], string][] = [
    [[...ok.slice(0, 2), 2, ...ok.slice(3)], 'no such event'],
    [[...ok.slice(0, 2), -1, ...ok.slice(3)], 'event index'],
    [[...ok.slice(0, 2), 0.5, ...ok.slice(3)], 'event index'],
    [[...ok.slice(0, 3), 'short', ...ok.slice(4)], 'event id'],
    [[...ok.slice(0, 4), -1, ...ok.slice(5)], 'state version'],
    [[...ok.slice(0, 5), ['Ana']], 'input(s)'],
    [[...ok.slice(0, 5), ['Ana', 100]], 'string'],
    [[...ok.slice(0, 5), ['<script>', '1']], 'markup'],
    [[...ok.slice(0, 5), ['toolongname', '1']], 'longer than 8'],
    [[...ok, 'd07'], 'no parameter'],
    [['0.8.1', 'transfer', 0, EID, 3, TOKEN, ['Ana', '1.00']], 'input(s)'],
    [['0.8.1', 'transfer', 1, EID, 3, []], 'item key'],
    [['0.8.1', 'transfer', 1, EID, 3, [], 'D07'], 'item key'],
  ];
  for (const [value, expect] of body) {
    const head = readRequestHead(value);
    assert.ok(head.ok, JSON.stringify(value));
    if (!head.ok) continue;
    const decoded = decodeEventRequest(head.value, manifest, TOKEN);
    assert.equal(decoded.ok, false, JSON.stringify(value));
    if (!decoded.ok) assert.ok(JSON.stringify(decoded.errors).includes(expect), `${JSON.stringify(value)} → ${JSON.stringify(decoded.errors)}`);
  }
  const valid = readRequestHead(ok);
  assert.ok(valid.ok);
  if (valid.ok) assert.equal(decodeEventRequest(valid.value, manifest, 'bad token!').ok, false, 'a malformed header token');
});

test('0.6 answers: index addressing, messages, extras, errors', () => {
  const texts = ['Pago de {0} a {1} autorizado.', 'Listo'];
  const addresses = ['balance', 'recipient', 'amount', 'result', 'devices'];
  const view = { viewId: 'transfer', addresses, texts, zones: new Set(addresses) };
  const raw = encodeEventResponse(
    {
      stateVersion: 4,
      ops: [
        { op: 'set', zoneId: 'balance', state: { text: '$1.00' } },
        { op: 'set', zoneId: 'result', state: { status: 'success', text: [0, '$2.00', 'Ana'] } },
        { op: 'item', zoneId: 'devices', key: 'd01', state: { text: [1] } },
      ],
      viewToken: TOKEN,
    },
    addresses,
  );
  assert.equal(raw, `[4,[[0,{"t":"$1.00"}],[3,{"t":[0,"$2.00","Ana"],"s":"s"}],[4,"d01",{"t":[1]}]],{"t":"${TOKEN}"}]`);
  const decoded = decodeEventAnswer(view, JSON.parse(raw), EID);
  assert.ok(decoded.ok, JSON.stringify(decoded));
  if (!decoded.ok || decoded.value.kind !== 'success') return;
  const { response } = decoded.value;
  assert.equal(response.viewToken, TOKEN);
  assert.deepEqual(response.delta.ops[1], { op: 'set', zoneId: 'result', state: { status: 'success', text: 'Pago de $2.00 a Ana autorizado.' } });
  assert.deepEqual(response.delta.ops[2], { op: 'item', zoneId: 'devices', key: 'd01', state: { text: 'Listo' } });
  const error = decodeEventAnswer(view, JSON.parse(encodeErrorResponse({ code: 'STATE_CONFLICT', message: 'Cambió.', recovery: 'refresh', stateVersion: 9 })), EID);
  assert.ok(error.ok && error.value.kind === 'error' && error.value.error.stateVersion === 9);
  // Path addressing for a view without addresses.
  const dynamic = { viewId: 'transfer', texts, zones: new Set(addresses) };
  const byPath = encodeEventResponse({ stateVersion: 2, ops: [{ op: 'clear', zoneId: 'result' }] });
  assert.equal(byPath, '[2,[["result"]]]');
  assert.ok(decodeEventAnswer(dynamic, JSON.parse(byPath), EID).ok);
  assert.equal(decodeEventAnswer(view, JSON.parse(byPath), EID).ok, false, 'a compiled view refuses paths');
  assert.equal(decodeEventAnswer(dynamic, [2, [[3]]], EID).ok, false, 'a dynamic view refuses indices');
});

test('0.6 answers: refusals', () => {
  const texts = ['Pago de {0}', 'a<{0}'];
  const addresses = ['balance', 'result'];
  const view = { viewId: 'v', addresses, texts, zones: new Set(addresses) };
  // 0.7.1 (Sprint 8): an answer with no op is "nothing changed" (a poll), and valid.
  assert.equal(decodeEventAnswer(view, [1, []], 'e').ok, true, 'an empty answer');
  const cases: [unknown, string][] = [
    [[1, {}], 'ops'],
    // 0.7: a derived version may be 0 (a resource never written); a negative one is not a version.
    [[-1, [[0]]], 'state version'],
    [[2, [[2]]], 'by index'],
    [[2, [[0, { x: 1 }]]], 'unknown field'],
    [[2, [[0, { t: '<b>x</b>' }]]], 'markup'],
    [[2, [[0, { t: [5, 'a'] }]]], 'no message 5'],
    [[2, [[0, { t: [0] }]]], 'missing argument'],
    [[2, [[0, { t: [0, 'a', 'b'] }]]], 'argument not in the message'],
    [[2, [[0, { t: [1, 'b>'] }]]], 'composed message'],
    [[2, [[0, { s: 'x' }]]], 'status'],
    [[2, [[0], [0]]], 'more than one op'],
    [[2, [[0]], { z: 1 }], 'extra'],
    [[2, [[0]], { n: 'javascript:x' }], 'extra'],
    [{ e: 'not a code', m: 'x', r: 'none' }, 'code'],
    [{ e: 'VALIDATION', m: 'x', r: 'later' }, 'recovery'],
    [{ e: 'VALIDATION', m: 'x', r: 'none', vsa: '0.6.0' }, 'unknown field'],
    ['text', 'answer is'],
    // 0.7 item ops and values.
    [[2, [[1, 'k1', 0, 'k2', 'extra']]], 'op'],
    [[2, [[1, 'K1', 0]]], 'item key'],
    [[2, [[1, 'k1', 0, 'BAD']]], 'position'],
    [[2, [[1, 'k1', {}]]], 'empty'],
    [[2, [[1, 'k1', { n: ['1'] }]]], 'number'],
    [[2, [[1, 'k1', { e: [9] }]]], 'enum'],
    [[2, [[1, 'k1', { v: [1] }]]], 'string'],
    [[2, [[1, 'k1', { v: 'x' }]]], 'list'],
    [[2, [[0, { n: '3' }]]], 'number'],
    [[2, [[1, 'k1', { t: 'x' }], [1]]], 'item ops mixed'],
  ];
  for (const [value, expect] of cases) {
    const decoded = decodeEventAnswer(view, value, EID);
    assert.equal(decoded.ok, false, JSON.stringify(value));
    if (!decoded.ok) assert.ok(JSON.stringify(decoded.errors).includes(expect), `${JSON.stringify(value)} → ${JSON.stringify(decoded.errors)}`);
  }
  // Sprint 7 (byte budget of the core): the browser checks an error code by its form and does not
  // re-check the code/recovery pairing; the gateway enforces both before sending, and the reference
  // grammar (validateErrorResponse, used on the server side) still refuses them.
  for (const [wire, internal] of [
    [{ e: 'STATE_CONFLICT', m: 'x', r: 'none' }, { code: 'STATE_CONFLICT', recovery: 'none' }],
    [{ e: 'NOPE', m: 'x', r: 'none' }, { code: 'NOPE', recovery: 'none' }],
  ] as const) {
    assert.equal(decodeEventAnswer(view, wire, EID).ok, true, `client decoder: ${JSON.stringify(wire)}`);
    assert.equal(validateErrorResponse({ vsa: PROTOCOL_VERSION, type: 'ErrorResponse', message: 'x', ...internal }).ok, false, `reference grammar: ${JSON.stringify(internal)}`);
  }
  assert.equal(composeMessage(['{0} y {2}'], [0, 'a', 'b', 'c']).ok, false, 'a template with a gap is never composed');
  assert.equal(composeMessage(['{1} y {0}'], [0, 'a', 'b']).ok, true);
});

test('0.9 request (Sprint 11, ADR-050): a read carries no event id; a write must carry one', () => {
  const read = {
    ...manifest,
    events: [...manifest.events, { event: 'transfer.preview', fields: manifest.events[0]?.fields ?? [], read: true as const }, { event: 'device.peek', fields: [], param: { type: 'key' as const, collection: 'devices' }, read: true as const }],
  };
  const decode = (body: unknown[]) => {
    const head = readRequestHead(body);
    return head.ok ? decodeEventRequest(head.value, read, TOKEN) : head;
  };
  const ok = decode([PROTOCOL_VERSION, 'transfer', 2, 3, ['Ana', '1.00']]);
  assert.ok(ok.ok && ok.value.eventId === undefined && ok.value.event === 'transfer.preview' && ok.value.stateVersion === 3, JSON.stringify(ok));
  const param = decode([PROTOCOL_VERSION, 'transfer', 3, 3, [], 'd01']);
  assert.ok(param.ok && param.value.param === 'd01' && param.value.eventId === undefined);
  const refusals: [unknown[], string][] = [
    [[PROTOCOL_VERSION, 'transfer', 2, EID, 3, ['Ana', '1.00']], '$[3]'],
    [[PROTOCOL_VERSION, 'transfer', 3, EID, 3, [], 'd01'], 'for a read'],
    [[PROTOCOL_VERSION, 'transfer', 0, 3, ['Ana', '1.00']], 'for a write'],
    [[PROTOCOL_VERSION, 'transfer', 3, 3, []], '$[5]'],
    [[PROTOCOL_VERSION, 'transfer', 2, 3, ['Ana', '1.00'], 'd01'], '$[5]'],
    [[PROTOCOL_VERSION, 'transfer', 2, 'x', ['Ana', '1.00']], '$[3]'],
  ];
  for (const [body, expect] of refusals) {
    const r = decode(body);
    assert.equal(r.ok, false, JSON.stringify(body));
    if (!r.ok) assert.ok(JSON.stringify(r.errors).includes(expect), `${JSON.stringify(body)} → ${JSON.stringify(r.errors)}`);
  }
  // The encoder drops the id of a read, keeps it for a write.
  assert.equal(encodeEventRequest(read, { event: 'transfer.preview', eventId: EID, stateVersion: 3, payload: { recipient: 'Ana', amount: '1.00' } }), JSON.stringify([PROTOCOL_VERSION, 'transfer', 2, 3, ['Ana', '1.00']]));
  assert.equal(encodeEventRequest(read, { event: 'transfer.submit', eventId: EID, stateVersion: 3, payload: { recipient: 'Ana', amount: '1.00' } }), JSON.stringify([PROTOCOL_VERSION, 'transfer', 0, EID, 3, ['Ana', '1.00']]));
});

test('the VSA event decoder preserves a trailing < in text fields and row cells', () => {
  const withRows = {
    ...manifest,
    zones: [...manifest.zones, {
      zoneId: 'rows', kind: 'collection' as const, collection: {
        itemKind: 'row' as const, maxItems: 1, row: {
          texts: 0, inputs: [{ inputType: 'text' as const, maxLength: 8, required: true }], numbers: [], enums: [], actions: [],
        },
      },
    }],
    events: [...manifest.events, { event: 'rows.save', fields: [{ name: 'rows', type: 'rows' as const }] }],
  };
  const requests: { event: string; payload: Record<string, string | string[][]> }[] = [
    { event: 'transfer.submit', payload: { recipient: 'Eve<', amount: '1.00' } },
    { event: 'rows.save', payload: { rows: [['r1', 'Eve<']] } },
  ];
  for (const { event, payload } of requests) {
    const raw = encodeEventRequest(withRows, { event, eventId: EID, stateVersion: 3, payload });
    const head = readRequestHead(JSON.parse(raw));
    assert.ok(head.ok);
    const decoded = decodeEventRequest(head.value, withRows, TOKEN);
    assert.ok(decoded.ok, JSON.stringify(decoded));
    assert.deepEqual(decoded.value.payload, payload);
  }
});
