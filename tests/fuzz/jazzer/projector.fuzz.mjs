// The projector: the host fills a compiled template's slots with a state for one person. Invariant:
// whatever the (valid) state holds, the filled page has exactly the template's elements and
// attributes; no text from the state can open a tag, close an attribute or add one.
import { Finding, labJson, LAB, pkg, reader } from './common.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const { compileProjection, fillProjection } = await pkg('gateway');
const { validateDynamicState } = await pkg('protocol');
const config = labJson('luxel.config.json');
const VIEWS = ['agencies', 'secure-transfer', 'device-panel', 'transactions', 'guide'];
const compiled = VIEWS.map((viewId) => {
  const template = readFileSync(join(LAB, config.assets[`${viewId}.html`]), 'utf8');
  const map = JSON.parse(readFileSync(join(LAB, config.assets[`${viewId}.slots.json`]), 'utf8'));
  const zones = [...new Set(map.slots.map((s) => s.zone))];
  return { viewId, template, map, zones, projection: compileProjection(template, map) };
});
/** The structure of an HTML text: its tags and attribute names, in order (text and values dropped). */
const shape = (html) => [...html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z_:][-a-zA-Z0-9_:.]*(?:="[^"]*")?)*)\s*\/?>/g)].map((m) => `${m[1]}(${[...m[2].matchAll(/\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)/g)].map((a) => a[1]).join(',')})`).join(' ');

export function fuzz(data) {
  const r = reader(data);
  const view = compiled[r.int(compiled.length)];
  const zones = {};
  for (const zone of view.zones) {
    if (!r.bool()) continue;
    const slots = view.map.slots.filter((s) => s.zone === zone);
    const state = {};
    for (const s of slots) {
      if (s.escape === 'boolean' || s.attr === 'disabled') state.disabled = r.bool();
      else if (s.kind === 'rows' || s.kind === 'items') state.items = Array.from({ length: r.int(3) }, (_, i) => ({ key: `k${i}`, text: r.string(40) }));
      else if (s.path?.endsWith('.amountCents') || s.escape === 'money') state.amountCents = r.int(1e9) - 5e8;
      else state.text = r.string(80);
    }
    if (Object.keys(state).length) zones[zone] = state;
  }
  const doc = { vsa: '0.9.0', type: 'DynamicState', viewId: view.viewId, stateVersion: r.int(1000), viewToken: 'v2.k1.tpa0dx.tpa12x.iuyy70P3ASdyCzEPKTjLYQ', zones };
  const checked = validateDynamicState(doc);
  if (!checked.ok) return; // the host never fills an invalid state
  // The same state with every text replaced by "x": the same structure, harmless texts.
  const safe = JSON.parse(JSON.stringify(checked.value), (k, v) => (typeof v === 'string' && k !== 'key' && k !== 'vsa' && k !== 'type' && k !== 'viewId' && k !== 'viewToken' && k !== 'status' ? 'x' : v));
  let html;
  let reference;
  try {
    html = fillProjection(view.projection, checked.value, 'csrf-token-0123456789', 'luxel-resume');
    reference = fillProjection(view.projection, safe, 'csrf-token-0123456789', 'luxel-resume');
  } catch (error) {
    // A state the template cannot hold (a zone without that slot kind) is a refusal, not a finding.
    if (error instanceof Error && /zone|slot|item|state|status/i.test(error.message)) return;
    throw error;
  }
  const strip = (h) => h.replace(/<script type="application\/json" id="luxel-resume">[\s\S]*?<\/script>/, '');
  const resume = /<script type="application\/json" id="luxel-resume">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
  if (/<\/script|<!--/i.test(resume)) throw new Finding('the resume block can end its script element');
  const page = strip(html);
  if (/<script/i.test(page)) throw new Finding('a script element in a filled page');
  // No text of the state adds, removes or renames an element or an attribute.
  if (shape(page) !== shape(strip(reference))) throw new Finding(`the filled page's structure depends on its texts (${view.viewId})`);
}
