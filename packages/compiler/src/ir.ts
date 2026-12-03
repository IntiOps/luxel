// Step 1 of a view's compilation: run the view's JSX (already executed into build-time elements)
// into a normalized tree of @luxel-framework/ui components, text and item fields. Helper components (the
// author's own functions) are called here, lazily, so an error inside one is reported where it
// was used. Collection templates are called once with an item proxy.
import { COMPONENT_PROPS, componentName, isElement, isItemField, type SourceLocation } from '@luxel-framework/ui';
import { type Diagnostic, diagnostic, type Location } from './diagnostics.js';
import { ViewMisuse } from './guard.js';

const FRAGMENT = Symbol.for('luxel.fragment');
export const ITEM_FIELD = Symbol.for('luxel.item-field');
const MISUSE = Symbol.for('luxel.item-field-misuse');

export interface ComponentNode {
  kind: 'component';
  name: string;
  props: Record<string, unknown>;
  children: IrNode[];
  at: Location;
  /** Collection only: the expanded item template (null when it could not be expanded). */
  template?: IrNode[] | null;
}
export interface TextNode {
  kind: 'text';
  value: string;
  at: Location;
}
export interface FieldNode {
  kind: 'field';
  field: string;
  at: Location;
}
export type IrNode = ComponentNode | TextNode | FieldNode;

const PROP_HINTS: Record<string, string> = {
  style: 'Inline styles are not part of the manifest grammar: use className and your stylesheet.',
  class: 'Use className, as in React.',
  dangerouslySetInnerHTML: 'HTML never travels in VSA: everything is written as text. Use <Text>.',
  ref: 'There are no refs: nothing of the view runs in the browser. To move the focus after an action use onSuccess={{ focus: "<zone id>" }}; to empty inputs, onSuccess={{ clear: ["<field>"] }}.',
  href: 'A link to another view of this app is <Link to="<view id>">: its address is fixed at build time. To open an item, use <Action event="…" param={item.id}> and ctx.navigate("<view>") in its handler.',
  key: 'Items are identified by itemKey on <Collection> (the key the contract declares), not by key on the child.',
  disabled: 'Disabled comes from server state (the zone state), not from a prop.',
  value: 'There are no controlled inputs. A field starts with the value the server sends for it in the view\'s state (defineLoad), and what the person types is sent with the <Action> of its form.',
  defaultValue: 'A field starts with the value the server sends for it in the view\'s state (defineLoad).',
  onSubmit: 'Logic runs on the server: use <Action event="..."> and defineEvent.',
};

export interface ExpandContext {
  diagnostics: Diagnostic[];
  /** Where to point when an element has no source (should not happen with the dev runtime). */
  fallback: Location;
}

const toLocation = (source: SourceLocation | null | undefined, fallback: Location): Location =>
  source ? { file: source.fileName.replaceAll('\\', '/'), line: source.lineNumber, column: source.columnNumber } : fallback;

/** A placeholder for one field of a collection item; refuses to be computed with. */
export function itemField(name: string): object {
  const misuse = () => {
    const error = new Error(`item field "${name}" used in an expression`);
    Object.defineProperty(error, MISUSE, { value: name });
    throw error;
  };
  return Object.freeze({ [ITEM_FIELD]: name, [Symbol.toPrimitive]: misuse, toString: misuse, valueOf: misuse, toJSON: misuse });
}

function itemProxy(): object {
  return new Proxy(
    {},
    {
      get: (_target, prop) => (typeof prop === 'string' && prop !== 'then' ? itemField(prop) : undefined),
      set: () => false,
    },
  );
}

function describeType(type: unknown): string {
  if (typeof type === 'string') return `<${type}>`;
  if (typeof type === 'function') return `<${type.name || 'anonymous'}>`;
  return String(type);
}

