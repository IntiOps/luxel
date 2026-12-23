// VSA 0.10.0 (ADR-073): the reserved names of "the load again". A page whose load left values pending asks
// for them with one read event, sent from one generated action zone; a failure of it is shown in one
// generated status zone. The compiler writes the three into the manifest of every view that may have a
// pending value; nobody else may declare them, and they have exactly one shape. Nothing here is used by
// the browser runtime: it sends the event like any other.
import type { StaticManifest } from './messages.js';

/** The read event whose handler is the view's load. */
export const LOAD_EVENT = 'luxel.load';
/** The action zone that sends it (a hidden button in a document with pending zones). */
export const LOAD_ZONE = 'luxel-load';
/** The status zone that shows its failure. */
export const LOAD_STATUS_ZONE = 'luxel-load-status';
/** The kinds of zone whose value may be pending (ADR-072 decision 1). */
export const PENDING_KINDS: readonly string[] = ['text', 'money', 'collection'];

type Declarations = Pick<StaticManifest, 'zones' | 'events'>;

/** The three declarations, exactly as a manifest carries them. */
export function loadAgain(): Declarations {
  return {
    zones: [
      { zoneId: LOAD_ZONE, kind: 'action', action: { event: LOAD_EVENT, statusZone: LOAD_STATUS_ZONE } },
      { zoneId: LOAD_STATUS_ZONE, kind: 'status' },
    ],
    events: [{ event: LOAD_EVENT, fields: [], read: true }],
  } as unknown as Declarations;
}

/** Whether a view declares the reserved event (with `reservedProblem` undefined: all three, in their one shape). */
export function hasLoadAgain(manifest: Pick<StaticManifest, 'events'>): boolean {
  return manifest.events.some((event) => event.event === LOAD_EVENT);
}

/**
 * The manifest without the three declarations: what a page that holds no pending value is given, so it
 * carries nothing of them. A capability only the generated zones needed is taken out of `requires` with them.
 */
export function withoutLoadAgain<M extends Pick<StaticManifest, 'zones' | 'events' | 'requires'>>(manifest: M): M {
  if (!hasLoadAgain(manifest)) return manifest;
  const generated = loadAgain().zones;
  const zones = manifest.zones.filter((zone) => !generated.some((g) => g.zoneId === zone.zoneId));
  const unused = generated.map((g) => `zone.${g.kind}`).filter((name) => !zones.some((zone) => `zone.${zone.kind}` === name));
  return { ...manifest, requires: manifest.requires.filter((r) => !unused.includes(r.name)), zones, events: manifest.events.filter((event) => event.event !== LOAD_EVENT) };
}

/**
 * Why a manifest's use of the reserved names is not the one shape, or undefined. A manifest without any of
 * them is fine. Checked wherever a manifest is accepted (the build, the host's start, a view registered at run
 * time), so no declaration can give the reserved event another meaning.
 */
export function reservedProblem(manifest: Declarations): string | undefined {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const expected = loadAgain();
  // Called on a manifest whose grammar may not have been accepted: nothing of its shape is assumed.
  const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value.filter((entry) => typeof entry === 'object' && entry !== null) as T[]) : []);
  const allZones = list<StaticManifest['zones'][number]>(manifest.zones);
  const zones = allZones.filter((zone) => zone.zoneId === LOAD_ZONE || zone.zoneId === LOAD_STATUS_ZONE);
  const events = list<StaticManifest['events'][number]>(manifest.events).filter((event) => event.event === LOAD_EVENT);
  const named = allZones.some((zone) => {
    if (zone.zoneId === LOAD_ZONE) return false;
    const row = zone.collection?.row;
    const actions = [zone.action, zone.collection?.action, row?.change, ...list<{ event?: string; statusZone?: string }>(row?.actions)];
    return actions.some((action) => action?.event === LOAD_EVENT || action?.statusZone === LOAD_STATUS_ZONE);
  });
  if (named) return `only the zone "${LOAD_ZONE}" may send "${LOAD_EVENT}" or use "${LOAD_STATUS_ZONE}"`;
  if (!zones.length && !events.length) return undefined;
  if (!same(zones, expected.zones) || !same(events, expected.events)) return `"${LOAD_EVENT}", "${LOAD_ZONE}" and "${LOAD_STATUS_ZONE}" are reserved (VSA 0.10.0): they are declared together and in one shape`;
  return undefined;
}
