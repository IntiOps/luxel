// VSA 0.10.0 (ADR-073): the reserved names of the load again, in a manifest.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { hasLoadAgain, LOAD_EVENT, LOAD_STATUS_ZONE, LOAD_ZONE, loadAgain, reservedProblem, type StaticManifest, validateStaticManifest, withoutLoadAgain } from '../src/index.js';

const fixture = (path: string) => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'specs', 'fixtures', path), 'utf8')).message as StaticManifest;
const plain = () => fixture('valid/32-manifest-addresses-texts.json');
const full = () => fixture('valid/34-manifest-load-again.json');

test('reserved names: the one shape is accepted; a manifest without them is untouched', () => {
  assert.equal(validateStaticManifest(full()).ok, true);
  assert.equal(reservedProblem(full()), undefined);
  assert.equal(reservedProblem(plain()), undefined);
  assert.equal(hasLoadAgain(full()), true);
  assert.equal(hasLoadAgain(plain()), false);
  assert.deepEqual(loadAgain().events, [{ event: LOAD_EVENT, fields: [], read: true }]);
});

test('reserved names: any other shape is refused, and malformed input does not throw', () => {
  for (const change of [
    (m: StaticManifest) => void m.zones.pop(),
    (m: StaticManifest) => void m.events.pop(),
    (m: StaticManifest) => void delete (m.events.at(-1) as { read?: boolean }).read,
    (m: StaticManifest) => {
      (m.zones.find((z) => z.zoneId === LOAD_STATUS_ZONE) as { kind: string }).kind = 'text';
    },
    (m: StaticManifest) => {
      (m.zones.find((z) => z.zoneId === 'go') as { action: { statusZone: string } }).action.statusZone = LOAD_STATUS_ZONE;
    },
    (m: StaticManifest) => void m.zones.push({ ...(m.zones.find((z) => z.zoneId === LOAD_ZONE) as object), zoneId: 'again' } as never),
  ]) {
    const manifest = full();
    change(manifest);
    assert.equal(typeof reservedProblem(JSON.parse(JSON.stringify(manifest))), 'string');
    assert.equal(validateStaticManifest(JSON.parse(JSON.stringify(manifest))).ok, false);
  }
  for (const odd of [{}, { zones: 1, events: 'x' }, { zones: [null, 1, 'a'], events: [null] }]) assert.equal(reservedProblem(odd as never), undefined);
});

test('withoutLoadAgain: the manifest as it was before the declarations, byte for byte; capabilities only they needed leave with them', () => {
  assert.equal(JSON.stringify(withoutLoadAgain(full())), JSON.stringify(plain()));
  const untouched = plain();
  assert.equal(withoutLoadAgain(untouched), untouched);
  // A view whose only action and status zones are the generated ones.
  const bare = plain();
  bare.zones = bare.zones.filter((z) => z.kind === 'text' || z.kind === 'money');
  bare.events = [];
  bare.requires = [{ name: 'zone.text', version: '^1.0.0' }];
  const grown = { ...bare, requires: [...bare.requires, { name: 'zone.action', version: '^1.0.0' }, { name: 'zone.status', version: '^1.0.0' }], zones: [...bare.zones, ...loadAgain().zones], events: [...loadAgain().events] };
  assert.equal(JSON.stringify(withoutLoadAgain(grown)), JSON.stringify(bare));
});
