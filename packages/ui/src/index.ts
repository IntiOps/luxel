// @luxel-framework/ui — the author API of Luxel. Views are written in TSX with these components and
// compiled by @luxel-framework/compiler into VSA 0.4 manifests. The JSX runs only at build time, in Node:
// the browser receives manifests, never this code.
//
// Looks like React, is not React: there is no state, no effect and no event handler here.
// Business logic runs on the server (defineEvent, Sprint 6); local interactivity (hover, focus,
// the transitions an <Action> declares) is what the manifest declares and the universal runtime
// projects.

import { type LuxelElement, type LuxelNode, COMPONENT, createElement, type ItemField } from './element.js';

export type { LuxelElement, LuxelNode, ItemField, SourceLocation } from './element.js';
export { componentName, isElement, isItemField } from './element.js';

/* ------------------------------------------------------------------ */
/* Shared types                                                        */
/* ------------------------------------------------------------------ */

/** Elements a structural container may render as (render.dom@1 containers; Sprint 7: tables and lists). */
export type ContainerTag = 'main' | 'section' | 'header' | 'footer' | 'div' | 'p' | 'form' | 'span' | 'table' | 'thead' | 'tbody' | 'tr' | 'td' | 'th' | 'ul' | 'ol' | 'li' | 'figure';
/** Elements a <Text> may render as (render.dom@1 zone elements; Sprint 7: table cells). */
export type TextTag = 'h1' | 'h2' | 'p' | 'span' | 'strong' | 'td' | 'th' | 'li';
/** Classification of the data a view shows (VSA-0001 §5). */
export type DataClass = 'public' | 'internal' | 'confidential' | 'restricted';
/** Space-separated class tokens (`[a-z][a-z0-9_-]*`, at most 8): styles live in your stylesheet. */
export type ClassName = string;
/** Static text: what you write between tags. Numbers are printed as written. */
export type StaticText = string | number | readonly (string | number)[];

/** Texts the runtime shows on its own (it has no copy of its own: the app owns every string). */
export interface RuntimeMessages {
  /** Shown when the server cannot be reached. */
  network?: string;
  /** Shown on an unexpected error. */
  unexpected?: string;
}

/**
 * Local transitions applied by the runtime after a successful answer. Presentation only: they
 * never change server state, and the server no longer has to send them.
 */
export interface Transitions {
  /** Names of <Field>s whose typed value is cleared (in a screen: their input accessors). */
  clear?: readonly (string | InputRef)[];
  /** A <Field> name or an <Action> id that receives focus (in a screen: an input accessor, or an action id). */
  focus?: string | InputRef;
}

/**
 * Screens (ADR-061): what a screen's view receives instead of path and event strings. These are
 * structural types: the accessors themselves are built by `@luxel-framework/server/screen`.
 */
/** A state accessor (`state.summary`): `leaf` is the declared leaf, so each prop accepts only its kinds. */
export interface StateRef<L = unknown> {
  readonly leaf: L;
}
/** An event accessor (`events.add`). */
export interface EventRef {
  readonly inputs: Readonly<Record<string, InputRef>>;
}
/** An input accessor (`events.add.inputs.name`). */
export interface InputRef {
  /** "<event>.<input>". */
  readonly input: string;
}
type TextRef = StateRef<{ readonly type: 'text' | 'money' | 'date' | 'quantity' }>;

/** A collection item seen from the item template: placeholders for server state. */
export type CollectionItem = { readonly [field: string]: ItemField };

/* ------------------------------------------------------------------ */
/* Props                                                               */
/* ------------------------------------------------------------------ */

export interface ViewProps {
  /** The view's title (manifest title and boot page title). */
  title: string;
  /** Classification of the data the view shows. Required: it is a security decision. */
  dataClass: DataClass;
  /** Manifest version, semver (default "1.0.0"). Bump it when the view changes incompatibly. */
  version?: string;
  /** Trust domain that may serve the view's state (default "self"). */
  trustDomain?: string;
  /** Root element (default "main"). */
  as?: ContainerTag;
  className?: ClassName;
  /** CSS custom identifier, unique on each page. Used when luxel.config enables transitions. */
  transitionName?: string;
  /** Overrides the project's runtime messages (luxel.config.ts) for this view. */
  messages?: RuntimeMessages;
  children?: LuxelNode;
}

