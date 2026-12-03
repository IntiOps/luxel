// D-mini ("Panel de dispositivos"): the texts every implementation shows (03-luxel through its
// compiled message templates, 05-htmx through its server-rendered fragments). One source,
// identical words (Sprint 6, ADR-019): the templates below are the contract's messages for Luxel
// (examples/03-luxel/server/contract.ts) and the helpers fill the same templates for 05-htmx.

export const CONNECTIVITY = { online: 'En línea', degraded: 'Degradado', offline: 'Sin conexión' };
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Message templates ({0}…{n}), shared word for word by both implementations. */
export const TEMPLATES = {
  device: '{0} · {1} · {2}',
  deviceAlerts: '{0} · {1} · {2} · {3}',
  deviceSelected: '✓ {0} · {1} · {2}',
  deviceSelectedAlerts: '✓ {0} · {1} · {2} · {3}',
  summary: '{0} dispositivos · {1} en línea · {2} degradados · {3} sin conexión · {4}',
  selected: 'Seleccionado: {0} · {1} · {2} · {3}',
  noneSelected: 'Ningún dispositivo seleccionado.',
  restarted: '{0} reiniciado: en línea, sin alertas. Referencia {1}',
};

/** @param {string} template @param {readonly string[]} args */
export const fill = (template, args) => template.replace(/\{(\d)\}/g, (_m, n) => args[Number(n)]);

/**
 * Which template and arguments show a device (Luxel sends them; 05-htmx fills them).
 * @param {import('../server/devices.mjs').Device} d @param {boolean} selected
 * @returns {[keyof typeof TEMPLATES, string[]]}
 */
export function deviceMessage(d, selected) {
  const base = [d.name, d.site, CONNECTIVITY[d.connectivity]];
  if (d.alerts) return [selected ? 'deviceSelectedAlerts' : 'deviceAlerts', [...base, plural(d.alerts, 'alerta', 'alertas')]];
  return [selected ? 'deviceSelected' : 'device', base];
}

/** @param {import('../server/devices.mjs').Panel} panel @returns {[keyof typeof TEMPLATES, string[]]} */
export function summaryMessage(panel) {
  const count = (c) => String(panel.devices.filter((d) => d.connectivity === c).length);
  const alerts = panel.devices.reduce((sum, d) => sum + d.alerts, 0);
  return ['summary', [String(panel.devices.length), count('online'), count('degraded'), count('offline'), plural(alerts, 'alerta activa', 'alertas activas')]];
}

/** @param {import('../server/devices.mjs').Panel} panel @returns {[keyof typeof TEMPLATES, string[]]} */
export function selectedMessage(panel) {
  const d = panel.devices.find((x) => x.deviceId === panel.selected);
  if (!d) return ['noneSelected', []];
  return ['selected', [d.name, d.site, CONNECTIVITY[d.connectivity], plural(d.alerts, 'alerta', 'alertas')]];
}

const text = ([key, args]) => fill(TEMPLATES[key], args);

/** @param {import('../server/devices.mjs').Device} d @param {boolean} selected */
export const deviceText = (d, selected) => text(deviceMessage(d, selected));

/** @param {import('../server/devices.mjs').Panel} panel */
export const summaryText = (panel) => text(summaryMessage(panel));

/** @param {import('../server/devices.mjs').Panel} panel */
export const selectedText = (panel) => text(selectedMessage(panel));
