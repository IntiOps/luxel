// luxel build: project → public, hashed outputs (deterministic) + server-only contract.
//
//   <outDir>/luxel.config.json        host config (luxel-host)
//   <outDir>/manifests/<view>.json    VSA manifests (with asset: references the host resolves)
//   <outDir>/pages/<page>.html        boot page shells
//   <outDir>/assets/<name>.<hash>.<ext>  templates, slot maps, Canvas SVGs, stylesheets
//   <outDir>/.luxel/events.json       server-only: bind paths and event contract
//   <outDir>/.luxel/build.json        sha256 of every output

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, posix, relative, resolve } from 'node:path';
import { checkHandlerText, checkIdentityConfig, checkMessageTemplate, checkReadHandlers, checkSignInLimits, checkStaticLoads, checkStaticLoadText, eventRefs, fitsInline, identityStreamRefusal, type InlineBudget, inlineBudget, inlineSize, linkHref, opensWithoutSession, type RouteConfig, type RouteDecl, routePathProblem, routeTable, viewRefs } from '@luxel-framework/check';
import { checkProjectionTemplate } from '@luxel-framework/check/markup';
import { LOAD_EVENT, LOAD_STATUS_ZONE, LOAD_ZONE, loadAgain, PENDING_KINDS, PROTOCOL_VERSION, type StaticManifest, validateExtensions, validateStaticManifest } from '@luxel-framework/protocol';
import { KNOWN_EXTENSIONS, validateSlotMap } from '@luxel-framework/protocol/ext';
import type { ItemPart } from '@luxel-framework/protocol/ext/projection-slots';
import { type DomChild, MAX_DOM_DEPTH } from '@luxel-framework/protocol/ext/render-dom';
import { checkTargetDeclarations, checkTargetDispatches, lockScopeProblem, publicForms } from '@luxel-framework/check';
import type { ServerEvent, ViewParts } from './analyze.js';
import { type AnalyzedOk, compileView } from './compile-view.js';
import type { CollectionState, EventPolicy, LuxelConfig, ServerContract, StateLeaf, StateTree, ViewRouteConfig } from './config.js';
import { addHtml, emptyVocabulary, type ViewVocabulary, viewCss } from './css.js';
import { CssNestingError, type Diagnostic, diagnostic, type Location, sortDiagnostics } from './diagnostics.js';
import { guard as importGuard, loadModule, toDiagnostic, toPosix } from './load.js';
import { checkScreenEvents, type EvaluatedScreen, loadScreens, SCREEN_SUFFIX, SCREENS_DIR, screenFileOf } from './screen.js';
import { bundleEvents, screensEntry, serverTypes } from './server-types.js';
import { transitionCss, type TransitionName, type TransitionTarget, transitionTargets } from './view-transitions.js';

/** Every leaf of a contract state tree: path → { type, key?, fields? }. */
function statePaths(tree: StateTree, prefix = ''): [string, { type: string; key?: string; fields?: string[] }][] {
  return Object.entries(tree).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    const leaf = value as StateLeaf;
    if (typeof leaf.type !== 'string') return statePaths(value as StateTree, path);
    return [[path, leaf.type === 'collection' ? { type: 'collection', key: (leaf as CollectionState).key, fields: Object.keys((leaf as CollectionState).fields) } : { type: leaf.type }]];
  });
}

/** A sample of an item as the page and the runtime may show it, for the per-view CSS (ADR-015). */
function sampleItems(parts: ItemPart[]): string[] {
  const enums = parts.flatMap((p) => (typeof p !== 'string' && p.h === 'enum' ? [p.values] : []));
  const variants = Math.max(1, ...enums.map((v) => v.length));
  return Array.from({ length: variants }, (_, n) =>
    parts
      .map((p) => {
        if (typeof p === 'string') return p;
        switch (p.h) {
          case 'key':
            return 'k';
          case 'disabled':
            return ' disabled';
          case 'options':
            return '<option value="k" selected></option>';
          case 'enum':
            return p.values[Math.min(n, p.values.length - 1)] ?? '';
          case 'number':
            return '1';
          default:
            return '';
        }
      })
      .join(''),
  );
}

/**
 * Everything a filled page of this view can show (ADR-015): the template, the dynamic parts the
 * runtime may create (busy indicator, status messages, collection items) and the page shell.
 */
/**
 * What a view can show. `firstPaint` (Sprint 8, critical CSS): only what the filled template shows
 * before any event (the template, every item state, options, chart columns): no busy indicator, no
 * status message; those come with the runtime, after the rest of the CSS.
 */
function vocabularyOf(parts: ViewParts, into: ViewVocabulary = emptyVocabulary(), firstPaint = false): ViewVocabulary {
  addHtml(into, parts.template);
  const walk = (child: DomChild): void => {
    if (firstPaint) return;
    if (!('zone' in child)) return void child.children.forEach(walk);
    if (child.busyClass) addHtml(into, `<span class="${child.busyClass}" aria-hidden="true"></span>`);
    if (child.errorClass) addHtml(into, `<p class="${child.errorClass}" role="alert"></p>`);
    if (child.successClass) addHtml(into, `<p class="${child.successClass}"></p>`);
  };
  walk(parts.domRoot);
  for (const slot of parts.slots) {
    // Sprint 7: items from their compiled template (each enumerated state), select options, the
    // columns of a chart.
    if (slot.kind === 'collection') for (const html of sampleItems(slot.item.parts)) addHtml(into, `<template>${html}</template>${html}`);
    // The list whose read is pending carries aria-busy (ADR-071 decision 11): a rule on it is kept
    // in a view with a collection and no <Action> of its own. Never part of a first paint.
    if (slot.kind === 'collection' && !firstPaint) into.attrs.add('aria-busy');
    if (slot.kind === 'select') addHtml(into, '<option value="k" selected></option>');
    if (slot.kind === 'numbers') for (const [open, close] of slot.children) addHtml(into, `${open}1${close}`);
  }
  addHtml(into, '<div data-luxel-context data-luxel-view data-luxel-manifest data-luxel-manifest-integrity data-luxel-renderer="dom" data-luxel-gateway data-luxel-route data-luxel-timeout-ms data-luxel-phase></div>');
  for (const open of ['aria-busy', 'data-luxel-phase', 'data-luxel-view']) into.openAttrs.add(open);
  return into;
}

export const COMPILER_VERSION = '0.4.0';

export interface BuildOptions {
  /** Project directory (where luxel.config.ts is). */
  root: string;
  /** Overrides config.outDir (relative to root, or absolute). */
  outDir?: string;
  /** Compile only these views (by id); the corpus tests use it. */
  only?: string[];
  /**
   * Sprint 10 (`luxel dev`): reuse what did not change since the last build that used this cache.
   * A view is recompiled when its file, a file it imported, the config or the contract changed;
   * the handlers are bundled again when a file of their directory or the contract changed.
   * Everything else (CSS per page, manifests, host config) is recomputed: it is cheap.
   */
  cache?: BuildCache;
}

/** Sprint 10: what `buildProject` may reuse between builds of one project (`luxel dev`). */
export interface BuildCache {
  views: Map<string, { key: string; result: CompiledView }>;
  events?: { key: string; code: string };
  /**
   * Filled by each build: how many views were compiled and how many were reused; whether the handlers
   * were bundled by this build or taken from the cache; and the digest of the server bundle this build
   * wrote (Sprint 12.3; absent when the app has no handlers). The digest says what the bundle IS. Whether
   * it is new to a running host is the host's owner's question: a build that fails later still fills this.
   */
  last?: { compiled: number; reused: number; events: 'bundled' | 'reused' | 'none'; serverBundle?: string };
}
/** A compiled view as `compileView` returns it (success). */
type CompiledView = Awaited<ReturnType<typeof compileView>>;

export function createBuildCache(): BuildCache {
  return { views: new Map() };
}

/** sha256 over the contents of these project files (a missing file counts as missing). */
function contentKey(root: string, files: readonly string[], extra: string): string {
  const hash = createHash('sha256').update(extra);
  for (const file of [...files].sort()) {
    const path = resolve(root, file);
    hash.update(`\0${file}\0`);
    hash.update(existsSync(path) ? readFileSync(path) : 'missing');
  }
  return hash.digest('hex');
}

/** Every file under a directory (the handlers' own modules), project-relative. */
function filesUnder(root: string, dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const path = join(d, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.push(toPosix(relative(root, path)));
    }
  };
  walk(resolve(root, dir));
  return out;
}

export interface BuildResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  /** outDir-relative path → bytes, sorted by path. Empty when !ok. */
  files: Map<string, Buffer>;
  outDir: string;
  /** Project-relative files read (for `luxel dev`). */
  inputs: string[];
}

const sha = (data: Buffer | string, encoding: 'hex' | 'base64') => createHash('sha256').update(data).digest(encoding);
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const CONFIG_AT = { file: 'luxel.config.ts', line: 1, column: 1 };
/** The host's default inline limit for a page's CSS (ADR-015; Astro's rule: at most 4 096 B). */

function pageShell(lang: string, title: string, transitions?: string): string {
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)}</title>
    {{luxel:styles}}${transitions ? `\n    <link rel="stylesheet" href="${escapeHtml(transitions)}">` : ''}
  </head>
  <body>
    {{luxel:context}}
    {{luxel:runtime}}
  </body>