export interface StackProps {
  /** Element to render (default "div"). `as="form"` groups the <Field>s an <Action> sends. */
  as?: ContainerTag;
  className?: ClassName;
  /** CSS custom identifier, unique on each page. Used when luxel.config enables transitions. */
  transitionName?: string;
  children?: LuxelNode;
}

export interface TextProps {
  /** Zone id, unique in the view. Required for static text; defaults to the last segment of `bind`. */
  id?: string;
  /**
   * Path of the server state this text shows, as declared in the server contract
   * (e.g. "panel.summary"). A path of type `money` makes a money zone (integer cents, formatted
   * by the server). The path itself never reaches the browser; only the zone id does.
   */
  bind?: string | TextRef;
  /** Element to render (default: a span). */
  as?: TextTag;
  className?: ClassName;
  /** Money zones: the visible label next to the amount. */
  label?: string;
  /** Money zones: class of the label element. */
  labelClassName?: ClassName;
  /** Static text, or the initial text of a bound text zone. In an item template: `{item.field}`. */
  children?: StaticText | ItemField;
  /**
   * In an item template (Sprint 7): a `status` field of the item, shown as one of `stateClasses`
   * (an enumerated attribute: the class list for each declared state, written by the server).
   */
  state?: ItemField;
  /** The class list for each state of `state`, e.g. {{ active: 'badge badge--on', inactive: 'badge' }}. */
  stateClasses?: Readonly<Record<string, ClassName>>;
}

interface FieldBase {
  /** Visible label (a native <label> in DOM, a stamped label in Canvas). */
  label: string;
  /**
   * "text" (default), "decimal" (money typed as text; the server parses it into integer cents),
   * "password", and (Sprint 7) "integer" (digits; `min`/`max` are hints, the server re-validates)
   * or "date" (the native date input; ISO 8601 yyyy-mm-dd travels).
   */
  type?: 'text' | 'decimal' | 'password' | 'integer' | 'date';
  /** integer inputs: bounds (a hint for the input; the server re-validates). */
  min?: number;
  max?: number;
  placeholder?: string;
  autoComplete?: 'off' | 'username' | 'current-password';
  /** Maximum length (default 512, the protocol limit). */
  maxLength?: number;
  required?: boolean;
  className?: ClassName;
  labelClassName?: ClassName;
}

/**
 * `name`: zone id and event field name, unique in the view (`[a-z][a-z0-9]*`). In a screen (ADR-061),
 * `for` instead: the input this field fills (`events.<event>.inputs.<name>`), which gives the name
 * and the input's kind and bounds. One or the other, never both.
 */
export type FieldProps = FieldBase & ({ name: string; for?: never } | { for: InputRef; name?: never });

/**
 * A select (Sprint 7): one of the options the server sends. Outside a collection, `options` names
 * an `options()` path of the contract (it may change with server events, e.g. a search the server
 * runs). In a row of a collection, `options` names the `options()` path whose list every row's
 * select shows (fixed for the page), and the chosen key is the row's value of `name`.
 */
interface SelectBase {
  label: string;
  options: string | StateRef<{ readonly type: 'options' }>;
  required?: boolean;
  className?: ClassName;
  labelClassName?: ClassName;
}

/** `name`, or in a screen `for` (the input declared with `choice('<kind>')`): one or the other. */
export type SelectProps = SelectBase & ({ name: string; for?: never } | { for: InputRef; name?: never });

/**
 * A column chart (Sprint 7): `columns` names a `numbers()` path (one value per column), `scale` a
 * `number()` path (the largest value, computed by the server or PostgreSQL). The template is fixed:
 * an SVG whose viewBox height is the scale and whose columns' heights are the values; the browser's
 * SVG engine scales them. Nothing is computed in the browser.
 */
