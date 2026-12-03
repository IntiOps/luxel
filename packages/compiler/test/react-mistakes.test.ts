// Sprint 10 (H-ERRORS): the typical mistakes of a developer who comes from React. One view per
// mistake in test/react/src/views; each says on its first lines the code and position it expects
// (`// expect:`), the habit (`// react:`) and the alternative its diagnostic must name
// (`// alternative:`). Every case must give that code at that file:line:column, with a message that
// explains why Luxel does not do it and a suggestion that names what to write instead.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildProject, type Diagnostic, formatText } from '../src/index.js';

const PROJECT = join(import.meta.dirname, '..', '..', 'test', 'react');
const VIEWS = join(PROJECT, 'src', 'views');

const cases = readdirSync(VIEWS)
  .filter((f) => f.endsWith('.view.tsx'))
  .sort()
  .map((file) => {
    const source = readFileSync(join(VIEWS, file), 'utf8');
    const expect = /^\/\/ expect: (LUXEL-E\d{3}) (\d+):(\d+)$/m.exec(source);
    const habit = /^\/\/ react: (.+)$/m.exec(source)?.[1];
    const alternative = /^\/\/ alternative: (.+)$/m.exec(source)?.[1]?.trim();
    assert.ok(expect && habit && alternative, `${file}: needs // expect:, // react: and // alternative: headers`);
    return { file: `src/views/${file}`, code: expect[1] as string, line: Number(expect[2]), column: Number(expect[3]), habit, alternative };
  });

test(`H-ERRORS: ${cases.length} React mistakes, each with code, file:line:column, explanation and alternative`, async () => {
  assert.ok(cases.length >= 20, 'the frozen criterion asks for at least 20 cases');
  const result = await buildProject({ root: PROJECT });
  assert.equal(result.ok, false);
  const report: Record<string, unknown>[] = [];
  for (const c of cases) {
    const hit = result.diagnostics.find((d: Diagnostic) => d.file === c.file && d.code === c.code && d.line === c.line && d.column === c.column);
    assert.ok(hit, `${c.file}: expected ${c.code} at ${c.line}:${c.column}, got ${result.diagnostics.filter((d) => d.file === c.file).map((d) => `${d.code} ${d.line}:${d.column}`).join(', ') || 'nothing'}`);
    assert.ok(hit.message.length >= 30, `${c.file}: the message explains why`);
    assert.ok(hit.suggestion.length >= 20, `${c.file}: a suggestion`);
    assert.ok(`${hit.message} ${hit.suggestion}`.toLowerCase().includes(c.alternative.toLowerCase()), `${c.file}: the diagnostic names the alternative "${c.alternative}"`);
    // The text format carries the same location and the suggestion.
    assert.match(formatText([hit], PROJECT), new RegExp(`${c.file.replaceAll('.', '\\.')}:${c.line}:${c.column} - error ${c.code}`));
    report.push({ habit: c.habit, code: c.code, at: `${c.file}:${c.line}:${c.column}`, rule: hit.rule, message: hit.message, suggestion: hit.suggestion });
  }
  const codes = new Set(cases.map((c) => c.code));
  assert.ok(codes.size >= 10, `the cases span ${codes.size} different codes`);
  if (process.env['LUXEL_ERRORS_REPORT']) (await import('node:fs')).writeFileSync(process.env['LUXEL_ERRORS_REPORT'], `${JSON.stringify(report, null, 2)}\n`);
});

test('H-ERRORS: a fetch in a view never reaches the network at build time; the globals are restored after', async () => {
  const before = globalThis.fetch;
  const env = process.env;
  const result = await buildProject({ root: PROJECT, only: ['r06-fetch-in-view', 'r21-local-storage', 'r25-env-in-view'] });
  assert.deepEqual(result.diagnostics.map((d) => d.code).sort(), ['LUXEL-E052', 'LUXEL-E053', 'LUXEL-E054']);
  assert.equal(globalThis.fetch, before);
  assert.equal(process.env, env);
  assert.ok(typeof process.env['PATH'] === 'string');
});
