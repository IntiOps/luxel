// @luxel-framework/compiler/config — what luxel.config.ts and server/contract.ts import. Identity helpers
// and types only, with no dependencies: these files are bundled and run at build time.
import type { Policies, SurfaceStyle } from '@luxel-framework/check';

export type { Policies, SurfaceStyle };

/**
 * A dynamic surface (ADR-017): a UI generated at run time (e.g. by an agent) for a view of the
 * server contract. The host asks the bindings for it per request, refuses it with luxel check
 * unless it passes the policies, and projects it (dynamic projection, path addressing).
 */
export interface SurfaceConfig {
  /** The contract view whose state paths and events the surface may use. */
  contract: string;
  /** <title> of the page (the surface's own title goes into its manifest). */
  title: string;
  loginView?: string;
  /** Class names of the generated layout (from the app's stylesheet). */
  style?: SurfaceStyle;
}

/** One renderer variant. A view with no `path` is served under /<variant>/<view id> in each of its variants. */
export interface VariantConfig {
  renderer: string;
  profile?: string;
  /** "slots": the server fills the compiled template per request (decision 14). */
  projection?: 'slots';
}

/** How the host serves one view (routing and access; the view itself lives in its .view.tsx). */
export interface ViewRouteConfig {
  /**
   * Sprint 12.3 (C5): the view's address, a static path fixed at build: "/", "/pricing",
   * "/docs/getting-started" (lowercase letters, digits and dashes; no trailing slash; no parameter
   * segment yet). The view is then served at that path in its one variant (with several variants in
   * the app, write `variants: ["dom"]` next to it), links to it are written with the path, and its id
   * address /<variant>/<view id> redirects to it. Without a path the view keeps its id address. The
   * set of paths is the app's route table: two views cannot declare one path, a path cannot start
   * with a variant id or "/_luxel", and any other address is a 404 (LUXEL-E064, LUXEL-E065).
   */
  path?: string;
  /** A public view accepts anonymous sessions (e.g. login). */
  public?: boolean;
  /** Public views: where a signed-in user is sent instead. */
  whenAuthenticated?: string;
  /** Private views: where an anonymous user is sent. */
  loginView?: string;
  /** Extra stylesheets for this view only (paths relative to the project). */
  styles?: string[];
  /** Sprint 7: the variants that serve this view (default: all), e.g. ["dom"] for a DOM-only view. */
  variants?: string[];
  /**
   * Sprint 8 (Scenario B): how often, in ms, the view's `<Action poll>` asks the server whether
   * anything changed (an integer in [1000, 600000]). The `poll` runtime module reads it from the
   * compiled template; the server answers with the zones whose version is newer than the page's.
   */
  pollMs?: number;
  /**
   * Sprint 9 (Gate 2, ADR-041): early send for this view's page. OFF by default. On: the headers
   * and the head leave before the data is read, and a failure after that ends the page with the
   * view's generic error state (status 200, logged). Off: a failure answers 500.
   */
  stream?: boolean;
  /**
   * Sprint 10 (ADR-046): a public view with no user data (a login page) served as a STATIC page:
   * filled once when the host starts, the same bytes for everyone, cacheable as public, and served
   * without opening a session or setting a cookie. Its form is protected without a session: Origin,
   * Fetch Metadata, the `Avt` header (CORS preflight) and a stateless, single-use, short-lived form
   * token the runtime asks for right before each send. Needs `public: true`; not with
   * `whenAuthenticated` (the page cannot depend on who asks). Its load runs once, without a session.
   */
  static?: boolean;
  /**
   * Sprint 10: for a static view, the input that names the account (e.g. "username"): the login
   * rate limit applies per IP AND per value of this input (case-insensitive), on every node when the
   * limiter is shared.
   */
  identity?: string;
  /**
   * Sprint 11 (SEC-STATIC-REVIEW, ADR-049): what happens when the per-account limit is spent (anyone
   * can spend another person's): "refuse" (default: 429 until it refills), "delay" (the attempt waits
   * for the account's next slot, at most 6 s; the wait holds no exclusive slot) or "handler" (the
   * attempt goes on and the handler sees `ctx.throttled`, to ask for a second factor or a CAPTCHA).
   * The per-address limit always refuses.
   */
  accountLimit?: 'refuse' | 'delay' | 'handler';
  /**
   * Sprint 12 (red team RT-13): text normalization of this view's inputs, by input name: "NFKC"
   * (zero-width and control characters removed, compatibility forms folded: full-width letters and
   * other look-alikes), "NFC" (the same, canonical composition only) or "none". The `identity` input
   * is "NFKC" unless listed here as "none". The gateway applies it before the sign-in limits and
   * before the handler sees the value.
   */
  normalize?: Record<string, 'NFC' | 'NFKC' | 'none'>;
  /** Sprint 12: the language of this view's page (a BCP 47 tag such as "es"), when it is not the app's `lang`. */
  lang?: string;
}

