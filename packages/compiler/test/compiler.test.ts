// @luxel-framework/compiler: the H-COMPILE-ERR corpus (one erroneous view per file, its expected code and
// position in the first line), a valid view with build-time features, the formats of the
// diagnostics and the documentation of every code.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildProject, CODES, type Diagnostic, formatText } from '../src/index.js';

const PACKAGE = join(import.meta.dirname, '..', '..');
const PROJECT = join(PACKAGE, 'test', 'project');
const VIEWS = join(PROJECT, 'src', 'views');

const corpus = readdirSync(VIEWS)
  .filter((f) => f.endsWith('.view.tsx') && f !== 'features.view.tsx')
  .sort()
  .map((file) => {
    const match = /^\/\/ expect: (LUXEL-[EW]\d{3}) (\d+):(\d+|\*)/.exec(readFileSync(join(VIEWS, file), 'utf8'));
    assert.ok(match, `${file}: missing "// expect:" header`);
    return { file, id: file.slice(0, -'.view.tsx'.length), code: match[1] as string, line: Number(match[2]), column: match[3] === '*' ? null : Number(match[3]) };
  });

test(`H-COMPILE-ERR corpus: ${corpus.length} erroneous views, each with code, location and suggestion`, async () => {
  assert.ok(corpus.length >= 15, 'the frozen criterion asks for at least 15 erroneous views');
  for (const c of corpus) {
    const result = await buildProject({ root: PROJECT, only: [c.id] });
    assert.equal(result.ok, false, `${c.file} compiled without error`);
    const errors = result.diagnostics.filter((d) => d.severity === 'error');
    const hit = errors.find((d) => d.code === c.code && d.line === c.line && (c.column === null || d.column === c.column));
    assert.ok(hit, `${c.file}: expected ${c.code} at ${c.line}:${c.column ?? '*'}, got ${errors.map((d) => `${d.code} ${d.line}:${d.column}`).join(', ')}`);
    for (const d of errors) checkDiagnostic(d, c.file);
    // Text: file:line:column, code and suggestion.
    const text = formatText([hit], PROJECT);
    assert.match(text, new RegExp(`^src/views/${c.id}\\.view\\.tsx:${hit.line}:${hit.column} - error ${hit.code} \\(${hit.rule}\\): `));
    assert.match(text, /\n {2}suggestion: \S/);
    // JSON (luxel build --json prints the same objects): every field present after a round trip.
    const json = JSON.parse(JSON.stringify(hit)) as Record<string, unknown>;
    assert.deepEqual(Object.keys(json).sort(), ['code', 'column', 'file', 'line', 'message', 'rule', 'severity', 'suggestion']);
  }
});

function checkDiagnostic(d: Diagnostic, file: string): void {
  assert.ok(Object.hasOwn(CODES, d.code), `${file}: unknown code ${d.code}`);
  assert.equal(d.rule, CODES[d.code as keyof typeof CODES][0]);
  assert.ok(d.file.length > 0 && !d.file.startsWith('/'), `${file}: file must be project-relative (${d.file})`);
  assert.ok(Number.isInteger(d.line) && d.line >= 1 && Number.isInteger(d.column) && d.column >= 1, `${file}: ${d.code} has no line:column`);
  assert.ok(d.message.length > 10 && d.suggestion.length > 10, `${file}: ${d.code} needs a message and a suggestion`);
}

test('the brief\'s minimum cases are all in the corpus', () => {
  const codes = new Set(corpus.map((c) => c.code));
  // handler, hook, react import, unknown component, duplicate id, unknown bind, event without
  // contract, collection without key, collection without limit, dynamic attribute.
  for (const code of ['LUXEL-E001', 'LUXEL-E003', 'LUXEL-E002', 'LUXEL-E004', 'LUXEL-E005', 'LUXEL-E006', 'LUXEL-E007', 'LUXEL-E008', 'LUXEL-E029', 'LUXEL-E028']) {
    assert.ok(codes.has(code), `no corpus case for ${code}`);
  }
});

test('a valid view: imports, constants, helper components, .map() over static data, fragments', async () => {
  const result = await buildProject({ root: PROJECT, only: ['features'] });
  assert.equal(result.ok, true, formatText(result.diagnostics, PROJECT));
  const manifest = JSON.parse(result.files.get('manifests/features.json')?.toString('utf8') ?? '{}');
  assert.deepEqual(
    manifest.zones.map((z: { zoneId: string; kind: string }) => `${z.zoneId}:${z.kind}`),
    // ADR-073: the last two are the framework's (the read that brings the pending values of a load).
    ['money:text', 'balance:money', 'recipient:input', 'amount:input', 'pay:action', 'devices:collection', 'hint:text', 'result:status', 'luxel-load:action', 'luxel-load-status:status'],
  );
  assert.deepEqual(manifest.events, [
    { event: 'transfer.submit', fields: [{ name: 'recipient', type: 'text' }, { name: 'amount', type: 'text' }] },
    { event: 'device.select', fields: [], param: { type: 'key', collection: 'devices' } },
    { event: 'luxel.load', fields: [], read: true },
  ]);
  assert.deepEqual(manifest.zones[4].action.onSuccess, { clear: ['recipient', 'amount'], focus: 'recipient' });
  // The server contract stays server-side; its bind paths never reach a public output.
  for (const [file, body] of result.files) {
    if (file.startsWith('.luxel/') || file === 'luxel.config.json') continue;
    assert.doesNotMatch(body.toString('utf8'), /account\.balance|panel\.devices/, `${file} exposes a bind path`);
  }
  const events = JSON.parse(result.files.get('.luxel/events.json')?.toString('utf8') ?? '{}');
  assert.equal(events.views.features.zones.balance.bind, 'account.balance');
  assert.deepEqual(events.views.features.events['transfer.submit'].fields[1], { name: 'amount', type: 'text', input: 'decimal', maxLength: 16, required: true });
});

test('DIAGNOSTICS.md documents every code', () => {
  const doc = readFileSync(join(PACKAGE, 'DIAGNOSTICS.md'), 'utf8');
  for (const [code, [rule]] of Object.entries(CODES)) {
    assert.match(doc, new RegExp(`\\| \`${code}\` \\| \`${rule}\` \\|`), `${code} (${rule}) is not documented`);
  }
});