const INTRINSIC_HINTS: Record<string, string> = {
  button: 'Use <Action event="..."> for a button that sends a server event.',
  input: 'Use <Field name="..." label="...">.',
  textarea: 'Use <Field name="..." label="...">.',
  select: 'Use <Select name="..." label="..." options="..."> (Sprint 7): the server sends the options.',
  a: 'Use <Link to="<view id>">…</Link>: a link to a view of this app, with its address fixed at build time.',
  ul: 'Use <Collection bind="..." itemKey="..." maxItems={...}> for a list of server items.',
  ol: 'Use <Collection bind="..." itemKey="..." maxItems={...}> for a list of server items.',
  li: 'Use a <Collection> item template.',
  h1: 'Use <Text as="h1">.',
  h2: 'Use <Text as="h2">.',
  strong: 'Use <Text as="strong">.',
  img: 'Images are not part of @luxel-framework/ui v0.x.',
  script: 'Scripts never reach the page: the runtime is the only executable.',
};
const CONTAINERS = new Set(['main', 'section', 'header', 'footer', 'div', 'p', 'form', 'span']);

function intrinsicSuggestion(tag: string): string {
  if (CONTAINERS.has(tag)) return `Use <Stack as="${tag}"> (or <Row as="${tag}">) with className.`;
  return INTRINSIC_HINTS[tag] ?? 'Use one of View, Stack, Row, Text, Field, Action, Collection or Status from "@luxel-framework/ui".';
}

/**
 * Attributes no slot may ever write (Sprint 7, Step 3): identity and form names, inline style and
 * documents, URLs, and event handlers. Data aimed at one of them, or at any attribute outside the
 * closed list of typed slots (a free attribute), is LUXEL-E043.
 */
const FORBIDDEN_SLOT = new Set(['id', 'name', 'style', 'srcdoc', 'href', 'src', 'action', 'formaction', 'xlink:href', 'srcset', 'poster', 'data', 'background', 'ping']);
// Sprint 12 (ADR-054): a prop name is an exact JavaScript key, not markup; an event handler is any name
// starting with "on" in any case (a prefix comparison, no pattern).
const isForbiddenSlot = (prop: string) => FORBIDDEN_SLOT.has(prop.toLowerCase()) || prop.slice(0, 2).toLowerCase() === 'on';

/** Item fields and state-path references: the two forms data takes in a view. */
const carriesData = (value: unknown) => isItemField(value) || (typeof value === 'object' && value !== null && Object.values(value).some((v) => isItemField(v)));

function checkProps(name: string, props: Record<string, unknown>, at: Location, ctx: ExpandContext): Record<string, unknown> {
  const allowed = new Set(COMPONENT_PROPS[name] ?? []);
  const kept: Record<string, unknown> = {};
  for (const [prop, value] of Object.entries(props)) {
    if (carriesData(value) && (isForbiddenSlot(prop) || !allowed.has(prop))) {
      ctx.diagnostics.push(
        diagnostic(
          'LUXEL-E043',
          at,
          `"${prop}" on <${name}> takes data: ${isForbiddenSlot(prop) ? 'no slot may ever write this attribute' : 'it is not a typed slot (a free attribute)'}.`,
          'Data goes only into typed slots: text ({item.field}), an enumerated attribute (state={item.x} with stateClasses), numbers (<Chart>, <Bar>) and input values. Identity, names, styles, URLs and handlers are fixed at build time.',
        ),
      );
      continue;
    }
    if (typeof value === 'function' && !(name === 'Collection' && prop === 'children')) {
      ctx.diagnostics.push(
        diagnostic(
          'LUXEL-E001',
          at,
          `"${prop}" on <${name}> is a function. Functions never run in the browser in Luxel: there are no event handlers.`,
          'Logic runs on the server: use <Action event="..."> and handle the event with defineEvent. Local presentation changes go in onSuccess (clear, focus).',
        ),
      );
      continue;
    }
    if (!allowed.has(prop)) {
      if (/^on[A-Z]/.test(prop)) {
        ctx.diagnostics.push(
          diagnostic('LUXEL-E001', at, `"${prop}" is an event handler; <${name}> has none.`, 'Logic runs on the server: use <Action event="..."> and defineEvent.'),
        );
      } else if (isItemField(value)) {
        ctx.diagnostics.push(
          diagnostic(
            'LUXEL-E028',
            at,
            `"${prop}" on <${name}> takes an item field: a dynamic attribute outside the closed list.`,
            'Only text ({item.field}), the event parameter (param={item.key}) and, on <Text>, an enumerated state come from an item: declare the field as status([...]) in the contract and write state={item.field} stateClasses={{ on: "badge badge--on", off: "badge" }}. Other dynamic attributes are the compiler\'s (disabled, data-key, the status class).',
          ),
        );
      } else {
        ctx.diagnostics.push(
          diagnostic(
            'LUXEL-E010',
            at,
            `<${name}> has no prop "${prop}": components take a closed set of props, because the compiled template and the manifest are a closed grammar (no HTML, no inline style, no handler).`,
            PROP_HINTS[prop] ?? `Props of <${name}>: ${[...allowed].filter((p) => p !== 'children').join(', ')}.`,
          ),
        );
      }
      continue;
    }
    // Typed slots that take an item field: text (children), the event parameter, an enumerated
    // attribute (Text state, Sprint 7) and numbers (Bar value and scale, Sprint 7).
    if (isItemField(value) && !((name === 'Action' && prop === 'param') || prop === 'children' || (name === 'Text' && prop === 'state') || (name === 'Bar' && (prop === 'value' || prop === 'scale')))) {
      ctx.diagnostics.push(
        diagnostic(
          'LUXEL-E028',
          at,
          `"${prop}" on <${name}> takes an item field: a dynamic attribute outside the closed list.`,
          'Only text ({item.field}), param={item.key} and, on <Text>, state={item.field} with stateClasses come from an item; the rest of an item template is static.',
        ),
      );
      continue;
    }
    kept[prop] = value;
  }
  return kept;
}