/** A page that mounts several views side by side, each in its own context. */
export interface CompositePageConfig extends ViewRouteConfig {
  title: string;
  contexts: string[];
}

export interface LuxelConfig {
  /** `lang` of the generated boot pages (default "en"). */
  lang?: string;
  /** Appended to each view title in the boot page's <title> (default ""). */
  titleSuffix?: string;
  /**
   * Where outputs are written, relative to the project (default "dist"). The layout inside is
   * fixed: luxel.config.json, manifests/, pages/, assets/ and .luxel/ (server-only files).
   */
  outDir?: string;
  server: {
    /** Server module exporting resolveSession, startSession? and views (path relative to the project). */
    bindings: string;
    /** The server contract the compiler checks binds and events against (default "server/contract.ts"). */
    contract?: string;
    /**
     * The handlers (defineEvent, defineLoad), project-relative (e.g. "server/events.ts"). The build
     * writes their types to .luxel/server.ts and bundles them to .luxel/events.mjs for the host.
     */
    events?: string;
  };
  /** Runtime package (default "@luxel-framework/runtime"). */
  runtime?: string;
  /** Stylesheets linked from every boot page (paths relative to the project). */
  styles?: string[];
  /**
   * Enable CSS cross-document View Transitions. Default false.
   * With no reduced-motion preference, generated names apply only under :root:active-view-transition,
   * so they leave the resting paint order alone, including in browsers with only same-document support.
   */
  transitions?: boolean;
  /** Runtime messages for every view (a <View messages> overrides them). */
  messages?: { network?: string; unexpected?: string };
  /** Per-view routing; views are discovered from src/views/*.view.tsx. */
  views?: Record<string, ViewRouteConfig>;
  /** Composite pages (several views in one page). */
  pages?: Record<string, CompositePageConfig>;
  variants: Record<string, VariantConfig>;
  /**
   * Where "/" redirects: an address of the app (a declared path, or the id address /<variant>/<view id>
   * of a view without one). Optional when a view declares the path "/" (Sprint 12.3, C5).
   */
  home?: string;
  /** Preload manifest and state from pages the runtime renders (ADR-008; filled pages never do). */
  preload?: boolean;
  /**
   * Per-view CSS of filled pages (ADR-015): the compiler keeps only the rules a view can use;
   * `inline` (in a <style> allowed by its hash), `link` (one hashed file) or `auto` (default:
   * inline when it fits `inlineLimit`; when it does not, the part the first paint needs is inlined if it
   * fits and the rest loads after the paint, otherwise the whole is linked (LUXEL-W003). Sprint 12.1
   * (ADR-059): `inlineMeasure` says what the limit counts, 'brotli' (compressed bytes) or 'raw'.
   */
  css?: { mode?: 'auto' | 'inline' | 'link'; inlineLimit?: number; inlineMeasure?: 'brotli' | 'raw' };
  /** Runtime transport timeout per request, in ms. */
  transportTimeoutMs?: number;
  /** Verifiable policies (luxel check, ADR-020). */
  policies?: Policies;
  /** Dynamic surfaces served under /<variant>/<id> (ADR-017). */
  surfaces?: Record<string, SurfaceConfig>;
  /**
   * Sprint 7: the app's language and currency. luxel-host formats dates and quantities with them
   * (and money, for views that declare a language); the browser formats nothing.
   */
  locale?: { lang: string; currency: string };
  /**
   * Sprint 13.5 (ADR-065): identity from a trusted gateway (Envoy Gateway with OIDC, oauth2-proxy,
   * Cloudflare Access). luxel-host verifies the JWT the gateway forwards on every request that uses a
   * session and binds the session to the token's subject; the bindings export `identityPrincipal`
   * (claims → principal) and a `sessionStore`. Written into luxel.config.json as it is; luxel-host
   * checks it field by field and refuses to start on an invalid one (docs/guide/behind-a-gateway.md).
   */
  identity?: GatewayJwtIdentityConfig;
  /**
   * Sprint 7: the bases of several languages. The fixed texts of the views (titles, labels, static
   * text, placeholders, the contract's message templates) are extracted to
   * `<catalogs>/<source>.json`; each view in `views` is also built in each listed language from
   * `<catalogs>/<lang>.json`, as the view `<view>-<lang>` with that language's `lang`. A missing
   * translation fails the build (LUXEL-E049). The runtime is the same file in every language.
   */
  i18n?: {
    /** The language the views are written in (a key of `languages`). */
    source: string;
    /** Language code → BCP 47 tag of the page and of the host's formatting, e.g. { es: 'es-PE', en: 'en-US' }. */
    languages: Record<string, string>;
    /** Directory of the catalogs, relative to the project (default "i18n"). */
    catalogs?: string;
    /** View → the languages it is also built in. */
    views: Record<string, string[]>;
  };
}