</html>
`;
}

/** Sprint 13.5 (S1 review round 2): the fields of `identity` and the kind of value each takes. */
const isText = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 2048;
/**
 * A plain list (ADR-065 §24, class C): an array that has nothing of its own but its items (no hole, no extra field)
 * and no `toJSON`, own or inherited: what would be written is exactly what was checked.
 */
const isPlainList = (v: unknown): v is unknown[] => Array.isArray(v) && Reflect.ownKeys(v).length === v.length + 1 && (v as { toJSON?: unknown }).toJSON === undefined;
const isList = (v: unknown, max: number) => isPlainList(v) && v.length <= max && Array.from({ length: v.length }, (_, i) => v[i]).every(isText);
const isTexts = (v: unknown) => isText(v) || (isList(v, 64) && (v as unknown[]).length > 0);
const isWhole = (v: unknown) => typeof v === 'number' && Number.isInteger(v);
const IDENTITY_FIELDS: Record<string, (v: unknown) => boolean> = {
  mode: isText,
  issuer: isText,
  audience: isTexts,
  authorizedParty: isTexts,
  jwksUrl: isText,
  algorithms: (v) => isList(v, 16),
  clockSkewSeconds: isWhole,
  requiredClaims: (v) => isList(v, 64),
  tokenHeader: isText,
  jwksCacheSeconds: isWhole,
  jwksMinRefreshSeconds: isWhole,
  jwksHttpInCluster: (v) => typeof v === 'boolean',
  // Sprint 12.6 E5 (item 19): its grammar is checkIdentityConfig's (isGatewaySignOutPath), run below on the copy.
  signOutPath: isText,
};
/**
 * Only the known fields go into luxel.config.json (checkConfig has refused any other), each written as a
 * fresh copy of plain values (S1 review round 3): a list with its own `toJSON`, a getter that answers
 * differently the second time, or any other object the config handed in is never serialized itself. Each
 * value is checked again here, on the copy that is written.
 */
function identityForHost(identity: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(identity as Record<string, unknown>)) {
    const kind = Object.hasOwn(IDENTITY_FIELDS, key) ? IDENTITY_FIELDS[key] : undefined;
    if (!kind) continue;
    const copy = Array.isArray(value) ? Array.from({ length: value.length }, (_, i) => value[i] as unknown) : value;
    if (!kind(copy) || (Array.isArray(copy) && !copy.every((v) => typeof v === 'string'))) throw new Error(`config.identity.${key} changed while it was read`);
    out[key] = copy;
  }
  // S1t (ADR-065 §24, class C): what is written passes the very rules luxel-host applies at start (checkConfig has
  // reported a value that does not). A value outside a field's allowed values is never written, whatever it is.
  try {
    checkIdentityConfig(out, { production: false });
  } catch {
    throw new Error('config.identity changed while it was read');
  }
  return out;
}

function checkConfig(config: unknown, diagnostics: Diagnostic[]): config is LuxelConfig {
  const report = (message: string, suggestion: string) => diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, message, suggestion));
  if (typeof config !== 'object' || config === null) {
    report('luxel.config.ts must export a config object by default.', 'export default defineConfig({ … }) with defineConfig from "@luxel-framework/compiler/config".');
    return false;
  }
  const c = config as Partial<LuxelConfig>;
  if (!c.server || typeof c.server.bindings !== 'string') report('config.server.bindings is required.', 'Point it at the server module that exports resolveSession and views.');
  if (!c.variants || typeof c.variants !== 'object' || Object.keys(c.variants).length === 0) report('config.variants is required.', 'Declare at least one variant, e.g. variants: { dom: { renderer: "dom", projection: "slots" } }.');
  if (c.transitions !== undefined && typeof c.transitions !== 'boolean') report('config.transitions must be a boolean.', 'Write transitions: true to enable CSS View Transitions.');
  // Sprint 12.3 (C5): optional when a view declares the path "/"; the route table reports an app with no home.
  if (c.home !== undefined && typeof c.home !== 'string') report('config.home must be a string.', 'Write home: "/dom/login", or give a view the path "/".');
  // Sprint 13.5 (S1 review round 1, ADR-065): `identity` is copied into luxel.config.json (a build
  // artifact), so its key set URL is checked here, before anything is written: no credentials, query
  // or fragment, which would put a secret in the build. luxel-host checks every field again at start.
  // The message never repeats the value.
  if (c.identity !== undefined) {
    // S1 review round 2: only the known fields, of the known kinds (strings, lists of strings, integers), are
    // accepted and written: an unknown field (a client secret, say) or a nested object is refused here, before
    // anything is written. The message names the field, never its value.
    const identity = c.identity as unknown;
    const identityProblemsBefore = diagnostics.length;
    if (identity === null || typeof identity !== 'object' || Array.isArray(identity)) report('config.identity must be an object.', 'Write identity: { mode: "gateway-jwt", issuer, audience or authorizedParty, jwksUrl }.');
    else {
      for (const [key, value] of Object.entries(identity)) {
        const kind = IDENTITY_FIELDS[key];
        if (kind === undefined) report(`config.identity has an unknown field "${key.slice(0, 64)}".`, `Known fields: ${Object.keys(IDENTITY_FIELDS).join(', ')}. A secret never goes in luxel.config: the key set is public.`);
        else if (!kind(value)) report(`config.identity.${key} has the wrong kind of value.`, 'Strings, lists of strings, integers or (jwksHttpInCluster) a boolean, as the guide "Luxel behind a gateway" shows.');
      }
    }
    // S1 review round 7: no credentials in any URL-shaped identity value (the issuer, an audience, an authorized
    // party), and no query or fragment in the issuer (an OIDC issuer has none). The message never repeats a value.
    const ident = (c.identity ?? {}) as unknown as Record<string, unknown>;
    const texts = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    for (const field of ['issuer', 'audience', 'authorizedParty']) {
      for (const value of texts(ident[field])) {
        let url: URL | null = null;
        try {
          url = new URL(value);
        } catch {
          url = null;
        }
        // S1 review round 9: a query or a fragment is refused in every URL-shaped value, not only the issuer.
        if (url && (url.username || url.password || url.search || url.hash)) {
          report(`config.identity.${field} must not carry credentials, a query or a fragment (they would be written into the build).`, 'Write the bare value the provider issues; no credential belongs in luxel.config.');
          break;
        }
      }
    }
    const jwksUrl = (c.identity as { jwksUrl?: unknown } | null)?.jwksUrl;
    let url: URL | null = null;
    try {
      url = typeof jwksUrl === 'string' ? new URL(jwksUrl) : null;
    } catch {
      url = null;
    }
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) report('config.identity.jwksUrl must be an http(s) URL.', 'Write the provider\'s key set address, e.g. jwksUrl: "https://sso.example.com/realms/acme/protocol/openid-connect/certs".');
    else if (url.username || url.password || url.search || url.hash) report('config.identity.jwksUrl must not carry credentials, a query or a fragment (they would be written into the build).', 'Use the bare key set address; the key set is public and needs no credential.');
    // S1t (ADR-065 §24, class C): every rule luxel-host applies at start (`checkIdentityConfig`, the one function
    // both use), here, before anything is written. A value that is not one of a field's allowed values (an
    // algorithm, a token header, a mode) can be anything, a secret included: the build would keep it in
    // luxel.config.json, and the host would refuse it only afterwards. (A read of process.env here is refused on
    // its own, LUXEL-E054; a value can reach the config other ways.) The message is the rule's: it names the
    // field, never a value. `production: false`: where the build will run is not known here; the host asks again
    // with its own environment.
    if (diagnostics.length === identityProblemsBefore && identity !== null && typeof identity === 'object' && !Array.isArray(identity)) {
      try {
        checkIdentityConfig(identity, { production: false });
      } catch (error) {
        report(`config.${error instanceof Error ? error.message : 'identity is not valid'}.`, 'Write the values the guide "Luxel behind a gateway" lists for the field. No value of luxel.config.identity is a secret, and none is written unless it is one the host accepts.');
      }
    }
  }
  return diagnostics.length === 0;
}

/** Locates `"needle"` in a JSON file, for diagnostics on hand-written Canvas layouts. */
function locateInFile(root: string, file: string, needle: string) {
  try {
    const lines = readFileSync(join(root, file), 'utf8').split('\n');
    const index = lines.findIndex((l) => l.includes(needle));
    if (index >= 0) return { file, line: index + 1, column: (lines[index] as string).indexOf(needle) + 1 };
  } catch {
    // fall through
  }
  return { file, line: 1, column: 1 };
}

/**
 * Locates `<key>: '<value>'` in a source file (the declaration of a route's path, the config's home);
 * without a value, or when that text is not found, the first `<key>:`; otherwise the file's first line.
 */
function locateProperty(root: string, file: string, key: string, value: string | undefined, owner?: string) {
  try {
    const lines = readFileSync(join(root, file), 'utf8').split('\n');
    const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const property = new RegExp(`\\b${key}['"]?\\s*:`);
    // The value right after the key, in quotes, on a line that is not a comment.
    const withValue = value === undefined ? null : new RegExp(`\\b${key}['"]?\\s*:\\s*(['"\`])${literal(value)}\\1`);
    const code = (l: string) => !/^\s*(\/\/|\*|\/\*)/.test(l);
    // `owner`: the declaration (a view or page id written as a property key) the property belongs to.
    // The search starts where that key is written, so two declarations with the same value are told apart.
    const ownerKey = owner === undefined ? null : new RegExp(`(?:^|[\\s{,])(['"]?)${literal(owner)}\\1\\s*:`);
    // First where the key opens an object (`about: {`): the same word may be another property (`home: '/'`).
    const ownerOpens = owner === undefined ? null : new RegExp(`(?:^|[\\s{,])(['"]?)${literal(owner)}\\1\\s*:\\s*\\{`);
    const opens = ownerOpens ? lines.findIndex((l) => code(l) && ownerOpens.test(l)) : -1;
    const start = opens >= 0 ? opens : ownerKey ? Math.max(0, lines.findIndex((l) => code(l) && ownerKey.test(l))) : 0;
    const ownerOffset = ownerKey ? Math.max(0, (lines[start] ?? '').search(opens >= 0 ? (ownerOpens as RegExp) : ownerKey)) : 0;
    const from = (test: RegExp) => {
      const found = lines.slice(start).findIndex((l, i) => code(l) && test.test(i === 0 ? l.slice(ownerOffset) : l));
      return found < 0 ? -1 : found + start;
    };
    const exact = withValue ? from(withValue) : -1;
    const index = exact >= 0 ? exact : from(property);
    if (index >= 0) {
      const line = lines[index] as string;
      const offset = index === start ? ownerOffset : 0;
      return { file, line: index + 1, column: offset + line.slice(offset).search(exact >= 0 ? (withValue as RegExp) : property) + 1 };
    }
  } catch {
    // fall through
  }
  return { file, line: 1, column: 1 };
}