export interface ChartProps {
  scale: string | StateRef<{ readonly type: 'number' }>;
  columns: string | StateRef<{ readonly type: 'numbers' }>;
  /** Accessible name of the chart (the values should also be shown as text, e.g. in a table). */
  label: string;
  className?: ClassName;
  columnClassName?: ClassName;
}

/** A horizontal bar in a collection's item template (Sprint 7): `value` over `scale`, both item fields. */
export interface BarProps {
  value: ItemField;
  scale: ItemField;
  className?: ClassName;
  barClassName?: ClassName;
  /** Sprint 8: a column (the scale is the drawing's height, the value the bar's height). */
  vertical?: boolean;
}

export interface LinkProps {
  /**
   * The view (or page) of this app to go to, by its id in luxel.config. Fixed at build time: the
   * compiler writes it as the link's address relative to the current page (`href="<to>"`, which keeps
   * the variant: from /dom/home it is /dom/<to>) and refuses an id that is not a route of the app
   * (LUXEL-E059). Never data: an address from the server state or an item is LUXEL-E043.
   */
  to: string;
  /** Zone id, unique in the view (default `link-<to>`). */
  id?: string;
  className?: ClassName;
  /** The link's text. Static: a link is not allowed in a collection's item template. */
  children: StaticText;
}

export interface LogoutProps {
  /**
   * The public view of this app the browser is sent to after signing out, by its id in luxel.config
   * (the visitor has no session by then, so a private view or a page is refused: LUXEL-E066).
   * Default: the view's `loginView`. Fixed at build time and kept on the server: the form holds no
   * address but the framework's sign-out route, and the answer's redirect is never read from the
   * request. An app has one destination (every `<Logout>` names the same one, LUXEL-E066).
   */
  to?: string;
  /** Zone id, unique in the view (default `logout`). */
  id?: string;
  /** Classes of the button. */
  className?: ClassName;
  /** The button's text. Static: a sign-out button is not allowed in a collection's item template. */
  children: StaticText;
}

export interface ActionProps {
  /** Zone id, unique in the view. Not allowed in a collection's item template. */
  id?: string;
  /** The server event this action sends. It must be declared in the server contract. */
  event: string | EventRef;
  /** Id of the <Status> where this action's errors and confirmations appear. */
  status?: string;
  /** Label while the event is in flight (e.g. "Autorizando…"). */
  busyLabel?: string;
  /** Local transitions after a successful answer, e.g. `{{ clear: ["amount"] }}`. */
  onSuccess?: Transitions;
  /**
   * Fields this action sends. Default: the <Field>s of the enclosing `as="form"` container. In an
   * item template (Sprint 7) an action may send fields too (e.g. a search text with a page key).
   */
  fields?: readonly (string | InputRef)[];
  /** In an item template only: the item key sent as the event parameter (`param={item.id}`). */
  param?: ItemField;
  className?: ClassName;
  /** Class of the in-flight indicator element. */
  busyClassName?: ClassName;
  /**
   * Sprint 8 (Scenario B): this action is the view's refresh. It is rendered hidden and the `poll`
   * runtime module presses it every `views.<id>.pollMs` of luxel.config; the server answers with
   * the zones whose version is newer than the page's. At most one per view; no status, no form.
   */
  poll?: boolean;
  /** The label. In an item template: `{item.field}`. */
  children?: StaticText | ItemField;
}

/**
 * How a collection names its items: a contract path with the item key written here, or, in a
 * screen (ADR-061), the collection's accessor, which carries its key and its fields.
 */
