// luxel-host: serves a Luxel app described by a JSON config, so the app itself
// ships no executable code (examples/03-luxel: manifests, SVG templates, boot
// pages and this config only).
//
//   /_luxel/r/<module file>         the universal runtime modules (decision 15; hash in the name,
//                                   immutable, each loaded with its integrity)
//   /_luxel/m/<viewId>.<hash>.json  manifests, private with ETag revalidation
//   /_luxel/a/<name>.<hash>.<ext>   public assets (SVG templates, CSS), immutable
//   /_luxel/view/*, /_luxel/event   the gateway
//   /<variant>/<view>               boot pages (no-cache; nothing private in them), or, for a
//                                   variant with `projection: "slots"`, the page with the
//                                   compiled template's slots filled (private: no-store,
//                                   Vary: Cookie; decision 14, ADR-011)
//   <path>                          Sprint 12.3 (C5): a view that declares a path is served there
//                                   instead, and its /<variant>/<view> address redirects to it.
//                                   Pages are answered from the route table only (@luxel-framework/check
//                                   routes.ts): any address that is not in it is a 404.
//
// Public resources never contain user data. The per-user state and the CSRF token arrive
// through GET /_luxel/view/<viewId> (no-store) or inside a filled page (no-store).
//
// Sprint 6 (ADR-015, ADR-016): a filled page carries what the first paint needs and nothing that
// competes with it. Its per-view CSS is inlined (Astro's rule: when it is at most 4 KiB) or
// linked; the runtime modules, the import map and a low-priority preload of the manifest come
// after the content. Every page has its own CSP: the hashes of the modules it may run (loaded or
// on demand), of its import map and of its inline CSS. At start-up the host negotiates each
// manifest against the modules of each variant (requires/optional against provides) and refuses
// to start when a required capability is missing.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { brotliCompressSync, createBrotliCompress, createGzip, constants as zlib } from 'node:zlib';
import { checkTargetDeclarations, checkSurface, fitsInline, holdsPending, identitySessionStoreRefusal, identityStreamRefusal, inlineBudget, linkProblems, modulesFor, opensWithoutSession, type Policies, projectSurface, type RouteDecl, type RouteProblem, type RouteTable, type RuntimeLayout, readRoutes, resolveRoute, routeProblemCode, routeTable, surfaceContractNeedsSignIn, type SurfaceContractView, surfaceHandlerProof, type SurfaceStyle } from '@luxel-framework/check';
import { hasLogoutForm, linkTargets } from '@luxel-framework/check/markup';
import { type Capability, encodeErrorResponse, hasLoadAgain, negotiate, PROTOCOL_VERSION, readExtension, type StaticManifest, validateDynamicState, validateExtensions, validateStaticManifest, withoutLoadAgain } from '@luxel-framework/protocol';
import { KNOWN_EXTENSIONS, projectionSlots, validateSlotMap } from '@luxel-framework/protocol/ext';
import { createAdapterFactory, type Definition, type EventStore, EventStoreCapabilityError, intlFormatters, LockScopeError, opaqueSessionId, type ScopeFn, screenEventHandler, type ServerViewAdapter, type ServerViewContract, stateWithinBounds } from '@luxel-framework/server';
import { boundedWait, createGateway, DEFAULT_MAX_EVENT_BYTES, fetchMetadataAllows, type GatewaySession, logoutFormAllowed, logoutRedirectTarget, type SessionResolver, type SessionStarter, STATIC_SESSION, type ViewAdapter } from './gateway.js';
import { createGatewayIdentity, type GatewayIdentity, type IdentityConfig, type IdentityPrincipalFn, parseIdentityConfig, readIdentityToken, type ResolvedIdentityConfig } from './identity.js';
import { type CompiledProjection, compileProjection, fillProjection, loadAgainMarkup, loadAgainText, noScriptStyle, PENDING_STYLE, PHASE_STYLE, startAgainMarkup } from './projector.js';
import { checkGit, deployedAtStart, inspectTree, provenanceLevel, startEnvironment, takeBootstrapCheck, verifiesAtStart } from './cli.js';
import { buildDigest, checkServed, type Provenance, parseProvenanceKeys, sha256 } from './provenance.js';
import { type ClockCheck, startClockCheck } from './clock-check.js';
import { DEFAULT_CLOCK_MARGIN_MS } from './session-open.js';
import { hashSessionId, isMemorySessionStore, newSessionId, type SessionPrincipal, type SessionStore, storeSessions, watchedSessionStore } from './session-store.js';
import { failureFields, jsonLogger, kindOf, methodOf, registerRoutes } from './log.js';
import { CONTAINED_TEXT, type ContainmentList, ContainmentUninitializedError, containedBy, createControlPoll } from './containment.js';
import { addCredential, addSessionCookieCredential, API_HEADERS, BUILD_DIGEST, clientAddressGroup, createMemoryRevocationList, createRateLimiter, holdsRequestSecret, hostName, isSameOrigin, markRoute, parseAllowedHosts, parseTrustedProxies, protectSession, type RateLimiter, type ReplayGuard, requestScope, type RevocationList, securityHeaders, sendDynamic, withRequest } from './support.js';
import { formatRefusal, isStartCode, START_CODES_DOC, type StartCode, type StartParams, type StartRefusal, safeParams } from './start-codes.js';
import { modulesFitBudget } from './parts.js';
import { handleTimingRequest, timing } from './timing.js';
import { parseViewKeys } from './view-token.js';

export interface HostConfig {
  /**
   * Server-side module exporting `resolveSession`, `startSession?`, optional `views`
   * (ViewAdapter[]) and, for handlers written with defineEvent, `eventStore` and `formatMoney`.
   */
  bindings: string;
  /** The handlers bundled by luxel build (defineEvent, defineLoad; ADR-018). */
  events?: string;
  /** Package name (or path) of the runtime; must ship dist/runtime-manifest.json. */
  runtime: string;
  /** Public assets: logical name → file. Manifests refer to them as "asset:<name>". */
  assets: Record<string, string>;
  /**
   * A view has a manifest; a composite page has `contexts` instead: the views it
   * mounts side by side, each as its own context (H-MULTICONTEXT).
   */
  views: Record<string, HostView>;
  /** URL prefix → renderer settings, written into the boot page's context element. */
  variants: Record<string, HostVariant>;
  /** Where "/" redirects: an address of the route table ("/" itself when a view declares that path). */
  home: string;
  /**
   * Sprint 12.3 (C15): where the answer to a sign-out form (`<Logout>`) redirects: "/<variant>/<view>",
   * a page this host serves. Written by the build; never taken from a request.
   */
  logout?: string;
  /**
   * Sprint 12.3 (C5): the paths the views declare, as `luxel build` wrote them. With the views they
   * give the route table: the only addresses that answer with a page.
   */
  routes?: RouteDecl[];
  /** Stylesheets linked from every boot page (asset names). */
  styles?: string[];
  /** Runtime transport timeout per request, in ms (default: the runtime's, 15 000). */
  transportTimeoutMs?: number;
  /**
   * Boot path (ADR-008), for pages the runtime renders (Visual, Pure): preload each manifest and
   * each view's state, so they load in parallel with the runtime. Filled pages (slot projection)
   * never preload anything at high priority (Sprint 6). LUXEL_BOOT_PRELOAD=0|1 overrides it.
   */
  preload?: boolean;
  /**
   * Per-view CSS of filled pages (ADR-015): `inline` writes it in a <style> (allowed by its hash),
   * `link` serves it as one hashed file, `auto` (default) inlines it when it is at most
   * `inlineLimit` (Sprint 12.1, ADR-059: counted as `inlineMeasure`, 'brotli' or 'raw'; @luxel-framework/check's
   * inlineBudget). LUXEL_CSS=inline|link|auto overrides the mode, LUXEL_CSS_INLINE_LIMIT and
   * LUXEL_CSS_INLINE_MEASURE the budget (measurements; the build must use the same).
   */
  css?: { mode?: 'auto' | 'inline' | 'link'; inlineLimit?: number; inlineMeasure?: 'brotli' | 'raw' };
  /** Verifiable policies (luxel check, ADR-020); the host applies them to dynamic surfaces. */
  policies?: Policies;
  surfaces?: Record<string, HostSurface>;
  /** Sprint 7: the app's language and currency (luxel-host formats money, dates and quantities). */
  locale?: { lang: string; currency: string };
  /**
   * Early send of filled pages (Sprint 8, ADR-033). Sprint 9 (Gate 2, ADR-041): OFF by default, and
   * per view (`HostView.stream`); this is the app-wide default. When on, once the session is
   * validated the host sends the headers and the head (critical CSS) BEFORE the data query and
   * completes the same document when the data arrives; a failure after the first byte ends the
   * page with the generic error state (status 200). When off, a failure answers 500.
   * LUXEL_STREAM=0|1 overrides every view (measurements).
   */
  stream?: boolean;
  /**
   * Sprint 13.5 (ADR-065): identity from a trusted gateway. `{ mode: "gateway-jwt", … }`: the host
   * verifies the JWT the gateway forwards on every request that uses a session, and binds the session
   * to the token's subject (identity.ts). Needs `sessionStore` and `identityPrincipal` in the bindings.
   */
  identity?: IdentityConfig;
}

export interface HostVariant {
  renderer: string;
  profile?: string;
  /** "slots": pages are the compiled templates with their slots filled per request (decision 14). */
  projection?: 'slots';
}

export interface HostView {
  manifest?: string;
  contexts?: string[];
  page: string;
  public?: boolean;
  whenAuthenticated?: string;
  loginView?: string;
  /** Extra stylesheets (asset names) for this page only. */
  styles?: string[];
  /** The page's own CSS for filled pages (an asset name; ADR-015). */
  css?: string;
  /**
   * Sprint 8 (ADR-034): the first-paint part of `css` when `css` is above the inline limit (an asset
   * name). It is inlined; the whole `css` is then loaded without blocking the paint.
   */
  criticalCss?: string;
  /** Sprint 7: the page's language (its `lang`; the host formats this view's values in it). */
  lang?: string;
  /** Sprint 7: the contract view whose handlers this view runs (the same view in another language). */
  contract?: string;
  /** Sprint 7: the variants that serve this view (default: all). Others answer 404. */
  variants?: string[];
  /** Sprint 9: early send for this view's page (default: the app's `stream`, itself off). */
  stream?: boolean;
  /** Sprint 10 (ADR-046): a public view with no user data, served as one static page for everyone. */
  static?: boolean;
  /** Sprint 10: the input that names the account (the login rate limit per account). */
  identity?: string;
  /** Sprint 11 (ADR-049): refuse (default), delay or handler, when the per-account limit is spent. */
  accountLimit?: 'refuse' | 'delay' | 'handler';
  /** Sprint 12 (RT-13): text normalization by input name ('NFC', 'NFKC' or 'none'); identity: NFKC by default. */
  normalize?: Record<string, 'NFC' | 'NFKC' | 'none'>;
}

/** A dynamic surface (ADR-017): the bindings produce it per request; luxel check gates it. */
export interface HostSurface {
  contract: string;
  page: string;
  loginView?: string;
  style?: SurfaceStyle;
}

export interface Bindings {
  /** Optional when `sessionStore` is given (the host then reads the `__Host-` cookie itself). */
  resolveSession?: SessionResolver;
  startSession?: SessionStarter;
  /**
   * Sprint 9 (ADR-039): where sessions live (memory, @luxel-framework/postgres, delegated to the app's
   * backend). Gives the host logout (`endSession`) and the production checks.
   */
  sessionStore?: SessionStore;
  /**
   * Sprint 13.5 (ADR-065): with `identity.mode: "gateway-jwt"`, maps the verified token's claims to the
   * session's principal (or null to refuse that identity). Called when a session is opened for a
   * subject, never per request; it receives only verified claims and never reads a request header.
   */
  identityPrincipal?: IdentityPrincipalFn;
  /** Sprint 9 (ADR-040): the gateway's rate limiter; a shared one makes the limit global. */
  rateLimiter?: RateLimiter;
  /** Sprint 12 (RT-6): the limiter for page and state loads; default: `rateLimiter` (shared when it is). */
  loadRateLimiter?: RateLimiter;
  /**
   * Sign-in limits for static views (per address and account) and non-static public sign-in
   * views (per account). Default in memory: 10 attempts, then one every 6 s.
   */
  publicRateLimiter?: RateLimiter;
  /** Sprint 10: spends each static form token once. Default in memory; several nodes need a shared one. */
  replayGuard?: ReplayGuard;
  /** Sprint 11 (red team RT-1): events of anonymous sessions on public views, per address. Default: 30, then 1 per second. */
  anonymousRateLimiter?: RateLimiter;
  /** Sprint 11 (red team RT-2): anonymous sessions started per address. Default: 600, then 10 per second. */
  sessionStartLimiter?: RateLimiter;
  views?: ViewAdapter[];
  /**
   * S1p (ADR-065 §21): the session store and the event store use the SAME PostgreSQL database: the framework adapters
   * check the session inside the event's transaction with its row locked (the session store's resolveLocked).
   */
  sessionsInEventTransaction?: boolean;
  /** Dynamic surfaces (ADR-017): per request, untrusted JSON (e.g. from an agent). */
  surfaces?: Record<string, (session: { id: string; userId: string | null }, request: { params: URLSearchParams }) => Promise<unknown>>;
  /** For defineEvent handlers: the app's EventStore and money formatter (@luxel-framework/server). */
  eventStore?: EventStore<unknown>;
  formatMoney?: (cents: number) => string;
  /** Sprint 7: the scope function of each resource kind the contract's refs name (object authorization). */
  scopes?: Record<string, ScopeFn<unknown>>;
  /**
   * Sprint 8 (several nodes, ADR-035): where projected dynamic surfaces are kept so any node can
   * serve their manifest and events. Without it a surface lives in the node that produced it.
   */
  surfaceStore?: SurfaceStore;
  /**
   * Sprint 11 (ADR-048): revoked builds. Default in memory (with LUXEL_REVOKED_BUILDS); several
   * nodes need a shared one (@luxel-framework/postgres createPgRevocationList) so a revocation reaches all.
   */
  revocations?: RevocationList;
  /**
   * 0.6.0 (ADR-075): the containment list an operator writes with `luxel contain` (read-only, one event, one view).
   * No default: a host without it has no containment. Several nodes need a shared one
   * (@luxel-framework/postgres createPgContainmentList). In production the host's own connection must not be able
   * to write it (LUXEL-S066); its storage is created by the operator with `luxel contain --init` (LUXEL-S067).
   */
  containment?: ContainmentList;
}

/** A dynamic surface as one node projected it (luxel check passed there), for the other nodes. */
export interface StoredSurface {
  viewId: string;
  /** The configured route that produced this projection. Older records without it cannot be restored. */
  surfaceId: string;
  /** The checked proposal as JSON, preserving the exact input to the projection's view ID. */
  proposal: string;
  url: string;
  body: string;
  contractView: string;
  zones: ServerViewContract['zones'];
}
export interface SurfaceStore {
  /** True when every node can read the surfaces and owners written by any node. */
  readonly shared?: boolean;
  /** Keeps the surface and adds `owner` (a session id) to the sessions it belongs to. */
  put(entry: StoredSurface, owner: string): Promise<void>;
  /** The surface, if `owner` is one of its sessions; otherwise null. */
  get(viewId: string, owner: string): Promise<StoredSurface | null>;
}

interface Served {
  body: Buffer;
  br: Buffer;
  type: string;
  etag: string;
  cacheControl: string;
  vary: string;
}

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.html': 'text/html; charset=utf-8',
};
const ID = /^[a-z][a-z0-9-]{0,62}$/;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const MANIFEST_CACHE = 'private, no-cache';
const PREFETCH_PURPOSE = /(?:^|[,; \t])prefetch(?=$|[,; \t])/i;
/** Sprint 10 (ADR-046): a static view's page may be stored by any cache and is revalidated by ETag. */
const STATIC_CACHE = 'public, no-cache';
/** Written in a static page's resume block: well formed, never accepted by a gateway. */
const STATIC_PLACEHOLDER_TOKEN = 'luxel-static-page';

const sha = (data: Buffer | string, encoding: 'hex' | 'base64') => createHash('sha256').update(data).digest(encoding);
const entityTag = (body: Buffer) => `"${sha(body, 'base64').slice(0, 27)}"`;

function served(body: Buffer, type: string, cacheControl = IMMUTABLE): Served {
  const file = { body, type, etag: entityTag(body), cacheControl, vary: 'Accept-Encoding' };
  // Sprint 10 (luxel dev, H-DEV-RELOAD): in development each file is compressed on its first request,
  // so a reload does not spend ~200 ms compressing every module and asset at Brotli 11. Production
  // compresses everything at start-up, as before (the same bytes either way).
  if (process.env['LUXEL_ENV'] === 'development') {
    let br: Buffer | undefined;
    return {
      ...file,
      get br() {
        br ??= brotliCompressSync(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } });
        return br;
      },
    };
  }
  return { ...file, br: brotliCompressSync(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } }) };
}

/** Throws on anything unexpected: a host that cannot validate its app must not start. */
export function readHostConfig(path: string): { config: HostConfig; dir: string } {
  const config = JSON.parse(readFileSync(path, 'utf8')) as HostConfig;
  const allowed = new Set(['bindings', 'events', 'runtime', 'assets', 'views', 'variants', 'home', 'routes', 'logout', 'styles', 'transportTimeoutMs', 'preload', 'css', 'policies', 'surfaces', 'locale', 'stream', 'identity']);
  const viewFields = new Set(['manifest', 'contexts', 'page', 'public', 'whenAuthenticated', 'loginView', 'styles', 'css', 'criticalCss', 'lang', 'contract', 'variants', 'stream', 'static', 'identity', 'accountLimit', 'normalize']);
  for (const key of Object.keys(config)) if (!allowed.has(key)) throw new Error(`config: unknown field "${key}"`);
  for (const key of ['bindings', 'runtime', 'assets', 'views', 'variants', 'home'] as const) {
    if (config[key] === undefined) throw new Error(`config: "${key}" is required`);
  }
  if (config.stream !== undefined && typeof config.stream !== 'boolean') throw new Error('config: "stream" must be true or false');
  // Sprint 13.5 (ADR-065): checked field by field; the message names a field and a rule, never a value.
  if (config.identity !== undefined) parseIdentityConfig(config.identity, { production: process.env['LUXEL_ENV'] === 'production' });
  // Ninth owner set (stage S1-A, docs/guide/support-matrix.md): gateway-jwt with streamed pages is refused here, with
  // its code, before anything of the build is loaded (luxel-host --check included).
  const streamed = streamRefusal(config.identity, { stream: config.stream, views: config.views });
  if (streamed) throw streamed;
  for (const [id, view] of Object.entries(config.views)) {
    for (const key of Object.keys(view)) if (!viewFields.has(key)) throw new Error(`config: view "${id}" has an unknown field "${key}"`);
    if (view.stream !== undefined && typeof view.stream !== 'boolean') throw new Error(`config: view "${id}": "stream" must be true or false`);
    if ((view.manifest === undefined) === (view.contexts === undefined)) throw new Error(`config: view "${id}" needs exactly one of "manifest" or "contexts"`);
    for (const other of view.contexts ?? []) {
      if (config.views[other]?.manifest === undefined) throw new Error(`config: "${id}" mounts "${other}", which is not a view with a manifest`);
    }
  }
  for (const id of [...Object.keys(config.views), ...Object.keys(config.variants)]) {
    if (!ID.test(id)) throw new Error(`config: "${id}" is not a valid view or variant id`);
  }
  for (const [id, variant] of Object.entries(config.variants)) {
    if (variant.projection !== undefined && variant.projection !== 'slots') throw new Error(`config: variant "${id}" has an unknown projection "${variant.projection}"`);
  }
  for (const surface of Object.values(config.surfaces ?? {})) {
    if (surfaceContractNeedsSignIn(config.views, surface?.contract)) throw new HostStartError('LUXEL-S056');
  }
  // Sprint 12.3 (C15): the sign-out redirect is a page of this host, in a variant that serves it.
  if (config.logout !== undefined) {
    const to = logoutRedirectTarget(config.logout);
    const view = to && Object.hasOwn(config.views, to.view) ? config.views[to.view] : undefined;
    if (!to || !view || !Object.hasOwn(config.variants, to.variant) || (view.variants && !view.variants.includes(to.variant))) throw new Error('config: "logout" must be "/<variant>/<view>", a view this host serves in that variant');
    // The visitor has no session when the redirect arrives: the route guard would send a view that
    // is not open to its loginView (and a sign-in view that is not public to itself, for ever).
    if (!opensWithoutSession(view)) throw new Error(`config: "logout" goes to "${to.view}", which a visitor without a session cannot open (the view is not public)`);
  }
  // `routes` (Sprint 12.3, C5) is read by the route table's own function, the one luxel check uses.
  const routes = readRoutes(config.routes);
  if (routes.problems.length) throw routesRefusal(routes.problems);
  const timeout = config.transportTimeoutMs;
  if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 9_999_999)) {
    throw new Error('config: "transportTimeoutMs" must be an integer in [1, 9999999]');
  }
  return { config, dir: dirname(resolve(path)) };
}

