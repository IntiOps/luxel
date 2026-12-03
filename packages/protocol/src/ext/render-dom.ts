// Extension render.dom@1 (VSA-0002): the closed layout tree Luxel DOM projects
// a view into. Only the render.dom implementer reads it; the core sees an
// opaque payload (decision 6).
import type { ExtensionGrammar } from '../extension.js';
import { ID } from '../grammar.js';
import type { StaticManifest } from '../messages.js';
import { array, type Check, fail, isRecord, object, oneOf, opt, pattern, req, run } from '../schema.js';

export type DomContainerTag = 'main' | 'section' | 'header' | 'footer' | 'div' | 'p' | 'form' | 'span' | 'table' | 'thead' | 'tbody' | 'tr' | 'td' | 'th' | 'ul' | 'ol' | 'li' | 'figure';
export type DomZoneTag = 'h1' | 'h2' | 'p' | 'span' | 'strong' | 'td' | 'th' | 'li';

export interface DomNode {
  el: DomContainerTag;
  /** Space-separated class tokens ([a-z][a-z0-9_-]*), at most 8. */
  class?: string;
  children: DomChild[];
}

export interface DomZoneRef {
  zone: string;
  el?: DomZoneTag;
  class?: string;
  labelClass?: string;
  /** Actions: class of the in-flight indicator element. */
  busyClass?: string;
  /** Status zones: classes of the message element per status. */
  errorClass?: string;
  successClass?: string;
  /** Collection zones (0.4): class of each item element. */
  itemClass?: string;
}

export type DomChild = DomNode | DomZoneRef;

export interface DomLayout {
  root: DomNode;
}

export const RENDER_DOM_KEY = 'render.dom@1';

const CLASS_LIST = /^[a-z][a-z0-9_-]{0,47}( [a-z][a-z0-9_-]{0,47}){0,7}$/;
const classList = pattern(CLASS_LIST, 'class tokens ([a-z][a-z0-9_-]*, at most 8, space-separated)');
/** Elements nested in a layout (Sprint 9, ADR-044: 8 → 16; a real page nests about 9). */
export const MAX_DOM_DEPTH = 16;
const MAX_DEPTH = MAX_DOM_DEPTH;

const child =
  (depth: number): Check =>
  (value, path, errors) => {
    if (isRecord(value) && Object.hasOwn(value, 'zone')) {
      object({
        zone: req(pattern(ID, 'a zone id')),
        el: opt(oneOf(['h1', 'h2', 'p', 'span', 'strong', 'td', 'th', 'li'])),
        class: opt(classList),
        labelClass: opt(classList),
        busyClass: opt(classList),
        errorClass: opt(classList),
        successClass: opt(classList),
        itemClass: opt(classList),
      })(value, path, errors);
      return;
    }
    if (depth >= MAX_DEPTH) return fail(errors, path, `layout deeper than ${MAX_DEPTH}`);
    node(depth + 1)(value, path, errors);
  };

const node =
  (depth: number): Check =>
  (value, path, errors) =>
    object({
      // Sprint 7: tables and lists (rows of a collection, headers).
      el: req(oneOf(['main', 'section', 'header', 'footer', 'div', 'p', 'form', 'span', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'ul', 'ol', 'li', 'figure'])),
      class: opt(classList),
      children: req(array(child(depth), { max: 64 })),
    })(value, path, errors);

const layout = (manifest: StaticManifest): Check =>
  object({ root: req(node(0)) }, (value, path, errors) => {
    const zones = new Set(manifest.zones.map((z) => z.zoneId));
    const used = new Set<string>();
    const walk = (n: { zone?: string; children?: unknown[] }): void => {
      if (n.zone !== undefined) {
        if (!zones.has(n.zone)) fail(errors, path, `refers to unknown zone "${n.zone}"`);
        if (used.has(n.zone)) fail(errors, path, `zone "${n.zone}" placed twice`);
        used.add(n.zone);
        return;
      }
      for (const c of n.children ?? []) walk(c as { zone?: string; children?: unknown[] });
    };
    walk(value['root'] as { children: unknown[] });
  });

export const renderDom: ExtensionGrammar<DomLayout> = {
  key: RENDER_DOM_KEY,
  validate: (payload, manifest) => run<DomLayout>(layout(manifest), payload),
};
