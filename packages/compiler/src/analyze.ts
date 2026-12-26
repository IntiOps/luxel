// Step 2 of a view's compilation: one walk over the IR, in document order, produces everything
// the outputs need, from the same source:
//   - the VSA zones and events, and the render.dom@1 layout (the manifest);
//   - the HTML template: the structure and fixed texts already written, each hole with data an
//     element marked data-s="<index>", written exactly as the DOM renderer used to build it;
//   - the slot map (one stable index per slot, its zone, kind, state path and escaping rule);
//   - the server contract of the view (bind paths, event fields), which stays server-side.
import type { CollectionDecl, DataClass, EventDecl, InputDecl, NumberSlotDecl, RowDecl, ZoneDecl } from '@luxel-framework/protocol';
import type { DomChild, DomNode, DomZoneRef } from '@luxel-framework/protocol/ext/render-dom';
import type { ItemPart, Slot } from '@luxel-framework/protocol/ext/projection-slots';
import type { CollectionState, ItemFieldState, NumberState, NumbersState, OptionsState, ServerContract, StateLeaf, StateTree, StatusState } from './config.js';
import { closest, type Diagnostic, diagnostic, type Location } from './diagnostics.js';
import type { ComponentNode, IrNode } from './ir.js';
import { type NamedContainer, transitionName } from './view-transitions.js';
import { LOGOUT_ACTION } from '@luxel-framework/check/markup';

const ID = /^[a-z][a-z0-9-]{0,62}$/;
const FIELD_NAME = /^[a-z][a-z0-9]{0,31}$/;
const EVENT_NAME = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*){0,4}$/;
const CLASS_LIST = /^[a-z][a-z0-9_-]{0,47}( [a-z][a-z0-9_-]{0,47}){0,7}$/;
const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const CONTAINER_TAGS = ['main', 'section', 'header', 'footer', 'div', 'p', 'form', 'span', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'ul', 'ol', 'li', 'figure'];
const TEXT_TAGS = ['h1', 'h2', 'p', 'span', 'strong', 'td', 'th', 'li'];
/** Elements a row of a collection may contain (Sprint 7). */
const ROW_TAGS = ['tr', 'td', 'th', 'li', 'div', 'span', 'p'];
const LIST_TAGS = ['div', 'tbody', 'ul', 'ol'] as const;
const DATA_CLASSES: DataClass[] = ['public', 'internal', 'confidential', 'restricted'];
const KIND_ORDER = ['text', 'money', 'input', 'action', 'status', 'link', 'collection', 'number'];
/** Contract leaves shown as text, formatted by luxel-host (Sprint 7: dates and quantities too). */
const TEXT_LEAVES = ['text', 'money', 'date', 'quantity'];
const MAX_TEXT = 2048;

type WithoutIndex<T> = T extends unknown ? Omit<T, 'slot'> : never;

/** Field types → the input type of the manifest. */
const INPUT_TYPE = { text: 'text', decimal: 'money', password: 'secret', integer: 'integer', date: 'date' } as const;

/** Where a row's slot gets its value: a field of the item (and how the host formats a text). */
export interface ServerRow {
  texts: { field: string; format?: 'money' | 'date' | 'quantity' }[];
  values: string[];
  numbers: { field: string; min: number; max: number }[];
  enums: { field: string; values: string[] }[];
  /** The options path every row select shows (fill data, fixed for the page). */
  options?: string;
}
export interface ServerZone {
  kind: string;
  bind?: string;
  /** Text zones (Sprint 7): how luxel-host formats the value. */
  format?: 'money' | 'date' | 'quantity';
  /** Select inputs: the options path. */
  options?: string;
  /** Number zones: bounds; a number-list: its length. */
  min?: number;
  max?: number;
  length?: number;
  itemKey?: string;
  itemText?: string;
  /** Row collections (Sprint 7). */
  row?: ServerRow;
  /** Sprint 12.3 (C14): a collection the contract exempts from the page size, and the bound it declares. */
  page?: false;
  maxItems?: number;
}
export type InputKind = 'text' | 'decimal' | 'password' | 'integer' | 'date' | 'select';
export interface ServerColumn {
  name: string;
  input: InputKind;
  maxLength: number;
  required: boolean;
  min?: number;
  max?: number;
}
export interface ServerEventField {
  name: string;
  type: 'text' | 'rows';
  input: InputKind | 'rows';
  maxLength: number;
  required: boolean;
  min?: number;
  max?: number;
  /** Rows fields: the inputs of each row, in slot order. */
  columns?: ServerColumn[];
}
export interface ServerEvent {
  fields: ServerEventField[];
  param?: { type: 'key'; collection: string; bind: string; itemKey: string };
}

export interface ViewParts {
  viewId: string;
  title: string;
  dataClass: DataClass;
  version: string;
  trustDomain: string;
  messages?: { network?: string; unexpected?: string };
  zones: ZoneDecl[];
  events: EventDecl[];
  kinds: string[];
  domRoot: DomNode;
  template: string;
  slots: Slot[];
  /** Server-only: how zones bind to state, and what each event sends. */
  server: { zones: Record<string, ServerZone>; events: Record<string, ServerEvent> };
  /** Sprint 8: the view has an `<Action poll>` (its manifest requires refresh.poll@1). */
  polls?: boolean;
  /** Sprint 12.1 (ADR-058): the views its `<Link>`s go to; the build checks each is a route of the app (LUXEL-E059). */
  links: { to: string; at: Location }[];
  /** Sprint 12.3 (C15): its `<Logout>`s, each with the destination it names (none: the view's loginView); checked by the build (LUXEL-E066). */
  logouts: { to?: string; at: Location }[];
  transitionNames: NamedContainer[];
  /** Where each zone was declared (for locating manifest-level errors). */
  zoneAt: Map<string, Location>;
  viewAt: Location;
}

const escapeText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const escapeAttr = (value: string) => escapeText(value).replaceAll('"', '&quot;');

const attrs = (pairs: [string, string | undefined | true][]): string =>
  pairs
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${escapeAttr(v as string)}"`))
    .join('');

interface FormScope {
  fields: string[];
}
interface PendingAction {
  zoneId: string;
  event: string;
  at: Location;
  explicitFields?: string[];
  form: FormScope | null;
  status?: string;
  clear?: string[];
  focus?: string;
}

function lookup(tree: StateTree, path: string): StateLeaf | StateTree | undefined {
  let node: StateLeaf | StateTree | undefined = tree;
  for (const segment of path.split('.')) {
    if (!node || typeof (node as StateLeaf).type === 'string') return undefined;
    node = Object.hasOwn(node, segment) ? (node as StateTree)[segment] : undefined;
  }
  return node;
}

function leaves(tree: StateTree, prefix = ''): [string, StateLeaf][] {
  return Object.entries(tree).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof (value as StateLeaf).type === 'string' ? [[path, value as StateLeaf] as [string, StateLeaf]] : leaves(value as StateTree, path);
  });
}

