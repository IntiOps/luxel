// Sprint 11 (H-SPEC, the capability budget, docs/spec/vsa-0.9.md §12): VSA carries values and a
// closed set of operations; nothing in it is evaluated.
//   - the operations, the zone-state and item members and the error codes the implementation accepts
//     are exactly the specification's (adding one needs a new version of the specification);
//   - the shipped runtime modules contain no eval, Function, string timer, HTML sink or dynamic
//     import outside the closed list of the page's modules;
//   - they write text as text.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { decodeEventAnswer, ERROR_CODES } from '@luxel-framework/protocol';

const ROOT = join(import.meta.dirname, '..', '..');
const spec = readFileSync(join(ROOT, 'docs', 'spec', 'vsa-0.9.md'), 'utf8');
const dist = join(ROOT, 'packages', 'runtime', 'dist');
const shipped = JSON.parse(readFileSync(join(dist, 'runtime-manifest.json'), 'utf8')).modules;
const modules = Object.entries(shipped).map(([name, m]) => ({ name, code: readFileSync(join(dist, m.file), 'utf8') }));

const view = { viewId: 'v', zones: new Set(['z', 'list']), addresses: ['z', 'list'], texts: ['{0}'] };
const accepts = (answer) => decodeEventAnswer(view, answer, 'e'.repeat(16)).ok;

test('the operations, members and codes are exactly those of the specification', () => {
  // Operations (§6.1): each shape decodes; no other shape does.
  const ops = { clear: [0], set: [0, { t: 'x' }], item: [1, 'k', { t: 'x' }], remove: [1, 'k', 0], insert: [1, 'k', { t: 'x' }, ''], move: [1, 'k', 0, ''] };
  const named = [.../operations are exactly ((?:`[a-z]+`(?:, | and )?)+)/.exec(spec)[1].matchAll(/`([a-z]+)`/g)].map((m) => m[1]);
  assert.deepEqual([...named].sort(), Object.keys(ops).sort(), 'the specification names these operations');
  for (const [name, op] of Object.entries(ops)) assert.ok(accepts([1, [op]]), name);
  for (const other of [[0, 'k'], [1, 'k', 1], [1, 'k', { t: 'x' }, '', 'extra'], [0, { t: 'x' }, 'more']]) assert.equal(accepts([1, [other]]), false, JSON.stringify(other));
  // Zone-state members (§6.1 wire, §4 decoded) and item members.
  const state = { t: 'x', d: true, s: 'i', v: 'x', a: 1, o: 'x', n: 1, l: [{ k: 'a', t: 'x' }] };
  for (const [k, v] of Object.entries(state)) assert.ok(accepts([1, [[0, { [k]: v }]]]), `state ${k}`);
  for (const k of 'bcefghijkmpqruwxyz'.split('').concat(['text', 'html', 'style', 'href', 'src', 'on'])) assert.equal(accepts([1, [[0, { [k]: 'x' }]]]), false, `state ${k}`);
  const item = { t: 'x', d: true, v: ['x'], n: [1], e: [1] };
  for (const [k, v] of Object.entries(item)) assert.ok(accepts([1, [[1, 'a', { [k]: v }]]]), `item ${k}`);
  for (const k of ['a', 'b', 'k', 'l', 'o', 's', 'x', 'html', 'href']) assert.equal(accepts([1, [[1, 'a', { [k]: 'x' }]]]), false, `item ${k}`);
  // Error codes (§6.2): the table lists exactly the gateway's codes.
  const table = spec.slice(spec.indexOf('| Code | Recovery it demands |'), spec.indexOf('- A gateway MUST send only the codes'));
  const codes = [...table.matchAll(/`([A-Z_]{2,})`/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(codes)].sort(), [...ERROR_CODES].sort());
});

test('the shipped runtime evaluates no code and imports only its closed list', () => {
  const allowed = new Set(['luxel:canvas', 'luxel:bridge', 'luxel:collection', 'luxel:forms', 'luxel:numeric', 'luxel:dynamic', 'luxel:late']);
  for (const { name, code } of modules) {
    assert.doesNotMatch(code, /\beval\s*\(/, `${name}: eval`);
    assert.doesNotMatch(code, /\bnew\s+Function\b|[^.\w]Function\s*\(/, `${name}: Function`);
    assert.doesNotMatch(code, /set(Timeout|Interval)\s*\(\s*["'`]/, `${name}: a string timer`);
    assert.doesNotMatch(code, /\b(innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser)\b|document\.write/, `${name}: an HTML sink`);
    for (const m of code.matchAll(/\bimport\s*\(\s*([^)]*)\)/g)) assert.ok(allowed.has(m[1].replace(/["'`]/g, '').trim()), `${name}: import(${m[1]})`);
  }
  assert.ok(modules.some((m) => m.name === 'core'));
});

test('the shipped runtime writes text as text', () => {
  const core = modules.find((m) => m.name === 'core').code;
  assert.match(core, /\.textContent\s*=/, 'texts are written with textContent');
  for (const { name, code } of modules) {
    assert.doesNotMatch(code, /\.srcdoc\b|setAttribute\(\s*["'`]on/, `${name}: an executing attribute`);
    // The Canvas module loads its template image from the manifest (render.canvas@1: a same-origin
    // .svg path, checked by the grammar); no module writes a URL that comes from data.
    const urls = [...code.matchAll(/\.(src|href|action|formAction)\s*=\s*([\w$.]+)/g)].map((m) => `${m[1]}=${m[2]}`);
    const allowed = name === 'canvas' ? urls.filter((u) => /^src=\w+\.template$/.test(u)) : [];
    assert.deepEqual(urls.filter((u) => !allowed.includes(u)), [], `${name}: a URL written from data`);
  }
});