interface RuntimeModuleInfo {
  file: string;
  integrity: string;
  provides: Capability[];
  brotli?: number;
}


/** A universal runtime module as the host serves it. */
export interface HostModule {
  name: string;
  url: string;
  integrity: string;
  provides: Capability[];
  /**
   * Its size as served (Brotli), for the page's JavaScript budget (ADR-073, amendment A1). `buildApp` always sets
   * it. Optional in the type, as before 0.4.0: an app described by hand without it has modules of unknown size,
   * and a page with a JavaScript budget is then answered whole (the parts module is never assumed to fit).
   */
  brotli?: number;
}

export interface BuiltApp {
  /** Every runtime module, by name; their files are served under /_luxel/r/. */
  modules: Map<string, HostModule>;
  layout: RuntimeLayout;
  moduleFiles: Map<string, Served>;
  assets: Map<string, Served>;
  assetUrls: Map<string, string>;
  /** `integrity`: the SRI of the exact bytes served (the runtime fetches the manifest with it). */
  manifests: Map<string, { url: string; integrity: string; manifest: StaticManifest; plain?: { url: string; integrity: string } }>;
  pages: Map<string, string>;
  /** Views compiled for slot projection: template split at its slots, and the slot map's URL. */
  projections: Map<string, { projection: CompiledProjection; mapUrl: string }>;
  /** Sprint 12.3 (C5): every address that answers with a page (or redirects to one). */
  routes: RouteTable;
}

/** Build artifacts, hashed and validated. Pure: reads files, starts nothing. */
export function buildApp(config: HostConfig, dir: string): BuiltApp {
  const require = createRequire(join(dir, 'package.json'));
  const runtimeDir = dirname(require.resolve(`${config.runtime}/package.json`));
  const shipped = JSON.parse(readFileSync(join(runtimeDir, 'dist', 'runtime-manifest.json'), 'utf8')) as { modules?: Record<string, RuntimeModuleInfo> } & Partial<RuntimeLayout>;
  // Rebuild @luxel-framework/runtime (Sprint 6 modules): a runtime with no module "core" or no layout.
  if (!shipped.modules?.['core'] || !shipped.renderers || !shipped.profiles) throw new HostStartError('LUXEL-S020');
  // 0.3.0 (ADR-072): the module that reads an answer in parts, only if the runtime ships it under that name.
  const partsModule = typeof shipped.parts === 'string' && shipped.modules[shipped.parts] ? shipped.parts : undefined;
  const layout: RuntimeLayout = { renderers: shipped.renderers, profiles: shipped.profiles, ...(partsModule ? { parts: partsModule } : {}) };
  const modules = new Map<string, HostModule>();
  const moduleFiles = new Map<string, Served>();
  for (const [name, info] of Object.entries(shipped.modules)) {
    const body = readFileSync(join(runtimeDir, 'dist', info.file));
    const integrity = `sha256-${sha(body, 'base64')}`;
    // B1: named only when it is one of the framework's modules (start-codes.ts); any other manifest key is omitted.
    if (integrity !== info.integrity) throw new HostStartError('LUXEL-S021', { module: name });
    const url = `/_luxel/r/${info.file}`;
    modules.set(name, { name, url, integrity, provides: info.provides, brotli: typeof info.brotli === 'number' ? info.brotli : body.length });
    moduleFiles.set(url, served(body, TYPES['.js'] as string));
  }

  // Sprint 12.3 (C5): the route table, from the same function the build and the check use. A table
  // with a problem (a path outside the grammar, a collision, a home that is not an address) is not served.
  const routes = routeTable(config);
  if (routes.problems.length) throw routesRefusal(routes.problems);

  const assets = new Map<string, Served>();
  const assetUrls = new Map<string, string>();
  for (const [name, file] of Object.entries(config.assets)) {
    const body = readFileSync(resolve(dir, file));
    const ext = extname(name);
    const type = TYPES[ext];
    // .html: compiled slot templates (no script, no user data; served with the document headers).
    if (!type || ext === '.js') throw new Error(`asset "${name}": only .css, .svg, .json and .html (templates) assets are public`);
    const url = `/_luxel/a/${name.slice(0, -ext.length)}.${sha(body, 'hex').slice(0, 12)}${ext}`;
    assets.set(url, served(body, type));
    assetUrls.set(name, url);
  }

  const resolveAssets = (value: unknown): unknown => {
    if (typeof value === 'string' && value.startsWith('asset:')) {
      const url = assetUrls.get(value.slice('asset:'.length));
      if (!url) throw new Error(`unknown asset reference ${value}`);
      return url;
    }
    if (Array.isArray(value)) return value.map(resolveAssets);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveAssets(v)]));
    return value;
  };

  const manifests = new Map<string, { url: string; integrity: string; manifest: StaticManifest; plain?: { url: string; integrity: string } }>();
  for (const [viewId, view] of Object.entries(config.views)) {
    if (view.manifest === undefined) continue;
    const manifest = resolveAssets(JSON.parse(readFileSync(resolve(dir, view.manifest), 'utf8')));
    const core = validateStaticManifest(manifest);
    // Closed at authoring time: every extension must have a known grammar and pass it.
    const checked = core.ok ? validateExtensions(core.value, KNOWN_EXTENSIONS) : core;
    if (!checked.ok) throw new Error(`manifest ${viewId}: ${JSON.stringify(checked.errors.slice(0, 5))}`);
    if (checked.value.viewId !== viewId) throw new Error(`manifest ${view.manifest} declares viewId "${checked.value.viewId}", config says "${viewId}"`);
    const body = Buffer.from(JSON.stringify(checked.value));
    const url = `/_luxel/m/${viewId}.${sha(body, 'hex').slice(0, 12)}.json`;
    assets.set(url, served(body, TYPES['.json'] as string, MANIFEST_CACHE));
    // ADR-073: a page that holds no pending value is given the manifest without the generated declarations
    // (it carries nothing of them); the full one is named only by a document whose values are pending.
    const plainBody = hasLoadAgain(checked.value) ? Buffer.from(JSON.stringify(withoutLoadAgain(checked.value))) : undefined;
    const plain = plainBody && { url: `/_luxel/m/${viewId}.${sha(plainBody, 'hex').slice(0, 12)}.json`, integrity: `sha256-${sha(plainBody, 'base64')}` };
    if (plain && plainBody) assets.set(plain.url, served(plainBody, TYPES['.json'] as string, MANIFEST_CACHE));
    manifests.set(viewId, { url, integrity: `sha256-${sha(body, 'base64')}`, manifest: checked.value, ...(plain ? { plain } : {}) });
  }

  const pages = new Map<string, string>();
  for (const [viewId, view] of Object.entries(config.views)) pages.set(viewId, readFileSync(resolve(dir, view.page), 'utf8'));
  for (const [id, surface] of Object.entries(config.surfaces ?? {})) pages.set(id, readFileSync(resolve(dir, surface.page), 'utf8'));

  const projections = new Map<string, { projection: CompiledProjection; mapUrl: string }>();
  for (const [viewId, { manifest }] of manifests) {
    const extension = readExtension(manifest, projectionSlots);
    if (!extension) continue;
    if (!extension.ok) throw new Error(`manifest ${viewId}: projection.slots@1 ${JSON.stringify(extension.errors)}`);
    const template = assets.get(extension.value.template);
    const mapFile = assets.get(extension.value.map);
    if (!template || !mapFile) throw new Error(`manifest ${viewId}: the slot template or map is not a declared asset`);
    const map = validateSlotMap(JSON.parse(mapFile.body.toString('utf8')), manifest);
    if (!map.ok) throw new Error(`slot map ${viewId}: ${JSON.stringify(map.errors.slice(0, 5))}`);
    projections.set(viewId, { projection: compileProjection(template.body.toString('utf8'), map.value, { routes: routes.linkable }), mapUrl: extension.value.map });
    // Sprint 12.1 (ADR-058): every link of the template (accepted by the structural check: its address
    // is a view id) goes to a view this host serves, in every variant this view is served in.
    // Sprint 12.3 (C5): or its address is a path of the route table; either way it is followed from
    // every address this template is shown at, and must lead to a page of the table in the same variant.
    // Sprint 12.3 (C15): a template with a sign-out form needs the redirect its answer carries.
    if (config.logout === undefined && hasLogoutForm(template.body.toString('utf8'))) throw new Error(`view ${viewId}: its template has a sign-out form, but the config declares no "logout" destination`);
    const broken = linkProblems(routes, config, viewId, linkTargets(template.body.toString('utf8')));
    if (broken.length) throw new Error(broken[0]);
  }

  // Decision 4 at the host (ADR-016): every view, in every variant, must find each capability it
  // requires among the modules that variant loads. A host that cannot serve a view must not start.
  for (const [viewId, { manifest }] of manifests) {
    for (const [variantId, variant] of Object.entries(config.variants)) {
      if (config.views[viewId]?.variants && !config.views[viewId]?.variants?.includes(variantId)) continue;
      // The modules the page loads must provide what the view requires (on-demand modules serve
      // only the declared fallback).
      const { load } = modulesFor(manifest, variant, layout);
      const provides = load.flatMap((m) => modules.get(m)?.provides ?? []);
      const result = negotiate(manifest, provides);
      if (!result.ok) throw new Error(`view ${viewId}, variant ${variantId}: the runtime modules do not provide ${result.missingRequired.map((c) => `${c.name}@${c.version}`).join(', ')}`);
    }
  }

  return {
    modules,
    layout,
    moduleFiles,
    assets,
    assetUrls,
    manifests,
    pages,
    projections,
    routes,
  };
}

const escapeAttr = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export interface RenderedPage {
  html: string;
  /** The page's own CSP inputs: module and import map hashes, inline CSS hash. */
  scripts: string[];
  styles: string[];
}

/**
 * Fills a page shell's placeholders: {{luxel:styles}} (head), {{luxel:context}} (content),
 * {{luxel:runtime}} (end of body). `filled` (slot projection): each mounted view's filled
 * template and resume block, written inside its context element; then the page carries what the
 * first paint needs (content, per-view CSS) before anything else.
 */
export function renderBootPage(app: BuiltApp, config: HostConfig, viewId: string, variant: string, filled?: ReadonlyMap<string, string>, pending?: PendingPage): RenderedPage {
  const view = config.views[viewId] as HostView;
  const mounted = (view.contexts ?? [viewId]).map((id) => {
    const { url, integrity, manifest, plain } = app.manifests.get(id) as { url: string; integrity: string; manifest: StaticManifest; plain?: { url: string; integrity: string } };
    return { id, manifest, ...(plain && !pending?.views.has(id) ? plain : { url, integrity }) };
  });
  const styleNames = [...new Set([...(config.styles ?? []), ...(view.contexts ?? [viewId]).flatMap((id) => config.views[id]?.styles ?? []), ...(view.styles ?? [])])];
  return assemblePage(app, config, { template: app.pages.get(viewId) as string, address: pageAddress(app, viewId, variant), mounted, variant, styleNames, ...(view.css ? { css: view.css } : {}), ...(view.criticalCss ? { criticalCss: view.criticalCss } : {}), ...(filled ? { filled } : {}), ...(pending ? { pending } : {}) });
}

/**
 * The page of a dynamic surface: one context, a page the server did not fill (the dynamic module
 * projects it from the manifest), the app's global stylesheets.
 */
export function renderSurfacePage(app: BuiltApp, config: HostConfig, surfaceId: string, variant: string, entry: { id: string; url: string; integrity: string; manifest: StaticManifest }): RenderedPage {
  const settings = config.variants[variant] as HostVariant;
  return assemblePage(app, config, { template: app.pages.get(surfaceId) as string, address: pageAddress(app, surfaceId, variant), mounted: [entry], variant, styleNames: config.styles ?? [], settings: { renderer: settings.renderer, ...(settings.profile ? { profile: settings.profile } : {}) } });
}

/**
 * ADR-073: what a document whose load left values pending carries besides its fill. `views`: the mounted views
 * with pending zones (each gets the generated button and status element, decision 8). `refresh`: where a browser
 * without JavaScript is sent for the whole answer (decision 16): a route address and the constant mark.
 */
/**
 * ADR-073 amendment 2 (F7): the address of the no-JavaScript refresh is safe because a page's address is a fixed
 * path of the route table, with nothing of the request in it (routes have no parameters: check/src/routes.ts). The
 * day an address can carry a parameter, a refresh must not repeat it unexamined: anything but a fixed path plus
 * the mark is refused here, so that change cannot pass unnoticed.
 */
export function refreshAddress(address: string): string {
  if (!/^(?:\/|(?:\/[a-z0-9][a-z0-9-]{0,62}){1,8})\?whole$/.test(address)) throw new Error('the refresh of a page with pending values needs a fixed address (ADR-073)');
  return address;
}

/**
 * ADR-078 (0.6.0): the address of the link every document carries for a start that fails: the page's own, as the
 * route table gives it (its declared path, or its id address). A fixed path, with nothing of the request in it,
 * for the same reason as `refreshAddress` and under the same rule: anything else is refused here.
 */
export function pageAddress(app: Pick<BuiltApp, 'routes'>, id: string, variant: string): string {
  const address = app.routes.address(id, variant) ?? `/${variant}/${id}`;
  if (!/^(?:\/|(?:\/[a-z0-9][a-z0-9-]{0,62}){1,8})$/.test(address)) throw new Error('the link of a page to itself needs a fixed address (ADR-078)');
  return address;
}

/** What the host writes for an unexpected failure when the app declares no `messages.unexpected`. */
const UNEXPECTED_MESSAGE = 'Ocurrió un error inesperado. Vuelve a cargar la página.';

export interface PendingPage {
  views: ReadonlySet<string>;
  refresh: string;
}
/** ADR-073 decision 16: the query mark of a whole answer. A wire name, not a setting. */
export const WHOLE_MARK = 'whole';

