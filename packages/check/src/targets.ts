import { readExtension, type StaticManifest } from '@luxel-framework/protocol';
import type { Slot } from '@luxel-framework/protocol/ext/projection-slots';
import { type Rect, renderCanvas, type VisualLayout } from '@luxel-framework/protocol/ext/render-canvas';
import { type Diagnostic, diagnostic, type Location } from './diagnostics.js';

interface Policy {
  effect?: unknown;
  target?: unknown;
  refs?: Readonly<Record<string, unknown>>;
}

const resourceKind = (kind: unknown) => typeof kind === 'string' && kind !== 'local' && /^[a-z][a-z0-9-]{0,31}$/.test(kind);

export function checkTargetDeclarations(id: string, at: Location, subject: unknown, events: Record<string, Policy | null>, isStatic: boolean): Diagnostic[] {
  const problems: Diagnostic[] = [];
  const kind = typeof subject === 'object' && subject !== null && Object.hasOwn(subject, 'kind') ? (subject as { kind: unknown }).kind : undefined;
  const writes = Object.values(events).some((policy) => policy && policy.effect !== 'read');
  // A static form can submit with an existing session, so its writes must declare independence too.
  if ((subject === undefined && writes) || (subject !== undefined && subject !== 'none' && (isStatic || !resourceKind(kind)))) {
    problems.push(diagnostic('LUXEL-E076', at, `View "${id}" needs a subject declaration appropriate to its writes.`, "Declare subject: 'none' for selection-independent writes, or declare the subject resource kind and supply a resolver."));
  }
  for (const [event, policy] of Object.entries(events)) {
    if (!policy) continue;
    const target = policy.target;
    const ref = policy.refs?.['param'];
    if (policy.effect === 'read' ? target !== undefined :
      (subject !== undefined && target === undefined) ||
      (target !== undefined && target !== 'own' && (
        isStatic || !resourceKind(ref) || (target !== 'select' && (target !== 'subject' || ref !== kind))
      ))) {
      problems.push(diagnostic('LUXEL-E075', at, `Event "${event}" of view "${id}" has an invalid or missing write target.`, "Use target: 'own' for a selection-independent write, 'select' with a resource ref for an absolute selection, or 'subject' with a ref of the declared subject kind."));
    }
  }
  return problems;
}

interface ActivationArea {
  zoneId: string;
  box: Rect;
  cell?: number;
}

function overlappingActivationAreas(manifest: StaticManifest, layout: VisualLayout): [ActivationArea, ActivationArea] | undefined {
  const areas: ActivationArea[] = [];
  for (const zone of manifest.zones) {
    if (!Object.hasOwn(layout.slots, zone.zoneId)) continue;
    const slot = layout.slots[zone.zoneId];
    if (!slot) continue;
    if (zone.kind === 'action') areas.push({ zoneId: zone.zoneId, box: slot.box });
    if (zone.collection?.itemKind !== 'action' || !slot.grid) continue;
    const { columns, itemW, itemH, gapX, gapY } = slot.grid;
    for (let index = 0; index < zone.collection.maxItems; index += 1) {
      const x = slot.box.x + (index % columns) * (itemW + gapX);
      const y = slot.box.y + Math.floor(index / columns) * (itemH + gapY);
      areas.push({ zoneId: zone.zoneId, cell: index + 1, box: { x, y, w: itemW, h: itemH } });
    }
  }

  // Sweep from top to bottom. Before the first overlap, each x column only needs the last area it met.
  const lastAtX: (ActivationArea | undefined)[] = new Array(layout.width);
  for (const area of areas.sort((a, b) => a.box.y - b.box.y)) {
    const { x, y, w } = area.box;
    for (let column = x; column < x + w; column += 1) {
      const previous = lastAtX[column];
      if (previous && y < previous.box.y + previous.box.h) return [previous, area];
      lastAtX[column] = area;
    }
  }
  return undefined;
}

export function checkTargetDispatches(id: string, at: Location, manifest: StaticManifest, template: string, policies: Record<string, Policy | null>, domSlots?: readonly Slot[], canvasAt: (zoneId: string) => Location = () => at): Diagnostic[] {
  const problems: Diagnostic[] = [];
  const polls = new Set([...template.matchAll(/<button\b[^>]*>/g)].flatMap(([tag]) => {
    const zone = /\sdata-zone="([^"]+)"/.exec(tag)?.[1];
    return zone && /\sdata-luxel-poll=/.test(tag) ? [zone] : [];
  }));
  const statuses = new Set(manifest.zones.filter((zone) => zone.kind === 'status').map((zone) => zone.zoneId));
  const domStatuses = domSlots && new Set(domSlots.filter((slot) => slot.kind === 'status').map((slot) => slot.zone));
  // Visual Accessible and Visual Pure both paint the same Canvas slots.
  const canvas = domSlots && readExtension(manifest, renderCanvas);
  if (canvas?.ok && Object.values(policies).some((policy) => policy?.target === 'subject' && policy.effect !== 'read')) {
    const overlap = overlappingActivationAreas(manifest, canvas.value);
    if (overlap) {
      const [first, second] = overlap;
      const name = (area: ActivationArea) => `"${area.zoneId}"${area.cell === undefined ? '' : ` cell ${area.cell}`}`;
      problems.push(diagnostic('LUXEL-E077', canvasAt(second.zoneId), `Canvas layout of view "${id}": activation areas ${name(first)} and ${name(second)} overlap.`, 'Move or resize the action slots or collection grids so every activation area is disjoint.'));
    }
  }
  for (const zone of manifest.zones) {
    const dispatches = [
      ...(zone.action ? [{ action: zone.action, keyed: false, poll: polls.has(zone.zoneId) }] : []),
      ...[zone.collection?.action, ...(zone.collection?.row?.actions ?? []), zone.collection?.row?.change]
        .flatMap((action) => action ? [{ action, keyed: true, poll: false }] : []),
    ];
    for (const { action, keyed, poll } of dispatches) {
      const policy = policies[action.event];
      const target = policy?.target;
      if (poll && policy?.effect !== 'read') {
        problems.push(diagnostic('LUXEL-E075', at, `Polling action "${action.event}" of view "${id}" must be a read.`, "Poll with an effect: 'read' event that does not mutate state on the server."));
      }
      if (target !== 'subject' && target !== 'select') continue;
      const event = manifest.events.find((event) => event.event === action.event);
      if (!keyed || event?.param?.collection !== zone.zoneId) {
        problems.push(diagnostic('LUXEL-E075', at, `Action "${action.event}" of view "${id}" does not send a collection key.`, 'Use a keyed collection item action or row change.'));
      }
      if (target !== 'subject') continue;
      const status = action.statusZone;
      if (!status || !statuses.has(status)) {
        problems.push(diagnostic('LUXEL-E074', at, `Action "${action.event}" of view "${id}" needs a status zone for the stale-page refusal.`, 'Give the action a Status zone with status="…" or changeStatus="…" on a row change.'));
        continue;
      }
      if (domStatuses && !domStatuses.has(status)) {
        problems.push(diagnostic('LUXEL-E074', at, `Action "${action.event}" of view "${id}": status zone "${status}" has no DOM slot for the stale-page refusal.`, `Include <Status id="${status}" /> in the DOM projection.`));
      }
      if (canvas?.ok && !Object.hasOwn(canvas.value.slots, status)) {
        problems.push(diagnostic('LUXEL-E074', at, `Action "${action.event}" of view "${id}": status zone "${status}" has no Canvas slot for the stale-page refusal.`, `Add "${status}" to the Canvas layout's slots.`));
      }
    }
  }
  return problems;
}
