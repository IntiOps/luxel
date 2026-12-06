// The route table (Sprint 12.3, C5; ADR-061 §8): every address a host answers with a page, fixed at
// build. One implementation, shared by `luxel build` (diagnostics), `luxel check` (the built
// configuration) and luxel-host (start-up and every request), so the three cannot disagree.
//
//   - A view or a composite page may declare a `path` (`views.<id>.path`, `pages.<id>.path`, or a
//     screen's `route.path`): a static, lowercase path such as "/", "/pricing" or
//     "/docs/getting-started". It is then served at that path, in the ONE variant it is served in.
//   - A view with no path keeps its id address, `/<variant>/<view id>`, in every variant it is served
//     in: an app that declares no path has exactly the addresses it had before this table existed.
//   - The id address of a view that has a path answers with a redirect to the path (the runtime
//     follows a handler's `navigate` to `/<variant>/<view id>`; the redirect's target is the table's,
//     never the request's).
//   - "/" is the view that declares it, or else a redirect to `home`, which must be an address of
//     this table.
//   - Anything else is not in the table: the host answers 404.
//
// A request is matched by exact equality of its path with a key of the table. Nothing is decoded,
// folded or collapsed, so a view is never reachable under a second spelling: another case, a
// percent-encoded character, a dot segment or a doubled slash is a 404. One spelling is redirected:
// a single trailing slash after a page's address answers 308 to the address (the Location is the
// table's key). The query string is not part of the path (pages ignore it; a dynamic surface reads it).
//
// Route parameters (C3) are not designed yet: a path with a parameter segment is refused. When they
// arrive, a declaration gains `params` and its path gains parameter segments; `routes` in the host
// configuration is already a list of declarations, so its shape does not change, and the lookup
// gains a second step after the exact one (ADR-061 §8).

const VIEW_ID = /^[a-z][a-z0-9-]{0,62}$/;
/** One segment: lowercase letters, digits and dashes, starting with a letter or a digit. */
const SEGMENT = '[a-z0-9][a-z0-9-]{0,62}';
/** "/" or one to eight segments. No trailing slash, no upper case, no dot, no "%", no "_", no "//". */
export const ROUTE_PATH = new RegExp(`^(?:/|(?:/${SEGMENT}){1,8})$`);
export const MAX_ROUTE_PATH = 255;
/** What a parameter segment looks like in the routers people know: refused with its own message. */
const PARAMETER = /[:*[\]{}()<>$]/;
/** Addresses the host answers itself, and the gateway's prefix. */
const RESERVED = new Set(['/healthz', '/favicon.ico', '/__luxel_timing']);

/** A route as the build writes it into the host configuration (`routes`). */
export interface RouteDecl {
  path: string;
  /** A view or a composite page of the configuration. */
  view: string;
}

export type RouteEntry =
  /** A view or a composite page, in one variant. */
  | { kind: 'page'; view: string; variant: string }
  /** A dynamic surface (ADR-017), in one variant. */
  | { kind: 'surface'; surface: string; variant: string }
  /** The id address of a view that has a path, or "/" when no view declares it: a redirect to `to`, a key of the table. */
  | { kind: 'redirect'; to: string };

export interface RouteProblem {
  kind: 'shape' | 'parameter' | 'path' | 'reserved' | 'collision' | 'unknown-view' | 'variants' | 'home';
  message: string;
  suggestion: string;
  /** The declarations involved (one, or two for a collision), for the caller's locations. */
  views: string[];
  path?: string;
}

/** What the table is computed from: the host configuration's fields (or the same, known at build). */
/** The `luxel check` code of a route problem; luxel-host names the same code when it refuses the table (B1). */
export const routeProblemCode = (problem: Pick<RouteProblem, 'kind'>): 'LUXEL-E024' | 'LUXEL-E064' | 'LUXEL-E065' => (problem.kind === 'collision' ? 'LUXEL-E065' : problem.kind === 'home' ? 'LUXEL-E024' : 'LUXEL-E064');

export interface RouteConfig {
  views: Readonly<Record<string, { variants?: readonly string[]; contexts?: readonly string[] }>>;
  variants: Readonly<Record<string, unknown>>;
  surfaces?: Readonly<Record<string, unknown>>;
  /** A list of RouteDecl. Read with `readRoutes`: a configuration file is not trusted to have the shape. */
  routes?: unknown;
  home?: unknown;
}

export interface RouteTable {
  entries: ReadonlyMap<string, RouteEntry>;
  /** The declared path of a view or page, if it has one. */
  pathOf(view: string): string | undefined;
  /** The variants a view or page is served in. */
  variantsOf(view: string): readonly string[];
  /** The address of a view or page in a variant: its path, or its id address; undefined when it is not served there. */
  address(view: string, variant: string): string | undefined;
  /** Every path a link may name: the pages' addresses (never a redirect). */
  linkable: ReadonlySet<string>;
  problems: RouteProblem[];
}