function assemblePage(
  app: BuiltApp,
  config: HostConfig,
  page: {
    template: string;
    /** The page's own address (`pageAddress`). */
    address: string;
    mounted: { id: string; url: string; integrity: string; manifest: StaticManifest }[];
    variant: string;
    styleNames: string[];
    css?: string;
    criticalCss?: string;
    filled?: ReadonlyMap<string, string>;
    settings?: HostVariant;
    pending?: PendingPage;
  },
): RenderedPage {
  const { template, mounted, variant, filled, pending } = page;
  const settings = page.settings ?? (config.variants[variant] as HostVariant);
  const projected = settings.projection === 'slots';

  /* ── styles ── */
  const scripts = new Set<string>();
  const styles: string[] = [];
  let head = '';
  /** Sprint 8 (ADR-034): the whole page CSS, applied after the paint by the "styles" module. */
  let deferredCss: { url: string; integrity: string } | undefined;
  const css = projected && page.css ? app.assets.get(app.assetUrls.get(page.css) ?? '') : undefined;
  if (projected && page.css && !css) throw new Error(`css: unknown asset "${page.css}"`);
  const critical = css && page.criticalCss ? app.assets.get(app.assetUrls.get(page.criticalCss) ?? '') : undefined;
  if (page.criticalCss && css && !critical) throw new Error(`css: unknown asset "${page.criticalCss}"`);
  const inlineStyle = (text: string) => {
    if (/<\/style/i.test(text)) throw new Error(`css of ${mounted[0]?.id}: "</style" inside CSS`);
    styles.push(`sha256-${sha(text, 'base64')}`);
    head += `<style>${text}</style>`;
  };
  if (css) {
    const envMode = process.env['LUXEL_CSS'];
    const mode = envMode === 'inline' || envMode === 'link' || envMode === 'auto' ? envMode : (config.css?.mode ?? 'auto');
    const budget = inlineBudget(config.css);
    const inline = mode === 'inline' || (mode === 'auto' && fitsInline(css.body, budget));
    if (inline) {
      inlineStyle(css.body.toString('utf8'));
    } else if (mode === 'auto' && critical && fitsInline(critical.body, budget) && app.modules.has('styles')) {
      inlineStyle(critical.body.toString('utf8'));
      deferredCss = { url: app.assetUrls.get(page.css as string) as string, integrity: `sha256-${sha(css.body, 'base64')}` };
    } else {
      head += `<link rel="stylesheet" href="${escapeAttr(app.assetUrls.get(page.css as string) as string)}">`;
    }
  } else {
    for (const name of page.styleNames) {
      const url = app.assetUrls.get(name);
      if (!url) throw new Error(`styles: unknown asset "${name}"`);
      head += `<link rel="stylesheet" href="${escapeAttr(url)}">`;
    }
  }

  // ADR-073 decision 16: without JavaScript the read that brings the pending values is never sent, so the browser is
  // sent once to the same page answered whole. The host writes it; nothing of the request is in it.
  // Amendment 4: the same address is the link each such view carries, and one constant style says when it is seen.
  const whole = pending ? refreshAddress(pending.refresh) : '';
  const linkText = loadAgainText(/<html lang="([^"]*)"/.exec(template)?.[1] ?? '');
  if (pending) {
    head += `<noscript><meta http-equiv="refresh" content="0;url=${escapeAttr(whole)}"></noscript>`;
    inlineStyle(PENDING_STYLE);
  }
  // ADR-078 (0.6.0): every document carries, after its contexts, a link to its own address, and one constant style
  // that shows it when a context never gets a phase (after 8 s) or fails (at once). No script: the case it is for
  // is the one where none of the framework's runs. Without JavaScript the link is not rendered.
  inlineStyle(PHASE_STYLE);
  {
    const text = noScriptStyle(pending !== undefined);
    styles.push(`sha256-${sha(text, 'base64')}`);
    head += `<noscript><style>${text}</style></noscript>`;
  }

  /* ── content ── */
  const context = mounted
    .map(
      ({ id, url, integrity }) =>
        `<div data-luxel-context data-luxel-view="${escapeAttr(id)}" data-luxel-manifest="${escapeAttr(url)}" data-luxel-manifest-integrity="${escapeAttr(integrity)}"` +
        ` data-luxel-renderer="${escapeAttr(settings.renderer)}"${settings.profile ? ` data-luxel-profile="${escapeAttr(settings.profile)}"` : ''}` +
        ` data-luxel-gateway="/_luxel" data-luxel-route="/${escapeAttr(variant)}/{view}"` +
        `${config.transportTimeoutMs ? ` data-luxel-timeout-ms="${config.transportTimeoutMs}"` : ''}>${filled?.get(id) ?? ''}${pending?.views.has(id) ? loadAgainMarkup(whole, linkText) : ''}</div>`,
    )
    .join('')
    .concat(startAgainMarkup(page.address, linkText));

  /* ── runtime: after the content, never competing with the first paint ── */
  const load = new Set<string>();
  const onDemand = new Set<string>();
  for (const { manifest } of mounted) {
    const needs = modulesFor(manifest, settings, app.layout);
    for (const m of needs.load) load.add(m);
    for (const m of needs.onDemand) onDemand.add(m);
  }
  // ADR-073 decision 5: a document with pending zones loads the module that asks for them, as a script of the page.
  if (pending && app.layout.parts) load.add(app.layout.parts);
  const module = (name: string) => {
    const m = app.modules.get(name);
    if (!m) throw new Error(`runtime module "${name}" is not available`);
    return m;
  };
  const mapped = [...new Set([...load, ...onDemand])].filter((m) => m !== 'core').sort();
  let runtime = '';
  if (mapped.length) {
    // The core imports these as "luxel:<name>"; integrity covers modules loaded on demand too.
    const importMap = JSON.stringify({
      imports: Object.fromEntries(mapped.map((m) => [`luxel:${m}`, module(m).url])),
      integrity: Object.fromEntries(mapped.map((m) => [module(m).url, module(m).integrity])),
    });
    scripts.add(`sha256-${sha(importMap, 'base64')}`);
    runtime += `<script type="importmap">${importMap}</script>`;
  }
  const env = process.env['LUXEL_BOOT_PRELOAD'];
  const preload = env === undefined ? config.preload === true : env === '1';
  // The runtime fetches manifests (with their integrity) and state with credentials "same-origin"
  // (crossorigin="anonymous"). A filled page asks for the manifest at low priority: it is not
  // needed to paint. A page the runtime renders keeps the Sprint 4 preloads (ADR-008).
  // (No integrity attribute on the preload: Chromium ignores it for fetch destinations,
  // crbug.com/981419; the runtime's own fetch carries the manifest's integrity.)
  for (const { id, url } of mounted) {
    if (projected) runtime += `<link rel="preload" href="${escapeAttr(url)}" as="fetch" crossorigin="anonymous" fetchpriority="low">`;
    else if (preload) runtime += `<link rel="preload" href="${escapeAttr(url)}" as="fetch" crossorigin="anonymous"><link rel="preload" href="/_luxel/view/${escapeAttr(id)}" as="fetch" crossorigin="anonymous">`;
  }
  for (const name of ['core', ...[...load].filter((m) => m !== 'core').sort()]) {
    const m = module(name);
    runtime += `<script type="module" src="${escapeAttr(m.url)}" integrity="${escapeAttr(m.integrity)}"${projected ? ' fetchpriority="low"' : ''}></script>`;
  }
  for (const name of ['core', ...mapped]) scripts.add(module(name).integrity);
  if (deferredCss) {
    // After everything that matters for the paint and the runtime: a low-priority preload (it
    // blocks nothing) that the "styles" module turns into the page's stylesheet.
    const m = module('styles');
    runtime += `<link rel="preload" href="${escapeAttr(deferredCss.url)}" as="style" integrity="${escapeAttr(deferredCss.integrity)}" fetchpriority="low" data-luxel-css>`;
    runtime += `<script type="module" src="${escapeAttr(m.url)}" integrity="${escapeAttr(m.integrity)}" fetchpriority="low"></script>`;
    scripts.add(m.integrity);
  }

  for (const placeholder of ['{{luxel:styles}}', '{{luxel:context}}', '{{luxel:runtime}}']) {
    if (!template.includes(placeholder)) throw new Error(`page for ${mounted[0]?.id} lacks ${placeholder}`);
  }
  // One pass, with a function: inserted text (a filled page carries user data) is never scanned
  // for placeholders again, and `$&`, `$'`, `$\`` in it are never read as replacement patterns.
  const values: Record<string, string> = { styles: head, context, runtime };
  const html = template.replace(/\{\{luxel:(styles|context|runtime)\}\}/g, (_match, name: string) => values[name] as string);
  return { html, scripts: [...scripts], styles };
}

/**
 * Sprint 8 (early send, ADR-033): what of a filled page does not depend on the data, computed once
 * per view and variant. `early` is the page up to its content (head, critical CSS, the empty context
 * element); `pieces` are the page's static parts around each view's fill;
 * `sent` is how much of the first view's fill already left with `early`; `errorTail` closes what is
 * open at the cut and writes the view's compiled, generic error state (its "unexpected" message,
 * in the view's error class) instead of the rest: no detail, no resume block, no runtime.
 */
