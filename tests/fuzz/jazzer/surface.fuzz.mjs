// The compiler of dynamic surfaces (luxel check, ADR-017): untrusted JSON from an agent becomes a
// manifest and a projected page only when it passes the grammar and the policies. Invariant: what
// it accepts projects to a manifest that validates as VSA and holds no markup, no script and no
// event outside the contract; nothing throws on any input.
import { Finding, labJson, pkg, reader } from './common.mjs';

const { checkSurface, projectSurface } = await pkg('check');
const { validateStaticManifest } = await pkg('protocol');
const config = labJson('luxel.config.json');
const events = labJson('.luxel/events.json').views;
const manifestOf = (id) => {
  const file = config.views[id]?.manifest;
  if (!file) return undefined;
  const raw = JSON.stringify(labJson(file)).replace(/"asset:([^"]+?)(\.[a-z]+)"/g, '"/_luxel/a/$1.000000000000$2"');
  const checked = validateStaticManifest(JSON.parse(raw));
  return checked.ok ? checked.value : undefined;
};
const ctx = {
  contract: Object.fromEntries(Object.entries(events).map(([id, v]) => [id, { paths: v.paths ?? {}, events: v.events }])),
  manifest: manifestOf,
  ...(config.policies ? { policies: config.policies } : {}),
};
const base = {
  surface: 'assistant',
  contract: 'secure-transfer',
  title: 'Asistente de pagos',
  dataClass: 'confidential',
  components: [
    { type: 'Text', id: 'intro', as: 'h1', text: 'Asistente de pagos' },
    { type: 'Value', bind: 'account.balance', label: 'Saldo disponible' },
    { type: 'Field', name: 'recipient', label: 'Destinatario', maxLength: 80 },
    { type: 'Field', name: 'amount', label: 'Monto', input: 'decimal', maxLength: 16 },
    { type: 'Action', id: 'pay', event: 'transfer.submit', label: 'Autorizar', status: 'answer' },
    { type: 'Status', id: 'answer' },
  ],
};
const TYPES = ['Text', 'Value', 'Field', 'Action', 'Status', 'List', 'Html', 'Link', 'Image', '__proto__', 'constructor'];
const KEYS = ['type', 'id', 'text', 'bind', 'label', 'name', 'event', 'status', 'as', 'maxLength', 'input', 'href', 'src', 'items', 'style', 'onclick', 'html'];

export function fuzz(data) {
  const r = reader(data);
  let surface;
  if (r.bool()) {
    try {
      surface = JSON.parse(r.rest());
    } catch {
      return;
    }
  } else {
    surface = JSON.parse(JSON.stringify(base));
    for (let n = r.int(6); n > 0; n -= 1) {
      const c = surface.components[r.int(surface.components.length)] ?? {};
      const what = r.int(5);
      if (what === 0) c[KEYS[r.int(KEYS.length)]] = r.string(40);
      else if (what === 1) c.type = TYPES[r.int(TYPES.length)];
      else if (what === 2) surface.components.push({ type: TYPES[r.int(TYPES.length)], id: r.string(10), text: r.string(60) });
      else if (what === 3) surface[['title', 'dataClass', 'contract', 'surface'][r.int(4)]] = r.string(30);
      else c[KEYS[r.int(KEYS.length)]] = r.int(5000);
    }
  }
  const checked = checkSurface(surface, ctx);
  if (!checked.ok) return;
  const projected = projectSurface(checked.surface ?? surface, ctx);
  const valid = validateStaticManifest(projected.manifest);
  if (!valid.ok) throw new Finding(`an accepted surface projects to an invalid manifest: ${JSON.stringify(valid.errors.slice(0, 2))}`);
  const text = JSON.stringify(projected.manifest);
  if (/<script|javascript:|\son[a-z]+=/i.test(text)) throw new Finding('markup or script in an accepted surface');
  const allowed = new Set(Object.keys(events[surface.contract]?.events ?? {}));
  for (const e of projected.manifest.events) if (!allowed.has(e.event)) throw new Finding(`an event outside the contract: ${e.event}`);
}