/**
 * A value of a configuration, for a message. Text is quoted (and cut); anything else is named by its
 * type and never converted: a rejected value's own toString or toJSON is not called.
 */
function show(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}…` : value);
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value === 'object' ? 'an object' : typeof value === 'undefined' ? 'nothing' : `a ${typeof value}`;
}

/** Why a declared path is refused, or null. `variants`: the app's variant ids (reserved first segments). */
export function routePathProblem(path: unknown, variants: readonly string[], view: string): RouteProblem | null {
  const shown = show(path);
  const refuse = (kind: RouteProblem['kind'], message: string, suggestion: string): RouteProblem => ({ kind, message, suggestion, views: [view], ...(typeof path === 'string' ? { path } : {}) });
  if (typeof path !== 'string') return refuse('path', `The path of "${view}" must be a string (got ${shown}).`, 'Write path: "/pricing".');
  if (PARAMETER.test(path)) {
    return refuse('parameter', `The path ${shown} of "${view}" has a parameter segment: route parameters are not available yet (Sprint 12.3, row C3).`, 'Declare a static path such as "/contacts"; a record is still opened with an <Action param> whose handler stores the selection and navigates.');
  }
  if (path.length > MAX_ROUTE_PATH || !ROUTE_PATH.test(path)) {
    const why = !path.startsWith('/')
      ? 'it must start with "/"'
      : path.length > 1 && path.endsWith('/')
        ? 'it must not end with "/"'
        : path !== path.toLowerCase()
          ? 'it must be lower case (two paths that differ only by case would be one address to a person)'
          : path === '/_luxel' || path.startsWith('/_luxel/')
            ? '"/_luxel" is the framework\'s own prefix'
            : RESERVED.has(path)
              ? 'the host answers that address itself'
              : path.includes('//')
                ? 'it has an empty segment'
                : 'a segment is 1 to 63 lowercase letters, digits and dashes, starting with a letter or a digit, and there are at most 8 segments';
    const reserved = path === '/_luxel' || path.startsWith('/_luxel/') || RESERVED.has(path);
    return refuse(reserved ? 'reserved' : 'path', `The path ${shown} of "${view}" is not a valid route: ${why}.`, 'Write a path such as "/", "/pricing" or "/docs/getting-started".');
  }
  if (RESERVED.has(path)) return refuse('reserved', `The path ${shown} of "${view}" is reserved: the host answers that address itself.`, 'Choose another path.');
  const first = path.split('/')[1] ?? '';
  if (variants.includes(first)) {
    return refuse('reserved', `The path ${shown} of "${view}" starts with "/${first}", the prefix of the variant "${first}": addresses under it are id addresses (/${first}/<view id>).`, `Choose a path whose first segment is not a variant id (${variants.join(', ')}).`);
  }
  return null;
}

/**
 * The `routes` field of a host configuration, as written: absent, or a list of exactly
 * { "path": string, "view": string }. Anything else is a problem (never an exception, never a
 * silently ignored entry): the build, `luxel check` and the host read the field with this function
 * only, so the three give the same verdict on the same file.
 */
export function readRoutes(value: unknown): { routes: RouteDecl[]; problems: RouteProblem[] } {
  const shape = (message: string): RouteProblem => ({ kind: 'shape', message, suggestion: 'The build writes "routes" as a list of { "path": "<path>", "view": "<view id>" }.', views: [] });
  if (value === undefined) return { routes: [], problems: [] };
  if (!Array.isArray(value)) return { routes: [], problems: [shape('"routes" must be a list.')] };
  const routes: RouteDecl[] = [];
  const problems: RouteProblem[] = [];
  for (const [index, entry] of (value as unknown[]).entries()) {
    const route = entry as Record<string, unknown> | null;
    if (typeof route !== 'object' || route === null || Array.isArray(route) || typeof route['path'] !== 'string' || typeof route['view'] !== 'string' || Object.keys(route).some((k) => k !== 'path' && k !== 'view')) {
      problems.push(shape(`Route ${index} of "routes": a route is { "path": "<path>", "view": "<view id>" } and nothing else.`));
      continue;
    }
    routes.push({ path: route['path'], view: route['view'] });
  }
  return { routes, problems };
}

/**
 * The table of a configuration. It never throws: what is wrong is in `problems`, and a caller that
 * finds any must not serve (the build fails, the check fails, the host does not start).
 * `partial`: a build of some views only (`only`): a route or a home that names a view left out is not a problem.
 */
export function routeTable(config: RouteConfig, options: { partial?: boolean } = {}): RouteTable {
  const problems: RouteProblem[] = [];
  const entries = new Map<string, RouteEntry>();
  const variantIds = Object.keys(config.variants);
  const paths = new Map<string, string>();
  // A `variants` that is not a list serves the view nowhere (a declared path is then a problem below); it is never called as a list.
  const variantsOf = (view: string): readonly string[] => {
    if (!Object.hasOwn(config.views, view)) return [];
    const own: unknown = config.views[view]?.variants;
    return own === undefined ? variantIds : Array.isArray(own) ? variantIds.filter((v) => own.includes(v)) : [];
  };
  const declared = new Map<string, string>();

  const read = readRoutes(config.routes);
  problems.push(...read.problems);
  for (const route of read.routes) {
    const { path, view } = route;
    if (typeof view !== 'string' || !VIEW_ID.test(view) || !Object.hasOwn(config.views, view)) {
      if (!options.partial) problems.push({ kind: 'unknown-view', message: `A route names ${show(view)}, which is not a view or page of this app.`, suggestion: 'A route belongs to a view or a composite page: remove it, or create the view.', views: [view], ...(typeof path === 'string' ? { path } : {}) });
      continue;
    }
    const invalid = routePathProblem(path, variantIds, view);
    if (invalid) {
      problems.push(invalid);
      continue;
    }
    if (paths.has(view)) {
      problems.push({ kind: 'collision', message: `"${view}" declares two paths ("${paths.get(view)}" and "${path}"): a view has one address.`, suggestion: 'Keep one path.', views: [view], path });
      continue;
    }
    const other = declared.get(path);
    if (other !== undefined) {
      problems.push({ kind: 'collision', message: `"${other}" and "${view}" declare the same path "${path}": a path names one view.`, suggestion: `Give "${view}" another path, or remove its path to keep its id address.`, views: [other, view], path });
      continue;
    }
    const served = variantsOf(view);
    if (served.length !== 1) {
      problems.push({
        kind: 'variants',
        message: `"${view}" declares the path "${path}", but it is served in ${served.length === 0 ? 'no variant' : `${served.length} variants (${served.join(', ')})`}: a path is the address of a view in one variant.`,
        suggestion: `Write variants: ["${served[0] ?? variantIds[0] ?? 'dom'}"] next to the path (the other variants would have no address for it), or remove the path.`,
        views: [view],
        path,
      });
      continue;
    }
    declared.set(path, view);
    paths.set(view, path);
    entries.set(path, { kind: 'page', view, variant: served[0] as string });
  }

  const address = (view: string, variant: string): string | undefined => {
    if (!variantsOf(view).includes(variant)) return undefined;
    return paths.get(view) ?? `/${variant}/${view}`;
  };
  // Id addresses. A declared path never starts with a variant id, so these cannot collide with one.
  for (const view of Object.keys(config.views)) {
    if (!VIEW_ID.test(view)) continue;
    const path = paths.get(view);
    for (const variant of variantsOf(view)) entries.set(`/${variant}/${view}`, path === undefined ? { kind: 'page', view, variant } : { kind: 'redirect', to: path });
  }
  for (const surface of Object.keys(config.surfaces ?? {})) {
    if (!VIEW_ID.test(surface) || Object.hasOwn(config.views, surface)) continue;
    for (const variant of variantIds) entries.set(`/${variant}/${surface}`, { kind: 'surface', surface, variant });
  }

  // "/": the view that declares it, or a redirect to `home`.
  const home = config.home;
  if (entries.has('/')) {
    if (home !== undefined && home !== '/') problems.push({ kind: 'home', message: `"${declared.get('/')}" declares the path "/", and home is ${show(home)}: "/" cannot be both a page and a redirect.`, suggestion: 'Remove home (or write home: "/"), or give the view another path.', views: [declared.get('/') as string], path: '/' });
  } else if (typeof home !== 'string') {
    problems.push({ kind: 'home', message: home === undefined ? 'The app has no home: no view declares the path "/", and `home` is not set.' : `home must be text (got ${show(home)}).`, suggestion: 'Give a view the path "/", or write home: "<an address of the app>".', views: [] });
  } else {
    const target = entries.get(home);
    if (target?.kind === 'redirect') problems.push({ kind: 'home', message: `home is ${show(home)}, the id address of a view whose address is now "${target.to}".`, suggestion: `Write home: "${target.to}".`, views: [], path: home });
    else if (!target && !options.partial) problems.push({ kind: 'home', message: `home is ${show(home)}, which is not an address of this app.`, suggestion: `Write one of the app's addresses, for example "${[...entries.keys()].sort()[0] ?? '/dom/<view id>'}".`, views: [], path: home });
    else if (target) entries.set('/', { kind: 'redirect', to: home });
  }

  const linkable = new Set([...entries].filter(([, e]) => e.kind === 'page').map(([path]) => path));
  return { entries, pathOf: (view) => paths.get(view), variantsOf, address, linkable, problems };
}