/**
 * Sprint 13.5: `identity` in luxel.config. The same shape as `GatewayJwtIdentityConfig` of
 * @luxel-framework/gateway (identity.ts), which validates it when luxel-host starts; repeated here
 * because this module has no dependencies (it runs at build time).
 */
export interface GatewayJwtIdentityConfig {
  mode: 'gateway-jwt';
  /** The token's `iss`, exactly. */
  issuer: string;
  /** The token's `aud` must hold one of these (Keycloak access tokens often say "account"). */
  audience?: string | string[];
  /** The token's `azp`, the client id it was issued to, must be one of these. At least one of the two is required. */
  authorizedParty?: string | string[];
  /** The provider's key set (https; http only outside production). */
  jwksUrl: string;
  /** Default ["RS256", "ES256"]; never "none", never HS*. */
  algorithms?: ('RS256' | 'RS384' | 'RS512' | 'PS256' | 'PS384' | 'PS512' | 'ES256' | 'ES384' | 'ES512')[];
  /** Tolerance on exp, nbf and iat, in seconds (0–300). Default 30. */
  clockSkewSeconds?: number;
  /** Claims every token must carry. */
  requiredClaims?: string[];
  /** "authorization" (Bearer; default, Envoy), "x-forwarded-access-token" (oauth2-proxy), "cf-access-jwt-assertion" (Cloudflare Access). */
  tokenHeader?: 'authorization' | 'x-forwarded-access-token' | 'cf-access-jwt-assertion';
  /** How long a fetched key set is used, in seconds (60–86 400). Default 600. */
  jwksCacheSeconds?: number;
  /** The least time between two key-set fetches for an unknown `kid`, in seconds (1–3 600). Default 30. */
  jwksMinRefreshSeconds?: number;
  /**
   * `jwksUrl` is a Kubernetes service address fetched over plain http inside the cluster, while `issuer` is the
   * provider's public https address. Required for an http `jwksUrl` in production; only for a host ending in ".svc"
   * or ".svc.cluster.local". Whoever can alter that traffic can sign in as anyone.
   */
  jwksHttpInCluster?: boolean;
  /**
   * Sprint 12.6 E5: the gateway's own sign-out path on this origin (Envoy Gateway's `logoutPath`, oauth2-proxy's
   * "/oauth2/sign_out", Cloudflare Access's "/cdn-cgi/access/logout"). A `<Logout>` ends the Luxel session, then
   * redirects there instead of to its public view. One plain absolute path: no scheme, host, query or fragment.
   */
  signOutPath?: string;
}