export function analyzeView(
  viewId: string,
  nodes: IrNode[],
  contract: ServerContract,
  fallback: Location,
  diagnostics: Diagnostic[],
  defaults: { messages?: { network?: string; unexpected?: string }; translate?: (text: string, at: Location) => string; pollMs?: number; href?: (to: string) => string | undefined },
): ViewParts | null {
  const report = (code: Parameters<typeof diagnostic>[0], at: Location, message: string, suggestion: string) => diagnostics.push(diagnostic(code, at, message, suggestion));
  /** Sprint 7 (i18n): every fixed text of the view goes through here (recorded, or translated). */
  const tr = <T extends string | undefined>(text: T, at: Location): T => (text === undefined || text === '' || !defaults.translate ? text : (defaults.translate(text, at) as T));
  const roots = nodes.filter((n) => n.kind !== 'text' || n.value.trim() !== '');
  const root = roots[0];
  if (roots.length !== 1 || !root || root.kind !== 'component' || root.name !== 'View') {
    const at = root?.at ?? fallback;
    report('LUXEL-E018', at, `The default export of ${viewId}.view.tsx must return exactly one <View> (it returned ${roots.length === 0 ? 'nothing' : roots.length > 1 ? `${roots.length} nodes` : root?.kind === 'component' ? `<${root.name}>` : 'text'}).`, 'export default function View() { return <View title="..." dataClass="internal">…</View>; }');
    return null;
  }
  const viewContract = Object.hasOwn(contract, viewId) ? contract[viewId] : undefined;
  if (!viewContract) {
    report('LUXEL-E024', root.at, `The server contract declares no view "${viewId}".`, `Add "${viewId}": { state: {…}, events: [...] } to the server contract (server/contract.ts).`);
  }
  const state = viewContract?.state ?? {};
  const contractEvents = new Set(Object.keys(viewContract?.events ?? {}));

  const zones: ZoneDecl[] = [];
  const zoneAt = new Map<string, Location>();
  const kindOf = new Map<string, string>();
  const slots: Slot[] = [];
  const events = new Map<string, { decl: EventDecl; at: Location; signature: string }>();
  const pending: PendingAction[] = [];
  const links: ViewParts['links'] = [];
  const logouts: ViewParts['logouts'] = [];
  const transitionNames = new Map<string, NamedContainer>();
  let polls = false;
  const server: ViewParts['server'] = { zones: {}, events: {} };
  const fieldSpecs = new Map<string, ServerEventField>();
  /** Row collections with inputs (Sprint 7): their rows are an event field named after the zone. */
  const rowZones = new Set<string>();
  /** Events sent by the items of a collection (param = item key), resolved once all zones are known. */
  const pendingItemFields: { event: string; at: Location; collection: string; bind: string; itemKey: string; fields: string[] }[] = [];
  /** First use of each event, in document order (the order of manifest.events). */
  const eventOrder: string[] = [];
  const seenEvent = (event: string) => {
    if (!eventOrder.includes(event)) eventOrder.push(event);
  };

  const str = (node: ComponentNode, prop: string): string | undefined => {
    const value = node.props[prop];
    if (value === undefined) return undefined;
    if (typeof value !== 'string') {
      report('LUXEL-E011', node.at, `"${prop}" on <${node.name}> must be a string (got ${typeof value}).`, `Write ${prop}="...".`);
      return undefined;
    }
    return value;
  };
  const classOf = (node: ComponentNode, prop: string): string | undefined => {
    const value = str(node, prop);
    if (value !== undefined && !CLASS_LIST.test(value)) {
      report('LUXEL-E011', node.at, `${prop}="${value}" is not a valid class list.`, 'Use up to 8 space-separated tokens matching [a-z][a-z0-9_-]* (lowercase, as in your stylesheet).');
      return undefined;
    }
    return value;
  };
  const registerTransition = (node: ComponentNode, offset: number): void => {
    const value = node.props['transitionName'];
    if (value === undefined) return;
    const entry = transitionName(value, node.at);
    if (!entry) {
      report('LUXEL-E069', node.at, 'transitionName must be a CSS custom identifier that is available for View Transitions.', 'Use a CSS identifier such as "payment-card". Avoid reserved names such as "auto", "none", "match-element" and "root".');
      return;
    }
    const first = transitionNames.get(entry.name);
    if (first) {
      report('LUXEL-E069', node.at, `This transition name is already used in this view at ${first.at.file}:${first.at.line}:${first.at.column}.`, 'Use a unique transitionName for each element on a page.');
      return;
    }
    transitionNames.set(entry.name, { ...entry, offset });
  };
  const oneOf = <T extends string>(node: ComponentNode, prop: string, allowed: readonly T[]): T | undefined => {
    const value = str(node, prop);
    if (value !== undefined && !allowed.includes(value as T)) {
      report('LUXEL-E011', node.at, `${prop}="${value}" is not allowed on <${node.name}>.`, `Use one of: ${allowed.map((a) => `"${a}"`).join(', ')}.`);
      return undefined;
    }
    return value as T | undefined;
  };
  const required = (node: ComponentNode, prop: string, example: string): void => {
    if (node.props[prop] === undefined) report('LUXEL-E012', node.at, `<${node.name}> needs "${prop}".`, example);
  };

  /** Static text of a node's children; reports item fields used outside a template. */
  const staticText = (node: ComponentNode): string | undefined => {
    if (node.children.length === 0) return undefined;
    let out = '';
    for (const child of node.children) {
      if (child.kind === 'text') out += child.value;
      else if (child.kind === 'field') {
        report('LUXEL-E016', child.at, `item.${child.field} is used outside a <Collection> item template.`, 'Item fields exist only inside the function child of <Collection>.');
        return undefined;
      } else {
        report('LUXEL-E017', child.at, `<${child.name}> inside <${node.name}>: only text goes here.`, `Move <${child.name}> next to <${node.name}>, not inside it.`);
        return undefined;
      }
    }
    if (out.length > MAX_TEXT) report('LUXEL-E011', node.at, `The text of <${node.name}> is longer than ${MAX_TEXT} characters.`, 'Shorten it, or split it into several <Text>.');
    return out;
  };

  const registerZone = (zone: ZoneDecl, at: Location): boolean => {
    if (!ID.test(zone.zoneId)) {
      report('LUXEL-E011', at, `"${zone.zoneId}" is not a valid zone id.`, 'Use lowercase letters, digits and dashes, starting with a letter (e.g. "transfer-result").');
      return false;
    }
    const first = zoneAt.get(zone.zoneId);
    if (first) {
      report('LUXEL-E005', at, `The id "${zone.zoneId}" is already used at ${first.file}:${first.line}:${first.column}.`, 'Zone ids are unique in a view: rename one of them.');
      return false;
    }
    zones.push(zone);
    zoneAt.set(zone.zoneId, at);
    kindOf.set(zone.zoneId, zone.kind);
    return true;
  };

  const addEvent = (event: string, at: Location, decl: EventDecl, signature: string): void => {
    const known = events.get(event);
    if (known) {
      if (known.signature !== signature) {
        report('LUXEL-E021', at, `Event "${event}" is already sent at ${known.at.file}:${known.at.line}:${known.at.column} with a different shape (${known.signature} vs ${signature}).`, 'One event, one shape: give the second action its own event, or the same fields and parameter.');
      }
      return;
    }
    events.set(event, { decl, at, signature });
  };

  const checkEvent = (node: ComponentNode): string | undefined => {
    const event = str(node, 'event');
    if (event === undefined) {
      report('LUXEL-E012', node.at, `<${node.name}> needs "event": the server event it sends.`, 'Write <Action event="transfer.submit">…</Action>.');
      return undefined;
    }
    if (!EVENT_NAME.test(event)) {
      report('LUXEL-E011', node.at, `"${event}" is not a valid event name.`, 'Use dot-separated lowercase segments, e.g. "transfer.submit".');
      return undefined;
    }
    if (viewContract && !contractEvents.has(event)) {
      const near = closest(event, contractEvents);
      report('LUXEL-E007', node.at, `Event "${event}" is not in the server contract of view "${viewId}".`, near ? `Did you mean "${near}"? Otherwise declare "${event}" in the contract's events (server/contract.ts); defineEvent will implement it (Sprint 6).` : `Declare "${event}" in the contract's events for "${viewId}" (server/contract.ts); defineEvent will implement it (Sprint 6).`);
    }
    return event;
  };

  /** An event named by another prop (e.g. a collection's changeEvent). */
  const checkEventProp = (node: ComponentNode, prop: string): string | undefined => {
    const event = str(node, prop);
    if (event === undefined) return undefined;
    if (!EVENT_NAME.test(event)) {
      report('LUXEL-E011', node.at, `${prop}="${event}" is not a valid event name.`, 'Use dot-separated lowercase segments, e.g. "guide.line-change".');
      return undefined;
    }
    if (viewContract && !contractEvents.has(event)) report('LUXEL-E007', node.at, `Event "${event}" is not in the server contract of view "${viewId}".`, `Declare "${event}" in the contract's events for "${viewId}" (server/contract.ts).`);
    return event;
  };

  const bindPath = (node: ComponentNode): { path: string; leaf: StateLeaf } | null | undefined => {
    const path = str(node, 'bind');
    if (path === undefined) return undefined;
    const found = lookup(state, path);
    if (!found || typeof (found as StateLeaf).type !== 'string') {
      const paths = leaves(state).map(([p]) => p);
      const near = closest(path, paths);
      report(
        'LUXEL-E006',
        node.at,
        found ? `bind="${path}" names a group in the server contract, not a value.` : `bind="${path}" does not exist in the server contract of view "${viewId}".`,
        near ? `Did you mean "${near}"? Paths available: ${paths.join(', ') || '(none)'}.` : `Paths available: ${paths.join(', ') || '(none)'}. Declare new state in server/contract.ts.`,
      );
      return null;
    }
    return { path, leaf: found as StateLeaf };
  };

  /* ── walk ──────────────────────────────────────────────────────── */

  const view = root;
  const viewAt = view.at;
  const title = tr(str(view, 'title'), view.at);
  required(view, 'title', '<View title="Transferencia Segura" dataClass="confidential">');
  const dataClass = oneOf(view, 'dataClass', DATA_CLASSES);
  if (view.props['dataClass'] === undefined) {
    report('LUXEL-E012', view.at, '<View> needs "dataClass": the classification of the data it shows.', 'Write dataClass="internal" (or "public", "confidential", "restricted"). It is a security decision, so it has no default.');
  }
  const version = str(view, 'version') ?? '1.0.0';
  if (!SEMVER.test(version)) report('LUXEL-E011', view.at, `version="${version}" is not semver.`, 'Write version="1.0.0".');
  const trustDomain = str(view, 'trustDomain') ?? 'self';
  if (!ID.test(trustDomain)) report('LUXEL-E011', view.at, `trustDomain="${trustDomain}" is not a valid id.`, 'Use lowercase letters, digits and dashes (default "self").');
  const viewMessages = view.props['messages'];
  if (viewMessages !== undefined && (typeof viewMessages !== 'object' || viewMessages === null)) {
    report('LUXEL-E011', view.at, '"messages" must be an object { network?, unexpected? }.', 'Write messages={{ network: "...", unexpected: "..." }}.');
  }

  // 0.5.0: a header cell says what it heads. `as="th"` inside `as="thead"` is a column header (`scope="col"`);
  // inside `as="tbody"`, or in the item of a collection (a row repeated per item), a row header (`scope="row"`).
  // (A row is only accepted inside one of the two, so a header cell that builds has a scope; anywhere else the
  // element would be written as before.)
  const within: string[] = [];
  const scopeOf = (tag: string | undefined, item = false): string | undefined => (tag !== 'th' ? undefined : within.includes('thead') ? 'col' : item || within.includes('tbody') ? 'row' : undefined);

  const container = (node: ComponentNode, form: FormScope | null, offset: number): { dom: DomNode; html: string } => {
    const el = oneOf(node, 'as', CONTAINER_TAGS) ?? (node.name === 'View' ? 'main' : 'div');
    const cls = classOf(node, 'className');
    registerTransition(node, offset);
    const open = `<${el}${attrs([
      ['class', cls],
      ['scope', scopeOf(el)],
      ['novalidate', el === 'form' ? true : undefined],
      ['method', el === 'form' ? 'post' : undefined],
    ])}>`;
    const scope = el === 'form' ? { fields: [] } : form;
    const children: DomChild[] = [];
    let inner = '';
    within.push(el);
    for (const child of node.children) {
      const out = walk(child, scope, offset + open.length + inner.length);
      if (out) {
        children.push(out.dom);
        inner += out.html;
      }
    }
    within.pop();
    const dom: DomNode = { el: el as DomNode['el'], ...(cls ? { class: cls } : {}), children };
    return { dom, html: `${open}${inner}</${el}>` };
  };

  const slot = (s: WithoutIndex<Slot>): number => {
    const index = slots.length;
    slots.push({ slot: index, ...s } as Slot);
    return index;
  };

  const walk = (node: IrNode, form: FormScope | null, offset: number): { dom: DomChild; html: string } | null => {
    if (node.kind === 'text') {
      if (node.value.trim() === '') return null;
      report('LUXEL-E017', node.at, `Text "${node.value.trim().slice(0, 40)}" is directly inside a container.`, 'Wrap it in <Text id="..."> so it becomes a zone the renderers know.');
      return null;
    }
    if (node.kind === 'field') {
      report('LUXEL-E016', node.at, `item.${node.field} is used outside a <Collection> item template.`, 'Item fields exist only inside the function child of <Collection>.');
      return null;
    }
    switch (node.name) {
      case 'View':
        report('LUXEL-E018', node.at, '<View> can only be the root of a view.', 'Use <Stack> or <Row> for nested groups.');
        return null;
      case 'Stack':
      case 'Row':
        return container(node, form, offset);
      case 'Text':
        return text(node);
      case 'Field':
        return field(node, form);
      case 'Action':
        return action(node, form);
      case 'Link':
        return link(node);
      case 'Logout':
        return logout(node, form);
      case 'Status':
        return status(node);
      case 'Collection':
        return collection(node, form);
      case 'Select':
        return select(node, form);
      case 'Chart':
        return chart(node);
      case 'Bar':
        report('LUXEL-E015', node.at, '<Bar> is only for a row of a <Collection> item template.', 'Place it inside the row of a collection, with value={item.x} scale={item.max}.');
        return null;
      default:
        return null;
    }
  };

  const text = (node: ComponentNode): { dom: DomChild; html: string } | null => {
    const el = oneOf(node, 'as', TEXT_TAGS);
    const cls = classOf(node, 'className');
    const labelCls = classOf(node, 'labelClassName');
    const bound = bindPath(node);
    if (bound === null) return null;
    const content = tr(staticText(node), node.at);
    let zoneId = str(node, 'id');
    if (bound) {
      zoneId ??= bound.path.split('.').pop() as string;
      if (bound.leaf.type === 'collection') {
        report('LUXEL-E014', node.at, `bind="${bound.path}" is a collection; <Text> shows one value.`, `Use <Collection bind="${bound.path}" itemKey="${(bound.leaf as CollectionState).key}" maxItems={...}>.`);
        return null;
      }
      if (!TEXT_LEAVES.includes(bound.leaf.type)) {
        report('LUXEL-E014', node.at, `bind="${bound.path}" is a ${bound.leaf.type} value, not a text.`, bound.leaf.type === 'options' ? `Use <Select options="${bound.path}" …>.` : `Use <Chart> for numbers; a number shown as text is quantity() in the contract.`);
        return null;
      }
    } else if (zoneId === undefined) {
      const suggested = (content ?? 'text').toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'text';
      report('LUXEL-E009', node.at, 'Static <Text> needs an id: zone ids identify every zone in the manifest and in the page.', `Write <Text id="${/^[a-z]/.test(suggested) ? suggested : `t-${suggested}`}">.`);
      return null;
    }
    const money = bound?.leaf.type === 'money';
    if (!bound && content === undefined) {
      report('LUXEL-E012', node.at, 'Static <Text> needs its text as children.', `Write <Text id="${zoneId}">…</Text>, or bind it to state with bind="...".`);
      return null;
    }
    if (money && content !== undefined) report('LUXEL-E011', node.at, 'A money <Text> shows the server-formatted amount; it takes no children.', 'Put the visible label in label="...".');
    if (!money && node.props['label'] !== undefined) report('LUXEL-E011', node.at, '"label" is for money texts only.', 'Write the text as children.');
    const label = money ? tr(str(node, 'label'), node.at) : content;
    const zone: ZoneDecl = { zoneId: zoneId as string, kind: money ? 'money' : 'text', ...(label !== undefined ? { label } : {}) };
    if (!registerZone(zone, node.at)) return null;
    // Sprint 7: dates and quantities are text zones the host formats (money keeps its own kind).
    const format = bound && (bound.leaf.type === 'date' || bound.leaf.type === 'quantity') ? bound.leaf.type : undefined;
    if (bound) server.zones[zone.zoneId] = { kind: zone.kind, bind: bound.path, ...(format ? { format } : {}) };
    const ref: DomZoneRef = { zone: zone.zoneId, ...(el ? { el: el as NonNullable<DomZoneRef['el']> } : {}), ...(cls ? { class: cls } : {}), ...(labelCls ? { labelClass: labelCls } : {}) };
    if (money) {
      const index = slot({ zone: zone.zoneId, kind: 'text', path: `${zone.zoneId}.text`, escape: 'text' });
      const labelHtml = label ? `<span${attrs([['class', labelCls]])}>${escapeText(label)}</span>` : '';
      return { dom: ref, html: `${labelHtml}<output${attrs([['class', cls], ['data-zone', zone.zoneId], ['data-s', String(index)]])}></output>` };
    }
    const tag = el ?? 'p';
    if (bound) {
      const index = slot({ zone: zone.zoneId, kind: 'text', path: `${zone.zoneId}.text`, escape: 'text' });
      return { dom: ref, html: `<${tag}${attrs([['class', cls], ['scope', scopeOf(tag)], ['data-zone', zone.zoneId], ['data-s', String(index)]])}>${escapeText(label ?? '')}</${tag}>` };
    }
    return { dom: ref, html: `<${tag}${attrs([['class', cls], ['scope', scopeOf(tag)], ['data-zone', zone.zoneId]])}>${escapeText(label ?? '')}</${tag}>` };
  };

  /**
   * Sprint 12.1 (ADR-058): `<a href="<view id>">` with a static label, a static text zone. The address is
   * the target view's id relative to the current page, so it keeps the variant (/dom/x → /dom/<to>) and
   * can hold no scheme, host, path or query; the build checks the id is a route of the app (LUXEL-E059).
   * Sprint 12.3 (C5): `to` is still a view id and nothing else; when the linking view or the target has
   * a path, the address written is the target's address in the route table (an absolute path fixed at
   * build, `defaults.href`), because a relative one would be wrong on a nested path.
   * The render.dom@1 layout records the zone as a span: links exist in compiled templates only, never in
   * a page built from a manifest (the dynamic module, agents' surfaces).
   */
  const link = (node: ComponentNode): { dom: DomChild; html: string } | null => {
    required(node, 'to', '<Link to="orders">Orders</Link>');
    const to = str(node, 'to');
    const cls = classOf(node, 'className');
    const content = tr(staticText(node), node.at);
    if (to === undefined) return null;
    if (!ID.test(to)) {
      report('LUXEL-E011', node.at, `to="${to}" is not a view id.`, 'A link goes to a view (or page) of this app, by its id in luxel.config: lowercase letters, digits and dashes, starting with a letter. Other sites are not linked from a view.');
      return null;
    }
    if (content === undefined || content.trim() === '') {
      report('LUXEL-E012', node.at, '<Link> needs its text as children.', `Write <Link to="${to}">…</Link>.`);
      return null;
    }
    const zoneId = str(node, 'id') ?? `link-${to}`;
    const zone: ZoneDecl = { zoneId, kind: 'text', label: content };
    if (!registerZone(zone, node.at)) return null;
    links.push({ to, at: node.at });
    const ref: DomZoneRef = { zone: zoneId, el: 'span', ...(cls ? { class: cls } : {}) };
    return { dom: ref, html: `<a${attrs([['class', cls], ['data-zone', zoneId], ['href', defaults.href?.(to) ?? to]])}>${escapeText(content)}</a>` };
  };

  /**
   * Sprint 12.3 (C15): `<form method="post" action="/_luxel/logout">` with one submit button, a static
   * text zone. The browser submits it on its own (no runtime needed); the address is the framework's
   * sign-out route, a constant: the form holds no field, no token and nothing of the session, so the
   * template stays public. Where the browser goes afterwards is fixed by the build and kept on the
   * server (`logouts`, checked against the app's routes: LUXEL-E066). Like a link, it exists in
   * compiled templates only; the render.dom@1 layout records its zone as a span.
   */
  const logout = (node: ComponentNode, form: FormScope | null): { dom: DomChild; html: string } | null => {
    const to = str(node, 'to');
    const cls = classOf(node, 'className');
    const content = tr(staticText(node), node.at);
    if (to !== undefined && !ID.test(to)) {
      report('LUXEL-E011', node.at, `to="${to}" is not a view id.`, 'After signing out the browser goes to a view (or page) of this app, by its id in luxel.config: lowercase letters, digits and dashes, starting with a letter.');
      return null;
    }
    if (content === undefined || content.trim() === '') {
      report('LUXEL-E012', node.at, '<Logout> needs its text as children.', 'Write <Logout>Sign out</Logout>.');
      return null;
    }
    if (form) {
      report('LUXEL-E066', node.at, '<Logout> is inside a form (as="form").', '<Logout> is a form of its own, and a form cannot hold another: move it out of the form.');
      return null;
    }
    const zoneId = str(node, 'id') ?? 'logout';
    const zone: ZoneDecl = { zoneId, kind: 'text', label: content };
    if (!registerZone(zone, node.at)) return null;
    logouts.push({ ...(to !== undefined ? { to } : {}), at: node.at });
    const ref: DomZoneRef = { zone: zoneId, el: 'span', ...(cls ? { class: cls } : {}) };
    return { dom: ref, html: `<form${attrs([['method', 'post'], ['action', LOGOUT_ACTION]])}><button${attrs([['class', cls], ['type', 'submit'], ['data-zone', zoneId]])}>${escapeText(content)}</button></form>` };
  };

  const field = (node: ComponentNode, form: FormScope | null): { dom: DomChild; html: string } | null => {
    required(node, 'name', '<Field name="amount" label="Monto" type="decimal" />');
    required(node, 'label', '<Field name="amount" label="Monto" />');
    const name = str(node, 'name');
    const label = tr(str(node, 'label'), node.at);
    if (name === undefined || label === undefined) return null;
    if (!FIELD_NAME.test(name)) {
      report('LUXEL-E011', node.at, `name="${name}" is not a valid field name.`, 'Use lowercase letters and digits, starting with a letter (it is both the zone id and the event field).');
      return null;
    }
    const type = oneOf(node, 'type', ['text', 'decimal', 'password', 'integer', 'date'] as const) ?? 'text';
    const bounds = integerBounds(node, type);
    const autocomplete = oneOf(node, 'autoComplete', ['off', 'username', 'current-password'] as const);
    const placeholder = tr(str(node, 'placeholder'), node.at);
    const maxValue = node.props['maxLength'];
    let maxLength = 512;
    if (maxValue !== undefined) {
      if (typeof maxValue !== 'number' || !Number.isInteger(maxValue) || maxValue < 1 || maxValue > 512) report('LUXEL-E011', node.at, 'maxLength must be an integer from 1 to 512.', 'Write maxLength={80}.');
      else maxLength = maxValue;
    }
    const requiredValue = node.props['required'];
    if (requiredValue !== undefined && typeof requiredValue !== 'boolean') report('LUXEL-E011', node.at, '"required" must be a boolean.', 'Write required, or required={false}.');
    const cls = classOf(node, 'className');
    const labelCls = classOf(node, 'labelClassName');
    if (type === 'date') maxLength = 10;
    const inputType = INPUT_TYPE[type];
    const input: InputDecl = {
      inputType,
      maxLength,
      required: requiredValue === true,
      ...(autocomplete ? { autocomplete } : {}),
      ...(placeholder !== undefined ? { placeholder } : {}),
      ...bounds,
    };
    const zone: ZoneDecl = { zoneId: name, kind: 'input', label, input };
    if (!registerZone(zone, node.at)) return null;
    form?.fields.push(name);
    fieldSpecs.set(name, { name, type: 'text', input: type, maxLength, required: input.required, ...bounds });
    const id = `${viewId}-${name}`;
    // Sprint 11 (the pilot application gap): the same slot writes the input's current value (never a password's).
    const index = slot({ zone: name, kind: 'attr', attr: 'disabled', path: `${name}.disabled`, escape: 'boolean', ...(inputType === 'secret' ? {} : { value: true as const }) });
    const html =
      `<label${attrs([['class', labelCls], ['for', id]])}>${escapeText(label)}</label>` +
      `<input${attrs([
        ['class', cls],
        ['id', id],
        ['name', name],
        ['type', inputType === 'secret' ? 'password' : inputType === 'date' ? 'date' : 'text'],
        ['inputmode', inputType === 'money' ? 'decimal' : inputType === 'integer' ? 'numeric' : undefined],
        ['autocomplete', autocomplete ?? 'off'],
        ['maxlength', String(maxLength)],
        ['placeholder', placeholder],
        ['data-zone', name],
        ['data-s', String(index)],
      ])}>`;
    return { dom: { zone: name, ...(cls ? { class: cls } : {}), ...(labelCls ? { labelClass: labelCls } : {}) }, html };
  };

  const transitions = (node: ComponentNode): { clear?: string[]; focus?: string } | undefined => {
    const value = node.props['onSuccess'];
    if (value === undefined) return undefined;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      report('LUXEL-E011', node.at, 'onSuccess must be an object { clear?, focus? }.', 'Write onSuccess={{ clear: ["amount"] }}.');
      return undefined;
    }
    const out: { clear?: string[]; focus?: string } = {};
    for (const key of Object.keys(value)) {
      if (key !== 'clear' && key !== 'focus') report('LUXEL-E011', node.at, `onSuccess has no "${key}".`, 'onSuccess takes clear (field names) and focus (a field name or an action id): presentation only.');
    }
    const { clear, focus } = value as { clear?: unknown; focus?: unknown };
    if (clear !== undefined) {
      if (!Array.isArray(clear) || clear.length === 0 || clear.some((c) => typeof c !== 'string')) report('LUXEL-E011', node.at, 'onSuccess.clear must be a non-empty list of field names.', 'Write clear: ["recipient", "amount"].');
      else out.clear = clear as string[];
    }
    if (focus !== undefined) {
      if (typeof focus !== 'string') report('LUXEL-E011', node.at, 'onSuccess.focus must be a field name or an action id.', 'Write focus: "amount".');
      else out.focus = focus;
    }
    return out.clear || out.focus ? out : undefined;
  };

  const action = (node: ComponentNode, form: FormScope | null): { dom: DomChild; html: string } | null => {
    if (node.props['param'] !== undefined) {
      report('LUXEL-E015', node.at, '"param" is only for an <Action> inside a <Collection> item template.', 'Outside a collection, an action sends the fields of its form; remove param.');
    }
    const id = str(node, 'id');
    if (id === undefined) {
      report('LUXEL-E009', node.at, '<Action> needs an id (its zone id).', 'Write <Action id="authorize" event="...">.');
      return null;
    }
    const event = checkEvent(node);
    const label = tr(staticText(node), node.at);
    if (label === undefined) report('LUXEL-E012', node.at, '<Action> needs its label as children.', `Write <Action id="${id}" event="...">Autorizar</Action>.`);
    const status = str(node, 'status');
    const busyLabel = tr(str(node, 'busyLabel'), node.at);
    if (busyLabel !== undefined && busyLabel.length > 64) report('LUXEL-E011', node.at, 'busyLabel is longer than 64 characters.', 'Shorten it (e.g. "Autorizando…").');
    const onSuccess = transitions(node);
    const fieldsProp = node.props['fields'];
    let explicitFields: string[] | undefined;
    if (fieldsProp !== undefined) {
      if (!Array.isArray(fieldsProp) || fieldsProp.some((f) => typeof f !== 'string')) report('LUXEL-E011', node.at, '"fields" must be a list of field names.', 'Write fields={["recipient", "amount"]}.');
      else explicitFields = fieldsProp as string[];
    }
    const cls = classOf(node, 'className');
    const busyCls = classOf(node, 'busyClassName');
    // Sprint 8 (Scenario B): `poll` makes this the view's refresh: a hidden button the `poll` module
    // presses every `pollMs` (luxel.config), sending this event like any other.
    const poll = node.props['poll'];
    if (poll !== undefined && poll !== true) report('LUXEL-E011', node.at, '"poll" is a flag.', 'Write <Action id="refresh" event="..." poll>.');
    if (poll === true && defaults.pollMs === undefined) report('LUXEL-E011', node.at, `<Action poll> needs views.${viewId}.pollMs in luxel.config.`, `Add pollMs: 5000 to views.${viewId}.`);
    if (poll === true && (status !== undefined || form)) report('LUXEL-E011', node.at, 'A polling action has no status zone and is not part of a form.', 'Remove status="..." and move it out of the form.');
    if (poll === true && polls) report('LUXEL-E011', node.at, 'A view has at most one polling action.', 'Remove "poll" from the other action.');
    if (event === undefined || label === undefined) return null;
    const zone: ZoneDecl = {
      zoneId: id,
      kind: 'action',
      label,
      action: { event, ...(status !== undefined ? { statusZone: status } : {}), ...(busyLabel !== undefined ? { busyLabel } : {}), ...(onSuccess ? { onSuccess } : {}) },
    };
    if (!registerZone(zone, node.at)) return null;
    seenEvent(event);
    pending.push({ zoneId: id, event, at: node.at, form, ...(explicitFields ? { explicitFields } : {}), ...(status !== undefined ? { status } : {}), ...(onSuccess?.clear ? { clear: onSuccess.clear } : {}), ...(onSuccess?.focus ? { focus: onSuccess.focus } : {}) });
    const index = slot({ zone: id, kind: 'attr', attr: 'disabled', path: `${id}.disabled`, escape: 'boolean' });
    const polling = poll === true && defaults.pollMs !== undefined;
    if (polling) polls = true;
    const html = `<button${attrs([['class', cls], ['type', form ? 'submit' : 'button'], ['data-zone', id], ['data-s', String(index)], ['aria-busy', 'false'], ...(polling ? ([['hidden', true], ['data-luxel-poll', String(defaults.pollMs)]] as [string, string | true][]) : [])])}>${escapeText(label)}</button>`;
    return { dom: { zone: id, ...(cls ? { class: cls } : {}), ...(busyCls ? { busyClass: busyCls } : {}) }, html };
  };

  const status = (node: ComponentNode): { dom: DomChild; html: string } | null => {
    const id = str(node, 'id');
    if (id === undefined) {
      report('LUXEL-E009', node.at, '<Status> needs an id: actions name it in status="...".', 'Write <Status id="result" />.');
      return null;
    }
    const cls = classOf(node, 'className');
    const errorCls = classOf(node, 'errorClassName');
    const successCls = classOf(node, 'successClassName');
    if (!registerZone({ zoneId: id, kind: 'status' }, node.at)) return null;
    const index = slot({ zone: id, kind: 'status', path: `${id}.status`, escape: 'text', message: { el: 'p', ...(errorCls ? { error: errorCls } : {}), ...(successCls ? { success: successCls } : {}) } });
    return {
      dom: { zone: id, ...(cls ? { class: cls } : {}), ...(errorCls ? { errorClass: errorCls } : {}), ...(successCls ? { successClass: successCls } : {}) },
      html: `<div${attrs([['class', cls], ['aria-live', 'polite'], ['data-zone', id], ['data-s', String(index)]])}></div>`,
    };
  };

  /** integer inputs: `min`/`max` (Sprint 7); any other type takes none. */
  const integerBounds = (node: ComponentNode, type: string): { min?: number; max?: number } => {
    const out: { min?: number; max?: number } = {};
    for (const key of ['min', 'max'] as const) {
      const value = node.props[key];
      if (value === undefined) continue;
      if (type !== 'integer') report('LUXEL-E011', node.at, `"${key}" is only for type="integer".`, 'Remove it, or write type="integer".');
      else if (typeof value !== 'number' || !Number.isSafeInteger(value)) report('LUXEL-E011', node.at, `${key} must be a safe integer.`, `Write ${key}={1}.`);
      else out[key] = value;
    }
    if (out.min !== undefined && out.max !== undefined && out.min > out.max) report('LUXEL-E011', node.at, 'min is greater than max.', 'Swap them.');
    return out;
  };

  const optionsPath = (node: ComponentNode): { path: string; leaf: OptionsState } | undefined => {
    const path = str(node, 'options');
    if (path === undefined) {
      report('LUXEL-E012', node.at, '<Select> needs "options": the options() path of the contract whose list it shows.', 'Write options="guide.agencies".');
      return undefined;
    }
    const found = lookup(state, path);
    if ((found as StateLeaf | undefined)?.type !== 'options') {
      report('LUXEL-E006', node.at, `options="${path}" is not an options() path of view "${viewId}".`, 'Declare it in server/contract.ts with options({ max: … }).');
      return undefined;
    }
    return { path, leaf: found as OptionsState };
  };

  /** A select outside a collection (Sprint 7): an input zone whose options the server sends. */
  const select = (node: ComponentNode, form: FormScope | null): { dom: DomChild; html: string } | null => {
    required(node, 'name', '<Select name="agency" label="Agencia" options="guide.agencies" />');
    required(node, 'label', '<Select name="agency" label="Agencia" options="guide.agencies" />');
    const name = str(node, 'name');
    const label = tr(str(node, 'label'), node.at);
    const opts = optionsPath(node);
    if (name === undefined || label === undefined || !opts) return null;
    if (!FIELD_NAME.test(name)) {
      report('LUXEL-E011', node.at, `name="${name}" is not a valid field name.`, 'Use lowercase letters and digits, starting with a letter.');
      return null;
    }
    const requiredValue = node.props['required'] === true;
    const cls = classOf(node, 'className');
    const labelCls = classOf(node, 'labelClassName');
    const input: InputDecl = { inputType: 'select', maxLength: 32, required: requiredValue, maxOptions: opts.leaf.max };
    if (!registerZone({ zoneId: name, kind: 'input', label, input }, node.at)) return null;
    form?.fields.push(name);
    fieldSpecs.set(name, { name, type: 'text', input: 'select', maxLength: 32, required: requiredValue });
    server.zones[name] = { kind: 'input', options: opts.path };
    const id = `${viewId}-${name}`;
    const index = slot({ zone: name, kind: 'select', path: `${name}.value` });
    const html =
      `<label${attrs([['class', labelCls], ['for', id]])}>${escapeText(label)}</label>` +
      `<select${attrs([['class', cls], ['id', id], ['name', name], ['data-zone', name], ['data-s', String(index)]])}></select>`;
    return { dom: { zone: name, ...(cls ? { class: cls } : {}), ...(labelCls ? { labelClass: labelCls } : {}) }, html };
  };

  const numberLeaf = (node: ComponentNode, prop: string, type: 'number' | 'numbers'): { path: string; leaf: NumberState | NumbersState } | undefined => {
    const path = str(node, prop);
    if (path === undefined) {
      report('LUXEL-E012', node.at, `<${node.name}> needs "${prop}".`, `Write ${prop}="…", a ${type}() path of the contract.`);
      return undefined;
    }
    const found = lookup(state, path) as StateLeaf | undefined;
    if (found?.type !== type) {
      report('LUXEL-E006', node.at, `${prop}="${path}" is not a ${type}() path of view "${viewId}".`, `Declare it in server/contract.ts with ${type}({ … }).`);
      return undefined;
    }
    return { path, leaf: found as NumberState | NumbersState };
  };

  /**
   * A column chart (Sprint 7): two number zones, one fixed SVG template. The scale is the viewBox
   * height (a number slot); each column's height is a value of the number-list. The browser's SVG
   * engine scales; the stylesheet flips the drawing so columns grow upwards. No arithmetic anywhere
   * in the browser: the columns' x positions are written by the compiler, the values by the server.
   */
  const chart = (node: ComponentNode): { dom: DomChild; html: string } | null => {
    const scale = numberLeaf(node, 'scale', 'number');
    const columns = numberLeaf(node, 'columns', 'numbers');
    const label = tr(str(node, 'label'), node.at);
    if (label === undefined) report('LUXEL-E012', node.at, '<Chart> needs "label": its accessible name.', 'Write label="Cobranza mensual".');
    const cls = classOf(node, 'className');
    const colCls = classOf(node, 'columnClassName');
    if (!scale || !columns || label === undefined) return null;
    const length = (columns.leaf as NumbersState).length;
    const scaleId = scale.path.split('.').pop() as string;
    const colsId = columns.path.split('.').pop() as string;
    const pre = `0 0 ${length} `;
    const scaleZone: ZoneDecl = { zoneId: scaleId, kind: 'number', label, number: { min: scale.leaf.min, max: scale.leaf.max, attr: 'viewBox', pre } };
    const colsZone: ZoneDecl = { zoneId: colsId, kind: 'number', number: { min: columns.leaf.min, max: columns.leaf.max, attr: 'height', list: length } };
    if (!registerZone(scaleZone, node.at) || !registerZone(colsZone, node.at)) return null;
    server.zones[scaleId] = { kind: 'number', bind: scale.path, min: scale.leaf.min, max: scale.leaf.max };
    server.zones[colsId] = { kind: 'number', bind: columns.path, min: columns.leaf.min, max: columns.leaf.max, length };
    const scaleSlot = slot({ zone: scaleId, kind: 'number', path: `${scaleId}.number`, attr: 'viewBox', pre });
    const children = Array.from({ length }, (_, i): [string, string] => [`<rect${attrs([['class', colCls], ['x', `${i}.1`], ['width', '0.8']])} height="`, '"></rect>']);
    const colsSlot = slot({ zone: colsId, kind: 'numbers', path: `${colsId}.number`, children });
    return {
      dom: { zone: scaleId, ...(cls ? { class: cls } : {}) },
      html:
        `<svg${attrs([['class', cls], ['preserveAspectRatio', 'none'], ['role', 'img'], ['aria-label', label], ['data-zone', scaleId], ['data-s', String(scaleSlot)]])}>` +
        `<g${attrs([['data-zone', colsId], ['data-s', String(colsSlot)]])}></g></svg>`,
    };
  };

  /** A field of the collection's item, of one of the given contract types. */
  const itemFieldOf = (leaf: CollectionState, at: Location, field: string, types: readonly string[], what: string): ItemFieldState | null => {
    const spec = Object.hasOwn(leaf.fields, field) ? leaf.fields[field] : field === leaf.key ? ({ type: 'text' } as ItemFieldState) : undefined;
    if (!spec) {
      report('LUXEL-E015', at, `item.${field} is not a field of the collection in the server contract.`, `Fields available: ${Object.keys(leaf.fields).join(', ') || '(none)'}.`);
      return null;
    }
    if (!types.includes(spec.type)) {
      report('LUXEL-E015', at, `item.${field} is a ${spec.type} field; ${what} needs ${types.join(' or ')}.`, 'Use a field of the right type, or change it in server/contract.ts.');
      return null;
    }
    return spec;
  };
  const fieldName = (value: unknown): string | undefined => (value as Record<symbol, string> | undefined)?.[Symbol.for('luxel.item-field')];

  /**
   * Sprint 7: an item template compiled to static parts and typed holes. A plain item is one
   * <Action> or one <Text>; a row is a <Stack>/<Row> of cells with item texts, inputs, selects,
   * bars and actions. Each slot element is marked data-f="<kind><index>" for the runtime.
   */
  const compileItem = (item: ComponentNode, leaf: CollectionState, zoneId: string, change: { event: string; status?: string } | undefined) => {
    const parts: ItemPart[] = [];
    const emit = (piece: ItemPart) => {
      const last = parts[parts.length - 1];
      if (typeof piece === 'string' && typeof last === 'string') parts[parts.length - 1] = last + piece;
      else parts.push(piece);
    };
    const row: RowDecl = { texts: 0, inputs: [], numbers: [], enums: [], actions: [] };
    const rowServer: ServerRow = { texts: [], values: [], numbers: [], enums: [] };
    const columns: ServerColumn[] = [];
    const actions: { event: string; at: Location; status?: string; busyLabel?: string; fields?: string[] }[] = [];
    let ok = true;
    const fail = () => {
      ok = false;
    };
    const textOf = (node: ComponentNode): { field?: string; fixed?: string } | null => {
      const kids = node.children.filter((c) => c.kind !== 'text' || c.value.trim() !== '');
      if (kids.length === 1 && kids[0]?.kind === 'field') return { field: kids[0].field };
      if (kids.every((k) => k.kind === 'text')) return { fixed: tr(kids.map((k) => (k as { value: string }).value).join(''), node.at) };
      report('LUXEL-E015', node.at, 'A cell shows one item field, or fixed text, not a mix.', 'Compose longer texts on the server: one field per cell.');
      return null;
    };
    const textHole = (node: ComponentNode, field: string): ItemPart | null => {
      const spec = itemFieldOf(leaf, node.at, field, TEXT_LEAVES, 'a text');
      if (!spec) return null;
      const i = row.texts;
      row.texts += 1;
      rowServer.texts.push({ field, ...(spec.type === 'money' || spec.type === 'date' || spec.type === 'quantity' ? { format: spec.type } : {}) });
      return { h: 'text', i };
    };
    const open = (tag: string, pairs: [string, string | undefined | true][], marks: string[]) => `<${tag}${attrs(pairs)}${marks.length ? ` data-f="${marks.join(' ')}"` : ''}`;

    const plain = item.name === 'Action' || item.name === 'Text';
    const walkItem = (node: IrNode, root: boolean): void => {
      if (node.kind !== 'component') {
        if (node.kind === 'text' && node.value.trim() === '') return;
        report('LUXEL-E015', node.at, 'Text in a row goes inside a <Text> cell.', 'Wrap it in <Text as="td">…</Text>.');fail(); return; 
      }
      const rootAttrs: [string, string | undefined | true][] = root ? [['data-zone', zoneId]] : [];
      switch (node.name) {
        case 'Stack':
        case 'Row': {
          if (node.props['transitionName'] !== undefined) {
            report('LUXEL-E069', node.at, 'An item template can repeat a container with the same transitionName.', 'Place transitionName on a container outside the item template.');
          }
          const tag = oneOf(node, 'as', ROW_TAGS) ?? 'div';
          emit(`<${tag}${attrs([['class', classOf(node, 'className')], ['scope', scopeOf(tag, true)], ...rootAttrs])}`);
          if (root) {
            emit(' data-key="');
            emit({ h: 'key' });
            emit('"');
          }
          emit('>');
          for (const child of node.children) walkItem(child, false);
          emit(`</${tag}>`);
          return;
        }
        case 'Text': {
          const tag = oneOf(node, 'as', TEXT_TAGS) ?? (plain ? 'p' : 'span');
          const text = textOf(node);
          if (!text) { fail(); return; }
          const stateField = fieldName(node.props['state']);
          const classes = node.props['stateClasses'] as Record<string, unknown> | undefined;
          const marks: string[] = [];
          let enumPart: ItemPart | null = null;
          if (stateField !== undefined || classes !== undefined) {
            const spec = stateField === undefined ? null : itemFieldOf(leaf, node.at, stateField, ['status'], 'state');
            const values = (spec as StatusState | null)?.values ?? [];
            const list = values.map((v) => (classes && typeof classes[v] === 'string' && CLASS_LIST.test(classes[v] as string) ? (classes[v] as string) : null));
            if (!spec || !classes || list.some((c) => c === null) || Object.keys(classes).some((k) => !values.includes(k))) {
              report('LUXEL-E015', node.at, 'state={item.x} needs stateClasses with one class list per state the contract declares for x, and nothing else.', `States: ${values.join(', ') || '(none)'}.`);fail(); return; 
            }
            if (node.props['className'] !== undefined) {
              report('LUXEL-E015', node.at, 'With state, the class list comes from stateClasses: remove className.', 'Write the base classes in each stateClasses entry.');fail(); return; 
            }
            const i = row.enums.length;
            row.enums.push({ attr: 'class', values: list as string[] });
            rowServer.enums.push({ field: stateField as string, values: [...values] });
            marks.push(`e${i}`);
            enumPart = { h: 'enum', i, values: list as string[] };
          }
          let hole: ItemPart | null = null;
          if (text.field !== undefined) {
            hole = textHole(node, text.field);
            if (!hole) { fail(); return; }
            marks.push(`t${(hole as { i: number }).i}`);
          }
          emit(open(tag, [['class', enumPart ? undefined : classOf(node, 'className')], ['scope', scopeOf(tag, true)], ...rootAttrs], plain ? [] : marks));
          if (enumPart) {
            emit(' class="');
            emit(enumPart);
            emit('"');
          }
          if (root) {
            // A plain item keeps the Sprint 6 markup, its slot mark before its key.
            emit(plain ? ' data-f="t0" data-key="' : ' data-key="');
            emit({ h: 'key' });
            emit('">');
          } else emit('>');
          if (hole) emit(hole);
          else emit(escapeText(text.fixed ?? ''));
          emit(`</${tag}>`);
          return;
        }
        case 'Action': {
          const event = checkEvent(node);
          if (node.props['param'] !== undefined && ![leaf.key, 'key'].includes(fieldName(node.props['param']) ?? '')) {
            report('LUXEL-E015', node.at, `param must be the item key (item.${leaf.key}).`, `Write param={item.${leaf.key}}.`);fail(); return; 
          }
          for (const prop of ['id', 'onSuccess', 'busyClassName']) {
            if (node.props[prop] !== undefined) {
              report('LUXEL-E015', node.at, `"${prop}" is not allowed in an item template.`, 'Items share the collection zone: no id, no onSuccess.');fail(); return; 
            }
          }
          const fieldsProp = node.props['fields'];
          const fields = Array.isArray(fieldsProp) && fieldsProp.every((f) => typeof f === 'string') ? (fieldsProp as string[]) : undefined;
          if (fieldsProp !== undefined && !fields) report('LUXEL-E011', node.at, '"fields" must be a list of field names.', 'Write fields={["q"]}.');
          const status = str(node, 'status');
          const busyLabel = tr(str(node, 'busyLabel'), node.at);
          if (!event) { fail(); return; }
          const text = plain ? textOf(node) : textOf(node);
          if (!text || (plain && text.field === undefined)) {
            report('LUXEL-E015', node.at, plain ? 'A plain item shows exactly one item field as its text.' : 'A row action shows fixed text or one item field.', 'Write {item.label} (plain items) or the label (row actions).');fail(); return; 
          }
          const i = actions.length;
          actions.push({ event, at: node.at, ...(status !== undefined ? { status } : {}), ...(busyLabel !== undefined ? { busyLabel } : {}), ...(fields ? { fields } : {}) });
          const cls = classOf(node, 'className');
          if (plain) {
            emit(`<button${attrs([['class', cls], ['type', 'button'], ...rootAttrs])} data-f="t0" data-key="`);
            emit({ h: 'key' });
            emit('"');
            emit({ h: 'disabled' });
            emit('>');
            const hole = textHole(node, text.field as string);
            if (!hole) { fail(); return; }
            emit(hole);
            emit('</button>');
            return;
          }
          // Sprint 10 (found by H-DX-AGENT): a row action whose label is an item field carries its
          // text slot mark (data-f="t<i>") like any other text of the row. Without it the server's
          // fill showed the label, but a row cloned from the template (a new page) stayed blank and
          // a changed label (Activate → Deactivate) never reached the page.
          const hole = text.field !== undefined ? textHole(node, text.field) : null;
          if (text.field !== undefined && !hole) { fail(); return; }
          const mark = hole && typeof hole === 'object' && hole.h === 'text' ? [`t${(hole as { i: number }).i}`] : [];
          emit(open('button', [['class', cls], ['type', 'button'], ['data-a', String(i)]], mark));
          emit({ h: 'disabled' });
          emit('>');
          if (hole) emit(hole);
          else emit(escapeText(text.fixed ?? ''));
          emit('</button>');
          return;
        }
        case 'Field':
        case 'Select': {
          if (root) {
            report('LUXEL-E015', node.at, `<${node.name}> cannot be a whole item.`, 'Put it in a row: <Stack as="tr">…</Stack>.');fail(); return; 
          }
          const name = str(node, 'name');
          const label = tr(str(node, 'label'), node.at);
          if (name === undefined || label === undefined || !FIELD_NAME.test(name)) {
            report('LUXEL-E012', node.at, `<${node.name}> in a row needs a name and a label (its accessible name).`, `Write <${node.name} name="qty" label="Cantidad" …/>.`);fail(); return; 
          }
          if (!itemFieldOf(leaf, node.at, name, ['value'], `<${node.name} name="${name}">`)) { fail(); return; }
          const i = row.inputs.length;
          rowServer.values.push(name);
          const cls = classOf(node, 'className');
          const requiredValue = node.props['required'] === true;
          if (node.name === 'Select') {
            const opts = optionsPath(node);
            if (!opts) { fail(); return; }
            if (rowServer.options !== undefined && rowServer.options !== opts.path) {
              report('LUXEL-E015', node.at, 'The selects of a row share one options list.', `Use options="${rowServer.options}".`);fail(); return; 
            }
            rowServer.options = opts.path;
            row.inputs.push({ inputType: 'select', maxLength: 32, required: requiredValue, maxOptions: opts.leaf.max });
            columns.push({ name, input: 'select', maxLength: 32, required: requiredValue });
            emit(`<select${attrs([['class', cls], ['aria-label', label]])} data-f="v${i}">`);
            emit({ h: 'options', i });
            emit('</select>');
            return;
          }
          const type = oneOf(node, 'type', ['text', 'decimal', 'integer', 'date'] as const) ?? 'text';
          const bounds = integerBounds(node, type);
          const maxValue = node.props['maxLength'];
          const maxLength = type === 'date' ? 10 : typeof maxValue === 'number' && Number.isInteger(maxValue) && maxValue >= 1 && maxValue <= 512 ? maxValue : 512;
          row.inputs.push({ inputType: INPUT_TYPE[type], maxLength, required: requiredValue, ...bounds });
          columns.push({ name, input: type, maxLength, required: requiredValue, ...bounds });
          emit(
            `<input${attrs([
              ['class', cls],
              ['aria-label', label],
              ['type', type === 'date' ? 'date' : 'text'],
              ['inputmode', type === 'integer' ? 'numeric' : type === 'decimal' ? 'decimal' : undefined],
              ['autocomplete', 'off'],
              ['maxlength', String(maxLength)],
            ])} data-f="v${i}" value="`,
          );
          emit({ h: 'value', i });
          emit('">');
          return;
        }
        case 'Bar': {
          const value = fieldName(node.props['value']);
          const scale = fieldName(node.props['scale']);
          const valueSpec = value === undefined ? null : itemFieldOf(leaf, node.at, value, ['number'], 'value');
          const scaleSpec = scale === undefined ? null : itemFieldOf(leaf, node.at, scale, ['number'], 'scale');
          if (!valueSpec || !scaleSpec) {
            if (value === undefined || scale === undefined) report('LUXEL-E012', node.at, '<Bar> needs value={item.x} and scale={item.max}.', 'Both are number() fields of the item.');fail(); return; 
          }
          const s = row.numbers.length;
          const v = s + 1;
          const decl = (spec: ItemFieldState, attr: NumberSlotDecl['attr'], pre?: string, post?: string): NumberSlotDecl => ({ min: (spec as NumberState).min, max: (spec as NumberState).max, attr, ...(pre ? { pre } : {}), ...(post ? { post } : {}) });
          // Sprint 8: `vertical` draws a column (viewBox 0 0 1 <scale>, the bar's height is the value).
          const vertical = node.props['vertical'] === true;
          if (node.props['vertical'] !== undefined && typeof node.props['vertical'] !== 'boolean') report('LUXEL-E011', node.at, '"vertical" is a flag.', 'Write <Bar … vertical />.');
          row.numbers.push(vertical ? decl(scaleSpec, 'viewBox', '0 0 1 ') : decl(scaleSpec, 'viewBox', '0 0 ', ' 1'), decl(valueSpec, vertical ? 'height' : 'width'));
          rowServer.numbers.push({ field: scale as string, min: (scaleSpec as NumberState).min, max: (scaleSpec as NumberState).max }, { field: value as string, min: (valueSpec as NumberState).min, max: (valueSpec as NumberState).max });
          emit(`<svg${attrs([['class', classOf(node, 'className')], ['preserveAspectRatio', 'none'], ['aria-hidden', 'true']])} data-f="n${s}" viewBox="0 0 ${vertical ? '1 ' : ''}`);
          emit({ h: 'number', i: s });
          emit(`${vertical ? '' : ' 1'}"><rect${attrs([['class', classOf(node, 'barClassName')], [vertical ? 'width' : 'height', '1']])} data-f="n${v}" ${vertical ? 'height' : 'width'}="`);
          emit({ h: 'number', i: v });
          emit('"></rect></svg>');
          return;
        }
        default:
          report('LUXEL-E015', node.at, `<${node.name}> is not allowed in an item template.`, 'A row holds <Stack>/<Row> cells, <Text>, <Field>, <Select>, <Bar> and <Action>.');
          { fail(); return; }
      }
    };
    walkItem(item, true);
    if (!plain) {
      row.actions = actions.map((a) => ({ event: a.event, ...(a.status !== undefined ? { statusZone: a.status } : {}), ...(a.busyLabel !== undefined ? { busyLabel: a.busyLabel } : {}) }));
      if (change) row.change = { event: change.event, ...(change.status !== undefined ? { statusZone: change.status } : {}) };
    }
    return { ok, parts, plain, row, rowServer, columns, actions };
  };

  const collection = (node: ComponentNode, form: FormScope | null): { dom: DomChild; html: string } | null => {
    const bound = bindPath(node);
    if (bound === undefined) report('LUXEL-E012', node.at, '<Collection> needs "bind": the server collection it shows.', 'Write <Collection bind="panel.devices" itemKey="id" maxItems={30}>.');
    const itemKey = str(node, 'itemKey');
    if (itemKey === undefined) {
      report('LUXEL-E008', node.at, '<Collection> has no key: each item needs a stable identity (like React\'s key).', bound?.leaf.type === 'collection' ? `Write itemKey="${(bound.leaf as CollectionState).key}" (the key the server contract declares).` : 'Write itemKey="id" with the key field of the collection in the server contract.');
    }
    // Sprint 12.3 (C14): a collection the contract exempts from the page size (`page: false`) declares
    // its bound there. The two go together, and the bound is the protocol's (1 to 512). A view of it
    // writes that bound or a smaller one, never a larger; a screen's view may leave it out (its
    // accessor carries the declared bound, screen-eval.ts), a view bound by a path string may not:
    // its types cannot know the collection, so they require maxItems, and the build agrees.
    const declared = bound?.leaf.type === 'collection' ? (bound.leaf as CollectionState) : undefined;
    const isBound = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 512;
    let exempt: number | undefined;
    if (declared && (declared.page !== undefined || declared.maxItems !== undefined)) {
      const where = `the collection "${bound?.path}" in the contract`;
      if (declared.page !== false) report('LUXEL-E029', node.at, `${where} declares maxItems without page: false (or a "page" that is not false).`, 'maxItems in the contract belongs to a list exempt from the page size: write collection({ …, page: false, maxItems: 12 }), or remove both and write maxItems on <Collection>.');
      else if (declared.maxItems === undefined) report('LUXEL-E029', node.at, `${where} declares page: false without maxItems: a list exempt from the page size still declares the most items it holds.`, 'Write collection({ …, page: false, maxItems: 12 }) (1–512). The server refuses a state with more.');
      else if (!isBound(declared.maxItems)) report('LUXEL-E029', node.at, `${where}: maxItems must be an integer from 1 to 512.`, 'Write collection({ …, page: false, maxItems: 12 }). A longer list is paginated on the server.');
      else exempt = declared.maxItems;
    }
    const invalidExemption = declared !== undefined && (declared.page !== undefined || declared.maxItems !== undefined) && exempt === undefined;
    const maxValue = node.props['maxItems'];
    let maxItems: number | undefined;
    if (invalidExemption) {
      // Reported above, once.
    } else if (maxValue === undefined && exempt !== undefined) {
      // In a screen the accessor gives the declared bound (screen-eval); a path string carries nothing.
      report('LUXEL-E029', node.at, `<Collection> has no limit: "${bound?.path}" is declared with maxItems: ${exempt} in the contract, and a view bound by a path writes its own.`, `Write maxItems={${exempt}} (the declared bound) or less. In a screen, bind={state.…} carries the bound and maxItems may be left out.`);
    } else if (maxValue === undefined) {
      report('LUXEL-E029', node.at, '<Collection> has no limit: every collection declares the most items the state may carry.', 'Write maxItems={30} (1–512). The server refuses a state with more; paginate larger lists on the server.');
    } else if (!isBound(maxValue)) {
      report('LUXEL-E029', node.at, 'maxItems must be an integer from 1 to 512.', 'Write maxItems={30}. Larger lists are paginated on the server.');
    } else if (exempt !== undefined && maxValue > exempt) {
      report('LUXEL-E029', node.at, `maxItems={${maxValue}} is over the bound the contract declares for "${bound?.path}" (maxItems: ${exempt}, with page: false).`, `Write maxItems={${exempt}} or less.`);
    } else maxItems = maxValue;
    if (bound?.leaf.type !== 'collection') {
      if (bound) report('LUXEL-E014', node.at, `bind="${bound.path}" is a single ${bound.leaf.type} value, not a collection.`, `Use <Text bind="${bound.path}" />.`);
      return null;
    }
    const leaf = bound.leaf as CollectionState;
    if (itemKey !== undefined && itemKey !== leaf.key) {
      report('LUXEL-E015', node.at, `itemKey="${itemKey}" is not the key of "${bound.path}" in the server contract.`, `Write itemKey="${leaf.key}".`);
    }
    const zoneId = str(node, 'id') ?? (bound.path.split('.').pop() as string);
    const label = tr(str(node, 'label'), node.at);
    const cls = classOf(node, 'className');
    const tag = oneOf(node, 'as', LIST_TAGS) ?? 'div';
    const template = (node.template ?? []).filter((n) => n.kind !== 'text' || n.value.trim() !== '');
    const item = template[0];
    if (node.template && (template.length !== 1 || !item || item.kind !== 'component' || !['Action', 'Text', 'Stack', 'Row'].includes(item.name))) {
      report('LUXEL-E015', item?.at ?? node.at, 'The item template must return exactly one <Action>, one <Text>, or one row (<Stack>/<Row>).', 'Write {(item) => <Action event="...">{item.label}</Action>}, or a row of cells.');
      return null;
    }
    if (item?.kind !== 'component' || maxItems === undefined || itemKey === undefined) return null;
    const changeEvent = node.props['changeEvent'] === undefined ? undefined : checkEventProp(node, 'changeEvent');
    const changeStatus = str(node, 'changeStatus');
    const compiled = compileItem(item, leaf, zoneId, changeEvent ? { event: changeEvent, ...(changeStatus !== undefined ? { status: changeStatus } : {}) } : undefined);
    if (!compiled.ok) return null;
    if (changeEvent && compiled.row.inputs.length === 0) {
      report('LUXEL-E015', node.at, 'changeEvent is for a row with inputs.', 'Remove changeEvent, or add a <Field>/<Select> to the row.');
      return null;
    }
    const hasInputs = compiled.row.inputs.length > 0;
    let decl: CollectionDecl;
    if (compiled.plain && item.name === 'Action') {
      const a = compiled.actions[0] as (typeof compiled.actions)[number];
      decl = { itemKind: 'action', maxItems, action: { event: a.event, ...(a.status !== undefined ? { statusZone: a.status } : {}), ...(a.busyLabel !== undefined ? { busyLabel: a.busyLabel } : {}) } };
    } else if (compiled.plain) {
      decl = { itemKind: 'text', maxItems };
    } else {
      decl = { itemKind: 'row', maxItems, row: compiled.row };
    }
    const zone: ZoneDecl = { zoneId, kind: 'collection', ...(label !== undefined ? { label } : {}), collection: decl };
    if (!registerZone(zone, node.at)) return null;
    // Events of the items: each sends the item key as its parameter (and its declared fields).
    const rowsField = hasInputs ? zoneId : undefined;
    if (rowsField) {
      fieldSpecs.set(zoneId, { name: zoneId, type: 'rows', input: 'rows', maxLength: 0, required: false, columns: compiled.columns });
      rowZones.add(zoneId);
      form?.fields.push(zoneId);
    }
    const itemEvents = [...compiled.actions, ...(changeEvent ? [{ event: changeEvent, at: node.at, ...(changeStatus !== undefined ? { status: changeStatus } : {}), fields: rowsField ? [rowsField] : [] }] : [])];
    for (const a of itemEvents) {
      seenEvent(a.event);
      if (a.status !== undefined) pending.push({ zoneId, event: a.event, at: a.at, form: null, explicitFields: [], status: a.status });
      pendingItemFields.push({ event: a.event, at: a.at, collection: zoneId, bind: bound.path, itemKey, fields: a.fields ?? [] });
    }
    server.zones[zoneId] = {
      kind: 'collection',
      bind: bound.path,
      itemKey,
      ...(compiled.plain ? { itemText: compiled.rowServer.texts[0]?.field as string } : { row: compiled.rowServer }),
      ...(compiled.plain && compiled.rowServer.texts[0]?.format ? { format: compiled.rowServer.texts[0].format } : {}),
      // Server-only (.luxel/events.json): what `luxel check` reads to exempt this list from the page size.
      ...(exempt !== undefined ? { page: false as const, maxItems: exempt } : {}),
    };
    const index = slot({ zone: zoneId, kind: 'collection', path: `${zoneId}.items`, maxItems, item: { parts: compiled.parts } });
    // A plain item's class, for renderers that build items from the layout (the dynamic module).
    const itemCls = compiled.plain ? classOf(item, 'className') : undefined;
    return {
      dom: { zone: zoneId, ...(cls ? { class: cls } : {}), ...(itemCls ? { itemClass: itemCls } : {}) },
      // The label is the list's accessible name (0.2.3; it was in the manifest only). A list, a table
      // body and a group take a name; a plain <div> does not, so a labelled one is a group.
      html: `<${tag}${attrs([['class', cls], ['role', label && tag === 'div' ? 'group' : undefined], ['aria-label', label || undefined], ['data-zone', zoneId], ['data-s', String(index)]])}></${tag}>`,
    };
  };

  const top = container(view, null, 0);

  /* ── references, resolved once every zone is known ─────────────── */
  function validFields(fields: string[], at: Location): string[] {
    for (const f of fields) {
      if (kindOf.get(f) !== 'input' && !rowZones.has(f)) report('LUXEL-E013', at, `fields names "${f}", which is not a <Field>, <Select> or row collection of this view.`, 'List field names, or omit fields to send the fields of the enclosing form.');
    }
    return fields.filter((f) => kindOf.get(f) === 'input' || rowZones.has(f));
  }
  for (const p of pending) {
    if (p.status !== undefined && kindOf.get(p.status) !== 'status') {
      const statuses = zones.filter((z) => z.kind === 'status').map((z) => z.zoneId);
      report('LUXEL-E013', p.at, kindOf.has(p.status) ? `status="${p.status}" names a ${kindOf.get(p.status)} zone, not a <Status>.` : `status="${p.status}" names no zone in this view.`, statuses.length ? `Use one of: ${statuses.map((s) => `"${s}"`).join(', ')}.` : `Add <Status id="${p.status}" /> to the view.`);
    }
    for (const target of p.clear ?? []) {
      if (kindOf.get(target) !== 'input') report('LUXEL-E013', p.at, `onSuccess.clear names "${target}", which is not a <Field> of this view.`, 'clear takes field names: it empties what the user typed.');
    }
    if (p.focus !== undefined && !['input', 'action'].includes(kindOf.get(p.focus) ?? '')) {
      report('LUXEL-E013', p.at, `onSuccess.focus names "${p.focus}", which is not a <Field> or an <Action>.`, 'focus takes a field name or an action id.');
    }
    if (kindOf.get(p.zoneId) === 'collection') continue;
    const fields = p.explicitFields ?? p.form?.fields ?? [];
    const valid = validFields(fields, p.at);
    addEvent(p.event, p.at, { event: p.event, fields: valid.map((name) => ({ name, type: rowZones.has(name) ? ('rows' as const) : ('text' as const) })) }, `fields(${valid.join(',')})`);
    server.events[p.event] ??= { fields: valid.map((name) => fieldSpecs.get(name) as ServerEventField) };
  }
  // Events of collection items: the item key as the parameter, plus their declared fields.
  for (const p of pendingItemFields) {
    const valid = validFields(p.fields, p.at);
    addEvent(p.event, p.at, { event: p.event, fields: valid.map((name) => ({ name, type: rowZones.has(name) ? ('rows' as const) : ('text' as const) })), param: { type: 'key', collection: p.collection } }, `param(${p.collection}) fields(${valid.join(',')})`);
    server.events[p.event] ??= { fields: valid.map((name) => fieldSpecs.get(name) as ServerEventField), param: { type: 'key', collection: p.collection, bind: p.bind, itemKey: p.itemKey } };
  }

  const kinds = KIND_ORDER.filter((k) => zones.some((z) => z.kind === k));
  const rawMessages = (viewMessages as ViewParts['messages']) ?? defaults.messages;
  const messages = rawMessages
    ? { ...(rawMessages.network !== undefined ? { network: tr(rawMessages.network, viewAt) } : {}), ...(rawMessages.unexpected !== undefined ? { unexpected: tr(rawMessages.unexpected, viewAt) } : {}) }
    : undefined;
  return {
    viewId,
    title: title ?? viewId,
    dataClass: dataClass ?? 'internal',
    version,
    trustDomain,
    ...(messages ? { messages } : {}),
    zones,
    events: [...events.entries()].sort(([a], [b]) => eventOrder.indexOf(a) - eventOrder.indexOf(b)).map(([, e]) => e.decl),
    kinds,
    domRoot: top.dom,
    template: top.html,
    slots,
    server,
    ...(polls ? { polls } : {}),
    links,
    logouts,
    transitionNames: [...transitionNames.values()],
    zoneAt,
    viewAt,
  };
}