export interface PageShape {
  page: RenderedPage;
  early: string;
  pieces: string[];
  sent: number;
  errorTail: string;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const marker = (i: number) => `\u0000luxel-fill-${i}\u0000`;

export function pageShape(app: BuiltApp, config: HostConfig, viewId: string, variant: string, mounted: string[]): PageShape {
  const page = renderBootPage(app, config, viewId, variant, new Map(mounted.map((id, i) => [id, marker(i)])));
  const pieces: string[] = [];
  let rest = page.html;
  for (const i of mounted.keys()) {
    const at = rest.indexOf(marker(i));
    if (at < 0) throw new Error(`page ${viewId}: no place for the fill of ${mounted[i]}`);
    pieces.push(rest.slice(0, at));
    rest = rest.slice(at + marker(i).length);
  }
  pieces.push(rest);
  // The cut is at the start of the page's content (the empty context element): head, critical CSS
  // and nothing that paints. A partial template paints and then moves when the rest arrives in a
  // centered layout (the device panel measured CLS 0.129 with the template's first chunk sent early).
  const prefix = '';
  const early = `${pieces[0]}${prefix}`;
  // Elements open at the cut (style, script and comments skipped; templates are well formed).
  const stack: { tag: string; context: boolean }[] = [];
  const scan = early.replace(/<!--[\s\S]*?-->|<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  for (const m of scan.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g)) {
    const [, closing, name, rest2] = m as unknown as [string, string, string, string];
    const tag = name.toLowerCase();
    if (tag === '!doctype' || VOID.has(tag) || rest2.endsWith('/')) continue;
    if (closing) {
      const index = stack.map((e) => e.tag).lastIndexOf(tag);
      if (index >= 0) stack.splice(index);
    } else stack.push({ tag, context: /\sdata-luxel-context\b/.test(rest2) });
  }
  const contextAt = stack.findIndex((e) => e.context);
  const inside = contextAt < 0 ? [] : stack.slice(contextAt + 1);
  const outside = contextAt < 0 ? stack : stack.slice(0, contextAt + 1);
  const manifest = app.manifests.get(mounted[0] as string)?.manifest;
  const message = manifest?.messages?.unexpected ?? UNEXPECTED_MESSAGE;
  const errorClass = findErrorClass(manifest);
  const close = (list: { tag: string }[]) => list.map((e) => `</${e.tag}>`).reverse().join('');
  const errorTail = `${close(inside)}<p role="alert"${errorClass ? ` class="${escapeAttr(errorClass)}"` : ''}>${escapeAttr(message)}</p>${close(outside)}`;
  return { page, early, pieces, sent: prefix.length, errorTail };
}

function findErrorClass(manifest: StaticManifest | undefined): string | undefined {
  let found: string | undefined;
  const walk = (node: unknown): void => {
    if (found || !node || typeof node !== 'object') return;
    const n = node as { errorClass?: string; children?: unknown[] };
    if (typeof n.errorClass === 'string') found = n.errorClass;
    for (const c of n.children ?? []) walk(c);
  };
  walk((manifest?.extensions?.['render.dom@1'] as { root?: unknown } | undefined)?.root);
  return found;
}

/** Capture the adapter fields used by the host and keep its receiver for calls. */
function snapshotAdapter(view: ViewAdapter): ViewAdapter {
  const { viewId, public: isPublic, checksSessionInTransaction, subjectWrites, load, handleEvent, mayLoad } = view;
  const adapter: ViewAdapter = {
    viewId,
    ...(isPublic === undefined ? {} : { public: isPublic }),
    ...(checksSessionInTransaction === undefined ? {} : { checksSessionInTransaction }),
    ...(subjectWrites === undefined ? {} : { subjectWrites: Object.freeze([...subjectWrites]) }),
    load: (session, options) => Reflect.apply(load, view, options === undefined ? [session] : [session, options]),
    handleEvent: (session, event) => Reflect.apply(handleEvent, view, [session, event]),
    ...(mayLoad ? { mayLoad: (session: GatewaySession) => Reflect.apply(mayLoad, view, [session]) } : {}),
  };
  return Object.freeze(adapter);
}

/**
 * The views a host serves: the bindings' adapters plus, for handlers written with
 * defineEvent/defineLoad (ADR-018), the adapters @luxel-framework/server builds with the framework's
 * idempotency, transaction, version control and authorization. Shared with the security tests.
 */
export async function loadViews(
  config: HostConfig,
  dir: string,
  app: BuiltApp,
): Promise<{ bindings: Bindings; views: ViewAdapter[]; contract: Record<string, ServerViewContract & { paths?: SurfaceContractView['paths'] }>; surface?: (spec: { viewId: string; contractView: string; zones: ServerViewContract['zones']; manifest: StaticManifest }) => ServerViewAdapter }> {
  const contractFile = resolve(dir, '.luxel', 'events.json');
  const contract = existsSync(contractFile) ? (JSON.parse(readFileSync(contractFile, 'utf8')) as { views: Record<string, ServerViewContract> }).views : {};
  for (const [viewId, view] of Object.entries(contract)) {
    const policies = Object.fromEntries(Object.entries(view.events).map(([event, spec]) => [event, spec.policy ?? null]));
    const [problem] = checkTargetDeclarations(viewId, { file: '.luxel/events.json', line: 1, column: 1 }, view.subject, policies, config.views[viewId]?.static === true);
    if (problem) throw new Error(`${problem.code}: ${problem.message}`);
    if (view.subject !== undefined && view.subject !== 'none' && !config.events) {
      throw new Error(`LUXEL-E076: view "${viewId}" needs its subject resolver in the server bundle`);
    }
  }
  const surfaces = Object.values(config.surfaces ?? {});
  const proven = surfaces.length ? surfaceHandlerProof(dir, config.events) : undefined;
  const checkSurfaceContracts = (definitions?: readonly Definition[]) => {
    if (!proven) return;
    const events = definitions?.flatMap((definition) => {
      if (definition.kind !== 'event') return [];
      const original = screenEventHandler(definition.handler);
      return [{ view: definition.view, event: definition.event, handler: original ?? definition.handler, screen: original !== undefined }];
    });
    for (const surface of surfaces) {
      if (surfaceContractNeedsSignIn(config.views, surface.contract, (view) => !proven(view, contract[view]?.events, events))) throw new HostStartError('LUXEL-S056');
    }
  };
  checkSurfaceContracts();
  // Module exports are live. Capture them before any later import or caller can change them.
  const module = (await import(pathToFileURL(resolve(dir, config.bindings)).href)) as Bindings;
  const { views, ...exported } = module;
  let boundViews: ViewAdapter[] = [];
  if (Object.hasOwn(module, 'views')) {
    if (!Array.isArray(views)) throw new HostStartError('LUXEL-S030', { binding: 'views' });
    const iterator = views[Symbol.iterator];
    if (typeof iterator !== 'function') throw new HostStartError('LUXEL-S030', { binding: 'views' });
    boundViews = Array.from({ [Symbol.iterator]: () => Reflect.apply(iterator, views, []) }, snapshotAdapter);
  }
  const bindings: Bindings = Object.freeze({ ...exported, ...(views === undefined ? {} : { views: boundViews }) });
  // ADR-018: views written with defineEvent/defineLoad become adapters with the framework's
  // idempotency, transaction, version control and authorization; hand-written adapters stay.
  let defined: ViewAdapter[] = [];
  let surface: ((spec: { viewId: string; contractView: string; zones: ServerViewContract['zones']; manifest: StaticManifest }) => ServerViewAdapter) | undefined;
  if (config.events) {
    const module = (await import(pathToFileURL(resolve(dir, config.events)).href)) as Record<string, unknown>;
    const definitions: Definition[] = [];
    for (const value of Object.values(module).flat()) {
      if (typeof value !== 'object' || value === null) continue;
      const kind = (value as Definition).kind;
      if (kind === 'subject') {
        const { view, resource, resolve } = value as Extract<Definition, { kind: 'subject' }>;
        definitions.push({ kind, view, resource, resolve });
      } else if (kind === 'load') {
        const { view, load } = value as Extract<Definition, { kind: 'load' }>;
        definitions.push({ kind, view, load });
      } else if (kind === 'event') {
        const { view, event, handler, authorize, lock, compare } = value as Extract<Definition, { kind: 'event' }>;
        definitions.push({ kind, view, event, handler, ...(authorize ? { authorize } : {}), ...(lock ? { lock } : {}), ...(compare ? { compare } : {}) });
      }
    }
    checkSurfaceContracts(definitions);
    if (!bindings.eventStore || !bindings.formatMoney) throw new Error('bindings: handlers written with defineEvent need `eventStore` and `formatMoney`');
    const locale = config.locale;
    const scopes = bindings.scopes;
    const factory = createAdapterFactory({
      contract,
      definitions,
      store: bindings.eventStore,
      formatMoney: bindings.formatMoney,
      // Sprint 7: values formatted by the host, in the page's language (the browser formats nothing).
      ...(locale ? { formatters: (lang: string) => intlFormatters(lang, locale.currency), lang: (viewId: string) => config.views[viewId]?.lang, defaultLang: locale.lang } : {}),
      ...(scopes ? { scopes: Object.freeze({ ...scopes }) } : {}),
      manifest: (viewId) => app.manifests.get(viewId)?.manifest,
      isPublic: (viewId) => config.views[viewId]?.public === true,
      isStatic: (viewId) => config.views[viewId]?.static === true,
      onTextReplaced: () => jsonLogger('warn', 'luxel.text.replaced', { code: 'LUXEL-W005', reqId: requestScope()?.id }),
    });
    defined = factory.adapters as ViewAdapter[];
    surface = factory.surface;
    // Sprint 7: a view compiled in another language runs its contract view's handlers.
    for (const [viewId, view] of Object.entries(config.views)) {
      if (!view.contract || view.manifest === undefined) continue;
      const manifest = app.manifests.get(viewId)?.manifest;
      if (!manifest || !contract[view.contract]) throw new Error(`view "${viewId}": contract view "${view.contract}" has no handlers`);
      defined.push(factory.surface({ viewId, contractView: view.contract, zones: (contract[view.contract] as ServerViewContract).zones, manifest }) as ViewAdapter);
    }
    for (const adapter of defined) if (boundViews.some((v) => v.viewId === adapter.viewId)) throw new Error(`view "${adapter.viewId}" has both a hand-written adapter and defineEvent handlers`);
  }
  return { bindings, views: [...boundViews, ...defined], contract, ...(surface ? { surface } : {}) };
}

/**
 * Sprint 9 (H-PROD-CONFIG, ADR-040): a host that cannot run safely refuses to start. B1: the message is only the
 * coded text (start-codes.ts), never a value; `refusals`: every refusal found at once, the first being `code`.
 */
/** B1: the validated refusals and their text, captured when the error was constructed. */
const STARTED = new WeakMap<object, { readonly refusals: readonly StartRefusal[]; readonly text: string }>();
export class HostStartError extends Error {
  readonly code: StartCode;
  readonly params: StartParams;
  readonly refusals: readonly StartRefusal[];
  constructor(code: StartCode, params: StartParams = {}, also: readonly StartRefusal[] = []) {
    const refusals = Object.freeze([{ code, params }, ...also].map((refusal) => {
      const { code, params } = refusal;
      return Object.freeze({ code: isStartCode(code) ? code : ('LUXEL-S099' as const), params: safeParams(params) });
    }));
    const text = refusals.map(formatRefusal).join('; ');
    super(text);
    STARTED.set(this, { refusals, text });
    this.code = (refusals[0] as StartRefusal).code;
    this.params = (refusals[0] as StartRefusal).params;
    this.refusals = refusals;
  }
  /** Every refusal of a non-empty list, the first one as `code` and `params`. */
  static of(refusals: readonly StartRefusal[]): HostStartError {
    return refusalError(refusals);
  }
}

function refusalError(refusals: readonly StartRefusal[]): HostStartError {
  const [first = { code: 'LUXEL-S099' as const, params: {} }, ...rest] = refusals;
  return new HostStartError(first.code, first.params, rest);
}

/** What luxel-host and `luxel dev` print of a failed start: the codes and the code reference, never a message. */
export const startFailure = (error: unknown): string => {
  const recorded = STARTED.get(error as object) ?? STARTED.get(coded(error));
  return `${recorded?.text}; see ${START_CODES_DOC}`;
};

/** B1: a route table with a problem: the problem's kind and its `luxel check` code, never the message (it quotes paths). */
const routesRefusal = (problems: readonly RouteProblem[]): HostStartError => {
  const { kind } = problems[0] as RouteProblem;
  return new HostStartError('LUXEL-S018', { cause: routeProblemCode({ kind }), kind, count: problems.length });
};

/**
 * B1: copy a recorded refusal, or use the failure's start code, the given fallback code, or LUXEL-S099.
 */
const coded = (error: unknown, code?: StartCode): HostStartError => {
  const recorded = STARTED.get(error as object);
  if (recorded) return Object.freeze(refusalError(recorded.refusals));
  const { error: cause, ref } = failureFields(error);
  // P4: the code captured by failureFields is accepted only for the corresponding framework error.
  if (cause === 'LUXEL-S047' || cause === 'LUXEL-S048') {
    const errorClass = cause === 'LUXEL-S047' ? EventStoreCapabilityError : LockScopeError;
    try {
      if (error instanceof errorClass) return Object.freeze(new HostStartError(cause));
    } catch {
      // The prototype lookup may throw for a proxy. Use the same fallback as an uncoded error.
    }
    return Object.freeze(code ? new HostStartError(code) : new HostStartError('LUXEL-S099', { ref }));
  }
  if (isStartCode(cause)) return Object.freeze(new HostStartError(cause));
  if (code) return Object.freeze(new HostStartError(code));
  return Object.freeze(new HostStartError('LUXEL-S099', { ...(cause === 'uncoded' ? {} : { cause }), ref }));
};

/** `run()`, or (B1) the coded refusal of what it threw: `code` for anything but a HostStartError or a start code. */
export function attempt<T>(run: () => T, code: StartCode): T {
  try {
    return run();
  } catch (error) {
    throw coded(error, code);
  }
}

/**
 * B1, the configuration as luxel-host reads it (a start and --check): an unreadable file or invalid JSON is
 * LUXEL-S010, anything else readHostConfig refuses LUXEL-S011 (or its own code: routes, the support matrix).
 */
export function readStartConfig(path: string): { config: HostConfig; dir: string } {
  try {
    return readHostConfig(path);
  } catch (error) {
    if (error instanceof SyntaxError) throw new HostStartError('LUXEL-S010', { reason: 'not-json' });
    if (typeof (error as { errno?: unknown } | null)?.errno === 'number') throw new HostStartError('LUXEL-S010', { reason: 'unreadable' });
    throw coded(error, 'LUXEL-S011');
  }
}

/** Ninth owner set (docs/guide/support-matrix.md): a combination stage S1-A does not support. */
function streamRefusal(identity: unknown, settings: { stream?: unknown; views?: Readonly<Record<string, { stream?: unknown } | undefined>> }): HostStartError | null {
  const env = process.env['LUXEL_STREAM'];
  const refusal = identityStreamRefusal(identity, settings, { LUXEL_STREAM: env });
  if (!refusal) return null;
  // B1: where streaming is asked for (a closed set), never which view.
  const source = [...(settings.stream === true ? ['app'] : []), ...(Object.values(settings.views ?? {}).some((view) => view?.stream === true) ? ['view'] : []), ...(env === '1' ? ['env'] : [])].join('-');
  return new HostStartError(refusal.code as StartCode, { source });
}

/** LUXEL-M001 for the early production check: the config's `identity`, read as data, with LUXEL_STREAM=1. */
function earlyStreamRefusal(configPath: string): HostStartError | null {
  let identity: unknown;
  try {
    identity = (JSON.parse(readFileSync(configPath, 'utf8')) as { identity?: unknown } | null)?.identity;
  } catch {
    return null;
  }
  return streamRefusal(identity, {});
}

/**
 * Ninth owner set (stage S1-A, LUXEL-M002): the bundled factory that made `store` ("memory", "postgres"), or null.
 * Established from the object itself, never from its `kind`: every watchSessionStore layer must call the store
 * beneath it as that store is now (watchedSessionStore), and the store at the bottom must be one the factory made,
 * unchanged: createMemorySessionStore's own record (this package), or createPgSessionStore's, asked of the
 * @luxel-framework/postgres the bindings resolve (the copy they import; nothing when it is not installed).
 * An admitted store is FROZEN in the turn it was judged in (the layers are frozen when made), so the methods that
 * were judged are the ones luxel-host calls for as long as it runs: none can be replaced afterwards.
 */
async function bundledStoreMaker(store: SessionStore, bindingsFile: string): Promise<'memory' | 'postgres' | null> {
  const judge = (isPg?: unknown): 'memory' | 'postgres' | null => {
    const base = watchedSessionStore(store);
    const maker = base === null ? null : isMemorySessionStore(base) ? 'memory' : typeof isPg === 'function' && isPg(base) === true ? 'postgres' : null;
    if (maker) Object.freeze(base);
    return maker;
  };
  const memory = judge();
  if (memory) return memory;
  let postgres: { isPgSessionStore?: unknown };
  try {
    postgres = (await import(pathToFileURL(createRequire(bindingsFile).resolve('@luxel-framework/postgres')).href)) as { isPgSessionStore?: unknown };
  } catch {
    return null;
  }
  // Judged again whole after the wait, and frozen in that turn.
  return judge(postgres.isPgSessionStore);
}

/**
 * Sprint 10 (ADR-046): static views, filled once per slots variant with a state read without a
 * session, a placeholder view token no gateway accepts and no CSRF token (the runtime then asks for
 * a form token before each send). Sprint 11: exported, so `luxel sign --prepare` hashes the very pages the
 * host will serve (ADR-048); a load that returns something else at start-up stops the host.
 */
export async function fillStaticPages(config: HostConfig, app: BuiltApp, views: readonly ViewAdapter[]): Promise<Map<string, { file: Served; page: RenderedPage }>> {
  const staticPages = new Map<string, { file: Served; page: RenderedPage }>();
  for (const [viewId, view] of Object.entries(config.views)) {
    if (!view.static) continue;
    if (!view.public) throw new HostStartError('LUXEL-S041');
    const adapter = views.find((v) => v.viewId === viewId);
    if (!adapter) throw new HostStartError('LUXEL-S042');
    for (const [variant, spec] of Object.entries(config.variants)) {
      if (spec.projection !== 'slots' || (view.variants && !view.variants.includes(variant))) continue;
      const { projection } = app.projections.get(viewId) as { projection: CompiledProjection };
      const { stateVersion, zones, fill } = await adapter.load(STATIC_SESSION);
      // Sprint 12.3 (C14): a static page is filled once, at start, under the same bound as any state.
      stateWithinBounds((app.manifests.get(viewId) as { manifest: StaticManifest }).manifest, zones);
      const state = { vsa: PROTOCOL_VERSION, type: 'DynamicState' as const, viewId, stateVersion, viewToken: STATIC_PLACEHOLDER_TOKEN, zones };
      const checked = validateDynamicState(state);
      if (!checked.ok) throw new HostStartError('LUXEL-S043');
      const filled = new Map([[viewId, fillProjection(projection, checked.value, '', 'luxel-resume', fill)]]);
      const page = renderBootPage(app, config, viewId, variant, filled);
      staticPages.set(`${variant}/${viewId}`, { file: served(Buffer.from(page.html), TYPES['.html'] as string, STATIC_CACHE), page });
    }
  }
  return staticPages;
}

/**
 * Sprint 11 (ADR-048): the sha256 of every file the host serves from the build: runtime modules,
 * assets (templates, slot maps, stylesheets), manifests as served, and the static pages
 * (`static:<variant>/<view>`). Filled private pages are not artifacts (their template is).
 */
export function servedHashes(app: BuiltApp, staticPages: ReadonlyMap<string, { file: Served }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [url, file] of app.moduleFiles) out[url] = sha256(file.body);
  for (const [url, file] of app.assets) out[url] = sha256(file.body);
  for (const [key, { file }] of staticPages) out[`static:${key}`] = sha256(file.body);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

const ENV_CHOICES: Record<string, readonly string[]> = {
  LUXEL_ENV: ['production', 'development', 'test'],
  LUXEL_STREAM: ['0', '1'],
  LUXEL_CSS: ['inline', 'link', 'auto'],
  LUXEL_BOOT_PRELOAD: ['0', '1'],
  LUXEL_GATEWAY_LOG: ['0', '1'],
  LUXEL_ACCESS_LOG: ['0', '1'],
};
/** The defaults of the control lists' poll and of the stale ceiling (ADR-075 A1.3: five minutes, 60 default polls). */
const DEFAULT_REVOCATION_POLL_MS = 5_000;
const DEFAULT_CONTROL_STALE_MAX_MS = 300_000;
const ENV_INTEGERS = ['LUXEL_VIEW_TOKEN_TTL_MS', 'LUXEL_NODES', 'LUXEL_SHUTDOWN_GRACE_MS', 'LUXEL_SHUTDOWN_DELAY_MS', 'LUXEL_REVOCATION_POLL_MS'];

/** A problem of the environment: its coded refusal and its `productionProblems` text. */
export interface ProductionRefusal extends StartRefusal {
  readonly text: string;
}
type ProductionStores = {
  sessions?: Pick<SessionStore, 'kind' | 'shared'>;
  rateLimiter?: RateLimiter;
  loadRateLimiter?: RateLimiter;
  staticViews?: boolean;
  signInViews?: boolean;
  publicSessionViews?: boolean;
  dynamicSurfaces?: boolean;
  publicRateLimiter?: RateLimiter;
  anonymousRateLimiter?: RateLimiter;
  sessionStartLimiter?: RateLimiter;
  surfaceStore?: Pick<SurfaceStore, 'shared'>;
  replayGuard?: ReplayGuard;
  revocations?: RevocationList;
  containment?: Pick<ContainmentList, 'shared'>;
  eventStore?: { shared?: unknown };
};

/** Everything that keeps a host from starting in production, without any value in the text. */
export function productionProblems(env: NodeJS.ProcessEnv, stores: ProductionStores): string[] {
  return productionRefusals(env, stores).map((refusal) => refusal.text);
}

/** The same problems as coded refusals (B1): what a refused start prints. */
export function productionRefusals(env: NodeJS.ProcessEnv, stores: ProductionStores, level: ReturnType<typeof provenanceLevel> = provenanceLevel(env)): ProductionRefusal[] {
  const problems: ProductionRefusal[] = [];
  const add = (code: StartCode, params: StartParams, text: string) => problems.push({ code, params, text });
  if (typeof level !== 'string') add(level.code, level.params ?? {}, 'LUXEL_PROVENANCE_LEVEL must be strict or off. Off in production requires LUXEL_PROVENANCE_FORCE_OFF=1');
  for (const [name, choices] of Object.entries(ENV_CHOICES)) {
    const value = env[name];
    if (value !== undefined && !choices.includes(value)) add('LUXEL-S001', { var: name }, `${name} must be one of ${choices.join(', ')}`);
  }
  for (const name of ENV_INTEGERS) {
    const value = env[name];
    if (value !== undefined && !/^[1-9][0-9]{0,9}$/.test(value)) add('LUXEL-S001', { var: name }, `${name} must be a positive integer`);
  }
  // ADR-075 (A1.3, A2.1, A2.3): the ceiling on serving writes with a control list that cannot be read. A whole number
  // of milliseconds, at least two polls (one slow read must not refuse writes); 0 means no ceiling, never in production.
  const ceiling = env['LUXEL_CONTROL_STALE_MAX_MS'];
  if (ceiling !== undefined) {
    const pollMs = /^[1-9][0-9]{0,9}$/.test(env['LUXEL_REVOCATION_POLL_MS'] ?? '') ? Number(env['LUXEL_REVOCATION_POLL_MS']) : DEFAULT_REVOCATION_POLL_MS;
    const valid = /^(0|[1-9][0-9]{0,9})$/.test(ceiling) && (ceiling === '0' ? env['LUXEL_ENV'] !== 'production' : Number(ceiling) >= 2 * pollMs);
    if (!valid) add('LUXEL-S001', { var: 'LUXEL_CONTROL_STALE_MAX_MS' }, 'LUXEL_CONTROL_STALE_MAX_MS must be a whole number of milliseconds, at least twice LUXEL_REVOCATION_POLL_MS (0, no ceiling, is refused in production)');
  }
  const revoked = env['LUXEL_REVOKED_BUILDS'];
  if (revoked !== undefined && !revoked.split(',').every((d) => BUILD_DIGEST.test(d.trim()))) add('LUXEL-S001', { var: 'LUXEL_REVOKED_BUILDS' }, 'LUXEL_REVOKED_BUILDS must list build digests (64 hex characters), separated by commas');
  if (level === 'strict' && env['LUXEL_PROVENANCE_KEYS'] !== undefined) {
    try {
      parseProvenanceKeys(env['LUXEL_PROVENANCE_KEYS']);
    } catch (error) {
      add('LUXEL-S001', { var: 'LUXEL_PROVENANCE_KEYS' }, error instanceof Error ? error.message : 'LUXEL_PROVENANCE_KEYS is invalid');
    }
  }
  // Sprint 12.6 (E1): the trusted hops, addresses or CIDRs; no trust-all value.
  try {
    parseTrustedProxies(env['LUXEL_TRUST_PROXY']);
  } catch (error) {
    add('LUXEL-S001', { var: 'LUXEL_TRUST_PROXY' }, error instanceof Error ? error.message : 'LUXEL_TRUST_PROXY is invalid');
  }
  if (env['LUXEL_HOSTS'] !== undefined) {
    try {
      parseAllowedHosts(env['LUXEL_HOSTS']);
    } catch (error) {
      add('LUXEL-S001', { var: 'LUXEL_HOSTS' }, error instanceof Error ? error.message : 'LUXEL_HOSTS is invalid');
    }
  }
  if (env['LUXEL_ENV'] !== 'production') return problems;
  if (!env['LUXEL_VIEW_KEYS']) add('LUXEL-S002', { var: 'LUXEL_VIEW_KEYS' }, 'LUXEL_VIEW_KEYS is required in production (no key is generated at start-up)');
  // Sprint 12 (SEC-S12): production answers only its own names.
  if (!env['LUXEL_HOSTS']) add('LUXEL-S002', { var: 'LUXEL_HOSTS' }, 'LUXEL_HOSTS is required in production (the host names this app answers to, separated by commas)');
  // Sprint 11 (ADR-048): production serves only a signed build whose files all match.
  if (level === 'strict' && !env['LUXEL_PROVENANCE_KEYS']) add('LUXEL-S002', { var: 'LUXEL_PROVENANCE_KEYS' }, 'LUXEL_PROVENANCE_KEYS is required in production (the host serves only a signed build: `luxel sign`)');
  const nodes = Number(env['LUXEL_NODES'] ?? 1);
  if (nodes > 1) {
    const {
      sessions, rateLimiter, loadRateLimiter, staticViews, signInViews, publicSessionViews, dynamicSurfaces,
      replayGuard, publicRateLimiter, anonymousRateLimiter, sessionStartLimiter, surfaceStore, revocations, containment, eventStore,
    } = stores;
    if (!sessions) add('LUXEL-S004', { binding: 'sessionStore' }, `LUXEL_NODES=${nodes} needs a SessionStore in the bindings (sessionStore)`);
    else if (sessions.shared !== true) {
      const store = kindOf(sessions.kind);
      add('LUXEL-S004', { binding: 'sessionStore', store }, `LUXEL_NODES=${nodes} with the "${store}" session store: every node needs the same sessions (postgres or delegated)`);
    }
    if (rateLimiter?.shared !== true) add('LUXEL-S004', { binding: 'rateLimiter' }, `LUXEL_NODES=${nodes} needs a shared rate limiter in the bindings (rateLimiter): an in-memory one multiplies the limit by the nodes`);
    // Sprint 12 (RT-6): page and state loads are limited globally too.
    if (loadRateLimiter && loadRateLimiter.shared !== true) add('LUXEL-S004', { binding: 'loadRateLimiter' }, `LUXEL_NODES=${nodes} with a loadRateLimiter in memory: every node needs the same load buckets (a shared limiter, or none to use rateLimiter)`);
    // Sprint 10 (ADR-046): a static view's form tokens are spent once.
    if (staticViews && replayGuard?.shared !== true) add('LUXEL-S004', { binding: 'replayGuard' }, `LUXEL_NODES=${nodes} with static views needs a shared replay guard in the bindings (replayGuard): otherwise a form token can be used once per node`);
    if ((staticViews || signInViews) && publicRateLimiter?.shared !== true) add('LUXEL-S004', { binding: 'publicRateLimiter' }, `LUXEL_NODES=${nodes} with static or public sign-in views needs a shared login rate limiter in the bindings (publicRateLimiter)`);
    if ((publicSessionViews || anonymousRateLimiter) && anonymousRateLimiter?.shared !== true) add('LUXEL-S004', { binding: 'anonymousRateLimiter' }, `LUXEL_NODES=${nodes} needs a shared rate limiter for anonymous events (anonymousRateLimiter)`);
    if ((publicSessionViews || sessionStartLimiter) && sessionStartLimiter?.shared !== true) add('LUXEL-S004', { binding: 'sessionStartLimiter' }, `LUXEL_NODES=${nodes} needs a shared rate limiter for anonymous session starts (sessionStartLimiter)`);
    if ((dynamicSurfaces || surfaceStore) && surfaceStore?.shared !== true) add('LUXEL-S004', { binding: 'surfaceStore' }, `LUXEL_NODES=${nodes} needs a shared store for projected dynamic surfaces (surfaceStore)`);
    // Sprint 11 (ADR-048): a revoked build must stop on every node, not only on the one told.
    if (revocations?.shared !== true) add('LUXEL-S004', { binding: 'revocations' }, `LUXEL_NODES=${nodes} needs a shared revocation list in the bindings (revocations)`);
    // ADR-075 decision 5: a containment list, when the app binds one, must reach every node.
    if (containment && containment.shared !== true) add('LUXEL-S004', { binding: 'containment' }, `LUXEL_NODES=${nodes} with a containment list in memory: every node needs the same list (containment)`);
    if (eventStore && eventStore.shared !== true) add('LUXEL-S004', { binding: 'eventStore' }, `LUXEL_NODES=${nodes}: every node needs the same event store (eventStore): with one per process an event id runs once per node`);
  }
  if (env['LUXEL_STREAM'] !== undefined) add('LUXEL-S003', { var: 'LUXEL_STREAM' }, 'LUXEL_STREAM is a measurement override; set "stream" per view in luxel.config instead');
  // Sprint 11 (red team RT-10): server timing opens an unauthenticated measurement endpoint.
  if (env['LUXEL_SERVER_TIMING'] !== undefined) add('LUXEL-S003', { var: 'LUXEL_SERVER_TIMING' }, 'LUXEL_SERVER_TIMING is a measurement switch (it opens an unauthenticated endpoint); never in production');
  return problems;
}

/** A whole number of milliseconds from `least` to `most` in the environment variable `name`, or undefined when unset. */
function readEnvMs(name: string, least: number, most: number): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < least || value > most) throw new HostStartError('LUXEL-S001', { var: name });
  return value;
}

/**
 * Sprint 12.6 (E4, the clock margin; docs/guide/production.md): the deadlines of a session open are chosen by one clock
 * and judged by another (the hosts of a deployment and, for a delegated store, its backend), which are assumed to agree
 * within the clock margin. Where the session store offers a reference clock (`SessionStore.now`), this host's clock is
 * compared with it at start (clock-check.ts): readiness holds only once the skew is proven within the margin; beyond it
 * (LUXEL-C001) or not yet measured (LUXEL-C002, retried) /healthz answers 503. No store, or one without a reference
 * clock: nothing is checked.
 */
function storeClockCheck(store: SessionStore | undefined, kind: string, marginMs: number): ClockCheck | undefined {
  const read = store?.now;
  if (store === undefined || typeof read !== 'function') return undefined;
  return startClockCheck({ read: () => Reflect.apply(read, store, []), marginMs, store: kind, log: (level, msg, fields) => jsonLogger(level, msg, fields) });
}

export interface RunningHost {
  port: number;
  /** Stops at once (tests). */
  close: () => Promise<void>;
  /**
   * Graceful stop: /healthz answers 503, no new connection is accepted, requests in flight finish
   * (up to `graceMs`), then the remaining connections are closed.
   */
  shutdown: (graceMs?: number, delayMs?: number) => Promise<void>;
}

/**
 * `listenHost`: the address to listen on (default: every interface, as a server behind a proxy needs).
 * Sprint 11: `luxel dev` passes 127.0.0.1 (a development host is never reachable from the network).
 */
export function startHost(configPath: string, port: number, listenHost?: string): Promise<RunningHost> {
  return startHostWithJwksClock(configPath, port, listenHost);
}