export function defineConfig(config: LuxelConfig): LuxelConfig {
  return config;
}

/* ------------------------------------------------------------------ */
/* Server contract                                                      */
/* ------------------------------------------------------------------ */

export interface TextState {
  readonly type: 'text';
}
/** An amount in integer cents; luxel-host formats it with the app's locale and currency. */
export interface MoneyState {
  readonly type: 'money';
}
/** A date (ISO 8601 yyyy-mm-dd); luxel-host formats it with the page's language (Sprint 7). */
export interface DateState {
  readonly type: 'date';
}
/** A number shown as text; luxel-host formats it with the page's language (Sprint 7). */
export interface QuantityState {
  readonly type: 'quantity';
}
/** A raw finite number for number slots (a bar, a viewBox), bounded at build time (Sprint 7). */
export interface NumberState {
  readonly type: 'number';
  readonly min: number;
  readonly max: number;
}
/** A list of raw finite numbers, exactly `length` of them (a number-list slot, Sprint 7). */
export interface NumbersState {
  readonly type: 'numbers';
  readonly min: number;
  readonly max: number;
  readonly length: number;
}
/** One of a closed list of states, shown as an enumerated attribute (e.g. a class; Sprint 7). */
export interface StatusState {
  readonly type: 'status';
  readonly values: readonly string[];
}
/** The value of an input inside a row (what the server proposes; the person may change it; Sprint 7). */
export interface ValueState {
  readonly type: 'value';
}
/** The options of a select (key + label), at most `max` (Sprint 7). */
export interface OptionsState {
  readonly type: 'options';
  readonly max: number;
}
/** A field of a collection item. */
export type ItemFieldState = TextState | MoneyState | DateState | QuantityState | NumberState | StatusState | ValueState;
export interface CollectionState {
  readonly type: 'collection';
  /** The item field that identifies an item (it travels as the item key). */
  readonly key: string;
  /** Item fields a template may show. */
  readonly fields: Readonly<Record<string, ItemFieldState>>;
  /**
   * Sprint 12.3 (C14): `false` exempts this collection from `policies.pageSize`: a short, fixed list
   * shown whole (the 12 months of a year), never paginated. Declared together with `maxItems`.
   */
  readonly page?: false;
  /** With `page: false`: the most items the list ever holds (1 to 512). Every view of it is bounded by it. */
  readonly maxItems?: number;
}
/** What `collection()` takes: the key and the fields, and for a list exempt from the page size, its bound. */
export type CollectionSpec = { key: string; fields: Record<string, ItemFieldState> } & ({ page?: never; maxItems?: never } | { page: false; maxItems: number });
export type StateLeaf = TextState | MoneyState | DateState | QuantityState | NumberState | NumbersState | OptionsState | CollectionState;
export interface StateTree {
  readonly [segment: string]: StateLeaf | StateTree;
}

/**
 * The authorization policy of one event (Sprint 7, mandatory: an event without one does not
 * compile, and the gateway denies it). Deny by default:
 *   roles     the session must hold one of them (a public event takes `public: true` instead);
 *   effect    "write" (default: idempotent, one transaction, version check) or "read" (a query:
 *             a search, a page, a recalculation; nothing is stored);
 *   refs      object authorization: for each id the event carries (its param, a select input, a
 *             column of a rows input), the kind of resource it names. The app's scope function for
 *             that kind re-checks every id against the session before the handler runs. `local`
 *             marks an id that names no resource (e.g. a row key of a form being filled).
 */
export interface EventPolicy {
  /** How a write chooses the records it acts on. */
  target?: 'subject' | 'select' | 'own';
  readonly roles?: readonly string[];
  readonly public?: true;
  readonly effect?: 'write' | 'read';
  readonly refs?: Readonly<Record<string, string>>;
}

/**
 * Sprint 12 (SEC-S12): who may load a view (run its defineLoad), like an event's policy: the session's
 * roles (`allow([...])`) or anyone (`publicLoad()`, only for a view whose route is public). No default.
 */