function misuseOf(error: unknown): string | null {
  const name = (error as { [MISUSE]?: unknown } | null)?.[MISUSE];
  return typeof name === 'string' ? name : null;
}

/** Sprint 12.3 (ADR-061): a stand-in for server code was used while a screen's view ran (LUXEL-E060). */
const SERVER_ONLY = Symbol.for('luxel.server-only');
export function serverOnlyUse(error: unknown, at: Location): Diagnostic | null {
  return error instanceof Error && error.name === 'ServerOnlyUse'
    ? diagnostic('LUXEL-E060', at, `Server code ran while the view was compiled: ${error.message}.`, 'In a screen file, anything imported from a server module can be used only inside a handler (load, event). The view shows server values through its state: bind={state.…}.')
    : null;
}

/** Expands any child value into IR nodes. `depth` guards against runaway recursion. */
export function expand(value: unknown, parentAt: Location, ctx: ExpandContext, depth = 0): IrNode[] {
  if (value === null || value === undefined || typeof value === 'boolean') return [];
  if (typeof value === 'string') return value === '' ? [] : [{ kind: 'text', value, at: parentAt }];
  if (typeof value === 'number') return [{ kind: 'text', value: String(value), at: parentAt }];
  if (Array.isArray(value)) return value.flatMap((v) => expand(v, parentAt, ctx, depth));
  if (isItemField(value)) return [{ kind: 'field', field: (value as unknown as Record<symbol, string>)[ITEM_FIELD] as string, at: parentAt }];
  if (typeof value === 'function') {
    const standIn = (value as unknown as Record<symbol, unknown>)[SERVER_ONLY];
    if (typeof standIn === 'string') {
      ctx.diagnostics.push(diagnostic('LUXEL-E060', parentAt, `Server code was placed in the view: ${standIn} (imported from a server module).`, 'The view shows server values through its state: declare a state field, fill it in the load, and write bind={state.…}.'));
      return [];
    }
    ctx.diagnostics.push(
      diagnostic('LUXEL-E015', parentAt, 'A function was given as a child. Only <Collection> takes a function (its item template).', 'Call the function, or move it into a <Collection> as its item template.'),
    );
    return [];
  }
  if (value instanceof Promise) {
    ctx.diagnostics.push(diagnostic('LUXEL-E025', parentAt, 'A child is a Promise: async components are not supported.', 'Load data before the view (a static import), or bind server state with <Text bind="...">.'));
    return [];
  }
  if (!isElement(value)) {
    ctx.diagnostics.push(diagnostic('LUXEL-E017', parentAt, `A child is not text or an element (${Object.prototype.toString.call(value)}).`, 'Render objects through <Text> with a string, or map them to elements.'));
    return [];
  }
  const at = toLocation(value.source, parentAt);
  const { type } = value;
  if (type === FRAGMENT) return expand(value.props['children'], at, ctx, depth);

  const name = componentName(type);
  if (name) {
    const props = checkProps(name, value.props as Record<string, unknown>, at, ctx);
    const node: ComponentNode = { kind: 'component', name, props, children: [], at };
    if (name === 'Collection') {
      const render = value.props['children'];
      if (typeof render !== 'function') {
        node.template = null;
        ctx.diagnostics.push(
          diagnostic('LUXEL-E015', at, '<Collection> needs an item template: a function from the item to one <Action> or <Text>.', 'Write {(item) => <Action event="...">{item.label}</Action>} as the child.'),
        );
      } else {
        try {
          node.template = expand((render as (item: object) => unknown)(itemProxy()), at, ctx, depth + 1);
        } catch (error) {
          // Network, clock, browser API or environment in an item template: the caller reports it (E026, E052–E054).
          if (error instanceof ViewMisuse) throw error;
          node.template = null;
          const server = serverOnlyUse(error, at);
          if (server) {
            ctx.diagnostics.push(server);
            return [node];
          }
          const field = misuseOf(error);
          ctx.diagnostics.push(
            field
              ? diagnostic(
                  'LUXEL-E016',
                  at,
                  `The item template computes with "item.${field}" at build time. Items arrive later, in the server state: their fields are placeholders, so arithmetic, conditions, formatting and URLs built from them cannot work here.`,
                  `Place the field as it is ({item.${field}}). Compute on the server, in defineLoad/defineEvent: a derived value (a line total, a label) is another item field; filtering means the server sends only the items to show; money and dates are money()/date() fields formatted by the server; a link is <Action event="…" param={item.id}> with ctx.navigate() in its handler; a style that depends on the item is state={item.${field}} with stateClasses.`,
                )
              : diagnostic('LUXEL-E019', at, `The item template threw at build time: ${error instanceof Error ? error.message : String(error)}`, 'Fix the template function; it runs once at build time with a placeholder item.'),
          );
        }
      }
      return [node];
    }
    node.children = expand(value.props['children'], at, ctx, depth);
    return [node];
  }

  if (typeof type === 'string') {
    ctx.diagnostics.push(diagnostic('LUXEL-E004', at, `<${type}> is not a Luxel component: there are no HTML elements in a view.`, intrinsicSuggestion(type)));
    return [];
  }
  if (typeof type === 'function') {
    const source = Function.prototype.toString.call(type);
    if (/^class\b/.test(source) || (type as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent) {
      ctx.diagnostics.push(diagnostic('LUXEL-E004', at, `${describeType(type)} is a class component; Luxel helper components are plain functions.`, 'Write it as a function that returns @luxel-framework/ui elements.'));
      return [];
    }
    if (depth > 64) {
      ctx.diagnostics.push(diagnostic('LUXEL-E019', at, `${describeType(type)} recursed more than 64 levels.`, 'Check the helper component for unbounded recursion.'));
      return [];
    }
    let rendered: unknown;
    try {
      rendered = (type as (props: unknown) => unknown)(value.props);
    } catch (error) {
      // The same in a helper component: reported by the caller, at the line of the call in the helper's file.
      if (error instanceof ViewMisuse) throw error;
      const server = serverOnlyUse(error, at);
      if (server) {
        ctx.diagnostics.push(server);
        return [];
      }
      const field = misuseOf(error);
      ctx.diagnostics.push(
        field
          ? diagnostic('LUXEL-E016', at, `${describeType(type)} computes with "item.${field}" at build time.`, `Pass the field through as it is ({item.${field}}); format it on the server.`)
          : diagnostic(
              'LUXEL-E019',
              at,
              `${describeType(type)} threw at build time: ${error instanceof Error ? error.message : String(error)}`,
              'Helper components run once, at build time, with static data. Fix the error in the component.',
            ),
      );
      return [];
    }
    if (rendered instanceof Promise) {
      ctx.diagnostics.push(diagnostic('LUXEL-E025', at, `${describeType(type)} is async (it returned a Promise).`, 'Helper components must be synchronous; import static data instead of fetching it.'));
      return [];
    }
    return expand(rendered, at, ctx, depth + 1);
  }
  ctx.diagnostics.push(
    diagnostic('LUXEL-E004', at, `Unknown component: ${describeType(type)}.`, 'Check the import: components come from "@luxel-framework/ui" or are your own functions.'),
  );
  return [];
}