export type ResolvedRoute = { entry: Exclude<RouteEntry, { kind: 'redirect' }>; path: string } | { redirect: string; status: 302 | 308 } | null;

/**
 * A request path (the request target up to its "?", exactly as received) against the table.
 * Exact equality, or one trailing slash after a page's or a surface's address other than "/" (308 to
 * the address).
 * A redirect's Location is always a key of the table: nothing of the request is copied into it.
 */
export function resolveRoute(table: Pick<RouteTable, 'entries'>, path: string): ResolvedRoute {
  const entry = table.entries.get(path);
  if (entry) return entry.kind === 'redirect' ? (table.entries.has(entry.to) ? { redirect: entry.to, status: 302 } : null) : { entry, path };
  if (path.length > 1 && path.endsWith('/')) {
    const bare = path.slice(0, -1);
    const canonical = table.entries.get(bare);
    // `bare` equals a key of the table, and every key starts with one "/" followed by a letter or a digit.
    if (bare !== '/' && canonical && canonical.kind !== 'redirect') return { redirect: bare, status: 308 };
  }
  return null;
}

/** The views whose template is shown at an address of `view`: itself, or the views a composite page mounts. */
const places = (config: RouteConfig, view: string): string[] => [view, ...Object.entries(config.views).flatMap(([id, v]) => (v.contexts?.includes(view) ? [id] : []))];

