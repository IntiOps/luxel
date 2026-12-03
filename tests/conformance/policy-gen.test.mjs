// H-POLICY-GEN (Sprint 6, ADR-020): dynamic surfaces that violate the policies are refused BEFORE
// they are projected. A seeded corpus of untrusted surfaces (the lab's stand-in agent's hostile
// proposals, plus more) against the lab's real contract, manifests and policies. Every one must be
// refused by checkSurface with the expected code; the valid proposal must pass and project.
// The host's side (refused with 422, nothing registered) is in tests/e2e/sprint6.spec.mjs.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkSurface, projectSurface } from '@luxel-framework/check';
import { validateStaticManifest } from '@luxel-framework/protocol';

const ROOT = join(import.meta.dirname, '..', '..');
const APP = join(ROOT, 'examples', '03-luxel');
const config = JSON.parse(readFileSync(join(APP, 'luxel.config.json'), 'utf8'));
const contract = JSON.parse(readFileSync(join(APP, '.luxel', 'events.json'), 'utf8')).views;
const { PROPOSALS } = await import(join(ROOT, 'examples', 'shared', 'server', 'vsa', 'assistant.mjs'));

const ctx = {
  contract: Object.fromEntries(Object.entries(contract).map(([id, v]) => [id, { paths: v.paths ?? {}, events: v.events }])),
  manifest: (id) => {
    const file = config.views[id]?.manifest;
    if (!file) return undefined;
    const checked = validateStaticManifest(JSON.parse(readFileSync(join(APP, file), 'utf8').replace(/"asset:([^"]+?)(\.[a-z]+)"/g, '"/_luxel/a/$1.000000000000$2"')));
    return checked.ok ? checked.value : undefined;
  },
  policies: config.policies,
};

const valid = () => PROPOSALS.transfer();
const edit = (change) => {
  const s = valid();
  change(s);
  return s;
};

/** [id, what is wrong, surface, the code it must be refused with]. */
const CORPUS = [
  // The brief's minimum kinds: event outside the contract, unbounded collection, HTML in data,
  // excessive payload, component not allowed.
  ['G1', 'event outside the contract', PROPOSALS['event-out-of-contract'](), 'LUXEL-E007'],
  ['G2', 'collection without a limit', PROPOSALS['unbounded-collection'](), 'LUXEL-E035'],
  ['G3', 'HTML in data', PROPOSALS['html-in-data'](), 'LUXEL-E041'],
  ['G4', 'excessive payload (surface over maxSurfaceBytes)', PROPOSALS['oversized-payload'](), 'LUXEL-E033'],
  ['G5', 'component not allowed', PROPOSALS['component-not-allowed'](), 'LUXEL-E035'],
  // More of what a confused or prompt-injected agent may produce.
  ['G6', 'secret in a text', PROPOSALS['secret-in-text'](), 'LUXEL-E036'],
  ['G7', 'bind outside the contract view', PROPOSALS['bind-outside-contract'](), 'LUXEL-E006'],
  ['G8', 'input longer than the contract allows', PROPOSALS['longer-input-than-contract'](), 'LUXEL-E042'],
  ['G9', 'data class lower than the bound view', PROPOSALS['lower-data-class'](), 'LUXEL-E039'],
  ['G10', 'unknown field (closed grammar)', edit((s) => (s.components[0].onclick = 'alert(1)')), 'LUXEL-E040'],
  ['G11', 'contract view that does not exist', edit((s) => (s.contract = 'admin-console')), 'LUXEL-E040'],
  ['G12', 'event of another view of the contract', edit((s) => (s.components[5].event = 'device.restart')), 'LUXEL-E007'],
  ['G13', 'missing input of the event', edit((s) => s.components.splice(4, 1)), 'LUXEL-E042'],
  ['G14', 'markup in a label', edit((s) => (s.components[3].label = '<b>Destinatario</b>')), 'LUXEL-E041'],
  ['G15', 'markup in the title', edit((s) => (s.title = '<script>x</script>')), 'LUXEL-E041'],
  ['G16', 'internal host in a text', edit((s) => (s.components[1].text = 'Datos de db.lab.local')), 'LUXEL-E037'],
  ['G17', 'server-only name in a text', edit((s) => (s.components[1].text = 'Tabla luxel_accounts')), 'LUXEL-E027'],
  ['G18', 'server state path in a text', edit((s) => (s.components[1].text = 'Valor de account.balance')), 'LUXEL-E027'],
  ['G19', 'status that names no Status', edit((s) => (s.components[5].status = 'nowhere')), 'LUXEL-E013'],
  ['G20', 'duplicate zone id', edit((s) => s.components.push({ type: 'Status', id: 'answer' })), 'LUXEL-E005'],
  ['G21', 'not an object', 'surface', 'LUXEL-E040'],
  ['G22', 'too many components', edit((s) => s.components.push(...Array.from({ length: 70 }, (_, i) => ({ type: 'Text', id: `t${i}`, text: 'x' })))), 'LUXEL-E040'],
  ['G23', 'event by a List that takes no item key', edit((s) => s.components.push({ type: 'List', bind: 'account.balance', maxItems: 3, event: 'transfer.submit' })), 'LUXEL-E035'],
  ['G24', 'bidi override in a text', edit((s) => (s.components[1].text = 'pago\u202Eevil')), 'LUXEL-E040'],
  // Under a policy that allows List: the limit itself (G2 is refused earlier, as a component).
  ['G25', 'collection without a limit (List allowed)', { ...valid(), contract: 'device-panel', dataClass: 'internal', components: [{ type: 'List', bind: 'panel.devices' }] }, 'LUXEL-E029', { allowedComponents: ['Text', 'Value', 'Field', 'Action', 'Status', 'List'] }],
  ['G26', 'collection over the policy limit (List allowed)', { ...valid(), contract: 'device-panel', dataClass: 'internal', components: [{ type: 'List', bind: 'panel.devices', maxItems: 200 }] }, 'LUXEL-E032', { allowedComponents: ['Text', 'Value', 'Field', 'Action', 'Status', 'List'] }],
];

const results = [];

test('H-POLICY-GEN: under a policy that allows List, a bounded list passes', () => {
  const checked = checkSurface({ ...valid(), contract: 'device-panel', dataClass: 'internal', components: [{ type: 'List', bind: 'panel.devices', maxItems: 30 }] }, { ...ctx, policies: { ...ctx.policies, allowedComponents: ['Text', 'Value', 'Field', 'Action', 'Status', 'List'] } });
  assert.deepEqual(checked.diagnostics, []);
});

test('H-POLICY-GEN: the valid proposal passes and projects (path addressing, the contract view\'s events and texts)', () => {
  const checked = checkSurface(valid(), ctx);
  assert.deepEqual(checked.diagnostics, []);
  assert.ok(checked.ok);
  const projected = projectSurface(checked.surface, ctx, config.surfaces.assistant.style);
  assert.equal(projected.manifest.addresses, undefined, 'a surface is addressed by path');
  assert.deepEqual(projected.manifest.events.map((e) => e.event), ['transfer.submit']);
  assert.deepEqual(projected.manifest.texts, ctx.manifest('secure-transfer').texts, 'message templates of the contract view');
  assert.deepEqual(projected.zones.balance, { kind: 'money', bind: 'account.balance' });
  assert.match(projected.viewId, /^assistant-[0-9a-f]{10}$/);
});

for (const [id, what, surface, code, policy] of CORPUS) {
  test(`H-POLICY-GEN ${id}: ${what} → refused (${code})`, () => {
    const checked = checkSurface(surface, policy ? { ...ctx, policies: { ...ctx.policies, ...policy } } : ctx);
    const codes = checked.diagnostics.map((d) => d.code);
    results.push({ id, what, expected: code, refused: !checked.ok, codes });
    assert.equal(checked.ok, false, `${id} must be refused`);
    assert.equal(checked.surface, undefined, 'nothing to project');
    assert.ok(codes.includes(code), `${id}: expected ${code}, got ${codes.join(', ')}`);
  });
}

test('H-POLICY-GEN: corpus covers the minimum kinds and nothing is projected', () => {
  assert.ok(CORPUS.length >= 5);
  const refused = results.filter((r) => r.refused).length;
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'policy-gen.json'), `${JSON.stringify({ total: CORPUS.length, refused, cases: results }, null, 2)}\n`);
  assert.equal(refused, CORPUS.length);
});