/** Where the composite page `id` is declared in luxel.config.ts: its key, after the line that opens `pages`. */
function locatePage(root: string, id: string) {
  const file = 'luxel.config.ts';
  try {
    const lines = readFileSync(join(root, file), 'utf8').split('\n');
    const code = (l: string) => !/^\s*(\/\/|\*|\/\*)/.test(l);
    const opens = /(?:^|[\s{,])(['"]?)pages\1\s*:/;
    const key = new RegExp(`(?:^|[\\s{,])(['"]?)${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1\\s*:`);
    const start = lines.findIndex((l) => code(l) && opens.test(l));
    if (start >= 0) {
      for (let index = start; index < lines.length; index += 1) {
        const line = lines[index] as string;
        if (!code(line)) continue;
        const offset = index === start ? line.search(opens) + (opens.exec(line)?.[0].length ?? 0) : 0;
        const found = line.slice(offset).search(key);
        if (found >= 0) return { file, line: index + 1, column: offset + found + (/^[\s{,]/.test(line.slice(offset + found)) ? 2 : 1) };
      }
    }
  } catch {
    // fall through
  }
  return { file, line: 1, column: 1 };
}

export async function buildProject(options: BuildOptions): Promise<BuildResult> {
  const root = resolve(options.root);
  const diagnostics: Diagnostic[] = [];
  /** LUXEL-E045: the ids each event carries, against its policy's refs. */
  const checkRefs = (viewId: string, events: Record<string, ServerEvent>, policies: Record<string, EventPolicy>, at: { file: string; line: number; column: number }) => {
    for (const [event, spec] of Object.entries(events)) {
      const refs = policies[event]?.refs ?? {};
      const needed = [
        ...(spec.param ? ['param'] : []),
        ...spec.fields.filter((f) => f.input === 'select').map((f) => f.name),
        ...spec.fields.flatMap((f) => (f.columns ?? []).filter((c) => c.input === 'select').map((c) => `${f.name}.${c.name}`)),
      ];
      for (const id of needed) {
        const kind = refs[id];
        if (typeof kind !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(kind)) {
          diagnostics.push(diagnostic('LUXEL-E045', at, `Event "${event}" of view "${viewId}" carries an id (${id}) without a scope.`, `Add refs: { "${id}": "<resource kind>" } to its policy (the app's scope function re-checks every id), or "local" for an id that names no resource.`));
        }
      }
      for (const id of Object.keys(refs)) {
        if (!needed.includes(id)) diagnostics.push(diagnostic('LUXEL-E045', at, `Event "${event}" of view "${viewId}" declares refs.${id}, but sends no such id.`, `Ids it sends: ${needed.join(', ') || '(none)'}.`));
      }
    }
  };
  const inputs = new Set<string>();
  const fail = (outDir = root): BuildResult => ({ ok: false, diagnostics: sortDiagnostics(diagnostics), files: new Map(), outDir, inputs: [...inputs].sort() });

  /* ── config and contract ───────────────────────────────────────── */
  const configFile = join(root, 'luxel.config.ts');
  if (!existsSync(configFile)) {
    diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `No luxel.config.ts in ${root}.`, 'Create luxel.config.ts with export default defineConfig({ … }).'));
    return fail();
  }
  const loadedConfig = await loadModule(root, configFile, { jsx: false, data: true });
  if (!loadedConfig.ok) {
    diagnostics.push(...loadedConfig.diagnostics);
    return fail();
  }
  for (const i of loadedConfig.inputs) inputs.add(i);
  // A copy: the build adds the screens' routes to it, and the loaded module may be seen again by a later build in this process.
  const config = (typeof loadedConfig.module['default'] === 'object' && loadedConfig.module['default'] !== null ? { ...loadedConfig.module['default'] } : loadedConfig.module['default']) as typeof loadedConfig.module['default'];
  if (!checkConfig(config, diagnostics)) return fail();
  const outDir = resolve(root, options.outDir ?? config.outDir ?? 'dist');

  const contractPath = config.server.contract ?? 'server/contract.ts';
  const contractFile = resolve(root, contractPath);
  let contract: ServerContract = {};
  // Sprint 12.3 (ADR-061): screens (src/screens/<id>.screen.tsx) declare their own contract and route.
  const screensDir = join(root, SCREENS_DIR);
  const screenIds = existsSync(screensDir)
    ? readdirSync(screensDir)
        .filter((f) => f.endsWith(SCREEN_SUFFIX))
        .map((f) => f.slice(0, -SCREEN_SUFFIX.length))
        .sort()
    : [];
  const contractOptional = screenIds.length > 0 && config.server.contract === undefined && !existsSync(contractFile);
  if (contractOptional) {
    // nothing to load: every view of this project is a screen
  } else if (!existsSync(contractFile)) {
    diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `The server contract ${contractPath} does not exist.`, 'Create it with export default defineContract({ "<view>": { state: {…}, events: [...] } }).'));
    return fail(outDir);
  }
  if (!contractOptional) {
    const loadedContract = await loadModule(root, contractFile, { jsx: false, data: true });
    if (!loadedContract.ok) {
      diagnostics.push(...loadedContract.diagnostics);
      return fail(outDir);
    }
    for (const i of loadedContract.inputs) inputs.add(i);
    contract = (loadedContract.module['default'] ?? {}) as ServerContract;
  }
  // Screens: loaded once, together, under the server-only rule (screen.ts: the build never reads a
  // server module). Each adds its view contract and its route, as if written in the two files.
  let screens = new Map<string, EvaluatedScreen>();
  // The screens' own helpers (components under src/ that a screen imports): where a misuse may be written.
  let screenHelpers: string[] = [];
  if (screenIds.length > 0) {
    for (const id of screenIds) {
      if (!/^[a-z][a-z0-9-]{0,62}$/.test(id)) diagnostics.push(diagnostic('LUXEL-E011', { file: screenFileOf(id), line: 1, column: 1 }, `"${id}" is not a valid view id.`, 'Name the file <id>.screen.tsx with lowercase letters, digits and dashes, starting with a letter.'));
      if (Object.hasOwn(contract, id) || existsSync(join(root, 'src', 'views', `${id}.view.tsx`)) || (config.views && Object.hasOwn(config.views, id))) diagnostics.push(diagnostic('LUXEL-E024', { file: screenFileOf(id), line: 1, column: 1 }, `View "${id}" is declared twice: as a screen and in the contract, src/views or config.views.`, 'A view is either a screen file or a view file with its contract entry and route: remove one.'));
    }
    if (diagnostics.some((d) => d.severity === 'error')) return fail(outDir);
    const loadedScreens = await loadScreens(root, screenIds, [importGuard], (message) => toDiagnostic(root, message));
    for (const i of loadedScreens.inputs) inputs.add(i);
    screenHelpers = loadedScreens.inputs.filter((f) => f.startsWith('src/') && !f.endsWith('.screen.tsx'));
    if (!loadedScreens.ok) {
      diagnostics.push(...loadedScreens.diagnostics);
      return fail(outDir);
    }
    screens = loadedScreens.screens;
    const merged: Record<string, ServerContract[string]> = { ...contract };
    const routes: Record<string, ViewRouteConfig> = { ...(config.views ?? {}) };
    for (const [id, screen] of screens) {
      merged[id] = screen.contract;
      routes[id] = screen.route;
    }
    contract = merged;
    config.views = routes;
  }
  // Ninth owner set (stage S1-A, docs/guide/support-matrix.md): gateway-jwt with streamed pages (a view's, a screen's
  // route or a composite page's `stream: true`) is refused with its code, so the build never writes what luxel-host
  // refuses at start, nor drops a composite page's `stream` (luxel.config.json carries none) to serve it buffered.
  const streamed = identityStreamRefusal(config.identity, { views: config.views, pages: config.pages });
  if (streamed) {
    diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `config: ${streamed.message}.`, 'Leave "stream" out of every view, screen route and composite page of an app with identity.mode "gateway-jwt" until stage S1-B.'));
    return fail(outDir);
  }
  // Sprint 7 (Step 5): every event has an authorization policy; deny by default.
  const contractAt = { file: toPosix(contractPath), line: 1, column: 1 };
  for (const [viewId, view] of Object.entries(contract)) {
    const messageFile = screens.has(viewId) ? screenFileOf(viewId) : contractAt.file;
    for (const template of Object.values(view.messages ?? {})) {
      if (typeof template !== 'string') continue;
      const problem = checkMessageTemplate(template, () => locateInFile(root, messageFile, template));
      if (problem) diagnostics.push(problem);
    }
    const events = (view as { events?: unknown }).events;
    if (Array.isArray(events) || typeof events !== 'object' || events === null) {
      diagnostics.push(diagnostic('LUXEL-E044', contractAt, `The events of view "${viewId}" are a list: an event without a policy is denied.`, 'Write events: { "<event>": allow(["role"]) | publicEvent() } (from "@luxel-framework/compiler/config").'));
      continue;
    }
    // Sprint 12 (SEC-S12): a view's load has a policy too; deny by default, public only when declared.
    const load = (view as { load?: unknown }).load as { roles?: unknown; public?: unknown } | undefined;
    const loadKeys = load && typeof load === 'object' ? Object.keys(load) : [];
    const loadRoles = load?.roles;
    const loadValid = load !== null && typeof load === 'object' && loadKeys.every((k) => k === 'roles' || k === 'public') && (load.public === true ? loadRoles === undefined : Array.isArray(loadRoles) && loadRoles.length > 0 && loadRoles.every((r) => typeof r === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(r)));
    const route = config.views?.[viewId];
    if (!loadValid) diagnostics.push(diagnostic('LUXEL-E058', contractAt, `View "${viewId}" has no valid load policy: who may load it is declared like an event's, and there is no default.`, 'Write load: allow(["user"]) (one or more roles), or load: publicLoad() for a public view (from "@luxel-framework/compiler/config").'));
    else if (route && load.public === true && route.public !== true) diagnostics.push(diagnostic('LUXEL-E058', contractAt, `View "${viewId}": load is publicLoad(), but views.${viewId} is not public.`, `Write views.${viewId}.public: true, or load: allow(["role"]).`));
    else if (route && load.public !== true && route.public === true) diagnostics.push(diagnostic('LUXEL-E058', contractAt, `View "${viewId}" is public (views.${viewId}.public), but its load needs roles: a public view declares it explicitly.`, 'Write load: publicLoad().'));
    for (const [event, policy] of Object.entries(events as Record<string, EventPolicy>)) {
      const roles = policy?.roles;
      const valid = policy && typeof policy === 'object' && (policy.public === true ? roles === undefined : Array.isArray(roles) && roles.length > 0 && roles.every((r) => typeof r === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(r)));
      if (!valid) diagnostics.push(diagnostic('LUXEL-E044', contractAt, `Event "${event}" of view "${viewId}" has no valid authorization policy.`, 'Write allow(["operator"]) (one or more roles) or publicEvent(); there is no default.'));
      if (policy?.effect !== undefined && policy.effect !== 'write' && policy.effect !== 'read') diagnostics.push(diagnostic('LUXEL-E044', contractAt, `Event "${event}" of view "${viewId}": effect must be "write" or "read".`, 'Omit it for a write.'));
    }
    // P4 (ADR-068): every write is checked under the lock scope its view declares; there is no default.
    diagnostics.push(...checkTargetDeclarations(viewId, { ...contractAt, file: messageFile }, view.subject, events as Record<string, EventPolicy>, route?.static === true));
    const scopeProblem = lockScopeProblem(viewId, view as { events: unknown; lockScope?: unknown }, (policy) => (policy as { effect?: unknown } | null)?.effect);
    if (scopeProblem) diagnostics.push(diagnostic('LUXEL-E067', contractAt, scopeProblem.message, scopeProblem.suggestion));
  }
  if (diagnostics.some((d) => d.severity === 'error')) return fail(outDir);

  /* ── views ─────────────────────────────────────────────────────── */
  const viewsDir = join(root, 'src', 'views');
  const viewFiles = existsSync(viewsDir)
    ? readdirSync(viewsDir)
        .filter((f) => f.endsWith('.view.tsx'))
        .sort()
    : [];
  const viewIds = [...viewFiles.map((f) => f.slice(0, -'.view.tsx'.length)), ...screens.keys()].sort().filter((id) => !options.only || options.only.includes(id));
  if (viewIds.length === 0) diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, 'No views found in src/views/*.view.tsx or src/screens/*.screen.tsx.', 'Create src/views/<view-id>.view.tsx with a default export returning <View>.'));
  for (const id of Object.keys(config.views ?? {})) {
    if (!options.only && !viewIds.includes(id)) diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `config.views.${id} has no src/views/${id}.view.tsx.`, `Create the view or remove "${id}" from config.views.`));
  }

  /* ── the route table (Sprint 12.3, C5; ADR-061 §8) ─────────────── */
  // Every address of the app, fixed here: the declared paths (views.<id>.path, pages.<id>.path, a
  // screen's route.path) and the id addresses of the views without one. Computed by the function the
  // check and the host use (@luxel-framework/check routes.ts), before any view is compiled: a link is written
  // with its target's address in this table.
  const allViewIds = [...viewFiles.map((f) => f.slice(0, -'.view.tsx'.length)), ...screens.keys()];
  const routeViews: Record<string, { variants?: readonly string[]; contexts?: readonly string[] }> = {};
  for (const id of allViewIds) {
    const variants = config.views?.[id]?.variants;
    routeViews[id] = variants ? { variants } : {};
    // A translated view (`<view>-<lang>`) is served like its source, at its own id address.
    for (const lang of config.i18n?.views[id] ?? []) routeViews[`${id}-${lang}`] = routeViews[id] as { variants?: readonly string[] };
  }
  // A composite page and a view share one namespace (the host configuration's `views`, the id
  // addresses, the route table): one id for both would let the page take the view's declarations
  // (its path would then lead to the page). Refused here, at both declarations. (Older than the
  // route table: before Sprint 12.3 the page silently replaced the view in the host configuration.)
  for (const id of Object.keys(config.pages ?? {})) {
    if (!Object.hasOwn(routeViews, id)) continue;
    const viewAt = { file: screens.has(id) ? screenFileOf(id) : viewFiles.includes(`${id}.view.tsx`) ? posix.join('src', 'views', `${id}.view.tsx`) : 'luxel.config.ts', line: 1, column: 1 };
    const pageAt = locatePage(root, id);
    diagnostics.push(diagnostic('LUXEL-E024', pageAt, `"${id}" is declared twice: as a composite page (pages.${id}) and as a view (${viewAt.file}). A page and a view cannot share an id: they share the app's addresses.`, `Rename the page or the view. The view is declared at ${viewAt.file}:${viewAt.line}.`));
    diagnostics.push(diagnostic('LUXEL-E024', viewAt, `"${id}" is declared twice: as a view and as a composite page (pages.${id} in luxel.config.ts). A page and a view cannot share an id: they share the app's addresses.`, `Rename the page or the view. The page is declared at ${pageAt.file}:${pageAt.line}.`));
  }
  if (diagnostics.some((d) => d.severity === 'error')) return fail(outDir);
  for (const [id, page] of Object.entries(config.pages ?? {})) routeViews[id] = { contexts: page.contexts ?? [], ...(page.variants ? { variants: page.variants } : {}) };
  const writtenPaths: { path: unknown; view: string }[] = [
    ...allViewIds.flatMap((id) => (config.views?.[id]?.path !== undefined ? [{ path: config.views[id]?.path as unknown, view: id }] : [])),
    ...Object.entries(config.pages ?? {}).flatMap(([id, page]) => (page.path !== undefined ? [{ path: page.path as unknown, view: id }] : [])),
  ];
  // What the author wrote is not typed at run time: a path that is not a string is reported here, at
  // its declaration; the table is then computed from well-formed declarations, as the host reads them.
  const declaredRoutes: RouteDecl[] = [];
  for (const { path, view } of writtenPaths) {
    if (typeof path === 'string') declaredRoutes.push({ path, view });
    else diagnostics.push(diagnostic('LUXEL-E064', locateProperty(root, screens.has(view) ? screenFileOf(view) : 'luxel.config.ts', 'path', undefined, screens.has(view) ? undefined : view), routePathProblem(path, Object.keys(config.variants), view)?.message ?? `The path of "${view}" must be a string.`, 'Write path: "/pricing".'));
  }
  const routeConfig: RouteConfig = { views: routeViews, variants: config.variants, ...(config.surfaces ? { surfaces: config.surfaces } : {}), routes: declaredRoutes, ...(config.home !== undefined ? { home: config.home } : {}) };
  const routes = routeTable(routeConfig);
  /** Where a view's or a page's path is written: its screen file, or luxel.config.ts. */
  const routeAt = (id: string | undefined, path: string | undefined) => (id !== undefined && screens.has(id) ? locateProperty(root, screenFileOf(id), 'path', path) : locateProperty(root, 'luxel.config.ts', 'path', path, id));
  const errorsBeforeRoutes = diagnostics.some((d) => d.severity === 'error');
  for (const problem of routes.problems) {
    if (problem.kind === 'home') {
      diagnostics.push(diagnostic('LUXEL-E024', locateProperty(root, 'luxel.config.ts', 'home', undefined), problem.message, problem.suggestion));
    } else if (problem.kind === 'collision') {
      const [first, second] = problem.views;
      const firstAt = routeAt(first, problem.path);
      diagnostics.push(diagnostic('LUXEL-E065', routeAt(second ?? first, problem.path), `${problem.message}${second ? ` The other declaration is at ${firstAt.file}:${firstAt.line}.` : ''}`, problem.suggestion));
    } else {
      diagnostics.push(diagnostic('LUXEL-E064', routeAt(problem.views[0], problem.path), problem.message, problem.suggestion));
    }
  }
  // A path that is refused stops here: no link can be written from such a table. A `home` that is not
  // an address does not: every page still has its address, so the views are compiled and report what
  // else is wrong (a <Logout> whose destination is not in the variant of home, LUXEL-E066); the build
  // fails all the same.
  if (errorsBeforeRoutes || routes.problems.some((problem) => problem.kind !== 'home')) return fail(outDir);
  const hrefFrom = (from: string) => (to: string) => {
    const link = linkHref(routes, routeConfig, from, to);
    return 'href' in link ? link.href : undefined;
  };

  const compiled: AnalyzedOk[] = [];
  // Sprint 10: what every view depends on (the config and the contract, as loaded).
  const globalKey = options.cache ? createHash('sha256').update(JSON.stringify(config)).update(JSON.stringify(contract)).digest('hex') : '';
  if (options.cache) options.cache.last = { compiled: 0, reused: 0, events: 'none' };
  /* Sprint 7 (i18n): fixed texts recorded while compiling the source views; translations. */
  const i18n = config.i18n;
  const catalogDir = i18n?.catalogs ?? 'i18n';
  const sourceTexts = new Map<string, { file: string; line: number; column: number }>();
  const record = (text: string, at: { file: string; line: number; column: number }) => {
    if (!sourceTexts.has(text)) sourceTexts.set(text, at);
    return text;
  };
  /** Translated view id → { base view, language code }. */
  const translations = new Map<string, { base: string; lang: string }>();
  const catalogs = new Map<string, Record<string, string>>();
  const catalogOf = (lang: string): Record<string, string> | null => {
    if (catalogs.has(lang)) return catalogs.get(lang) as Record<string, string>;
    const file = join(root, catalogDir, `${lang}.json`);
    if (!existsSync(file)) return null;
    inputs.add(toPosix(relative(root, file)));
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
    catalogs.set(lang, parsed);
    return parsed;
  };
  const missing = (lang: string, text: string, at: { file: string; line: number; column: number }) =>
    diagnostics.push(diagnostic('LUXEL-E049', at, `No ${lang} translation for a fixed text (catalog ${catalogDir}/${lang}.json).`, 'Add the text as a key of the catalog, with its translation as the value.', [text]));
  const translatorFor = (lang: string) => (text: string, at: { file: string; line: number; column: number }) => {
    const catalog = catalogOf(lang);
    const value = catalog && Object.hasOwn(catalog, text) ? catalog[text] : undefined;
    if (typeof value !== 'string' || value === '') {
      missing(lang, text, at);
      return text;
    }
    return value;
  };
  for (const viewId of viewIds) {
    const screen = screens.get(viewId);
    const file = screen ? screenFileOf(viewId) : toPosix(join('src', 'views', `${viewId}.view.tsx`));
    inputs.add(file);
    // The screen's view, with its accessors lowered to what the analyzer reads (never cached: its
    // inputs are the whole screens bundle).
    const screenView = screen ? { screen: { runs: screen.view, inputs: [file, ...screenHelpers] } } : {};
    const languages = i18n?.views[viewId] ?? [];
    const pollMs = config.views?.[viewId]?.pollMs;
    if (pollMs !== undefined && (!Number.isInteger(pollMs) || pollMs < 1000 || pollMs > 600_000)) {
      diagnostics.push(diagnostic('LUXEL-E011', CONFIG_AT, `views.${viewId}.pollMs must be an integer from 1000 to 600000 (got ${String(pollMs)}).`, 'Write pollMs: 5000.'));
      continue;
    }
    // Sprint 10 (ADR-046): a static view is public, the same page for everyone, and names an
    // identity input only among its own events' fields.
    const route = config.views?.[viewId];
    if (route?.static !== undefined && typeof route.static !== 'boolean') diagnostics.push(diagnostic('LUXEL-E011', CONFIG_AT, `views.${viewId}.static must be true or false.`, 'Write static: true.'));
    if (route?.static === true && route.public !== true) diagnostics.push(diagnostic('LUXEL-E051', CONFIG_AT, `views.${viewId}.static needs public: true. A static page is the same for everyone, so it cannot hold anyone's data.`, `Write views.${viewId}: { public: true, static: true }, or drop static for a page that shows user data.`));
    if (route?.static === true && route.whenAuthenticated !== undefined) diagnostics.push(diagnostic('LUXEL-E051', CONFIG_AT, `views.${viewId}: a static view cannot redirect signed-in users (whenAuthenticated). It is served without looking at the session.`, 'Drop whenAuthenticated (logging in again replaces the session), or drop static.'));
    if (route?.accountLimit !== undefined && (route.public !== true || !route.identity || !['refuse', 'delay', 'handler'].includes(route.accountLimit))) diagnostics.push(diagnostic('LUXEL-E051', CONFIG_AT, `views.${viewId}.accountLimit must be "refuse", "delay" or "handler", on a public view with an identity.`, 'Write accountLimit: "delay" next to public: true and identity.'));
    // Sprint 12: a view's own page language, a BCP 47 tag.
    if (route?.lang !== undefined && (typeof route.lang !== 'string' || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(route.lang))) diagnostics.push(diagnostic('LUXEL-E011', CONFIG_AT, `views.${viewId}.lang must be a language tag such as "es" or "es-PE".`, 'Write lang: "es".'));
    // Sprint 12 (red team RT-13): normalization per input, with a closed set of modes.
    if (route?.normalize !== undefined && (typeof route.normalize !== 'object' || route.normalize === null || Array.isArray(route.normalize) || Object.entries(route.normalize).some(([name, mode]) => !/^[a-z][A-Za-z0-9]{0,62}$/.test(name) || !['NFC', 'NFKC', 'none'].includes(mode as string)))) diagnostics.push(diagnostic('LUXEL-E051', CONFIG_AT, `views.${viewId}.normalize maps input names to "NFC", "NFKC" or "none".`, 'Write normalize: { payee: "NFKC" }.'));
    // Sprint 11 (red team RT-1): any public sign-in view may name its identity (static or not).
    if (route?.identity !== undefined && route.public !== true) diagnostics.push(diagnostic('LUXEL-E051', CONFIG_AT, `views.${viewId}.identity is only for public views (the sign-in limit per account).`, 'Add public: true, or remove identity.'));
    // Sprint 10: a view whose inputs, config and contract are unchanged is reused (views with
    // translations always compile: their fixed texts feed the catalog checks).
    const cached = options.cache && !languages.length && !screen ? options.cache.views.get(viewId) : undefined;
    const cacheKey = options.cache && !languages.length && !screen ? contentKey(root, cached?.result.inputs ?? [file], `${globalKey}|${viewId}`) : undefined;
    const reused = cached && cached.key === cacheKey && cached.result.ok ? cached.result : undefined;
    const result = reused ?? (await compileView({ root, file, viewId, contract, href: hrefFrom(viewId), ...screenView, ...(config.messages ? { messages: config.messages } : {}), ...(i18n && languages.length ? { translate: record } : {}), ...(pollMs !== undefined ? { pollMs } : {}) }));
    if (options.cache?.last) options.cache.last[reused ? 'reused' : 'compiled'] += 1;
    if (options.cache && cacheKey && !reused && result.ok) options.cache.views.set(viewId, { key: contentKey(root, result.inputs, `${globalKey}|${viewId}`), result });
    diagnostics.push(...result.diagnostics);
    for (const i of result.inputs) inputs.add(i);
    if (!result.ok) continue;
    // A screen's declared events against what its compiled view really sends (LUXEL-E062).
    if (screen) checkScreenEvents(screen, result.parts.server.events, diagnostics);
    if (route?.identity !== undefined && !result.parts.events.some((e) => e.fields.some((f) => f.name === route.identity))) {
      diagnostics.push(diagnostic('LUXEL-E051', CONFIG_AT, `views.${viewId}.identity must name an input that one of the view's events sends (got ${JSON.stringify(route.identity)}).`, 'Write identity: "username" (the <Field name> of the login form).'));
    }
    compiled.push(result);
    for (const lang of languages) {
      if (!i18n?.languages[lang] || lang === i18n.source) {
        diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `i18n.views.${viewId} names "${lang}", which is not a target language of i18n.languages.`, `Declare it: languages: { ${lang}: "<BCP 47 tag>" }.`));
        continue;
      }
      if (!catalogOf(lang)) {
        diagnostics.push(diagnostic('LUXEL-E049', CONFIG_AT, `The catalog ${catalogDir}/${lang}.json does not exist.`, `Create it with every key of ${catalogDir}/${i18n.source}.json translated.`));
        continue;
      }
      const id = `${viewId}-${lang}`;
      const translated = await compileView({ root, file, viewId, as: id, contract, href: hrefFrom(id), ...screenView, ...(config.messages ? { messages: config.messages } : {}), translate: translatorFor(lang), ...(pollMs !== undefined ? { pollMs } : {}) });
      diagnostics.push(...translated.diagnostics);
      if (translated.ok) {
        compiled.push(translated);
        translations.set(id, { base: viewId, lang });
      }
    }
  }
  // Sprint 12.1 (ADR-058): a <Link to> names a route of this app (a view or a page of luxel.config)
  // served in every variant the linking view is served in: its address is relative to the page, so it
  // keeps the variant. Anything else would be a broken link or, worse, a link the build did not check.
  // Sprint 12.3 (C5): the same rule, read from the route table; and a link to or from a view with a
  // path is an absolute address, right in one variant only (routes.ts, linkHref).
  for (const result of compiled) {
    if (!result.ok) continue;
    for (const { to, at } of result.parts.links) {
      const link = linkHref(routes, routeConfig, result.parts.viewId, to);
      if ('problem' in link) diagnostics.push(diagnostic('LUXEL-E059', at, `<Link to="${to}">: ${link.problem}`, link.suggestion));
    }
  }
  // Sprint 12.3 (C15): a <Logout> is a form that posts to one fixed address, and the server answers it
  // with one fixed redirect that the build writes into the host config: nothing of the request chooses
  // where the browser goes. So an app has one destination: a route served in the variant of `home`
  // (the form's address names no variant). The form exists in filled templates only.
  // Sprint 12.3 (C5 + C15): the variant of `home` is read from the route table: the variant of the page
  // "/" leads to (the view that declares "/", or the page `home` names), whether that address is an id
  // address or a declared path. The redirect itself stays an id address, "/<variant>/<view>" (the
  // grammar the gateway accepts); when that view has a path, the host answers its id address with a
  // redirect to the path, like any other id address of a routed view.
  const variantIds = Object.keys(config.variants ?? {});
  const atRoot = routes.entries.get('/');
  const homePage = atRoot?.kind === 'redirect' ? routes.entries.get(atRoot.to) : atRoot;
  // A `home` that is not an address of the table (reported above) still names its variant when it is written as an id address.
  const writtenVariant = typeof config.home === 'string' ? /^\/([a-z][a-z0-9-]{0,62})\/[a-z][a-z0-9-]{0,62}$/.exec(config.home)?.[1] : undefined;
  const homeVariant = homePage?.kind === 'page' || homePage?.kind === 'surface' ? homePage.variant : writtenVariant;
  const logoutVariant = homeVariant !== undefined && variantIds.includes(homeVariant) ? homeVariant : (variantIds[0] as string);
  /** The variants a view or a page is served in, from the route table; null for an id that is neither. */
  const routeVariants = (id: string): readonly string[] | null => (Object.hasOwn(routeViews, id) ? routes.variantsOf(id) : null);
  const sourceOf = (id: string) => translations.get(id)?.base ?? id;
  let logoutTarget: { to: string; at: Location } | undefined;
  for (const result of compiled) {
    if (!result.ok) continue;
    const base = sourceOf(result.parts.viewId);
    const from = routeVariants(base) ?? variantIds;
    for (const { to: named, at } of result.parts.logouts) {
      const to = named ?? config.views?.[base]?.loginView ?? 'login';
      const how = named === undefined ? `<Logout> (to the view's loginView, "${to}")` : `<Logout to="${to}">`;
      const unfilled = from.filter((v) => config.variants?.[v]?.projection !== 'slots');
      // A view file that luxel.config does not list is still a route of the table, served in every variant.
      const target = routeVariants(to);
      if (unfilled.length) diagnostics.push(diagnostic('LUXEL-E066', at, `<Logout>: view "${base}" is served in a variant that does not fill templates (${unfilled.join(', ')}), where the sign-out form does not exist.`, `Restrict the view to variants with projection: 'slots' (views.${base}.variants), or sign out there with an <Action> whose handler calls ctx.signOut().`));
      else if (target === null) diagnostics.push(diagnostic('LUXEL-E066', at, `${how}: "${to}" is not a view or page of luxel.config.`, 'Write to="<view id>": the route of this app the browser goes to after signing out (usually the sign-in view).'));
      else if (!target.includes(logoutVariant)) diagnostics.push(diagnostic('LUXEL-E066', at, `${how}: "${to}" is not served in the variant "${logoutVariant}" (the variant of home), where the browser goes after signing out.`, `Serve "${to}" in "${logoutVariant}" (views.${to}.variants), or name a route that is.`));
      else if (logoutTarget && logoutTarget.to !== to) diagnostics.push(diagnostic('LUXEL-E066', at, `${how}: another <Logout> of this app goes to "${logoutTarget.to}" (${logoutTarget.at.file}:${logoutTarget.at.line}:${logoutTarget.at.column}).`, `An app has one destination after signing out (the form's address is the same everywhere, and the server's redirect is fixed): write to="${logoutTarget.to}" on both, or to="${to}" on both.`));
      // The visitor arrives there without a session: the same question the host's route guard asks.
      else if (!opensWithoutSession(config.views?.[sourceOf(to)])) diagnostics.push(diagnostic('LUXEL-E066', at, `${how}: "${to}" is not public, so a visitor who has just signed out cannot open it (the host would redirect it to its own loginView).`, `Make "${to}" public (views.${to}.public: true with load: publicLoad(); a screen: route: { public: true }), or name a public view.`));
      else logoutTarget ??= { to, at };
    }
  }
  if (diagnostics.some((d) => d.severity === 'error')) return fail(outDir);
  const baseOf = (id: string) => translations.get(id)?.base ?? id;

  /* ── assets, manifests, slot maps ──────────────────────────────── */
  const files = new Map<string, Buffer>();
  const assets = new Map<string, string>(); // logical name → outDir-relative file
  const addAsset = (name: string, body: Buffer) => {
    const ext = extname(name);
    const file = posix.join('assets', `${name.slice(0, -ext.length)}.${sha(body, 'hex').slice(0, 12)}${ext}`);
    const known = assets.get(name);
    if (known && known !== file) diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `Two different files publish the asset name "${name}".`, 'Rename one of them: asset names are file base names.'));
    assets.set(name, file);
    files.set(file, body);
    return file;
  };
  const styleName = (path: string): string | null => {
    const full = resolve(root, path);
    if (!existsSync(full)) {
      diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `Stylesheet ${path} does not exist.`, 'Check the path (relative to the project).'));
      return null;
    }
    inputs.add(toPosix(relative(root, full)));
    addAsset(basename(full), readFileSync(full));
    return basename(full);
  };
  const globalStyles = (config.styles ?? []).map(styleName).filter((s): s is string => s !== null);

  const manifests = new Map<string, StaticManifest>();
  const exposures = new Map<string, string>(); // server state path → where it comes from
  const vocabularies = new Map<string, ViewVocabulary>();
  const firstPaintVocabularies = new Map<string, ViewVocabulary>();
  const transitionTargetsByView = new Map<string, TransitionTarget[]>();
  const serverViews: Record<string, unknown> = {};
  for (const view of compiled) {
    const { parts } = view;
    const id = parts.viewId;
    // Canvas: hand-written layouts (ADR-012), validated against the generated zones.
    const canvasFile = toPosix(join('src', 'canvas', `${id}.canvas.json`));
    const svgFile = toPosix(join('src', 'canvas', `${id}.svg`));
    let canvas: Record<string, unknown> | null = null;
    if (existsSync(join(root, canvasFile))) {
      inputs.add(canvasFile);
      try {
        canvas = JSON.parse(readFileSync(join(root, canvasFile), 'utf8')) as Record<string, unknown>;
      } catch (error) {
        diagnostics.push(diagnostic('LUXEL-E023', { file: canvasFile, line: 1, column: 1 }, `The Canvas layout is not valid JSON: ${(error as Error).message}`, 'Fix the JSON syntax.'));
      }
      if (!existsSync(join(root, svgFile))) {
        diagnostics.push(diagnostic('LUXEL-E023', { file: canvasFile, line: 1, column: 1 }, `The Canvas layout has no template ${svgFile}.`, `Add ${svgFile} (the SVG base layer) next to the layout.`));
        canvas = null;
      } else {
        inputs.add(svgFile);
        addAsset(`${id}.svg`, readFileSync(join(root, svgFile)));
      }
    }
    const projection = { template: `asset:${id}.html`, map: `asset:${id}.slots.json` };
    const optional = [
      { name: 'render.dom', version: '^1.0.0' },
      ...(canvas ? [{ name: 'render.canvas', version: '^1.0.0' }, { name: 'a11y.semantic-bridge', version: '^1.0.0' }] : []),
      { name: 'projection.slots', version: '^1.0.0' },
    ];
    const messages = parts.messages
      ? {
          ...(parts.messages.network !== undefined ? { network: parts.messages.network } : {}),
          ...(parts.messages.unexpected !== undefined ? { unexpected: parts.messages.unexpected } : {}),
        }
      : undefined;
    // 0.6: the wire addresses this compiled view's zones by slot index, and sends the contract's
    // messages as templates by index (declaration order).
    const addresses = parts.slots.map((s) => s.zone);
    const base = baseOf(id);
    const contractMessages = Object.hasOwn(contract, base) ? (contract[base]?.messages ?? {}) : {};
    // Sprint 7: a translated view carries its language's templates (same keys, same placeholders).
    const translation = translations.get(id);
    const texts = Object.values(contractMessages).map((form) => {
      if (!translation) return i18n?.views[id]?.length ? record(form, parts.viewAt) : form;
      const value = translatorFor(translation.lang)(form, parts.viewAt);
      const catalogFile = toPosix(join(catalogDir, `${translation.lang}.json`));
      const problem = checkMessageTemplate(value, () => locateInFile(root, catalogFile, value));
      if (problem) diagnostics.push(problem);
      const holes = (f: string) => [...f.matchAll(/\{\d\}/g)].map((m) => m[0]).sort().join();
      if (holes(value) !== holes(form)) diagnostics.push(diagnostic('LUXEL-E049', parts.viewAt, `The ${translation.lang} translation of a message has other placeholders than the source.`, 'Keep exactly the placeholders {0}…{n} of the source text.', [form, value]));
      return value;
    });
    // Sprint 7: every id an event carries is scoped (refs), or explicitly local.
    if (!translation) checkRefs(id, parts.server.events, (contract[id]?.events ?? {}) as Record<string, EventPolicy>, parts.viewAt);
    const selects = parts.zones.some((z) => z.input?.inputType === 'select');
    // ADR-073 decision 8 (VSA 0.10.0): a view whose load may leave a value pending (it is not static and has a
    // text, an amount or a collection bound to its state) gets the generated action zone, its status zone and the
    // reserved read event. They have no markup and no slot; an author may not declare a zone or an event so named.
    if (parts.zones.some((z) => z.zoneId === LOAD_ZONE || z.zoneId === LOAD_STATUS_ZONE) || parts.events.some((e: { event: string }) => e.event === LOAD_EVENT)) {
      diagnostics.push(diagnostic('LUXEL-E078', parts.viewAt, `"${LOAD_EVENT}", "${LOAD_ZONE}" and "${LOAD_STATUS_ZONE}" are reserved names: the framework declares them for the pending values of a load.`, 'Rename the zone or the event.'));
      continue;
    }
    const mayPend = config.views?.[base]?.static !== true && Object.values(parts.server.zones).some((z) => z.bind !== undefined && PENDING_KINDS.includes(z.kind));
    const generated = mayPend ? loadAgain() : { zones: [], events: [] };
    const kinds = [...parts.kinds, ...new Set(generated.zones.map((z) => z.kind as string))].filter((k, i, all) => all.indexOf(k) === i);
    const manifest = {
      vsa: PROTOCOL_VERSION,
      type: 'StaticManifest' as const,
      manifestVersion: parts.version,
      viewId: id,
      title: parts.title,
      requires: [
        ...kinds.map((k) => ({ name: `zone.${k}`, version: '^1.0.0' })),
        ...(selects ? [{ name: 'input.select', version: '^1.0.0' }] : []),
        // Sprint 8: an <Action poll> needs the poll module (the host loads it from this).
        ...(parts.polls ? [{ name: 'refresh.poll', version: '^1.0.0' }] : []),
      ],
      optional,
      trustDomain: parts.trustDomain,
      dataClass: parts.dataClass,
      zones: [...parts.zones, ...generated.zones],
      // 0.9 (Sprint 11, ADR-050): a read event says so; its requests carry no event id.
      events: parts.events.map((e: { event: string }) => ((contract[baseOf(id)]?.events as Record<string, EventPolicy> | undefined)?.[e.event]?.effect === 'read' ? { ...e, read: true } : e)).concat(generated.events as never[]),
      ...(canvas ? { fallbacks: [{ capability: 'render.canvas', use: 'render.dom' }] } : {}),
      ...(messages ? { messages } : {}),
      ...(addresses.length ? { addresses } : {}),
      ...(texts.length ? { texts } : {}),
      extensions: {
        'render.dom@1': { root: parts.domRoot },
        ...(canvas ? { 'render.canvas@1': { template: `asset:${id}.svg`, ...canvas } } : {}),
        'projection.slots@1': projection,
      },
    } as unknown as StaticManifest;

    // Validate exactly as a host will, with asset references resolved to placeholder paths.
    const placeholder = JSON.parse(JSON.stringify(manifest).replace(/"asset:([^"]+?)(\.[a-z]+)"/g, '"/_luxel/a/$1.000000000000$2"'));
    const core = validateStaticManifest(placeholder);
    const checked = core.ok ? validateExtensions(core.value, KNOWN_EXTENSIONS) : core;
    if (!checked.ok) {
      for (const error of checked.errors.slice(0, 8)) {
        const zoneIndex = /\$\.zones\[(\d+)\]/.exec(error.path)?.[1];
        const zone = zoneIndex !== undefined ? parts.zones[Number(zoneIndex)] : undefined;
        const canvasSlot = /render\.canvas@1\.slots\.([a-z][a-z0-9-]*)/.exec(error.path)?.[1];
        if (error.path.includes('render.canvas@1')) {
          diagnostics.push(diagnostic('LUXEL-E023', canvasSlot ? locateInFile(root, canvasFile, `"${canvasSlot}"`) : { file: canvasFile, line: 1, column: 1 }, `Canvas layout: ${error.path.replace(/^\$\.extensions\.render\.canvas@1\.?/, '') || 'layout'} ${error.message}.`, 'Every slot names a zone of the view and fits the canvas; collection slots need a grid that fits maxItems.'));
        } else if (/layout deeper than/.test(error.message)) {
          // Sprint 9 (ADR-044): a layout nested too deep gets its own message, not a grammar path.
          diagnostics.push(diagnostic('LUXEL-E050', parts.viewAt, `The layout nests more than ${MAX_DOM_DEPTH} elements (at ${error.path.replace(/^\$\.extensions\.render\.dom@1\./, '')}).`, `Flatten wrappers that only carry a class (a <Stack> inside a <Stack>), or move a part into a helper with fewer levels. The limit is ${MAX_DOM_DEPTH} nested elements (render.dom@1).`));
        } else {
          const at = (zone && parts.zoneAt.get(zone.zoneId)) ?? parts.viewAt;
          const markup = /markup/.test(error.message);
          diagnostics.push(diagnostic('LUXEL-E022', at, `The generated manifest is not valid VSA: ${error.path} ${error.message}.`, markup ? 'VSA text is plain text: HTML never travels. Remove the markup from the text.' : 'Fix the prop at this position so the manifest passes the VSA grammar.'));
        }
      }
      continue;
    }
    diagnostics.push(...checkTargetDispatches(id, parts.viewAt, checked.value, parts.template, contract[base]?.events ?? {}, parts.slots, (zoneId) => locateInFile(root, canvasFile, `"${zoneId}"`)));
    if (canvas) {
      const slots = (canvas['slots'] ?? {}) as Record<string, unknown>;
      for (const zone of parts.zones) {
        if (!Object.hasOwn(slots, zone.zoneId)) {
          diagnostics.push(diagnostic('LUXEL-W001', locateInFile(root, canvasFile, '"slots"'), `Zone "${zone.zoneId}" has no Canvas slot: Luxel Visual will not paint it.`, `Add "${zone.zoneId}": { "box": { … } } to the Canvas layout.`));
        }
      }
    }
    const slotMap = { type: 'SlotMap', viewId: id, slots: parts.slots };
    const mapCheck = validateSlotMap(slotMap, checked.value);
    if (!mapCheck.ok) {
      diagnostics.push(diagnostic('LUXEL-E022', parts.viewAt, `Internal: the slot map fails its grammar: ${mapCheck.errors[0]?.path} ${mapCheck.errors[0]?.message}.`, 'Report this as a compiler bug.'));
      continue;
    }
    // Sprint 12 (SEC-MARKUP, ADR-054): what the compiler wrote passes the structural markup check (the
    // allowlists and the literal-tree rule, with an HTML5 parser) before it is written to disk.
    const markupCheck = checkProjectionTemplate(parts.template, slotMap, { routes: routes.linkable });
    if (markupCheck.problem) {
      diagnostics.push(
        diagnostic(
          'LUXEL-E022',
          parts.viewAt,
          `The compiled template fails the structural markup check: ${markupCheck.problem}.`,
          'The browser would not build this markup as written. Nest elements as HTML requires (a table part such as as="tbody", "tr", "td" or "th" goes inside <Stack as="table">); otherwise report this as a compiler bug.',
        ),
      );
      continue;
    }
    if (config.transitions === true && parts.transitionNames.length) {
      transitionTargetsByView.set(id, transitionTargets(id, parts.transitionNames, markupCheck.fragment));
    }
    addAsset(`${id}.html`, Buffer.from(parts.template));
    addAsset(`${id}.slots.json`, Buffer.from(json(slotMap)));
    manifests.set(id, manifest);
    files.set(posix.join('manifests', `${id}.json`), Buffer.from(json(manifest)));
    for (const [zoneId, zone] of Object.entries(parts.server.zones)) {
      if (zone.bind?.includes('.')) exposures.set(zone.bind, `bound by ${id}.${zoneId}`);
    }
    vocabularies.set(id, vocabularyOf(view.parts));
    firstPaintVocabularies.set(id, vocabularyOf(view.parts, emptyVocabulary(), true));
    // The names `luxel check` judges too: every state path of the view's contract, bound or not
    // (a transition name or a stylesheet can spell one that no zone of the view binds).
    for (const [path] of statePaths(contract[base]?.state ?? {})) {
      if (path.includes('.') && !exposures.has(path)) exposures.set(path, `a state path of "${base}"`);
    }
    // A translated view runs its source view's handlers: no server contract of its own.
    if (translation) continue;
    serverViews[id] = {
      zones: parts.server.zones,
      // Sprint 7: each event with its policy (roles or public, effect, refs) from the contract.
      events: Object.fromEntries(Object.entries(parts.server.events).map(([name, spec]) => [name, { ...spec, policy: (contract[id]?.events as Record<string, EventPolicy> | undefined)?.[name] ?? null }])),
      messages: Object.fromEntries(Object.keys(contractMessages).map((key, index) => [key, index])),
      // Sprint 12 (SEC-S12): who may load the view (checked before every load).
      load: (contract[id] as { load?: { roles?: readonly string[]; public?: true } } | undefined)?.load ?? null,
      ...(contract[id]?.subject !== undefined ? { subject: contract[id]?.subject } : {}),
      ...(contract[id]?.lockScope !== undefined ? { lockScope: contract[id]?.lockScope } : {}),
      // Every state path of the view (dynamic surfaces may bind any of them; luxel check scans them).
      paths: Object.fromEntries(statePaths(contract[id]?.state ?? {})),
    };
  }
  // Sprint 7: the extracted source catalog (every fixed text of the translated views, sorted).
  if (i18n && sourceTexts.size) {
    const sorted = Object.fromEntries([...sourceTexts.keys()].sort().map((t) => [t, t]));
    files.set(posix.join(catalogDir, `${i18n.source}.json`), Buffer.from(json(sorted)));
  }

  /* ── pages and host config ─────────────────────────────────────── */
  const lang = config.lang ?? 'en';
  const suffix = config.titleSuffix ?? '';
  const hostViews: Record<string, Record<string, unknown>> = {};
  const namesByView = new Map(compiled.map(({ parts }) => [parts.viewId, parts.transitionNames]));
  const pageTransitions = (id: string, views: string[]): string | undefined => {
    const names = new Map<string, TransitionName>();
    for (const view of views) {
      for (const name of namesByView.get(view) ?? []) {
        const first = names.get(name.name);
        if (first) {
          diagnostics.push(diagnostic('LUXEL-E069', name.at, `This transition name is already used on composite page "${id}" at ${first.at.file}:${first.at.line}:${first.at.column}.`, 'Use a unique transitionName for each element on a page.'));
        } else {
          names.set(name.name, name);
        }
      }
    }
    if (config.transitions !== true) return undefined;
    // A native link makes this sheet available at navigation time, independently of the inline
    // budget and deferral decisions for the page's ordinary CSS.
    // A hyphenated stem avoids dotted state paths such as "index.transitions" in the URL.
    const file = addAsset(`luxel-view-transitions-${id}.css`, Buffer.from(transitionCss(views.flatMap((view) => transitionTargetsByView.get(view) ?? []))));
    return `/_luxel/a/${basename(file)}`;
  };
  // Per-page CSS (ADR-015): only the rules of the page's stylesheets its views can use.
  const sheetText = (path: string) => readFileSync(resolve(root, path), 'utf8');
  const merged = (views: string[], from: Map<string, ViewVocabulary>): ViewVocabulary | undefined => {
    const vocabulary = emptyVocabulary();
    for (const v of views) {
      const known = from.get(v);
      if (!known) return undefined;
      for (const t of known.tags) vocabulary.tags.add(t);
      for (const c of known.classes) vocabulary.classes.add(c);
      for (const a of known.attrs) vocabulary.attrs.add(a);
      for (const x of known.values) vocabulary.values.add(x);
      for (const o of known.openAttrs) vocabulary.openAttrs.add(o);
    }
    return vocabulary;
  };
  /**
   * The page's CSS; and (Sprint 8, Step 3, ADR-034) when it is above the inline limit, its critical
   * part: the rules that can match what the filled template shows at first paint, without
   * interactive pseudo-classes. The host inlines the critical part (hash in style-src) and loads the
   * whole page CSS without blocking the paint, so after it loads the cascade is exactly the original.
   */
  let budget: InlineBudget;
  try {
    budget = inlineBudget(config.css);
  } catch (error) {
    diagnostics.push(diagnostic('LUXEL-E011', CONFIG_AT, `${(error as Error).message}.`, 'Write css: { inlineLimit: 14336, inlineMeasure: "brotli" }, or leave both out for the default (ADR-059).'));
    return fail(outDir);
  }
  const pageCss = async (pageId: string, views: string[], extraStyles: string[]): Promise<{ css: string; critical?: string } | undefined> => {
    const vocabulary = merged(views, vocabularies);
    if (!vocabulary) return undefined;
    const paths = [...new Set([...(config.styles ?? []), ...views.flatMap((v) => config.views?.[baseOf(v)]?.styles ?? []), ...extraStyles].filter((p) => existsSync(resolve(root, p))))];
    const sheets = paths.map(sheetText);
    let css: string;
    try {
      css = await viewCss(sheets, vocabulary);
    } catch (error) {
      if (!(error instanceof CssNestingError)) throw error;
      const file = toPosix(relative(root, resolve(root, paths[error.stylesheet] as string)));
      diagnostics.push(diagnostic(error.code, { file, line: 1, column: 1 }, error.message, 'Flatten nested @media, @supports, @layer, or @container blocks.'));
      return undefined;
    }
    const name = `${pageId}.page.css`;
    addAsset(name, Buffer.from(css));
    // Sprint 12.1 (ADR-059): the budget, and what it counts, are luxel-host's (@luxel-framework/check inlineBudget).
    if (fitsInline(css, budget)) return { css: name };
    const first = merged(views, firstPaintVocabularies) as ViewVocabulary;
    const critical = await viewCss(sheets, first, { interactive: false });
    if (!fitsInline(critical, budget)) {
      const unit = budget.measure === 'brotli' ? 'B compressed (Brotli)' : 'B';
      diagnostics.push(diagnostic('LUXEL-W003', CONFIG_AT, `Page "${pageId}": its first-paint CSS is ${inlineSize(critical, budget.measure)} ${unit}, above ${budget.limit} ${unit}; it is linked whole (render-blocking).`, 'Trim the rules its template uses, split the view, or raise css.inlineLimit (each page carries its inline CSS; it is not cached between pages).'));
      return { css: name };
    }
    const criticalName = `${pageId}.critical.css`;
    addAsset(criticalName, Buffer.from(critical));
    return { css: name, critical: criticalName };
  };
  for (const [id, manifest] of manifests) {
    const route = config.views?.[baseOf(id)] ?? {};
    // Sprint 7: each page has its language (its lang attribute, and the host formats in it).
    const translation = translations.get(id);
    const pageLang = translation ? (i18n?.languages[translation.lang] as string) : i18n?.views[id]?.length ? (i18n.languages[i18n.source] ?? lang) : (config.views?.[id]?.lang ?? lang);
    files.set(posix.join('pages', `${id}.html`), Buffer.from(pageShell(pageLang, `${manifest.title}${suffix}`, pageTransitions(id, [id]))));
    const styles = (route.styles ?? []).map(styleName).filter((s): s is string => s !== null);
    const pageStyles = await pageCss(id, [id], []);
    const css = pageStyles?.css;
    hostViews[id] = {
      manifest: `manifests/${id}.json`,
      page: `pages/${id}.html`,
      ...(route.public ? { public: true } : {}),
      ...(route.whenAuthenticated ? { whenAuthenticated: route.whenAuthenticated } : {}),
      ...(route.loginView ? { loginView: route.loginView } : {}),
      ...(route.stream !== undefined ? { stream: route.stream === true } : {}),
      ...(route.static === true ? { static: true } : {}),
      ...(route.public === true && route.identity ? { identity: route.identity } : {}),
      ...(route.public === true && route.identity && route.accountLimit ? { accountLimit: route.accountLimit } : {}),
      ...(route.normalize && Object.keys(route.normalize).length ? { normalize: route.normalize } : {}),
      ...(styles.length ? { styles } : {}),
      ...(css ? { css } : {}),
      ...(pageStyles?.critical ? { criticalCss: pageStyles.critical } : {}),
      ...(route.variants ? { variants: route.variants } : {}),
      ...(pageLang !== lang ? { lang: pageLang } : {}),
      ...(translation ? { contract: translation.base } : {}),
    };
  }
  for (const [id, page] of Object.entries(config.pages ?? {})) {
    if (options.only) break;
    for (const context of page.contexts) {
      if (!manifests.has(context)) diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `Page "${id}" mounts "${context}", which is not a view.`, `Use one of: ${[...manifests.keys()].join(', ')}.`));
    }
    files.set(posix.join('pages', `${id}.html`), Buffer.from(pageShell(lang, `${page.title}${suffix}`, pageTransitions(id, page.contexts))));
    const styles = (page.styles ?? []).map(styleName).filter((s): s is string => s !== null);
    const pageStyles = await pageCss(id, page.contexts, page.styles ?? []);
    const css = pageStyles?.css;
    hostViews[id] = {
      contexts: page.contexts,
      page: `pages/${id}.html`,
      ...(page.loginView ? { loginView: page.loginView } : {}),
      ...(styles.length ? { styles } : {}),
      ...(css ? { css } : {}),
      ...(pageStyles?.critical ? { criticalCss: pageStyles.critical } : {}),
      // Sprint 12.3 (C5): a page with a path is served in one variant, so a page may now name its variants.
      ...(page.variants ? { variants: page.variants } : {}),
    };
  }
  const hostSurfaces: Record<string, Record<string, unknown>> = {};
  for (const [id, surface] of Object.entries(config.surfaces ?? {})) {
    if (options.only) break;
    if (!manifests.has(surface.contract)) diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `Surface "${id}" binds "${surface.contract}", which is not a compiled view.`, `Use one of: ${[...manifests.keys()].join(', ')}.`));
    if (hostViews[id]) diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `Surface "${id}" has the id of a view or page.`, 'Give the surface its own id.'));
    files.set(posix.join('pages', `${id}.html`), Buffer.from(pageShell(lang, `${surface.title}${suffix}`, pageTransitions(id, []))));
    hostSurfaces[id] = { contract: surface.contract, page: `pages/${id}.html`, ...(surface.loginView ? { loginView: surface.loginView } : {}), ...(surface.style ? { style: surface.style } : {}) };
  }
  const rel = (path: string) => {
    const r = toPosix(relative(outDir, resolve(root, path)));
    return r.startsWith('.') ? r : `./${r}`;
  };
  const servedRoutes = declaredRoutes.filter((r) => Object.hasOwn(hostViews, r.view)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const hostConfig = {
    bindings: rel(config.server.bindings),
    runtime: config.runtime ?? '@luxel-framework/runtime',
    // Asset files are relative to outDir (the host config's directory).
    assets: Object.fromEntries([...assets.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    ...(globalStyles.length ? { styles: globalStyles } : {}),
    views: hostViews,
    variants: config.variants,
    home: config.home ?? '/',
    // Sprint 12.3 (C5): the declared paths, sorted. The host computes its whole route table from this
    // list and the views (@luxel-framework/check routes.ts) and answers no other address.
    ...(servedRoutes.length ? { routes: servedRoutes } : {}),
    // Sprint 12.3 (C15): where the answer to a <Logout> form redirects (a page of this app, fixed here).
    ...(logoutTarget ? { logout: `/${logoutVariant}/${logoutTarget.to}` } : {}),
    ...(config.transportTimeoutMs !== undefined ? { transportTimeoutMs: config.transportTimeoutMs } : {}),
    ...(config.preload !== undefined ? { preload: config.preload } : {}),
    ...(config.css !== undefined ? { css: config.css } : {}),
    ...(config.policies !== undefined ? { policies: config.policies } : {}),
    ...(Object.keys(hostSurfaces).length ? { surfaces: hostSurfaces } : {}),
    ...(config.locale ? { locale: config.locale } : {}),
    // Sprint 13.5 (ADR-065): identity from a trusted gateway, as written; luxel-host validates it at start.
    ...(config.identity !== undefined ? { identity: identityForHost(config.identity) } : {}),
  };
  // Server side (ADR-018): the handlers' types, and the handlers bundled for the host.
  const statics = new Set(Object.entries(config.views ?? {}).flatMap(([id, v]) => (v?.static === true ? [id] : [])));
  const types = serverTypes(contract, new Map(compiled.filter((v) => !translations.has(v.parts.viewId)).map((v) => [v.parts.viewId, v.parts.server.events])), statics);
  files.set(posix.join('.luxel', 'server.ts'), Buffer.from(types));
  // Sprint 11 (SEC-READ, ADR-050; SEC-STATIC-REVIEW, ADR-049; red team RT-1, RT-4): the checks made on a
  // handler's own text. For handlers written with defineEvent / defineLoad they read server/events.ts;
  // for a screen they read each handler function's own text (the build holds the functions and never
  // calls them), with the same rules.
  const isRead = (view: string, event: string) => (contract[view]?.events as Record<string, EventPolicy> | undefined)?.[event]?.effect === 'read';
  if (!options.only) {
    for (const [id, screen] of screens) {
      const at = { file: screenFileOf(id), line: 1, column: 1 };
      for (const [event, decl] of Object.entries(screen.events)) {
        diagnostics.push(...checkHandlerText(at, id, event, decl.text, { read: isRead(id, screen.wire[event] ?? event), route: config.views?.[id] }));
      }
      if (statics.has(id) && screen.loadText !== '') diagnostics.push(...checkStaticLoadText(at, id, screen.loadText));
    }
  }
  const legacyEntry = config.server.events;
  if ((legacyEntry || screens.size > 0) && !options.only) {
    if (legacyEntry && !existsSync(resolve(root, legacyEntry))) {
      diagnostics.push(diagnostic('LUXEL-E024', CONFIG_AT, `The handlers ${legacyEntry} do not exist.`, 'Create it with defineEvent/defineLoad from "../.luxel/server.js", or remove server.events.'));
    } else {
      if (legacyEntry) {
        inputs.add(toPosix(legacyEntry));
        const source = readFileSync(resolve(root, legacyEntry), 'utf8');
        diagnostics.push(...checkReadHandlers(toPosix(legacyEntry), source, eventRefs(types), isRead));
        // Sprint 11 (SEC-STATIC-REVIEW, ADR-049): a static view's load reads no session (LUXEL-E056).
        diagnostics.push(...checkStaticLoads(toPosix(legacyEntry), source, viewRefs(types), (view) => statics.has(view)));
        // Sprint 11 (red team RT-1, RT-4): sign-in handlers and their limits (LUXEL-E057, LUXEL-W004).
        diagnostics.push(...checkSignInLimits(toPosix(legacyEntry), source, eventRefs(types), (view) => config.views?.[view]));
      }
      // With screens, the bundle's entry is generated: it registers every screen's handlers and
      // re-exports the handlers file, if there is one.
      const entry = screens.size > 0 ? screensEntry([...screens.keys()], legacyEntry) : (legacyEntry as string);
      try {
        // Sprint 10: bundled again only when a file of the handlers' directories or the types changed.
        const watched = [...(legacyEntry ? filesUnder(root, dirname(legacyEntry)) : []), ...(screens.size > 0 ? filesUnder(root, SCREENS_DIR) : [])];
        // With screens the bundle also holds what the screens import from anywhere in the project: it is
        // not reused between builds until its key covers the bundle's real inputs (ADR-061, open).
        const eventsKey = options.cache && screens.size === 0 ? contentKey(root, watched, types) : undefined;
        const reusedEvents = options.cache?.events && options.cache.events.key === eventsKey ? options.cache.events.code : undefined;
        const code = reusedEvents ?? (await bundleEvents(root, entry, outDir, types));
        if (options.cache && eventsKey) {
          options.cache.events = { key: eventsKey, code };
          if (options.cache.last) options.cache.last.events = reusedEvents ? 'reused' : 'bundled';
        } else if (options.cache?.last) {
          options.cache.last.events = 'bundled';
        }
        // What `luxel dev` compares with the bundle its running host loaded (never with "the last build").
        if (options.cache?.last) options.cache.last.serverBundle = `sha256-${sha(Buffer.from(code), 'base64')}`;
        files.set(posix.join('.luxel', 'events.mjs'), Buffer.from(code));
        (hostConfig as Record<string, unknown>)['events'] = './.luxel/events.mjs';
      } catch (failure) {
        const first = (failure as { errors?: { text: string; location?: { file: string; line: number; column: number } }[] }).errors?.[0];
        diagnostics.push(diagnostic('LUXEL-E000', first?.location ? { file: toPosix(first.location.file), line: first.location.line, column: first.location.column + 1 } : { file: legacyEntry ?? screenFileOf([...screens.keys()][0] ?? ''), line: 1, column: 1 }, first?.text ?? String(failure), 'Fix the handlers.'));
      }
    }
  }
  files.set('luxel.config.json', Buffer.from(json(hostConfig)));
  files.set(posix.join('.luxel', 'events.json'), Buffer.from(json({ vsa: PROTOCOL_VERSION, note: 'Server-only: never served.', views: serverViews })));

  /* ── nothing of the server contract in public outputs (minimal check; H-EXPOSURE is Sprint 6) ── */
  for (const [file, body] of files) {
    if (file.startsWith('.luxel/') || file === 'luxel.config.json') continue;
    // Every public output, whoever wrote it (a template, a manifest, an authored stylesheet or SVG,
    // the transition stylesheet), in every form a client can receive: as written, and with the
    // escapes of its format decoded (`demo\.heading` in CSS is the name "demo.heading").
    const forms = publicForms(file, body.toString('utf8'));
    for (const [path, where] of exposures) {
      const form = forms.find(({ text }) => text.includes(path));
      if (form) diagnostics.push(diagnostic('LUXEL-E027', CONFIG_AT, `The public output ${file} contains the server state path "${path}" (${where})${form.decoded ? `, written with ${form.decoded}` : ''}.`, 'Bind paths are server-side names: rename the text that repeats it, or report a compiler bug.'));
    }
  }
  if (diagnostics.some((d) => d.severity === 'error')) return fail(outDir);

  const sorted = new Map([...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const report = { compiler: COMPILER_VERSION, vsa: PROTOCOL_VERSION, files: Object.fromEntries([...sorted].map(([f, b]) => [f, `sha256-${sha(b, 'base64')}`])) };
  sorted.set(posix.join('.luxel', 'build.json'), Buffer.from(json(report)));
  return { ok: true, diagnostics: sortDiagnostics(diagnostics), files: new Map([...sorted.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), outDir, inputs: [...inputs].sort() };
}

/** Outputs this compiler owns inside outDir; only these are removed before writing. */
const OWNED = ['luxel.config.json', 'manifests', 'pages', 'assets', '.luxel'];

export function writeBuild(result: BuildResult): void {
  if (!result.ok) throw new Error('refusing to write a failed build');
  mkdirSync(result.outDir, { recursive: true });
  for (const owned of OWNED) rmSync(join(result.outDir, owned), { recursive: true, force: true });
  for (const [file, body] of result.files) {
    const target = join(result.outDir, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
  }
}