/** Internal host entry point for tests that advance JWKS expiry independently of sessions and tokens. */
export function startHostWithJwksClock(configPath: string, port: number, listenHost?: string, jwksNow?: () => number): Promise<RunningHost> {
  // B1: the public start rejects with a coded HostStartError only, whatever a callee threw (its message is dropped).
  try {
    return runHost(configPath, port, listenHost, jwksNow).catch((error: unknown) => Promise.reject(coded(error)));
  } catch (error) {
    return Promise.reject(coded(error));
  }
}
async function runHost(configPath: string, port: number, listenHost?: string, jwksNow?: () => number): Promise<RunningHost> {
  if (process.env['LUXEL_SIGNING_KEY'] !== undefined) throw new HostStartError('LUXEL-S007');
  // The executable checked before importing us. Programmatic starts run the same checks here.
  const bootstrap = takeBootstrapCheck(configPath);
  const level = bootstrap?.level ?? provenanceLevel();
  if (typeof level !== 'string') throw refusalError([{ code: level.code, params: level.params ?? {} }]);
  if (!bootstrap && deployedAtStart()) {
    const root = attempt(() => realpathSync.native(dirname(resolve(configPath))), 'LUXEL-S010');
    configPath = join(root, basename(configPath));
    const git = checkGit(root);
    if (git) throw refusalError([{ code: git.code, params: git.params ?? {} }]);
  }
  // Check production settings before loading any app files or connecting to services.
  const early = productionRefusals(process.env, {}, level).filter((p) => p.code !== 'LUXEL-S004');
  if (early.length) {
    // Ninth owner set (LUXEL-M001): under gateway identity a production LUXEL_STREAM=1 is the S1-B refusal, the other
    // early problems after it (the config is only parsed; nothing of the build).
    const streamed = process.env['LUXEL_STREAM'] === '1' ? earlyStreamRefusal(configPath) : null;
    if (streamed) throw new HostStartError(streamed.code, streamed.params, early.filter((p) => p.params.var !== 'LUXEL_STREAM'));
    throw refusalError(early);
  }
  let viewKeys: ReturnType<typeof parseViewKeys>;
  try {
    viewKeys = parseViewKeys(process.env['LUXEL_VIEW_KEYS']);
  } catch {
    // parseViewKeys quotes a key id, which may be the secret itself: only the code is kept.
    throw new HostStartError('LUXEL-S005');
  }
  let signed: { provenance: Provenance; digest: string } | undefined;
  let checked = bootstrap?.checked;
  if (!bootstrap && level === 'strict' && verifiesAtStart()) {
    const root = dirname(configPath);
    checked = attempt(() => {
      const startup = startEnvironment(root);
      if (startup) throw refusalError([{ code: startup.code, params: startup.params ?? {} }]);
      return inspectTree(root, parseProvenanceKeys(process.env['LUXEL_PROVENANCE_KEYS']), true);
    }, 'LUXEL-S060');
  }
  if (checked) {
    if (checked.refusal) {
      const { code, params = {} } = checked.refusal;
      throw refusalError([{ code, params }]);
    }
    if (!checked.provenance || !checked.digest) throw new HostStartError('LUXEL-S060');
    signed = { provenance: checked.provenance, digest: checked.digest };
  }
  const { config, dir } = readStartConfig(configPath);
  const app = attempt(() => buildApp(config, dir), 'LUXEL-S022');
  const { bindings, views: allViews, contract, surface: surfaceAdapter } = await loadViews(config, dir, app).catch((error: unknown) => Promise.reject(coded(error, 'LUXEL-S030')));
  // Ninth owner set (stage S1-A, LUXEL-M001): the bindings ran, and may have set LUXEL_STREAM (an env loader): the
  // effective configuration is checked again here and once more just before listening; never served buffered.
  const refuseStreaming = () => {
    const streamed = streamRefusal(config.identity, { stream: config.stream, views: config.views });
    if (streamed) throw streamed;
  };
  refuseStreaming();
  /**
   * LUXEL_STREAM is read where it is used, so it can change while the host runs and while a request is being served
   * (the bindings' own code: a mapping, a load, a configuration refresh). True while it asks for streamed pages
   * under gateway identity (logged once each time it starts to). Asked when a request arrives (`handle`), in every
   * check of the response gate up to the one in the turn that writes the response (`frozen`, below: the refusal of an
   * outage, which closes a session opened for the request first), and in the turn that commits any response's head
   * (`sealResponse`).
   */
  let streamRefusalLogged = false;
  const streamAsked = (): boolean => {
    const asked = config.identity !== undefined && process.env['LUXEL_STREAM'] === '1';
    if (asked && !streamRefusalLogged) jsonLogger('error', 'luxel.matrix.refused', { code: 'LUXEL-M001', reason: 'stream-after-start' });
    streamRefusalLogged = asked;
    return asked;
  };
  const configuredViews = Object.values(config.views);
  const configuredSurfaces = Object.values(config.surfaces ?? {});
  const hasStatic = configuredViews.some((view) => view.static === true);
  const signInView = (view: HostView | undefined) => view?.public === true && view.static !== true && view.identity
    ? { identity: view.identity, ...(view.accountLimit ? { accountLimit: view.accountLimit } : {}) }
    : undefined;
  // A surface adapter inherits its contract view's public access. A bound store can also
  // restore such an adapter for a surface projected on another node.
  const hasPublicSurface = configuredSurfaces.some(({ contract }) => config.views[contract]?.public === true)
    || Boolean(bindings.surfaceStore && surfaceAdapter && Object.keys(contract).some((id) => config.views[id]?.public === true));
  const hasPublicSessionViews = hasPublicSurface || configuredViews.some((view) => view.public === true && view.static !== true);
  const store = bindings.sessionStore;
  const storeKind = kindOf(store?.kind);
  const late = productionRefusals(process.env, {
    ...(store ? { sessions: { kind: storeKind, get shared() { return store.shared; } } } : {}),
    ...(bindings.rateLimiter ? { rateLimiter: bindings.rateLimiter } : {}),
    ...(bindings.loadRateLimiter ? { loadRateLimiter: bindings.loadRateLimiter } : {}),
    staticViews: hasStatic,
    signInViews: configuredViews.some((view) => signInView(view) !== undefined),
    publicSessionViews: hasPublicSessionViews,
    dynamicSurfaces: configuredSurfaces.length > 0,
    ...(bindings.publicRateLimiter ? { publicRateLimiter: bindings.publicRateLimiter } : {}),
    ...(bindings.anonymousRateLimiter ? { anonymousRateLimiter: bindings.anonymousRateLimiter } : {}),
    ...(bindings.sessionStartLimiter ? { sessionStartLimiter: bindings.sessionStartLimiter } : {}),
    ...(bindings.surfaceStore ? { surfaceStore: bindings.surfaceStore } : {}),
    ...(bindings.replayGuard ? { replayGuard: bindings.replayGuard } : {}),
    ...(bindings.revocations ? { revocations: bindings.revocations } : {}),
    ...(bindings.containment ? { containment: bindings.containment } : {}),
    ...(bindings.eventStore ? { eventStore: bindings.eventStore } : {}),
  }, level);
  if (late.length) throw refusalError(late);
  const revocations = bindings.revocations ?? createMemoryRevocationList((process.env['LUXEL_REVOKED_BUILDS'] ?? '').split(',').map((d) => d.trim()));
  const sessions = store ? storeSessions(store) : undefined;
  // Sprint 13.5 (ADR-065): under `identity.mode: "gateway-jwt"` the host alone resolves sessions: each
  // request passes the identity gate first, and the session is the one the gate resolved for it.
  let identity: GatewayIdentity | undefined;
  /**
   * ADR-065 §24 (M-OPEN): how long a session opened for a request lives without its confirmation
   * (LUXEL_OPEN_DELIVERY_MS, default 30 s), how far the clocks that judge that deadline may differ
   * (LUXEL_OPEN_CLOCK_MARGIN_MS, default 5 s) and (S1u) how long the held response waits for that confirmation to
   * settle before the request is refused and the session ended (LUXEL_OPEN_CONFIRM_MS, default 5 s). The same
   * values for the gate's open and a visitor's.
   */
  let openDelivery: { identity: { deliveryLifetimeMs?: number; clockMarginMs?: number; confirmWaitMs?: number }; gateway: { lifetimeMs?: number; marginMs?: number; confirmWaitMs?: number } } = { identity: {}, gateway: {} };
  const readOpenDelivery = (): typeof openDelivery => {
    const lifetimeMs = readEnvMs('LUXEL_OPEN_DELIVERY_MS', 100, 300_000);
    const marginMs = readEnvMs('LUXEL_OPEN_CLOCK_MARGIN_MS', 0, 60_000);
    const confirmWaitMs = readEnvMs('LUXEL_OPEN_CONFIRM_MS', 50, 60_000);
    return {
      identity: { ...(lifetimeMs === undefined ? {} : { deliveryLifetimeMs: lifetimeMs }), ...(marginMs === undefined ? {} : { clockMarginMs: marginMs }), ...(confirmWaitMs === undefined ? {} : { confirmWaitMs }) },
      gateway: { ...(lifetimeMs === undefined ? {} : { lifetimeMs }), ...(marginMs === undefined ? {} : { marginMs }), ...(confirmWaitMs === undefined ? {} : { confirmWaitMs }) },
    };
  };
  /** The session the identity gate resolved for each request in flight (null: none). */
  const gated = new WeakMap<IncomingMessage, GatewaySession | null>();
  /** S1r (ADR-065 §23): the header the gateway puts its token in (under gateway-jwt). */
  let identityTokenHeader: ResolvedIdentityConfig['tokenHeader'] | undefined;
  /** Sprint 12.6 E5 (item 19): the gateway's own sign-out path (`identity.signOutPath`), where a <Logout> form ends up. */
  let identitySignOut: string | undefined;
  if (config.identity !== undefined) {
    const identityConfig = parseIdentityConfig(config.identity, { production: process.env['LUXEL_ENV'] === 'production' });
    identityTokenHeader = identityConfig.tokenHeader;
    identitySignOut = identityConfig.signOutPath;
    // S1r (ADR-065 §23, ADR-067): an event's last session check must be the event store's last statement before COMMIT.
    // An event store that does not declare it calls `beforeCommit` is refused (the memory store and the lab's
    // PostgreSQL store declare it).
    if (bindings.eventStore && (bindings.eventStore as { callsBeforeCommit?: unknown }).callsBeforeCommit !== true) {
      throw new HostStartError('LUXEL-S050');
    }
    // RT3B-2: in production, the event store must also roll a write back when the last session check fails before
    // COMMIT (`rollsBackOnThrow: true`); otherwise a write could outlive a closed session or an expired token.
    if (process.env['LUXEL_ENV'] === 'production' && bindings.eventStore && (bindings.eventStore as { rollsBackOnThrow?: unknown }).rollsBackOnThrow !== true) {
      throw new HostStartError('LUXEL-S057');
    }
    if (!store) throw new HostStartError('LUXEL-S051', { binding: 'sessionStore' });
    // Ninth owner set (stage S1-A, docs/guide/support-matrix.md): only the bundled session stores; a delegated or
    // third-party backend is refused with its code before anything is served.
    // The store is judged by the factory that made it (under any watchSessionStore layer), never by its `kind`.
    const unsupported = identitySessionStoreRefusal(storeKind, await bundledStoreMaker(store, resolve(dir, config.bindings)));
    if (unsupported) throw new HostStartError(unsupported.code as StartCode, { store: storeKind });
    openDelivery = readOpenDelivery();
    if (typeof bindings.identityPrincipal !== 'function') throw new HostStartError('LUXEL-S051', { binding: 'identityPrincipal' });
    // The host resolves every session from the verified token.
    if (bindings.resolveSession || bindings.startSession) throw new HostStartError('LUXEL-S052', { binding: bindings.resolveSession ? 'resolveSession' : 'startSession' });
    // S1o (ADR-065 §20): an event committed after another request closed the session must be impossible: a
    // hand-written adapter must check the session inside its transaction (the framework's adapters always do).
    const unchecked = (bindings.views ?? []).filter((view) => view.checksSessionInTransaction !== true);
    if (unchecked.length) throw new HostStartError('LUXEL-S053', { count: unchecked.length });
    // S1p (ADR-065 §21): with the session store and the event store on the same database (declared by the bindings),
    // the framework adapters check the session inside the event's transaction with its row locked.
    const resolveLocked = bindings.sessionsInEventTransaction === true ? store.resolveLocked : undefined;
    if (bindings.sessionsInEventTransaction === true && typeof resolveLocked !== 'function') throw new HostStartError('LUXEL-S054', { operation: 'resolveLocked', store: storeKind });
    try {
      identity = createGatewayIdentity({ config: identityConfig, store, principal: bindings.identityPrincipal, logger: process.env['LUXEL_GATEWAY_LOG'] === '0' ? () => {} : jsonLogger, ...(resolveLocked ? { resolveLocked: resolveLocked.bind(store) } : {}), ...(typeof store.unseal === 'function' ? { sealOpens: true } : {}), ...(jwksNow ? { jwksNow } : {}), ...openDelivery.identity });
    } catch {
      // A session store that cannot serve this mode (no revocation counter, abandon or confirm): the host does not start.
      throw new HostStartError('LUXEL-S055');
    }
    // Ninth owner set (LUXEL-M001), review round 2: a configuration that asks for streamed pages NOW is refused like
    // an outage by every check of the response gate, the synchronous one in the turn that writes the response
    // included: the generic 503, after a session opened for the request was closed again (no cookie, no data).
    const outage = identity.frozen;
    identity = { ...identity, frozen: () => streamAsked() || outage() };
  }
  /**
   * Sprint 13.5 (S1 review round 1): the address bucket every request takes before its token is
   * verified (the bindings' limiter, shared when it is; a bucket of its own, `id:a:<address>`).
   * Behind a gateway the address is the gateway's unless LUXEL_TRUST_PROXY lists it (X-Forwarded-For).
   */
  /** S1 + A8 (ADR-065 §15): requests whose address token the identity gate took before opening their session. */
  const prepaid = new WeakSet<IncomingMessage>();
  /** S1k (ADR-065 §16): requests with identity headers and no verified token: no session of any kind is opened. */
  const noVisitor = new WeakSet<IncomingMessage>();
  const identityAddressLimiter: RateLimiter = bindings.rateLimiter ?? createRateLimiter({ capacity: 30, refillPerSecond: 10, maxKeys: 100_000 });
  const resolver: SessionResolver | undefined = identity ? (_cookie, req) => (req !== undefined && gated.has(req) ? (gated.get(req) ?? null) : null) : (bindings.resolveSession ?? sessions?.resolveSession);
  if (!resolver) throw new HostStartError('LUXEL-S039');
  const resolveSession: SessionResolver = resolver;
  const startSession: SessionStarter | undefined = bindings.startSession ?? sessions?.startSession;
  // Sprint 12.3 (C15): the sign-out form ends a session in the store; a host that cannot must not start.
  if (config.logout !== undefined && !sessions) throw new HostStartError('LUXEL-S040');
  const surfaceBindings = new Map<string, NonNullable<Bindings['surfaces']>[string]>();
  for (const [id, surface] of Object.entries(config.surfaces ?? {})) {
    const produce = bindings.surfaces?.[id];
    if (typeof produce !== 'function') throw new HostStartError('LUXEL-S037');
    if (!surfaceAdapter || !Object.hasOwn(contract, surface.contract) || !app.manifests.has(surface.contract)) throw new HostStartError('LUXEL-S038');
    surfaceBindings.set(id, produce);
  }
  /** Surfaces projected at run time, by view id (bounded: oldest first out). */
  const surfaces = new Map<string, { surfaceId: string; body: Buffer; url: string; owners: Set<string> }>();
  const SURFACE_LIMIT = 256;
  for (const [id, variant] of Object.entries(config.variants)) {
    if (variant.projection !== 'slots') continue;
    for (const [viewId, view] of Object.entries(config.views)) {
      if (view.variants && !view.variants.includes(id)) continue;
      if (view.manifest !== undefined && !app.projections.has(viewId)) throw new HostStartError('LUXEL-S036');
    }
  }
  for (const view of allViews) {
    const { viewId, public: isPublic } = view;
    const declared = typeof viewId === 'string' && Object.hasOwn(config.views, viewId) ? config.views[viewId] : undefined;
    if (!declared?.manifest) throw new HostStartError('LUXEL-S034');
    if (Boolean(declared.public) !== Boolean(isPublic)) throw new HostStartError('LUXEL-S035');
  }
  // Files and redirects carry no script; each page gets its own CSP (renderBootPage).
  const headers = securityHeaders({ scripts: [] });
  const pageHeaders = (page: RenderedPage) => securityHeaders({ scripts: page.scripts, styles: page.styles });
  const staticPages = await fillStaticPages(config, app, allViews).catch((error: unknown) => Promise.reject(coded(error, 'LUXEL-S043')));
  registerRoutes(app.routes.entries.keys());

  // Sprint 11 (H-PROVENANCE, ADR-048): in production, every byte the host is about to serve (and
  // every build file) must match the signed provenance; otherwise it does not start. The build
  // digest enters every view and form token (a token of another build fails its MAC) and is what a
  // revocation names.
  const servedFiles = servedHashes(app, staticPages);
  const digest = signed ? signed.digest : buildDigest(dir);
  if (signed) {
    const problems = checkServed(signed.provenance, servedFiles);
    if (problems.length) throw new HostStartError('LUXEL-S063', { count: problems.length });
  }
  // ADR-075: both control lists (the build revocation list and, when bound, the containment list) are read by one
  // poll, in the same tick. A node that cannot read a list keeps its last decision entirely and says so; past
  // LUXEL_CONTROL_STALE_MAX_MS it refuses writes until its first good read (rule 8 as Amendment 2 leaves it). The
  // first read is awaited: a node that has never read a list does not start.
  const containmentList = bindings.containment;
  const pollMs = Number(process.env['LUXEL_REVOCATION_POLL_MS'] ?? DEFAULT_REVOCATION_POLL_MS);
  const eventsOf = new Map<string, Set<string>>();
  for (const [viewId, entry] of app.manifests) eventsOf.set(viewId, new Set(entry.manifest.events.map((event) => event.event)));
  const controls = createControlPoll({
    revocations,
    ...(containmentList ? { containment: containmentList } : {}),
    digest,
    declared: { hasView: (view) => Object.hasOwn(config.views, view), hasEvent: (view, event) => eventsOf.get(view)?.has(event) === true },
    staleMaxMs: Number(process.env['LUXEL_CONTROL_STALE_MAX_MS'] ?? DEFAULT_CONTROL_STALE_MAX_MS),
    log: jsonLogger,
  });
  const firstRead = await controls.first().catch((error: unknown) => {
    // A3.2: a containment list whose storage the operator has not created (`luxel contain --init`) is its own
    // refusal, in any environment. Any other failure of the first read is what it was (a node that has never read
    // a list does not start).
    if (error instanceof ContainmentUninitializedError) throw new HostStartError('LUXEL-S067');
    throw error;
  });
  if (firstRead.revoked) throw new HostStartError('LUXEL-S064');
  if (containmentList) {
    // A1.4: the host's own connection must not be able to write the list (a compromised host process could release
    // itself). Production: no start, also when the list cannot answer the question. Elsewhere: a warning.
    const ask = containmentList.writable;
    const writable = typeof ask === 'function' ? await Reflect.apply(ask, containmentList, []) : true;
    if (writable !== false) {
      if (process.env['LUXEL_ENV'] === 'production') throw new HostStartError('LUXEL-S066');
      jsonLogger('warn', 'luxel.control.list', { reason: 'list-writable', list: 'containment' });
    }
    controls.confirm();
  }
  const rateLimiterKind = kindOf(bindings.rateLimiter?.kind ?? 'memory');
  const revocationsKind = kindOf(revocations.kind);
  const revocationTimer = setInterval(() => void controls.tick(), pollMs);
  revocationTimer.unref();
  /** The fixed plain-text refusal of a page that mounts a contained view (decision 13), like the host's other whole-page refusals. */
  const pageContained = (res: ServerResponse, views: readonly string[], contractView?: string): boolean => {
    for (const view of views) {
      const off = containedBy(controls.snapshot(), view, contractView, undefined, false);
      if (!off) continue;
      jsonLogger('warn', 'luxel.page', { reqId: requestScope()?.id, route: requestScope()?.route, status: 403, code: 'CONTAINED', reason: off.reason, entry: off.entry });
      res.writeHead(403, { ...headers, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(CONTAINED_TEXT);
      return true;
    }
    return false;
  };

  const noSignInViews = new Set<string>();
  for (const surface of Object.values(config.surfaces ?? {})) {
    let view: string | undefined = surface.contract;
    while (view !== undefined && !noSignInViews.has(view)) {
      noSignInViews.add(view);
      view = config.views[view]?.contract;
    }
  }
  const gateway = createGateway({
    // ADR-075 decision 6: a request asks this node's snapshot; it reads no store.
    containment: controls.snapshot,
    noSignInViews: [...noSignInViews],
    views: allViews,
    subjectWrites: (viewId) => {
      const scopeView = config.views[viewId]?.contract ?? viewId;
      const base = Object.hasOwn(contract, scopeView) ? contract[scopeView] : undefined;
      if (base) return { scopeView, events: Object.keys(base.events).filter((event) => base.events[event]?.policy?.target === 'subject') };
      return undefined;
    },
    manifests: (viewId) => app.manifests.get(viewId)?.manifest,
    resolveSession,
    // 0.3.0 (ADR-072 decision 8): the limits of a read's answer in parts. LUXEL_PARTS=0 turns the transport off
    // (one whole answer). createGateway refuses a total below the limit of one part.
    parts: {
      max: readEnvMs('LUXEL_PARTS_MAX', 1, 64),
      partMs: readEnvMs('LUXEL_PART_MS', 1, 600_000),
      totalMs: readEnvMs('LUXEL_PARTS_TOTAL_MS', 1, 600_000),
      ...(process.env['LUXEL_PARTS'] === '0' ? { stream: false } : {}),
    },
    ...(startSession ? { startSession } : {}),
    ...(bindings.rateLimiter ? { rateLimiter: bindings.rateLimiter } : {}),
    ...((bindings.loadRateLimiter ?? bindings.rateLimiter) ? { loadRateLimiter: (bindings.loadRateLimiter ?? bindings.rateLimiter) as RateLimiter } : {}),
    // S1-A (set 7, item 5): under gateway-jwt a request's own end of its session (a sign-out) takes the identity gate's
    // bounded close (retries, abandon, deadline), and a refusal clears the cookie when that close was not acknowledged.
    ...(sessions ? { endSession: (session: GatewaySession, req?: IncomingMessage) => (identity && req ? identity.end(req, session) : sessions.logout(session.id)) } : {}),
    ...(identity ? { clearingCookie: identity.clearing } : {}),
    // Sprint 13.5 (S1 review round 1): under gateway-jwt an event's session is checked again after its
    // body was read, right before its handler runs.
    ...(identity ? { recheckSession: (identity as GatewayIdentity).recheck, sessionLive: (identity as GatewayIdentity).live, credentialCarried: (req: IncomingMessage) => identityTokenHeader !== undefined && readIdentityToken(req, identityTokenHeader).present, noSignIn: true, sessionsFrozen: (identity as GatewayIdentity).frozen, credentialNow: (identity as GatewayIdentity).credential, ...(bindings.sessionStore?.revocationEpoch ? { revocationMark: async (session: GatewaySession) => (session.userId ? (bindings.sessionStore as Required<Pick<SessionStore, 'revocationEpoch'>>).revocationEpoch(session.userId) : null) } : {}), addressPrepaid: (req: IncomingMessage) => prepaid.has(req), unverifiedIdentity: (req: IncomingMessage) => noVisitor.has(req), ...(bindings.sessionStore?.abandon ? { abandonSession: (session: GatewaySession) => (bindings.sessionStore as Required<Pick<SessionStore, 'abandon'>>).abandon(session.id) } : {}), ...(bindings.sessionStore?.confirm ? { confirmSession: (session: GatewaySession) => (bindings.sessionStore as Required<Pick<SessionStore, 'confirm'>>).confirm(session.id) } : {}), ...(bindings.sessionStore?.unseal ? { unsealSession: (session: GatewaySession, bound: { timeoutMs: number }) => (bindings.sessionStore as Required<Pick<SessionStore, 'unseal'>>).unseal(session.id, bound) } : {}), openDelivery: openDelivery.gateway, identityGated: (req: IncomingMessage) => gated.has(req) } : {}),
    // Sprint 12.3 (C15): the fixed redirect of the sign-out form's answer.
    ...(sessions && config.logout !== undefined ? { logoutRedirect: config.logout } : {}),
    // Sprint 12.6 E5 (item 19): under gateway-jwt, the gateway's own sign-out path after the Luxel session ended.
    ...(identity && sessions && config.logout !== undefined && identitySignOut !== undefined ? { gatewaySignOut: identitySignOut } : {}),
    // Sprint 10: a handler signs a principal in; the framework rotates the session (no fixation).
    // Sprint 13.5 (ADR-065): not under gateway-jwt, where the verified token is the only identity.
    ...(sessions
      ? {
          signIn: identity
            ? async () => {
                throw new Error('signIn is not available with identity.mode "gateway-jwt": the gateway\'s verified token is the identity');
              }
            : async (previous: GatewaySession | null, principal: SessionPrincipal) => {
                // Decision (a): the new id is protected before the store rotates to it.
                const id = newSessionId();
                protectSession(id);
                return (await sessions.login(previous?.id || null, principal, { id })).setCookie;
              },
        }
      : {}),
    // Sprint 11 (RT-1): a public, non-static view that names its identity gets the sign-in limits too.
    signInViews: (viewId: string) => signInView(config.views[viewId]),
    staticViews: (viewId: string) => (config.views[viewId]?.static === true ? { ...(config.views[viewId]?.identity ? { identity: config.views[viewId]?.identity as string } : {}), ...(config.views[viewId]?.accountLimit ? { accountLimit: config.views[viewId]?.accountLimit as 'refuse' | 'delay' | 'handler' } : {}) } : undefined),
    ...(bindings.replayGuard ? { replayGuard: bindings.replayGuard } : {}),
    ...(bindings.publicRateLimiter ? { publicRateLimiter: bindings.publicRateLimiter } : {}),
    ...(bindings.anonymousRateLimiter ? { anonymousRateLimiter: bindings.anonymousRateLimiter } : {}),
    normalizeInputs: (viewId: string) => config.views[viewId]?.normalize,
    ...(bindings.sessionStartLimiter ? { sessionStartLimiter: bindings.sessionStartLimiter } : {}),
    viewKeys,
    ...(bindings.surfaceStore ? { resolveView: (viewId: string, session: GatewaySession) => loadStoredSurface(viewId, session.id).then(Boolean) } : {}),
    // Sprint 11 (red team RT-7): a surface projected for one session is used by that session only.
    mayUse: async (viewId: string, session: GatewaySession) => Boolean(surfaces.get(viewId)?.owners.has(hashSessionId(session.id))) || (bindings.surfaceStore ? Boolean(await loadStoredSurface(viewId, session.id)) : false),
    // The build of a view is its manifest's content hash: a redeploy with a new manifest
    // invalidates the viewTokens issued for the old one (ADR-007).
    // Sprint 11 (ADR-048): and the build digest, so another build's tokens fail on this node.
    buildId: (viewId) => `${/\.([0-9a-f]{12})\.json$/.exec(app.manifests.get(viewId)?.url ?? surfaces.get(viewId)?.url ?? '')?.[1] ?? 'none'}.${digest.slice(0, 16)}`,
    ...(process.env['LUXEL_VIEW_TOKEN_TTL_MS'] ? { viewTokenTtlMs: Number(process.env['LUXEL_VIEW_TOKEN_TTL_MS']) } : {}),
    ...(process.env['LUXEL_GATEWAY_LOG'] === '0' ? { logger: () => {} } : { logger: jsonLogger }),
  });

  const sendServed = (req: IncomingMessage, res: ServerResponse, file: Served, fileHeaders = headers) => {
    const br = /\bbr\b/.test(String(req.headers['accept-encoding'] ?? ''));
    // Sprint 11 (red team RT-14): one entity tag per encoding (the Brotli bytes are another entity),
    // and Vary on the 304 too.
    const etag = br ? `${file.etag.slice(0, -1)}-br"` : file.etag;
    const cacheHeaders = { 'Cache-Control': file.cacheControl, Vary: file.vary };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ...fileHeaders, ...cacheHeaders, ETag: etag }).end();
      return;
    }
    const body = br ? file.br : file.body;
    res.writeHead(200, {
      ...fileHeaders,
      ...cacheHeaders,
      'Content-Type': file.type,
      ETag: etag,
      'Content-Length': String(body.length),
      ...(br ? { 'Content-Encoding': 'br' } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  };

  const redirect = (res: ServerResponse, location: string) => {
    res.writeHead(302, { ...headers, Location: location, 'Cache-Control': 'no-store', 'Content-Length': '0' }).end();
  };
  /**
   * Where a redirect to a view goes (the sign-in view, `whenAuthenticated`): its address in the route
   * table, in the variant of the page that redirects. A view the table does not serve there keeps the
   * id address, which answers 404: a redirect never leaves the app, whatever the configuration names.
   */
  const addressOf = (viewId: string, variant: string) => app.routes.address(viewId, variant) ?? `/${variant}/${viewId}`;

  // Sprint 12.6 (E4): this host's clock against the session store's reference clock, after the store was judged (a
  // store refused above is never called). Until the skew is proven within the clock margin readiness fails; the host
  // still serves. The start waits a bounded time for the first measurement.
  const clockCheck = storeClockCheck(store, storeKind, readEnvMs('LUXEL_OPEN_CLOCK_MARGIN_MS', 0, 60_000) ?? DEFAULT_CLOCK_MARGIN_MS);
  await clockCheck?.started;
  // Sprint 8 (cluster tests): LUXEL_ACCESS_LOG=1 prints one line per request (which node served what).
  const accessLog = process.env['LUXEL_ACCESS_LOG'] === '1';
  let draining = false;
  const server = createServer((req, res) => {
    // Sprint 9: while draining, answer what arrived and close the connection after it.
    if (identity) sealResponse(res);
    if (draining) res.setHeader('Connection', 'close');
    handle(req, res);
  });
  const allowedHosts = parseAllowedHosts(process.env['LUXEL_HOSTS']);
  const STREAM_REFUSED = 'unsupported configuration (LUXEL-M001)';
  /**
   * Ninth owner set (LUXEL-M001), review round 2: the last check, for every response of a gateway-jwt host and
   * whatever path wrote it. The first call that commits the response's head (writeHead, or a write, an end or a
   * flush without one) asks `streamAsked` in its own turn: a success (below 400: a page, a state, an answer, a
   * redirect) is not sent then; the coded 503 is, with none of its headers (no cookie) and none of its body. A
   * refusal passes as it is (the response gate's 503 for this very reason among them, with its clearing cookie).
   */
  const sealResponse = (res: ServerResponse) => {
    type Call = (...args: unknown[]) => unknown;
    const names = ['writeHead', 'write', 'end', 'flushHeaders'] as const;
    const target = res as unknown as Record<(typeof names)[number], Call>;
    const original = Object.fromEntries(names.map((name) => [name, target[name]])) as Record<(typeof names)[number], Call>;
    let state: 'held' | 'passed' | 'refused' = 'held';
    for (const name of names) {
      target[name] = (...args: unknown[]) => {
        if (state === 'held') {
          state = (name === 'writeHead' ? Number(args[0]) : res.statusCode) < 400 && streamAsked() ? 'refused' : 'passed';
          if (state === 'passed') Object.assign(target, original);
          else {
            for (const header of res.getHeaderNames()) if (header !== 'connection') res.removeHeader(header);
            original.writeHead.call(res, 503, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
            original.end.call(res, STREAM_REFUSED);
          }
        }
        // A response that was replaced takes nothing more.
        return state === 'passed' ? original[name].apply(res, args) : name === 'write' ? true : res;
      };
    }
  };
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const respond = (answer: () => void) => {
      // ADR-065: watch for disconnects before any session opens and protect credentials before routing.
      gateway.watchResponse(req, res);
      withRequest(() => {
        addSessionCookieCredential(req.headers.cookie);
        const scope = requestScope();
        if (accessLog && scope) res.on('finish', () => jsonLogger('info', 'luxel.access', { method: methodOf(req.method), route: scope.route, status: res.statusCode, ms: performance.now() - scope.started, reqId: scope.id }));
        timing().request(res, answer);
      }, { req });
    };
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    // Sprint 12 (SEC-S12): only the configured names (a balancer's probe of /healthz by IP still works).
    if (allowedHosts && !allowedHosts.has(hostName(req.headers.host)) && path !== '/healthz') {
      return respond(() => {
        res.writeHead(421, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Misdirected Request');
      });
    }
    // Sprint 11 (ADR-048): a revoked build serves nothing (no page, no state, no event, no token);
    // /healthz says so too, so a balancer takes the node out.
    if (controls.revoked()) {
      return respond(() => {
        res.writeHead(503, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('revoked');
      });
    }
    // Ninth owner set (stage S1-A, LUXEL-M001): LUXEL_STREAM=1 set after the start asks for streamed pages under
    // gateway identity: every request is refused before any work (no token, no session, no store call), /healthz
    // included so a balancer takes the node out; nothing is served buffered in its place.
    if (streamAsked()) {
      return respond(() => {
        res.writeHead(503, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end(STREAM_REFUSED);
      });
    }
    if (path === '/__luxel_timing' && timing().enabled) {
      return respond(() => {
        handleTimingRequest(req, res);
        markRoute('/__luxel_timing');
      });
    }
    // Serve build files before the identity gate. Each file carries its start-up cache policy.
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    const file = isRead ? (app.moduleFiles.get(path) ?? app.assets.get(path)) : undefined;
    if (file) {
      return respond(() => {
        markRoute('/:asset');
        sendServed(req, res, file);
      });
    }
    // Cross-site embeds cannot use these responses (same-origin CORP and no framing).
    // Speculation can look like a top-level navigation, so check both purpose headers as well.
    // Refuse before reading credentials, starting access logging or spending any rate-limit budget.
    const crossSite = String(req.headers['sec-fetch-site'] ?? '').split(',').some((site) => site.trim().toLowerCase() === 'cross-site');
    const documentNavigation = req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
    if (
      path !== '/healthz' &&
      ((crossSite && !documentNavigation) ||
        PREFETCH_PURPOSE.test(String(req.headers['sec-purpose'] ?? '')) ||
        PREFETCH_PURPOSE.test(String(req.headers['purpose'] ?? '')))
    ) {
      return refuseIdentity(res, path, { status: 403 });
    }
    respond(() => admit(req, res, path, isRead));
  };

  const admit = (req: IncomingMessage, res: ServerResponse, path: string, isRead: boolean) => {
    // Sprint 13.5 (ADR-065): under gateway-jwt, the identity gate runs before anything reads a session.
    // S1 review round 1: after the cheap admission checks (a route that uses a session, Origin and the
    // CSRF header for events) and the address bucket, so no token is verified and no session opened for
    // a request the host would refuse anyway. A request that does not pass them is served with no session.
    const plan = identity && !identityExempt(path, isRead) ? identityPlan(req, path, isRead) : 'none';
    if (identity && plan !== 'none') {
      const gate = identity;
      // ADR-065 §24 (M-GATE): from here every response of this request passes the response gate. Its identity
      // refusal is this host's, in the form of the path (a page's plain text, an API error).
      gateway.guard(req, res, (status, cookies) => {
        // The owner's boundary (set 7, item 5): a refusal of a request whose session could not be closed (the store
        // did not acknowledge it after the retries) clears the cookie.
        const clearing = cookies?.length ? undefined : gate.clearing(req);
        refuseIdentity(res, path, { status }, clearing ? [clearing] : cookies);
      });
      /** The gate's own refusal: written past the response gate's check (it is the refusal). */
      const refuseGate = (outcome: { status: 401 | 403 | 429 | 503; retryAfterMs?: number }) => {
        gateway.refusing(req);
        refuseIdentity(res, path, outcome);
      };
      void (async () => {
        const taken = await identityAddressLimiter.take(`id:a:${clientAddressGroup(req)}`);
        if (!taken.ok) return refuseGate({ status: 429, retryAfterMs: taken.retryAfterMs });
        // S1 review round 3: an event (static or not) is refused during a key set outage even without a token.
        // S1 + A8 (ADR-065 §15): a request with no session takes its address's token (A8's bucket: `a:` for a view's
        // state, the load bucket for a page) after its token verified and before the gate opens a session (store work).
        const beforeOpen = async () => {
          const taken = path.startsWith('/_luxel/') ? await gateway.takeAddress(req) : await gateway.takeLoad(req, null);
          if (taken.ok) prepaid.add(req);
          return taken;
        };
        const outcome = await gate.gate(req, { establish: plan === 'establish', failClosed: path === '/_luxel/event', beforeOpen });
        // ADR-065 §24 (M-OPEN): a session the gate opened goes on the request's ledger: the response gate confirms it
        // and then writes the response with its cookie (S1u: nothing leaves before, for GET and HEAD alike), or closes
        // it. Any other cookie (clearing a closed session) goes on the answer now.
        if (outcome.ok && outcome.open && outcome.session && outcome.setCookie) {
          // S1q (finding 6): the client left while the gate was opening: the close is awaited and nothing is served.
          const gone = gateway.holdOpen(req, res, { session: outcome.session, setCookie: outcome.setCookie, open: outcome.open });
          if (gone) {
            await gone;
            return;
          }
        } else if (outcome.setCookie) res.setHeader('Set-Cookie', outcome.setCookie);
        if (!outcome.ok) return refuseGate(outcome);
        if (outcome.noSession) noVisitor.add(req);
        gated.set(req, outcome.session);
        gateway.carry(req, outcome.session);
        serve(req, res, path, isRead);
      })().catch((failure: unknown) => {
          jsonLogger('error', 'luxel.identity.failure', { reason: 'gate-failed', reqId: requestScope()?.id, ...failureFields(failure) });
          // The gate's own failure (a store call of its own failed: an end, an open) is this host's refusal: a fixed
          // text with no data, written past the response gate's check (which would answer for the credential
          // instead: a 401 for an end that did not happen), after any open of the request was closed.
          gateway.refusing(req);
          if (!res.headersSent) res.writeHead(500, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Internal Server Error');
          else res.end();
        });
      return;
    }
    serve(req, res, path, isRead);
  };

  /**
   * Sprint 13.5 (S1 review round 1): whether a request goes through the identity gate, and whether the
   * gate may open a session for it. 'establish': a page of the route table, or the state of a compiled
   * view (what a person opens). 'resolve': a session is resolved but never opened: an event (its CSRF
   * token could never match a session opened now), the sign-out route, a run-time surface's state or
   * manifest. 'none': no session is read and the token is not verified; the request is answered as it
   * would be without a session (404, 405, a redirect, or the gateway's own refusal).
   */
  const identityPlan = (req: IncomingMessage, path: string, isRead: boolean): 'establish' | 'resolve' | 'none' => {
    const csrfHeader = typeof req.headers['x-csrf-token'] === 'string';
    // S1 review round 2: every refusal the gateway makes from an event's headers alone comes first (the
    // method, a query, Fetch Metadata, Origin, the content type, a declared size over the limit, the CSRF
    // header, the view token header, the obsolete X-Luxel-View header).
    if (path === '/_luxel/event') {
      const headersOnly =
        req.method === 'POST' &&
        !(req.url ?? '').includes('?') &&
        fetchMetadataAllows(req, true) &&
        isSameOrigin(req) &&
        (req.headers['content-type'] ?? '').startsWith('application/json') &&
        Number(req.headers['content-length'] ?? 0) <= DEFAULT_MAX_EVENT_BYTES &&
        typeof req.headers['avt'] === 'string' &&
        req.headers['x-luxel-view'] === undefined;
      // S1 review round 3: an event without the CSRF header may be a static form's (it carries a form token
      // instead): it goes through the gate too, which never opens a session for it and refuses an invalid
      // token or a key set outage, so no public write runs on a request the gate would refuse.
      return headersOnly ? 'resolve' : 'none';
    }
    if (path === '/_luxel/logout') {
      if (req.method !== 'POST') return 'none';
      if (req.headers['sec-fetch-mode'] === 'navigate') return logoutFormAllowed(req) ? 'resolve' : 'none';
      return fetchMetadataAllows(req, true) && isSameOrigin(req) && csrfHeader ? 'resolve' : 'none';
    }
    if (!isRead) return 'none';
    const state = /^\/_luxel\/view\/([a-z][a-z0-9-]{0,62})$/.exec(path)?.[1];
    if (state !== undefined) return req.method !== 'GET' || !fetchMetadataAllows(req, false) ? 'none' : Object.hasOwn(config.views, state) ? 'establish' : 'resolve';
    // A run-time surface's manifest, in the one shape such an address has (S1 review round 2).
    if (/^\/_luxel\/m\/[a-z][a-z0-9-]{0,62}\.[0-9a-f]{12}\.json$/.test(path)) return 'resolve';
    if (path.startsWith('/_luxel/')) return 'none';
    const found = resolveRoute(app.routes, path);
    // S1 review round 3: only a compiled page opens a session; a run-time surface's page resolves one.
    if (!found || 'redirect' in found) return 'none';
    // The owner's boundary (decision set 7 of 2026-12-04, item 4): a HEAD request never opens a session: it is
    // served with the session it carries, or as a request without one.
    return found.entry.kind === 'page' && req.method !== 'HEAD' ? 'establish' : 'resolve';
  };

  /**
   * Sprint 13.5 (ADR-065): what needs no identity, so the token is not read: /healthz, the favicon,
   * and a static public view's page and state (the same bytes for everyone; no session is read or
   * opened for them, and no cookie may be set on a page any cache may keep). Build files are
   * answered before the gate.
   */
  const identityExempt = (path: string, isRead: boolean): boolean => {
    if (path === '/healthz' || path === '/favicon.ico') return true;
    if (!isRead) return false;
    const state = /^\/_luxel\/view\/([a-z][a-z0-9-]{0,62})$/.exec(path)?.[1];
    const found = state === undefined ? resolveRoute(app.routes, path) : undefined;
    const viewId = state ?? (found && !('redirect' in found) && found.entry.kind === 'page' ? found.entry.view : undefined);
    return viewId !== undefined && Object.hasOwn(config.views, viewId) && config.views[viewId]?.static === true;
  };

  /** Fixed host refusal, in the form of the path. */
  const refuseIdentity = (res: ServerResponse, path: string, outcome: { status: 401 | 403 | 429 | 503; retryAfterMs?: number }, cookies?: readonly string[]) => {
    // Cover fix NB1: a custom limiter's wait is sent only as a bounded integer (boundedWait); anything else is the default.
    const retryAfterMs = outcome.status === 429 ? (boundedWait(outcome.retryAfterMs) ? outcome.retryAfterMs : 1000) : 5000;
    const retry = { ...(outcome.status === 429 || outcome.status === 503 ? { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) } : {}), ...(cookies?.length ? { 'Set-Cookie': [...cookies] } : {}) };
    if (path.startsWith('/_luxel/')) {
      const body =
        outcome.status === 401
          ? ({ code: 'UNAUTHENTICATED', message: 'Sign-in required.', recovery: 'none' } as const)
          : outcome.status === 403
            ? ({ code: 'FORBIDDEN', message: 'Not allowed.', recovery: 'none' } as const)
            : outcome.status === 429
              ? ({ code: 'RATE_LIMITED', message: 'Too many requests.', recovery: 'retry', retryAfterMs } as const)
              : ({ code: 'INTERNAL', message: 'Service unavailable.', recovery: 'retry', retryAfterMs } as const);
      sendDynamic(res, outcome.status, Buffer.from(encodeErrorResponse(body)), 'application/json; charset=utf-8', { ...API_HEADERS, ...retry });
      return;
    }
    const text = { 401: 'Unauthorized', 403: 'Forbidden', 429: 'Too Many Requests', 503: 'Service Unavailable' }[outcome.status];
    res.writeHead(outcome.status, { ...headers, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...retry }).end(text);
  };

  const sendSurfaceManifest = (res: ServerResponse, body: Buffer) => {
    sendDynamic(res, 200, body, TYPES['.json'] as string, { ...headers, 'Cache-Control': MANIFEST_CACHE, Vary: 'Cookie', ETag: entityTag(body) });
  };

  /** Everything after the build files (and, under gateway-jwt, after the identity gate). */
  const serve = (req: IncomingMessage, res: ServerResponse, path: string, isRead: boolean) => {
    // Revalidate only after checking that the current session owns the surface.
    const surfaceManifest = isRead ? [...surfaces.values()].find((s) => s.url === path) : undefined;
    if (surfaceManifest) {
      markRoute('/_luxel/m/:manifest');
      // Review A8b: inside the chain, so a resolver or limiter that throws synchronously is answered too.
      void Promise.resolve()
        .then(() => sessionWithin(req, res))
        .then((within) => {
          // Sprint 13.5 (A8): a dynamic answer: the load bucket of the session, or of the address, first.
          if (!within) return;
          const { session } = within;
          if (!session || !surfaceManifest.owners.has(hashSessionId(session.id))) {
            res.writeHead(404, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Not Found');
            return;
          }
          // A manifest generated for this session (under gateway identity the response gate checks it, M-GATE).
          sendSurfaceManifest(res, surfaceManifest.body);
        })
        // Review A8: a failing session lookup or limiter (a store that is down) is answered, as on the stored path.
        .catch((failure: unknown) => {
          jsonLogger('error', 'luxel.surface.manifest', { reqId: requestScope()?.id, ...failureFields(failure) });
          if (!res.headersSent) res.writeHead(500, { ...headers, 'Cache-Control': 'no-store' }).end();
        });
      return;
    }
    // Sprint 8: a surface produced on another node, from the shared store (owner checked there).
    const storedManifest = isRead && bindings.surfaceStore ? /^\/_luxel\/m\/([a-z][a-z0-9-]{0,62})\.[0-9a-f]{12}\.json$/.exec(path) : null;
    if (storedManifest && !app.manifests.has(storedManifest[1] as string)) {
      markRoute('/_luxel/m/:manifest');
      void (async () => {
        // Sprint 13.5 (A8): the load bucket of the session, or of the address, before any answer.
        const within = await sessionWithin(req, res);
        if (!within) return;
        const { session } = within;
        const entry = session ? await loadStoredSurface(storedManifest[1] as string, session.id) : null;
        if (!entry || entry.url !== path) {
          res.writeHead(404, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Not Found');
          return;
        }
        sendSurfaceManifest(res, entry.body);
      })().catch(() => {
        if (!res.headersSent) res.writeHead(500, { ...headers, 'Cache-Control': 'no-store' }).end();
      });
      return;
    }
    if (gateway.handle(req, res)) return;
    if (path === '/favicon.ico') {
      markRoute('/favicon.ico');
      // No icon: answer "nothing" instead of a 404 that lands in the console as an error.
      res.writeHead(204, { ...headers, 'Cache-Control': 'public, max-age=86400' }).end();
      return;
    }
    if (path === '/healthz') {
      markRoute('/healthz');
      // 503 while draining or until this host's clock is proven within the session store's clock margin.
      const clock = clockCheck?.state ?? 'ok';
      const status = draining ? 'draining' : clock === 'ok' ? 'ok' : clock === 'skew' ? 'clock-skew' : 'clock-unmeasured';
      // ADR-075 (A1.9, A2.1): `controls` is `stale` while a control list cannot be read. It never changes the HTTP
      // status and says nothing about whether anything is contained.
      const body = { status, provenance: level, controls: controls.controls(), ...(identity ? { jwks: identity.jwksHealth() } : {}) };
      res.writeHead(status === 'ok' ? 200 : 503, {
        ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
      }).end(JSON.stringify(body));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // Sprint 13.5 (A8, review): a page's own answers that read no session spend the address's token.
      return byAddress(req, res, () => res.writeHead(405, { ...headers, Allow: 'GET, HEAD', 'Content-Type': 'text/plain' }).end('Method Not Allowed'));
    }
    // Sprint 12.3 (C5): pages are answered from the route table and from nothing else. The path is
    // compared as received (no decoding, no case folding, no collapsing): what is not a key of the
    // table is a 404. A redirect's Location is a key of the table, never a part of the request.
    const found = resolveRoute(app.routes, path);
    // The key the request matched (a redirect's own, never its destination).
    if (found) markRoute('redirect' in found && found.status === 308 ? found.redirect : path);
    if (found && 'redirect' in found) {
      return byAddress(req, res, () => res.writeHead(found.status, { ...headers, Location: found.redirect, 'Cache-Control': 'no-store', 'Content-Length': '0' }).end(), 'r');
    }
    const variant = found?.entry.variant;
    const viewId = found?.entry.kind === 'page' ? found.entry.view : found?.entry.kind === 'surface' ? found.entry.surface : undefined;
    const view = found?.entry.kind === 'page' ? config.views[found.entry.view] : undefined;
    const surface = found?.entry.kind === 'surface' ? config.surfaces?.[found.entry.surface] : undefined;
    if (variant && viewId && surface && config.variants[variant]) {
      void surfacePage(req, res, viewId, variant, surface).catch((failure: unknown) => {
        jsonLogger('error', 'luxel.surface', { reqId: requestScope()?.id, route: requestScope()?.route, ...failureFields(failure) });
        if (!res.headersSent) res.writeHead(500, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Internal Server Error');
        else res.end();
      });
      return;
    }
    if (!variant || !viewId || !view || !config.variants[variant] || (view.variants && !view.variants.includes(variant))) {
      // An address that is no route: the same bytes for everyone, no session read, not limited (ADR-066).
      res.writeHead(404, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Not Found');
      return;
    }
    void route(req, res, path, viewId, variant, view).catch((failure: unknown) => {
      jsonLogger('error', 'luxel.page', { reqId: requestScope()?.id, route: requestScope()?.route, ...failureFields(failure) });
      if (!res.headersSent) res.writeHead(500, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Internal Server Error');
      else res.end();
    });
  };

  /**
   * Sprint 13.5 (A8, review): an answer luxel-host gives without reading a session (a page's 405, a
   * route redirect, a 404) spends a token of the address's bucket first; 429 when it is spent, 500 when
   * the limiter fails.
   */
  function byAddress(req: IncomingMessage, res: ServerResponse, answer: () => void, bucket: 'a' | 'r' = 'a'): void {
    // Review A8b: called inside the chain, so a limiter that throws synchronously is answered too.
    Promise.resolve()
      .then(() => gateway.takeAddress(req, bucket))
      .then(
      (taken) => {
        if (taken.ok) return answer();
        res.writeHead(429, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'Retry-After': String(Math.ceil(taken.retryAfterMs / 1000)) }).end('Too Many Requests');
      },
      (failure: unknown) => {
        jsonLogger('error', 'luxel.limit', { reqId: requestScope()?.id, ...failureFields(failure) });
        if (!res.headersSent) res.writeHead(500, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Internal Server Error');
      },
    );
  }

  /**
   * Review A8b: the session of a page, surface page or manifest request, and its load token; undefined
   * after a 429. A request without a Cookie header carries no session cookie: the address's tokens are
   * taken before the lookup, so an address over its budget causes no session-store work.
   */
  async function sessionWithin(req: IncomingMessage, res: ServerResponse): Promise<{ session: GatewaySession | null } | undefined> {
    const cookieless = !req.headers.cookie;
    // S1 + A8 (ADR-065 §15): under gateway-jwt the gate may have taken the address's load token already, before the
    // session it opened (prepaid): it is not taken twice. The resolver answers the gate's session for this request.
    if (cookieless && !prepaid.has(req) && !(await loadAllowed(req, res, null))) return undefined;
    const session = await resolveSession(req.headers.cookie, req);
    if (session) addCredential(session.id, []);
    if (cookieless && !session) return { session };
    return (await loadAllowed(req, res, session)) ? { session } : undefined;
  }

  /** Sprint 12 (red team RT-6): the load bucket of this session or address; false after a 429. */
  async function loadAllowed(req: IncomingMessage, res: ServerResponse, session: GatewaySession | null): Promise<boolean> {
    const taken = await gateway.takeLoad(req, session);
    if (taken.ok) return true;
    res.writeHead(429, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'Retry-After': String(Math.ceil(taken.retryAfterMs / 1000)) }).end('Too Many Requests');
    return false;
  }

  /** A page request: the session once (it may live in PostgreSQL, Sprint 8), redirects, then the page. */
  async function route(req: IncomingMessage, res: ServerResponse, _path: string, viewId: string, variant: string, view: HostView): Promise<void> {
    // Sprint 10 (ADR-046): a static view's page was filled once at start-up. No session is read or
    // opened, no cookie is set: the same bytes for everyone, cacheable as public (revalidated by ETag).
    const fixed = view.static ? staticPages.get(`${variant}/${viewId}`) : undefined;
    if (fixed) {
      // Sprint 12 (RT-6): every page load takes a token (here the address's: no session is read).
      if (!(await loadAllowed(req, res, null))) return;
      if (pageContained(res, [viewId])) return;
      return sendServed(req, res, fixed.file, pageHeaders(fixed.page));
    }
    const within = await sessionWithin(req, res);
    if (!within) return;
    // S1o (ADR-065 §20): the session opened for this request (if any) holds after the load limiter.
    if (!(await pageHeld(req, res))) return;
    const { session } = within;
    const signedIn = Boolean(session?.userId);
    if (!opensWithoutSession(view) && !signedIn) return redirect(res, addressOf(view.loginView ?? 'login', variant));
    if (view.public && signedIn && view.whenAuthenticated) return redirect(res, addressOf(view.whenAuthenticated, variant));
    // ADR-075 decision 13: a page that mounts a contained view, after the redirects a visitor gets today.
    if (pageContained(res, view.contexts ?? [viewId])) return;
    // Slot projection: fill each mounted view's template with this session's state. The page
    // carries user data: private, never stored, never shared between users.
    if (config.variants[variant]?.projection === 'slots') return fillPage(req, res, viewId, variant, view, session);
    const page = renderBootPage(app, config, viewId, variant);
    // The page is the same for everyone (no user data): revalidate, but do not vary by user.
    sendServed(req, res, served(Buffer.from(page.html), TYPES['.html'] as string, 'no-cache'), pageHeaders(page));
  }

  /** S1o (ADR-065 §20): after an awaited call, the session opened for this request still holds; else the refusal. */
  async function pageHeld(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const answer = await gateway.stillHeld(req);
    if (answer.ok) return true;
    // The identity refusal, past the response gate's check (which closes the open before it leaves).
    gateway.refusing(req);
    if (answer.status === 503) res.writeHead(503, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'Retry-After': '5' }).end('Service Unavailable');
    else res.writeHead(401, { ...headers, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Unauthorized');
    return false;
  }

  /**
   * A dynamic surface (ADR-017): the bindings produce untrusted JSON for this session; luxel check
   * refuses it unless it passes the grammar and the policies (nothing is projected or registered
   * then); otherwise it is projected to a manifest (path addressing), registered with the gateway
   * bound to its contract view's handlers, and served on a page the dynamic module projects.
   */
  /** Registers a projected surface with the gateway (once) and keeps its manifest for this node. */
  function registerSurface(s: Omit<StoredSurface, 'body'> & { body: Buffer; manifest: StaticManifest }) {
    if (!surfaceAdapter || Object.hasOwn(config.views, s.viewId)) return null;
    const current = surfaces.get(s.viewId);
    if (current) return current.surfaceId === s.surfaceId && current.url === s.url ? current : null;
    if (surfaces.size >= SURFACE_LIMIT) {
      const oldest = surfaces.keys().next().value as string;
      surfaces.delete(oldest);
      gateway.unregister(oldest);
    }
    gateway.register(surfaceAdapter(s) as ViewAdapter, s.manifest, s.contractView);
    const entry = { surfaceId: s.surfaceId, body: s.body, url: s.url, owners: new Set<string>() };
    surfaces.set(s.viewId, entry);
    return entry;
  }

  /**
   * Sprint 8: a surface another node projected, from the shared store, if this session owns it. Its
   * route and contract must agree with this node's configuration. Rebuild from the checked proposal
   * so the stored manifest and server-side bindings cannot change what the contract projects.
   */
  async function loadStoredSurface(viewId: string, owner: string) {
    const local = surfaces.get(viewId);
    if (local?.owners.has(hashSessionId(owner))) return local;
    // Sprint 9: a shared store keeps the hash of the owning session, never its id.
    const stored = await bindings.surfaceStore?.get(viewId, hashSessionId(owner));
    if (!stored || stored.viewId !== viewId || typeof stored.surfaceId !== 'string' || typeof stored.proposal !== 'string' || typeof stored.body !== 'string') return null;
    const surface = Object.hasOwn(config.surfaces ?? {}, stored.surfaceId) ? config.surfaces?.[stored.surfaceId] : undefined;
    if (!surface || surface.contract !== stored.contractView || surfaceContractNeedsSignIn(config.views, surface.contract)) return null;
    const body = Buffer.from(stored.body, 'utf8');
    if (stored.url !== `/_luxel/m/${viewId}.${sha(body, 'hex').slice(0, 12)}.json`) return null;
    let manifest: unknown, proposal: unknown;
    try {
      manifest = JSON.parse(stored.body);
      proposal = JSON.parse(stored.proposal);
    } catch {
      return null;
    }
    const core = validateStaticManifest(manifest);
    const checked = core.ok ? validateExtensions(core.value, KNOWN_EXTENSIONS) : core;
    if (!checked.ok || checked.value.viewId !== viewId) return null;
    const ctx = surfaceContext(surface);
    const verified = checkSurface(proposal, ctx);
    if (!verified.surface || verified.surface.surface !== stored.surfaceId) return null;
    let projected: ReturnType<typeof projectSurface>;
    try {
      projected = projectSurface(verified.surface, ctx, surface.style ?? {});
    } catch {
      return null;
    }
    if (projected.viewId !== viewId || !body.equals(Buffer.from(JSON.stringify(projected.manifest))) || !isDeepStrictEqual(stored.zones, projected.zones)) return null;
    const entry = registerSurface({ ...stored, ...projected, body, contractView: surface.contract });
    entry?.owners.add(hashSessionId(owner));
    return entry;
  }

  function surfaceContext(surface: HostSurface) {
    const base = contract[surface.contract] as ServerViewContract & { paths?: SurfaceContractView['paths'] };
    return {
      contract: surfaceContractNeedsSignIn(config.views, surface.contract) ? {} : { [surface.contract]: { paths: base.paths ?? {}, events: base.events as SurfaceContractView['events'] } },
      manifest: (id: string) => id === surface.contract ? app.manifests.get(id)?.manifest : undefined,
      ...(config.policies ? { policies: config.policies } : {}),
    };
  }

  async function surfacePage(req: IncomingMessage, res: ServerResponse, surfaceId: string, variant: string, surface: HostSurface): Promise<void> {
    // Sprint 13.5 (A8): a surface page takes a load token like any other page (before its redirect).
    const within = await sessionWithin(req, res);
    if (!within) return;
    const { session } = within;
    const contractPublic = config.views[surface.contract]?.public === true;
    if (!session || (!session.userId && !contractPublic)) return redirect(res, addressOf(surface.loginView ?? 'login', variant));
    // ADR-075 decision 2: a surface is contained through its contract view (before its bindings produce anything).
    if (pageContained(res, [surface.contract])) return;
    const produce = surfaceBindings.get(surfaceId) as NonNullable<Bindings['surfaces']>[string];
    const proposed = await produce({ id: opaqueSessionId(session.id), userId: session.userId }, { params: new URL(req.url ?? '/', 'http://host').searchParams });
    const ctx = surfaceContext(surface);
    const checked = checkSurface(proposed, ctx);
    const refuse = (count: number) => {
      jsonLogger('warn', 'luxel.surface.refused', { reason: 'policy', count, reqId: requestScope()?.id });
      res.writeHead(422, { ...headers, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Surface refused by policy.');
    };
    if (!checked.ok || !checked.surface) return refuse(checked.diagnostics.length);
    const proposal = { ...checked.surface, surface: surfaceId, contract: surface.contract };
    const projected = projectSurface(proposal, ctx, surface.style ?? {});
    const body = Buffer.from(JSON.stringify(projected.manifest));
    const url = `/_luxel/m/${projected.viewId}.${sha(body, 'hex').slice(0, 12)}.json`;
    const record = { viewId: projected.viewId, surfaceId, proposal: JSON.stringify(proposal), url, contractView: surface.contract, zones: projected.zones };
    const entry = registerSurface({ ...record, body, manifest: projected.manifest });
    if (!entry) return refuse(1);
    // Sprint 11 (red team RT-7): owners are kept as session hashes, never ids.
    entry.owners.add(hashSessionId(session.id));
    await bindings.surfaceStore?.put({ ...record, body: body.toString('utf8') }, hashSessionId(session.id));
    const page = renderSurfacePage(app, config, surfaceId, variant, { id: projected.viewId, url, integrity: `sha256-${sha(body, 'base64')}`, manifest: projected.manifest });
    sendDynamic(res, 200, Buffer.from(page.html), TYPES['.html'] as string, { ...pageHeaders(page), 'Cache-Control': 'no-store', Vary: 'Cookie' });
  }

  async function fillPage(req: IncomingMessage, res: ServerResponse, viewId: string, variant: string, view: HostView, session: GatewaySession | null): Promise<void> {
    const mounted = view.contexts ?? [viewId];
    // Authentication, the view's authorization and redirects: all decided before the first byte.
    const access = await gateway.pageSession(req.headers.cookie, mounted, session, req);
    // ADR-065 §24 (M-OPEN): a visitor session opened for this page goes on the request's ledger, like the gate's.
    if (access && 'session' in access && access.open && access.setCookie) {
      // S1q (finding 6): the client left while the visitor session was being opened: closed (awaited), nothing served.
      const gone = gateway.holdOpen(req, res, { session: access.session, setCookie: access.setCookie, open: access.open });
      if (gone) {
        await gone;
        return;
      }
    }
    // The session this page is filled for is the one its response is checked for (M-GATE).
    if (access && 'session' in access) gateway.carry(req, access.session);
    if (!access) return redirect(res, addressOf(view.loginView ?? 'login', variant));
    // Sprint 12 (SEC-S12): signed in, but a mounted view's load policy does not allow this session.
    if ('forbidden' in access) {
      res.writeHead(403, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Forbidden');
      return;
    }
    // The owner's boundary (set 7, item 4): a HEAD request never opens a session. One that carries none, for a page
    // a visitor may see, gets the page's head as it is for everyone: its fixed headers (they depend on nothing a
    // session brings), no cookie, and nothing loaded.
    if ('headOnly' in access) {
      const page = renderBootPage(app, config, viewId, variant, new Map(mounted.map((id) => [id, ''])));
      res.writeHead(200, { ...pageHeaders(page), 'Content-Type': TYPES['.html'] as string, 'Cache-Control': 'no-store', Vary: 'Cookie' }).end();
      return;
    }
    // S1 review round 8: a key set outage under gateway identity (no session is opened).
    if ('unavailable' in access) {
      gateway.refusing(req);
      res.writeHead(503, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'Retry-After': '5' }).end('Service Unavailable');
      return;
    }
    // S1 (the owner's boundary, ADR-065 §13): the request's identity stopped holding while its visitor session was
    // opened; that session was closed again and no cookie is set.
    if ('unauthenticated' in access) {
      gateway.refusing(req);
      res.writeHead(401, { ...headers, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Unauthorized');
      return;
    }
    // Sprint 11 (red team RT-2): too many anonymous sessions started from this address.
    if ('limited' in access) {
      res.writeHead(429, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'Retry-After': String(Math.ceil(access.limited / 1000)) }).end('Too Many Requests');
      return;
    }
    if (!(await pageHeld(req, res))) return;
    const own = access.open ? {} : access.setCookie ? { setCookie: access.setCookie } : {};
    // Ninth owner set (stage S1-A): under gateway-jwt no page is streamed. A host that asks for it does not start
    // (LUXEL-M001: readHostConfig, after the bindings, before listening) and LUXEL_STREAM=1 set after the start refuses
    // every request (handle); `identity === undefined` is a second guard: streamPage's data chunk follows a session
    // read after the head (the seventh set, item 1, forbids it).
    if (identity === undefined && streaming(view) && req.method !== 'HEAD' && !gateway.isHeld(req)) return streamPage(req, res, viewId, variant, mounted, { session: access.session, ...own });
    const filled = new Map<string, string>();
    // ADR-073 decisions 5, 6 and 16: the document holds the pending values of its loads (the read that follows it
    // brings them) unless it must be whole: the request carries the no-JavaScript mark, or the variant's renderer
    // does not paint them (the runtime's layout says which do). The gateway also answers whole when answers in parts are off.
    // A page already found to have pending values and no room for the module in its budget is asked whole at once
    // (its load runs once). The first such request finds it out, below.
    let hold = holdsPending(config.variants[variant] as HostVariant, app.layout) && !(req.url ?? '').split('?')[1]?.split('&').includes(WHOLE_MARK) && budgetFits.get(`${variant}/${viewId}`) !== false;
    // The work behind a whole document stops when its client left (the load's `ctx.signal`).
    const left = new AbortController();
    res.once('close', () => left.abort());
    const pending = new Set<string>();
    for (const [index, id] of mounted.entries()) {
      const { projection } = app.projections.get(id) as { projection: CompiledProjection };
      let { fill, pending: zones, ...state } = await gateway.viewState(access.session, id, { hold, signal: left.signal });
      if (!(await pageHeld(req, res))) return;
      // Amendment A1: the module that asks for the pending values is JavaScript of this page and counts in its
      // budget. A page whose `policies.jsBudgetKiB` has no room for it never sends it: its document is whole (the
      // load runs again, awaited), and the host says so once per page.
      if (zones && !fitsBudget(viewId, variant, mounted)) {
        hold = false;
        ({ fill, pending: zones, ...state } = await gateway.viewState(access.session, id, { signal: left.signal }));
        if (!(await pageHeld(req, res))) return;
      }
      if (zones) pending.add(id);
      filled.set(id, timing().span('projection', () => fillProjection(projection, state, access.session.csrfToken, index === 0 ? 'luxel-resume' : `luxel-resume-${index}`, fill)));
    }
    const page = timing().span('projection', () => renderBootPage(app, config, viewId, variant, filled, pending.size ? { views: pending, refresh: `${addressOf(viewId, variant)}?${WHOLE_MARK}` } : undefined));
    sendDynamic(res, 200, Buffer.from(page.html), TYPES['.html'] as string, {
      ...pageHeaders(page),
      'Cache-Control': 'no-store',
      Vary: 'Cookie',
      ...(own.setCookie ? { 'Set-Cookie': own.setCookie } : {}),
    });
  }

  /**
   * ADR-073 amendment A1: whether the start modules of a page plus the parts module fit its JavaScript budget
   * (`policies.jsBudgetKiB`, Brotli, the figure `luxel check` enforces without that module). Without a budget: yes.
   */
  const budgetFits = new Map<string, boolean>();
  const fitsBudget = (viewId: string, variant: string, mounted: readonly string[]): boolean => {
    const key = `${variant}/${viewId}`;
    const known = budgetFits.get(key);
    if (known !== undefined) return known;
    const budget = config.policies?.jsBudgetKiB;
    const load = new Set<string>(app.layout.parts ? [app.layout.parts] : []);
    for (const id of mounted) {
      const manifest = app.manifests.get(id)?.manifest;
      if (manifest) for (const name of modulesFor(manifest, config.variants[variant] as HostVariant, app.layout).load) load.add(name);
    }
    const fits = modulesFitBudget(app.modules, load, budget);
    budgetFits.set(key, fits);
    if (!fits) jsonLogger('warn', 'luxel.parts', { reason: 'part-budget', reqId: requestScope()?.id });
    return fits;
  };

  /** Early send (Sprint 8). Sprint 9: per view, off by default; LUXEL_STREAM=0|1 overrides (measurements). */
  const streaming = (view: HostView) => {
    const env = process.env['LUXEL_STREAM'];
    return env === undefined ? (view.stream ?? config.stream ?? false) : env === '1';
  };
  const shapes = new Map<string, PageShape>();
  const shapeOf = (viewId: string, variant: string, mounted: string[]): PageShape => {
    const key = `${variant}/${viewId}`;
    let shape = shapes.get(key);
    if (!shape) {
      shape = pageShape(app, config, viewId, variant, mounted);
      shapes.set(key, shape);
    }
    return shape;
  };

  /**
   * Early send (Sprint 8, Step 2; ADR-033). The session was validated and the view authorized by
   * the caller. Everything sent before the data query is public and the same for everyone (the
   * page's head with its critical CSS, up to the empty context element); the headers,
   * the CSP with its hashes included, are fixed before the first byte and depend on nothing the
   * data brings. The slots are completed in the SAME document when the data arrives (no script
   * inserts anything); the resume block and the runtime come last. A failure after the first byte
   * ends the document with the view's compiled, generic error state and is logged here.
   */
  async function streamPage(req: IncomingMessage, res: ServerResponse, viewId: string, variant: string, mounted: string[], access: { session: GatewaySession; setCookie?: string }): Promise<void> {
    const shape = shapeOf(viewId, variant, mounted);
    const accepted = String(req.headers['accept-encoding'] ?? '').split(',').map((part) => part.trim().split(';')[0]);
    const encoding = accepted.includes('br') ? 'br' : accepted.includes('gzip') ? 'gzip' : null;
    res.writeHead(200, {
      ...pageHeaders(shape.page),
      'Content-Type': TYPES['.html'] as string,
      'Cache-Control': 'no-store',
      Vary: encoding ? 'Cookie, Accept-Encoding' : 'Cookie',
      ...(encoding ? { 'Content-Encoding': encoding } : {}),
      ...(access.setCookie ? { 'Set-Cookie': access.setCookie } : {}),
    });
    // ADR-065 §24 (M-GATE): the response gate decides at this head. Nothing is loaded or written until it passed; a
    // refused request got the identity refusal instead (and nothing more is written here).
    if (!(await gateway.headPassed(req))) return;
    // The lab's rule for dynamic bodies (Brotli 4 or gzip 6), as a stream flushed after the early part.
    const out = encoding === 'br' ? createBrotliCompress({ params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } }) : encoding === 'gzip' ? createGzip({ level: 6 }) : null;
    if (out) {
      out.on('data', (chunk: Buffer) => res.write(chunk));
      out.on('end', () => res.end());
    }
    const write = (text: string) => (out ? out.write(text) : res.write(text));
    const end = () => (out ? out.end() : res.end());
    write(shape.early);
    if (out) out.flush(encoding === 'br' ? zlib.BROTLI_OPERATION_FLUSH : zlib.Z_SYNC_FLUSH);
    let late: string;
    try {
      const fills: string[] = [];
      for (const [index, id] of mounted.entries()) {
        const { projection } = app.projections.get(id) as { projection: CompiledProjection };
        const { fill, ...state } = await gateway.viewState(access.session, id);
        const html = timing().span('projection', () => fillProjection(projection, state, access.session.csrfToken, index === 0 ? 'luxel-resume' : `luxel-resume-${index}`, fill));
        // The first view's static prefix already left with the early part.
        fills.push(index === 0 ? html.slice(shape.sent) : html);
      }
      late = shape.pieces.map((piece, i) => (i === 0 ? '' : `${fills[i - 1]}${piece}`)).join('');
    } catch (failure) {
      jsonLogger('error', 'luxel.page.stream', { reqId: requestScope()?.id, route: requestScope()?.route, ...failureFields(failure) });
      late = shape.errorTail;
    }
    // S1p (ADR-065 §21): the chunk with the views' data is written only after the check (no await after it); after the
    // first byte a failure cannot be a 401: the document ends with the view's generic error state, without data.
    // Ninth owner set: never under gateway-jwt (stage S1-A refuses streamed pages, LUXEL-M001), where this read after
    // the head would break the seventh set, item 1. Streaming under gateway identity is stage S1-B.
    if (late !== shape.errorTail) {
      const answer = await gateway.checkBeforeWrite(req, access.session).catch(() => ({ ok: false as const, status: 503 as const }));
      if (!answer.ok) {
        jsonLogger('warn', 'luxel.page.stream', { reqId: requestScope()?.id, route: requestScope()?.route, reason: 'check-failed' });
        late = shape.errorTail;
      }
    }
    // S1l (ADR-065 §17): the data part must not hold the request's credential: if it does, it is not written and the
    // document ends with the view's generic error state (the early part, already sent, is public).
    if (holdsRequestSecret(late)) {
      jsonLogger('error', 'luxel.response.refused', { reason: 'credential-in-body', where: 'stream', reqId: requestScope()?.id });
      late = shape.errorTail;
    }
    write(late);
    end();
  }

  // Sprint 13.5: the key set is fetched once before serving (a failure denies tokens until a fetch works).
  if (identity) await identity.warm();
  refuseStreaming();
  // B1: a listen failure rejects the start with its code (not an `error` event outside it, nor a throw).
  await new Promise<void>((done, fail) => {
    const failed = (error: NodeJS.ErrnoException) => {
      clearInterval(revocationTimer);
      clockCheck?.stop();
      fail(new HostStartError('LUXEL-S070', { reason: { EADDRINUSE: 'address-in-use', EACCES: 'access', ERR_SOCKET_BAD_PORT: 'bad-port' }[error?.code ?? ''] ?? 'other' }));
    };
    server.once('error', failed);
    const listening = () => {
      server.off('error', failed);
      done();
    };
    try {
      if (listenHost) server.listen(port, listenHost, listening);
      else server.listen(port, listening);
    } catch (error) {
      failed(error as NodeJS.ErrnoException); // a port out of range throws here, not as an `error` event
    }
  });
  const address = server.address();
  const env = process.env['LUXEL_ENV'] ?? 'development';
  jsonLogger('info', 'luxel.start', {
    port: typeof address === 'object' && address ? address.port : port,
    env: ['production', 'development', 'test'].includes(env) ? env : 'other',
    sessions: store ? storeKind : 'bindings',
    rateLimiter: rateLimiterKind,
    nodes: Number(process.env['LUXEL_NODES'] ?? 1),
    viewKeys: viewKeys.map((k) => k.kid).join(','),
    build: digest.slice(0, 12),
    provenance_level: level,
    revocations: revocationsKind,
    containment: containmentList ? kindOf(containmentList.kind) : 'none',
    ...(identity ? { identity: 'gateway-jwt' } : {}),
  });
  /** Stops accepting, lets requests in flight finish (up to graceMs), then closes the rest. */
  const stop = (graceMs: number) =>
    new Promise<void>((done) => {
      const force = setTimeout(() => server.closeAllConnections(), graceMs);
      force.unref();
      clockCheck?.stop();
      server.close(() => {
        clearTimeout(force);
        // A store whose close fails is logged by code and reference, never by its message.
        void Promise.resolve()
          .then(() => bindings.sessionStore?.close?.())
          .catch((failure: unknown) => jsonLogger('error', 'luxel.session.store', { reason: 'close-failed', ...failureFields(failure) }))
          .finally(() => done());
      });
      // Keep-alive connections with no request in flight are closed now; busy ones after their answer.
      server.closeIdleConnections();
    });
  return {
    close: () =>
      new Promise((done) => {
        clearInterval(revocationTimer);
        clockCheck?.stop();
        server.closeAllConnections();
        // ADR-075 A1.6: the node's confirmation is marked stopped, so the operator's command does not count it.
        server.close(() => void controls.leave().finally(() => done()));
      }),
    async shutdown(graceMs = Number(process.env['LUXEL_SHUTDOWN_GRACE_MS'] ?? 10_000), delayMs = Number(process.env['LUXEL_SHUTDOWN_DELAY_MS'] ?? 0)) {
      draining = true;
      clearInterval(revocationTimer);
      jsonLogger('info', 'luxel.shutdown', { graceMs, delayMs });
      // Sprint 9 (H-RESTART): keep serving for `delayMs` with /healthz at 503 (and every answer with
      // Connection: close), so the balancer's health check takes this node out BEFORE it stops
      // accepting: a rolling deploy fails no request.
      if (delayMs > 0) await new Promise((d) => setTimeout(d, delayMs));
      await stop(graceMs);
      await controls.leave();
    },
    port: typeof address === 'object' && address ? address.port : port,
  };
}