export interface LoadPolicy {
  readonly roles?: readonly string[];
  readonly public?: true;
}

export interface ViewContract {
  /** Server-only selection metadata. Define the resolver in the server event module. */
  subject?: 'none' | { kind: string };
  /** State the server can show in the view, as a tree of paths. Server-side names: never published. */
  state: StateTree;
  /** Sprint 12: who may load the view (LUXEL-E058 when missing): allow(["role"]) or publicLoad(). */
  load: LoadPolicy;
  /** Events the server handles for this view, each with its authorization policy (Sprint 7). */
  events: Readonly<Record<string, EventPolicy>>;
  /** P4 (ADR-068): what the view's stateVersion represents ("user": the user's own state; "view": shared). Required with a write event (LUXEL-E067). */
  lockScope?: 'view' | 'user';
  /**
   * Message templates the server sends as compiled references (VSA 0.6): a delta carries the
   * message's index and its arguments ("Pago de {0} autorizado" + ["$250.00"]). The keys are
   * server names (never published); the templates are public text, with placeholders {0}…{9}.
   * Plurals (Sprint 7): one key per variant ("count.one", "count.other"); the server picks it.
   */
  messages?: Readonly<Record<string, string>>;
}

export type ServerContract = Readonly<Record<string, ViewContract>>;

/** Text the server formats (a summary, a name…). */
export const text = (): TextState => ({ type: 'text' });
/** An amount in integer cents; luxel-host formats it. */
export const money = (): MoneyState => ({ type: 'money' });
/** A date, ISO 8601 (yyyy-mm-dd); luxel-host formats it. */
export const date = (): DateState => ({ type: 'date' });
/** A number shown as text; luxel-host formats it. */
export const quantity = (): QuantityState => ({ type: 'quantity' });
/** A raw number for a number slot (finite, within [min, max]). */
export const number = (spec: { min: number; max: number }): NumberState => ({ type: 'number', min: spec.min, max: spec.max });
/** A list of exactly `length` raw numbers for a number-list slot. */
export const numbers = (spec: { min: number; max: number; length: number }): NumbersState => ({ type: 'numbers', ...spec });
/** One of a closed list of states (shown as an enumerated attribute). */
export const status = (values: readonly string[]): StatusState => ({ type: 'status', values });
/** The value of an input inside a row. */
export const value = (): ValueState => ({ type: 'value' });
/** The options of a select, at most `max`. */
export const options = (spec: { max: number }): OptionsState => ({ type: 'options', max: spec.max });
/** A dynamic, keyed list of items. */
/**
 * A keyed list. `collection({ key, fields, page: false, maxItems: 12 })` declares a short, fixed list
 * that `policies.pageSize` does not apply to (Sprint 12.3, C14): `maxItems` bounds it, here and at run
 * time, and `policies.maxCollectionItems` still applies. The two go together: `luxel build` refuses one
 * without the other (LUXEL-E029).
 */
export const collection = (spec: CollectionSpec): CollectionState => ({
  type: 'collection',
  key: spec.key,
  fields: spec.fields,
  // Copied as written, also when wrong (a contract is not always type-checked): the build reports it.
  ...(spec.page !== undefined ? { page: spec.page } : {}),
  ...(spec.maxItems !== undefined ? { maxItems: spec.maxItems } : {}),
});

/** An event any session may send (e.g. login). */
export const publicEvent = (rest: Omit<EventPolicy, 'roles' | 'public'> = {}): EventPolicy => ({ public: true, ...rest });
/** Sprint 12: a view anyone may load (a public route: a login, a public page). */
export const publicLoad = (): LoadPolicy => ({ public: true });
/** An event the session's roles must allow. */
export const allow = (roles: readonly string[], rest: Omit<EventPolicy, 'roles' | 'public'> = {}): EventPolicy => ({ roles, ...rest });
/** The `refs` kind of an id that names no resource (e.g. the key of a row of a form). */
export const LOCAL = 'local';

export function defineContract(contract: ServerContract): ServerContract {
  return contract;
}