/**
 * The `href` the compiler writes for a link from `from` to `to` (both view or page ids), or why
 * there is none. Between views that keep their id addresses it is the target's id, relative to the
 * page (ADR-058: one template serves every variant, and the link keeps the variant). As soon as the
 * linking view (or a page that mounts it) or the target has a path, a relative address would be
 * wrong on a nested path: the address is then absolute, which needs one variant on both sides.
 */
export function linkHref(table: RouteTable, config: RouteConfig, from: string, to: string): { href: string } | { problem: string; suggestion: string } {
  const shown = places(config, from);
  const variants = [...new Set(shown.flatMap((id) => table.variantsOf(id)))];
  const target = table.variantsOf(to);
  const missing = variants.filter((v) => !target.includes(v));
  if (!Object.hasOwn(config.views, to)) return { problem: `"${to}" is not a view or page of luxel.config.`, suggestion: 'Link to a route of this app by its id; another site is written as text.' };
  if (missing.length) return { problem: `"${to}" is not served in every variant of the view that links to it (${missing.join(', ')}).`, suggestion: `Serve "${to}" in those variants (views.${to}.variants), or restrict the linking view to the variants "${to}" has.` };
  const routed = table.pathOf(to) !== undefined || shown.some((id) => table.pathOf(id) !== undefined);
  if (!routed) return { href: to };
  if (variants.length !== 1) {
    return { problem: `the link goes to or from a view with a path, and "${from}" is shown in ${variants.length} variants (${variants.join(', ')}): its address would be right in one of them only.`, suggestion: `Serve "${from}" (and the pages that mount it) in one variant: variants: ["${variants[0] ?? 'dom'}"].` };
  }
  return { href: table.address(to, variants[0] as string) as string };
}

/** Where a link's address leads from a page's address: an absolute path as written, a view id as a sibling. */
const follow = (href: string, page: string): string => (href.startsWith('/') ? href : `${page.slice(0, page.lastIndexOf('/') + 1)}${href}`);

/**
 * The links of one view's compiled template against the table (`luxel check`, and luxel-host at
 * start-up): from every address the template is shown at, each link must lead to a page of the
 * table, in the same variant. Returns the problems (empty when every link is right).
 */
export function linkProblems(table: RouteTable, config: RouteConfig, view: string, hrefs: readonly string[]): string[] {
  const out: string[] = [];
  for (const href of hrefs) {
    for (const place of places(config, view)) {
      for (const variant of table.variantsOf(place)) {
        const page = table.address(place, variant) as string;
        const target = table.entries.get(follow(href, page));
        if (target?.kind !== 'page') out.push(`view ${view}: a link goes to "${href}", which is not a view of this host (from ${page})`);
        else if (target.variant !== variant) out.push(`view ${view}: a link goes to "${href}", which is not served in ${variant}`);
      }
    }
  }
  return [...new Set(out)];
}