type CollectionBind<F extends Readonly<Record<string, unknown>>, K extends string> =
  | {
      /** Path of a collection in the server contract (e.g. "panel.devices"). Items arrive in the state. */
      bind: string;
      /** The item field that identifies each item, as the contract declares it (like React's `key`). */
      itemKey: string;
      /** Upper bound of items the state may carry (1–512). The item set itself is dynamic. */
      maxItems: number;
    }
  | {
      /** In a screen: the collection's accessor (`state.rows`). Its key is the one it was declared with. */
      bind: StateRef<{ readonly type: 'collection'; readonly key: K; readonly fields: F }>;
      itemKey?: never;
      /** Upper bound of items the state may carry (1–512). The item set itself is dynamic. */
      maxItems: number;
    }
  | {
      /**
       * In a screen, a collection declared with `page: false, maxItems` (a short, fixed list exempt from
       * the page size, Sprint 12.3): its bound is the declared one; a smaller one may be written here.
       */
      bind: StateRef<{ readonly type: 'collection'; readonly key: K; readonly fields: F; readonly page: false; readonly maxItems: number }>;
      itemKey?: never;
      maxItems?: number;
    };

export type CollectionProps<F extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>, K extends string = string> = CollectionBind<F, K> & CollectionRest<F, K>;

interface CollectionRest<F extends Readonly<Record<string, unknown>>, K extends string> {
  /** Zone id (default: the last segment of `bind`). */
  id?: string;
  /** Accessible name of the list. */
  label?: string;
  /** Element of the list (default "div"; Sprint 7: "tbody", "ul", "ol"). */
  as?: 'div' | 'tbody' | 'ul' | 'ol';
  className?: ClassName;
  /**
   * The item template: one <Action> or one <Text>, or (Sprint 7) a row: a <Stack>/<Row> with
   * <Text>s, <Field>s, <Select>s, <Bar>s and <Action>s, written with the item's fields.
   */
  children: (item: { readonly [field in (keyof F & string) | K]: ItemField }) => LuxelElement;
  /**
   * Sprint 7: the event a change in one of a row's inputs sends (when the field is left or a
   * select changes; never per keystroke). It sends the rows of this collection, keyed.
   */
  changeEvent?: string | EventRef;
  /** Where the change event's errors and confirmations appear (a <Status> id). */
  changeStatus?: string;
}

export interface StatusProps {
  /** Zone id, unique in the view. Actions name it in `status`. */
  id: string;
  className?: ClassName;
  /** Class of the message when it is an error. */
  errorClassName?: ClassName;
  /** Class of the message when it is a confirmation. */
  successClassName?: ClassName;
}

/* ------------------------------------------------------------------ */
/* Components                                                          */
/* ------------------------------------------------------------------ */

/** An @luxel-framework/ui component: called through JSX, it returns a build-time element. */
export type Component<P> = ((props: P) => LuxelElement) & { readonly [COMPONENT]: string };

function component<P>(name: string): Component<P> {
  const fn = (props: P) => createElement(fn, props as Record<string, unknown>, null, null);
  Object.defineProperty(fn, COMPONENT, { value: name });
  Object.defineProperty(fn, 'name', { value: name });
  return fn as Component<P>;
}

/**
 * The root of a view: one per `*.view.tsx` file, returned by its default export. The view id is
 * the file name (`secure-transfer.view.tsx` → "secure-transfer").
 *
 * @example
 * export default () => (
 *   <View title="Transferencia Segura" dataClass="confidential" className="scenario-a">…</View>
 * );
 */
export const View: Component<ViewProps> = component('View');

/**
 * A vertical group. In DOM it is a plain container (`as`, `className`): layout comes from your
 * stylesheet, as in any CSS project. `as="form"` scopes the fields an <Action> sends.
 */
export const Stack: Component<StackProps> = component('Stack');

/** A horizontal group. Same as <Stack> in DOM (layout comes from `className`). */
export const Row: Component<StackProps> = component('Row');

/**
 * Text: static (`<Text id="title" as="h1">Hola</Text>`) or bound to server state
 * (`<Text bind="panel.summary" />`). Always painted as text, never as HTML.
 */
export const Text: Component<TextProps> = component('Text');

/**
 * An input. Its value is sent with the <Action> of its form; the server validates it (the
 * browser never decides). `type="decimal"` is money typed as text: never a float.
 */
