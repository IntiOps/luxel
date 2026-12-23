// Sprint 11 (SEC-FUZZ-DIFF): every input a fuzzer turned into a finding stays a test.
//   - tests/fuzz/regressions/<target>-*.bin: inputs of the coverage-guided targets (Jazzer.js);
//     each is run through its target, which must not throw;
//   - the differential fuzzer's findings are conformance fixtures (specs/fixtures/wire/answers/
//     invalid/f01-…, f02-…), run by scripts/fixtures.test.mjs;
//   - a short differential run (reference, gateway, runtime) must find no discrepancy.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const FUZZ = join(import.meta.dirname, '..', 'fuzz');
const REGRESSIONS = join(FUZZ, 'regressions');

test('fuzz regressions: each stored input runs through its target without a finding', async () => {
  const files = readdirSync(REGRESSIONS).filter((f) => f.endsWith('.bin'));
  assert.ok(files.length >= 1);
  for (const file of files) {
    const target = file.split('-')[0];
    const { fuzz } = await import(join(FUZZ, 'jazzer', `${target}.fuzz.mjs`));
    assert.doesNotThrow(() => fuzz(readFileSync(join(REGRESSIONS, file))), file);
  }
});

test('fuzz regressions: a numeric "bind" in an untrusted surface is refused, not a crash', async () => {
  const { checkSurface } = await import('@luxel-framework/check');
  const manifest = { vsa: '0.9.0', type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'v', title: 'V', requires: [], optional: [], trustDomain: 'app', dataClass: 'internal', zones: [], events: [] };
  const ctx = { contract: { v: { paths: { 'a.b': { type: 'text' } }, events: {} } }, manifest: () => manifest };
  const surface = { surface: 's', contract: 'v', title: 'T', dataClass: 'internal', components: [{ type: 'Value', bind: 7, label: 'x' }] };
  let checked;
  assert.doesNotThrow(() => {
    checked = checkSurface(surface, ctx);
  });
  assert.equal(checked.ok, false, JSON.stringify(checked.diagnostics.map((d) => d.code)));
});

test('fuzz regressions (ADR-073): a surface that names a reserved zone id is refused by the check, not a manifest that fails its grammar', async () => {
  const { checkSurface } = await import('@luxel-framework/check');
  const manifest = { vsa: '0.9.0', type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'v', title: 'V', requires: [], optional: [], trustDomain: 'app', dataClass: 'internal', zones: [], events: [] };
  const ctx = { contract: { v: { paths: { 'a.b': { type: 'text' } }, events: {} } }, manifest: () => manifest };
  for (const component of [{ type: 'Status', id: 'luxel-load-status' }, { type: 'Text', id: 'luxel-load', text: 'x' }]) {
    const checked = checkSurface({ surface: 's', contract: 'v', title: 'T', dataClass: 'internal', components: [component] }, ctx);
    assert.equal(checked.ok, false, JSON.stringify(component));
    assert.ok(checked.diagnostics.some((d) => d.code === 'LUXEL-E040' && /reserved id/.test(d.message)), JSON.stringify(checked.diagnostics.map((d) => d.message)));
  }
});

test('SEC-FUZZ-DIFF smoke: 50 000 inputs, no discrepancy between the reference, the gateway and the runtime', () => {
  const run = spawnSync(process.execPath, [join(FUZZ, 'diff.mjs'), '--inputs', '50000', '--workers', '2', '--seed', String(Date.now() % 100000), '--out', join(FUZZ, '.results', 'diff-smoke.json')], { encoding: 'utf8', timeout: 300_000 });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.match(run.stdout, / 0 discrepancies/);
});
