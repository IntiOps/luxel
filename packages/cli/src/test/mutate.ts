// `luxel test --mutate-bindings` (Sprint 12.3, ADR-061 §5): one bound zone taken out of a compiled
// view, before the page model is built from it.
//
// What the mutation is. The harness holds two compiled artifacts of a view: the served page (the
// compiled template with its slots filled) and the manifest. A zone is removed from both, as the
// compiler would have written them without it:
//   - the page: the zone's element (with everything in it) and the `<label>` that names it are taken
//     out of the parsed tree, and the remaining slots are numbered again, dense and in order;
//   - the manifest: the zone's declaration and its address are removed; so is every reference to it
//     (an action's status zone, an `onSuccess` transition), the field of each event that the removed
//     input filled, and each event that no remaining action can send;
//   - the state: what the server holds or sends for the zone (in the resume block, in a state read,
//     in an answer's operations) never reaches the page.
// The runtime core then resumes and drives a view that does not have the zone. A removed field's
// value is not sent (the event carries an empty value for it, as a form without that control sends
// none), a removed action cannot be pressed, a removed text, status or collection shows nothing.
//
// What it is not. It is not a rebuild from a changed source: the server is the app's build, with its
// handlers and its wire tables (an event's fields and a view's addresses keep their compiled order on
// the wire; the transport below translates). A binding whose removal the compiler itself would refuse
// (LUXEL-E062: an input no field fills) is still mutated here: the question asked is whether a test
// would notice, not whether the build would.
import type { ActionDecl, DynamicState, ErrorResponse, EventResponse, StaticManifest } from '@luxel-framework/protocol';
import type { Transport } from '@luxel-framework/runtime';
import { attribute, descendants, type PageElement } from './document.js';

type ActionLike = { event: string; statusZone?: string; busyLabel?: string; onSuccess?: ActionDecl['onSuccess'] };

/** An action without its references to the removed zone. */
function withoutZone<A extends ActionLike>(action: A, zone: string): A {
  const { statusZone, onSuccess, ...rest } = action;
  const clear = onSuccess?.clear?.filter((id) => id !== zone);
  const focus = onSuccess?.focus === zone ? undefined : onSuccess?.focus;
  const transitions = { ...(clear?.length ? { clear } : {}), ...(focus !== undefined ? { focus } : {}) };
  return { ...rest, ...(statusZone !== undefined && statusZone !== zone ? { statusZone } : {}), ...(Object.keys(transitions).length ? { onSuccess: transitions } : {}) } as A;
}

/** The manifest of the view without `zone`: what the page model is built from. */
export function manifestWithout(manifest: StaticManifest, zone: string): StaticManifest {
  const removed = manifest.zones.find((z) => z.zoneId === zone);
  if (!removed) return manifest;
  const zones = manifest.zones
    .filter((z) => z.zoneId !== zone)
    .map((z) => {
      if (z.action) return { ...z, action: withoutZone(z.action, zone) };
      if (!z.collection) return z;
      const { action, row } = z.collection;
      return {
        ...z,
        collection: {
          ...z.collection,
          ...(action ? { action: withoutZone(action, zone) } : {}),
          ...(row ? { row: { ...row, actions: row.actions.map((a) => withoutZone(a, zone)), ...(row.change ? { change: withoutZone(row.change, zone) } : {}) } } : {}),
        },
      };
    });
  // An event stays while an action of the view can still send it.
  const sent = new Set<string>();
  for (const z of zones) {
    if (z.action) sent.add(z.action.event);
    if (z.collection?.action) sent.add(z.collection.action.event);
    for (const a of z.collection?.row?.actions ?? []) sent.add(a.event);
    if (z.collection?.row?.change) sent.add(z.collection.row.change.event);
  }
  const events = manifest.events
    .filter((e) => sent.has(e.event) && e.param?.collection !== zone)
    // A field is filled by the input zone (or the row collection) of its name.
    .map((e) => ({ ...e, fields: e.fields.filter((f) => f.name !== zone) }));
  const { addresses, ...rest } = manifest;
  return { ...rest, zones, events, ...(addresses ? { addresses: addresses.filter((id) => id !== zone) } : {}) };
}

/** Takes the zone out of the parsed page (its element, its label) and numbers the remaining slots again. */
export function removeFromPage(context: PageElement, zone: string): void {
  const detach = (element: PageElement): void => {
    const siblings = (element.parentNode as { childNodes: unknown[] } | null)?.childNodes;
    const at = siblings?.indexOf(element) ?? -1;
    if (siblings && at >= 0) siblings.splice(at, 1);
  };
  const elements = descendants(context).filter((e) => attribute(e, 'data-zone') === zone && attribute(e, 'data-key') === undefined);
  const ids = new Set(elements.map((e) => attribute(e, 'id')).filter((id): id is string => id !== undefined));
  for (const label of descendants(context).filter((e) => e.tagName === 'label' && ids.has(attribute(e, 'for') ?? ''))) detach(label);
  // A sign-out form (`<Logout>`) is its button and nothing else: it goes with it.
  for (const element of elements) {
    const parent = element.parentNode as PageElement | null;
    detach(parent?.tagName === 'form' && attribute(parent, 'action') !== undefined ? parent : element);
  }
  // Slots are dense and in document order in every compiled template: so they are in this one.
  let index = 0;
  for (const element of descendants(context)) {
    const slot = element.attrs.find((a) => a.name === 'data-s');
    if (!slot) continue;
    slot.value = String(index);
    index += 1;
  }
}

/** The resume block's text without what it holds for the zone. */
export function resumeWithout(block: string, zone: string): string {
  let data: { z?: Record<string, unknown> };
  try {
    data = JSON.parse(block) as { z?: Record<string, unknown> };
  } catch {
    return block;
  }
  if (!data.z || !Object.hasOwn(data.z, zone)) return block;
  const { [zone]: _removed, ...kept } = data.z;
  const { z: _z, ...rest } = data;
  return JSON.stringify({ ...rest, ...(Object.keys(kept).length ? { z: kept } : {}) });
}

/**
 * The transport of a mutated view. The context is given the view without the zone; the server was
 * not rebuilt, so requests are encoded and answers decoded with the manifest it compiled (the wire's
 * tables), and nothing the server says about the removed zone is passed on.
 */
export function transportWithout(inner: Transport, zone: string): Transport {
  let compiled: StaticManifest | undefined;
  return {
    async fetchManifest(url, integrity, signal) {
      compiled = await inner.fetchManifest(url, integrity, signal);
      return manifestWithout(compiled, zone);
    },
    async fetchState(viewId, signal) {
      const { state, csrfToken } = await inner.fetchState(viewId, signal);
      const { [zone]: _removed, ...zones } = state.zones;
      return { state: { ...state, zones } as DynamicState, csrfToken };
    },
    async sendEvent(manifest, event, csrfToken, signal) {
      // A field the mutated view no longer fills travels empty (the encoder writes '' for it).
      const answer: EventResponse | ErrorResponse = await inner.sendEvent(compiled ?? manifest, event, csrfToken, signal);
      if (answer.type !== 'EventResponse') return answer;
      return { ...answer, delta: { ...answer.delta, ops: answer.delta.ops.filter((op) => op.zoneId !== zone) } };
    },
  };
}