export const Field: Component<FieldProps> = component('Field');

/**
 * A button that sends a server event. There is no onClick: the logic runs on the server
 * (defineEvent, Sprint 6). What changes locally after success is declared in `onSuccess`.
 */
export const Action: Component<ActionProps> = component('Action');

/**
 * Sprint 12.1 (ADR-058): a plain link to another view of this app, `<a href>` with an address fixed
 * at build time. The browser follows it without the runtime (no JavaScript needed, crawlers can follow
 * it). It never goes to another site and never takes its address from data.
 */
export const Link: Component<LinkProps> = component('Link');

/**
 * Sprint 12.3 (C15): a sign-out button that works without the runtime: a same-origin form that posts
 * to the framework's sign-out route (`<form method="post" action="/_luxel/logout">` and a submit
 * button). The server ends the session, clears its cookie and redirects to `to`. The form carries no
 * session data (the template stays public); the server accepts it only as a same-origin navigation
 * of a browser (Fetch Metadata and Origin). A handler can still sign out with `ctx.signOut()`.
 *
 * @example
 * <Logout to="login" className="button">Sign out</Logout>
 */
export const Logout: Component<LogoutProps> = component('Logout');

/**
 * A keyed, dynamic list: items arrive in the server state, up to `maxItems`. The child is the
 * item template, written as a function of the item:
 *
 * @example
 * <Collection bind="panel.devices" itemKey="id" maxItems={30}>
 *   {(device) => <Action event="device.select" param={device.id}>{device.label}</Action>}
 * </Collection>
 */
/** Generic over the collection it binds: with a screen's accessor, the item template's fields are the declared ones. */
export type CollectionComponent = (<F extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>, K extends string = string>(props: CollectionProps<F, K>) => LuxelElement) & { readonly [COMPONENT]: string };
export const Collection: CollectionComponent = component<CollectionProps>('Collection') as CollectionComponent;

/** Where the status of an action is shown: errors, confirmations, progress. */
export const Status: Component<StatusProps> = component('Status');

/** A select whose options the server sends (Sprint 7). */
export const Select: Component<SelectProps> = component('Select');

/** A column chart: fixed template, server values, SVG scaling (Sprint 7). */
export const Chart: Component<ChartProps> = component('Chart');

/** A horizontal bar, in an item template (Sprint 7). */
export const Bar: Component<BarProps> = component('Bar');

/* ------------------------------------------------------------------ */
/* Metadata for the compiler                                           */
/* ------------------------------------------------------------------ */

/** The props each component accepts (the compiler reports any other one). */
export const COMPONENT_PROPS: Readonly<Record<string, readonly string[]>> = {
  View: ['title', 'dataClass', 'version', 'trustDomain', 'as', 'className', 'transitionName', 'messages', 'children'],
  Stack: ['as', 'className', 'transitionName', 'children'],
  Row: ['as', 'className', 'transitionName', 'children'],
  Text: ['id', 'bind', 'as', 'className', 'label', 'labelClassName', 'children', 'state', 'stateClasses'],
  Field: ['name', 'for', 'label', 'type', 'placeholder', 'autoComplete', 'maxLength', 'required', 'className', 'labelClassName', 'min', 'max'],
  Action: ['id', 'event', 'status', 'busyLabel', 'onSuccess', 'fields', 'param', 'className', 'busyClassName', 'poll', 'children'],
  Link: ['to', 'id', 'className', 'children'],
  Logout: ['to', 'id', 'className', 'children'],
  Collection: ['bind', 'itemKey', 'id', 'label', 'maxItems', 'as', 'className', 'children', 'changeEvent', 'changeStatus'],
  Status: ['id', 'className', 'errorClassName', 'successClassName'],
  Select: ['name', 'for', 'label', 'options', 'required', 'className', 'labelClassName'],
  Chart: ['scale', 'columns', 'label', 'className', 'columnClassName'],
  Bar: ['value', 'scale', 'className', 'barClassName', 'vertical'],
};
