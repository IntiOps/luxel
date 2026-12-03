// Sprint 12 (SEC-MARKUP, ADR-054): the differential fuzzer of the structural markup check against the
// browsers' parsers (tests/fuzz/markup-diff.mjs), smoke-sized. For every generated input the check
// accepts, the tree it validated must be exactly the tree Chromium, Firefox and WebKit build with
// innerHTML on the same context element. The full run (≥ 1 000 000 inputs) is documented in
// tests/fuzz/README.md. MARKUP_DIFF_INPUTS overrides the count.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { runMarkupDiff } from '../fuzz/markup-diff.mjs';

const INPUTS = Number(process.env['MARKUP_DIFF_INPUTS'] ?? 4000);

test(`SEC-MARKUP differential: ${INPUTS} generated and mutated inputs, no discrepancy on what the check accepts (Chromium, Firefox, WebKit)`, async () => {
  const summary = await runMarkupDiff({ inputs: INPUTS, seed: 20261201, out: join(import.meta.dirname, '.results', 'markup-diff.json') });
  assert.equal(summary.control.seen, true, 'the comparison sees a difference when the trees differ');
  assert.equal(summary.inputs, INPUTS);
  // Enough of each kind for the comparison to mean something.
  assert.ok(summary.accepted >= INPUTS * 0.2, `accepted ${summary.accepted}`);
  assert.ok(summary.refused >= INPUTS * 0.2, `refused ${summary.refused}`);
  assert.ok(summary.mutated.accepted > 0, 'some mutated inputs are accepted');
  for (const context of ['div', 'template', 'tbody', 'ul', 'g', 'select']) assert.ok(summary.byContext[context]?.accepted > 0, context);
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    assert.equal(summary.engines[engine]?.compared, summary.accepted, engine);
    assert.equal(summary.engines[engine]?.discrepancies, 0, `${engine}: ${JSON.stringify(summary.discrepancies.filter((d) => d.engine === engine).slice(0, 3))}`);
  }
});
