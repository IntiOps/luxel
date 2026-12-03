// Sprint 11 (H-SPEC): every requirement of the VSA 0.9 specification ({M-…} in docs/spec/vsa-0.9.md)
// has at least one fixture or test in specs/fixtures/must-matrix.json, and every entry exists.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..');
const spec = readFileSync(join(ROOT, 'docs', 'spec', 'vsa-0.9.md'), 'utf8');
const matrix = JSON.parse(readFileSync(join(ROOT, 'specs', 'fixtures', 'must-matrix.json'), 'utf8')).requirements;
const ids = [...new Set([...spec.matchAll(/\{(M-[A-Z]+-\d+)\}/g)].map((m) => m[1]))];

test('H-SPEC: the specification states its requirements with identifiers', () => {
  assert.ok(ids.length >= 40, `${ids.length} requirements`);
  // Every MUST sentence of the normative sections carries an id: count the paragraphs with MUST.
  const normative = spec.slice(spec.indexOf('## 2. Encoding'), spec.indexOf('## 13. Security considerations'));
  const paragraphs = normative.split(/\n(?=- |\n)/).filter((p) => /\bMUST\b/.test(p) && !p.trimStart().startsWith('|'));
  const untagged = paragraphs.filter((p) => !/\{M-[A-Z]+-\d+\}/.test(p));
  assert.deepEqual(untagged.map((p) => p.trim().slice(0, 90)), [], 'a MUST without an identifier');
});

test('H-SPEC: every requirement has at least one fixture or test, and each one exists', () => {
  const missing = [];
  for (const id of ids) {
    const entries = matrix[id];
    if (!entries?.length) {
      missing.push(`${id}: no entry`);
      continue;
    }
    for (const entry of entries) {
      const [path, name] = entry.split('::');
      if (!existsSync(join(ROOT, path))) missing.push(`${id}: ${path} does not exist`);
      else if (name && !readFileSync(join(ROOT, path), 'utf8').includes(name)) missing.push(`${id}: ${path} has no test "${name}"`);
    }
  }
  assert.deepEqual(missing, []);
  const extra = Object.keys(matrix).filter((id) => !ids.includes(id));
  assert.deepEqual(extra, [], 'matrix entries the specification does not state');
});
