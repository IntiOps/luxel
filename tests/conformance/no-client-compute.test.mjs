// H-NO-CLIENT-COMPUTE, static half (Sprint 7, docs/criteria-phase1d.md): no runtime module a DOM
// page can load does arithmetic on data. Measured strictly: the shipped code of core, collection,
// forms, numeric and dynamic contains no arithmetic operator at all (tests/conformance/arith-scan.mjs).
// The dynamic half (inputs changed with the server's answers blocked) is tests/e2e/sprint7.spec.mjs.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { MODULES, scan, sites } from './arith-scan.mjs';

test('the scanner finds arithmetic and ignores concatenation (self-check)', () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: JavaScript source as test input, on purpose.
  const code = 'const total = a.price * qty; let s = "x" + y; i += 1; const t = `${a}` + b; Math.round(x); const n = -v;';
  assert.deepEqual(sites('sample', code).map((s) => s.code), ['a.price * qty', 'i += 1', 'Math.round(x)', '-v']);
});

test('H-NO-CLIENT-COMPUTE: the shipped DOM modules contain no arithmetic', async () => {
  const found = await scan();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'no-client-compute.json'), `${JSON.stringify({ modules: Object.keys(MODULES), sites: found }, null, 2)}\n`);
  assert.deepEqual(found, [], 'arithmetic in a runtime module');
});
