// luxel check on a built project (ADR-020): reads the build outputs (the host config with its
// policies, the manifests and every public asset, the server-only contract) and the runtime's
// shipment, and verifies each policy that can be verified statically. Policies that depend on data
// or load are reported as NOT VERIFIABLE STATICALLY, with a static bound where one exists.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { hasLoadAgain, MAX_ITEMS, type StaticManifest, validateStaticManifest } from '@luxel-framework/protocol';
import { PROJECTION_SLOTS_KEY, type Slot, validateSlotMap } from '@luxel-framework/protocol/ext/projection-slots';
import { type Code, type Diagnostic, diagnostic, sortDiagnostics } from './diagnostics.js';
import { findExposuresIn, lineColumn } from './exposure.js';
import { checkIdentityConfig } from './identity-config.js';
import { checkProjectionTemplate, linkTargets, logoutZones } from './markup.js';
import { checkMessageTemplate } from './message-template.js';
import { holdsPending, modulesFor, type RuntimeShipment, type VariantSettings } from './layout.js';
import { COMPONENT_OF_KIND, DATA_CLASS_RANK, DEFAULT_POLICIES, POLICY_KINDS, type Policies, type PolicyResult } from './policies.js';
import { checkReadHandlers, checkSignInLimits, checkStaticLoads, eventRefs, pendingLoadViews, viewRefs } from './read-check.js';
import { lockScopeProblem } from './lock-scope.js';
import { linkProblems, type RouteDecl, routeProblemCode, routeTable } from './routes.js';
import { checkTargetDeclarations, checkTargetDispatches } from './targets.js';
import { surfaceContractNeedsSignIn, surfaceHandlerProof } from './surface.js';

export interface ProjectReport {
  ok: boolean;
  diagnostics: Diagnostic[];
  policies: PolicyResult[];
  /** Per page and variant: the modules it loads and their Brotli bytes. */
  pages: { page: string; variant: string; modules: string[]; executableBrotli: number }[];
}

interface HostConfigLike {
  events?: string;
  runtime: string;
  assets: Record<string, string>;
  views: Record<string, { manifest?: string; contexts?: string[]; page: string; public?: boolean; static?: boolean; identity?: string; contract?: string; accountLimit?: string; variants?: string[] }>;
  variants: Record<string, VariantSettings>;
  surfaces?: Record<string, { contract: string }>;
  routes?: RouteDecl[];
  home?: string;
  policies?: Policies;
  identity?: unknown;
  bindings?: string;
}

/** Worst case bytes of one input value as JSON: a UTF-16 unit is at most 3 bytes of UTF-8, or 2 when escaped. */
const INPUT_BYTES_PER_UNIT = 3;
/** ["0.6.0","<view>",<index>,"<eventId ≤ 64>",<version ≤ 16 digits>,"<token ≤ 1024>",[…],"<key ≤ 32>"] */
const envelope = (viewId: string) => 2 + 9 + viewId.length + 3 + 3 + 66 + 17 + 1027 + 2 + 35;

export function checkProject(options: { dir: string; env?: Readonly<Record<string, string | undefined>>; runtime?: RuntimeShipment }): ProjectReport {
  const dir = resolve(options.dir);
  const diagnostics: Diagnostic[] = [];
  const at = (file: string, line = 1, column = 1) => ({ file, line, column });
  const report = (code: Code, file: string, message: string, suggestion: string, line = 1, column = 1) => diagnostics.push(diagnostic(code, at(file, line, column), message, suggestion));
  const config = JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8')) as HostConfigLike;
  const policies: Policies = { ...DEFAULT_POLICIES, ...config.policies };

  if (config.identity !== undefined) {
    try {
      checkIdentityConfig(config.identity, { production: false });
    } catch (error) {
      report('LUXEL-E024', 'luxel.config.json', `${error instanceof Error ? error.message : 'identity is not valid'}.`, 'Correct identity in luxel.config.ts, then rebuild with luxel build.');
    }
  }

  // RT3B-2: under gateway-jwt, luxel-host refuses to start in production (LUXEL-S057) unless the event store declares
  // rollsBackOnThrow: true. What the bindings file shows is checked here; only a memory store with `snapshot` is
  // provable from its text, anything else is reported as not verifiable statically.
  const rollback = identityEventStoreRollback(dir, config);
  if (rollback) report('LUXEL-W002', config.bindings as string, rollback, 'Bind an event store that declares rollsBackOnThrow: true (createMemoryEventStore({ snapshot }) in tests, a transactional store such as PostgreSQL in production): docs/guide/server.md, "The EventStore contract".');

  // The runtime the host serves: its modules, their hashes and sizes, its layout.
  const require = createRequire(join(dir, 'package.json'));
  const runtimeDir = options.runtime ? '' : dirname(require.resolve(`${config.runtime}/package.json`));
  const runtime = options.runtime ?? (JSON.parse(readFileSync(join(runtimeDir, 'dist', 'runtime-manifest.json'), 'utf8')) as RuntimeShipment);

  /* ── the route table (Sprint 12.3, C5): the function the host starts with, on the built configuration ── */
  const routes = routeTable(config);
  for (const problem of routes.problems) report(routeProblemCode(problem), 'luxel.config.json', problem.message, `${problem.suggestion} Then rebuild with luxel build.`);

  /* ── manifests and the server-only contract ── */
  const manifests = new Map<string, { file: string; manifest: StaticManifest }>();
  /** Sprint 12.3 (C15): per view, the zones that are sign-out forms in its compiled template. */
  const projections = new Map<string, { template: string; slots: Slot[] }>();
  const signOutZones = new Map<string, Set<string>>();
  for (const [viewId, view] of Object.entries(config.views)) {
    if (!view.manifest) continue;
    const raw = JSON.parse(readFileSync(join(dir, view.manifest), 'utf8'));
    const resolved = JSON.parse(JSON.stringify(raw).replace(/"asset:([^"]+?)(\.[a-z]+)"/g, '"/_luxel/a/$1.000000000000$2"'));
    const checked = validateStaticManifest(resolved);
    if (!checked.ok) {
      report('LUXEL-E022', view.manifest, `The manifest is not valid VSA: ${checked.errors[0]?.path} ${checked.errors[0]?.message}.`, 'Rebuild with luxel build.');
      continue;
    }
    // Check the author's template strings preserved in the build output as a separate policy.
    const manifestLocation = at(view.manifest);
    for (const template of checked.value.texts ?? []) {
      const problem = checkMessageTemplate(template, () => manifestLocation);
      if (problem) diagnostics.push(problem);
    }
    manifests.set(viewId, { file: view.manifest, manifest: checked.value });
    // Sprint 12 (SEC-MARKUP, ADR-054): the compiled template and slot map the host will project pass
    // the slot-map grammar and the structural markup check (HTML5 parser, allowlists, literal tree).
    const slots = (raw as { extensions?: Record<string, { template?: unknown; map?: unknown }> }).extensions?.[PROJECTION_SLOTS_KEY];
    if (slots) {
      const file = (ref: unknown) => (typeof ref === 'string' && ref.startsWith('asset:') && Object.hasOwn(config.assets, ref.slice(6)) ? config.assets[ref.slice(6)] : undefined);
      const templateFile = file(slots.template);
      const mapFile = file(slots.map);
      if (!templateFile || !mapFile) {
        report('LUXEL-E022', view.manifest, `View "${viewId}": its slot template or slot map is not a declared asset.`, 'Rebuild with luxel build.');
        continue;
      }
      const map = validateSlotMap(JSON.parse(readFileSync(join(dir, mapFile), 'utf8')), checked.value);
      if (!map.ok) {
        report('LUXEL-E022', mapFile, `The slot map of view "${viewId}" is not valid: ${map.errors[0]?.path} ${map.errors[0]?.message}.`, 'Rebuild with luxel build.');
        continue;
      }
      const template = readFileSync(join(dir, templateFile), 'utf8');
      projections.set(viewId, { template, slots: map.value.slots });
      const markup = checkProjectionTemplate(template, map.value, { routes: routes.linkable });
      // Sprint 12.3 (C15): a <Logout> is a text zone in the manifest; the template says which zones are one.
      if (!markup.problem) signOutZones.set(viewId, new Set(logoutZones(template)));
      // Sprint 12.3 (C5): every link, followed from every address of the view, leads to a page of the table.
      if (!markup.problem) for (const broken of linkProblems(routes, config, viewId, linkTargets(template))) report('LUXEL-E059', templateFile, `${broken}.`, 'Rebuild with luxel build; a compiled link always names an address of the route table.');
      if (markup.problem) report('LUXEL-E022', templateFile, `The compiled template of view "${viewId}" fails the structural markup check: ${markup.problem}.`, 'Rebuild with luxel build; a compiled template never fails it (a changed build file does).');
    }
  }
  const contractFile = join(dir, '.luxel', 'events.json');
  const contract = existsSync(contractFile) ? (JSON.parse(readFileSync(contractFile, 'utf8')) as { views: Record<string, { zones: Record<string, { bind?: string; page?: unknown; maxItems?: unknown }>; paths?: Record<string, string>; subject?: unknown; events?: Record<string, { param?: unknown; policy?: Parameters<typeof checkTargetDeclarations>[3][string] }> }> }).views : {};
  if (Object.keys(config.surfaces ?? {}).length) {
    const proven = surfaceHandlerProof(dir, config.events);
    for (const [id, surface] of Object.entries(config.surfaces ?? {})) {
      if (surfaceContractNeedsSignIn(config.views, surface?.contract, (view) => !proven(view, contract[view]?.events))) {
        const problem = proven.problem;
        if (problem && config.events) {
          report('LUXEL-E068', config.events, `The bundle for surface "${id}" contains unsupported code ("${problem.word}").`, 'Review the source for this bundle location and rebuild with luxel build.', problem.line, problem.column);
        } else {
          report('LUXEL-E068', 'luxel.config.json', `Surface "${id}" has a static contract, a sign-in contract, or a handler whose sign-in behavior cannot be determined.`, `Set surfaces.${id}.contract to a non-static view without identity whose handlers use only statically known, non-sign-in results. Use inline defineEvent handlers with explicit context calls and rebuild with luxel build.`);
        }
      }
    }
  }
  // P4 (ADR-068): every view with a write event declares its lock scope (luxel build's rule, on what the host loads).
  for (const [viewId, view] of Object.entries(contract)) {
    const problem = lockScopeProblem(viewId, view as { events?: unknown; lockScope?: unknown }, (event) => (event as { policy?: { effect?: unknown } | null } | null)?.policy?.effect);
    if (problem) report('LUXEL-E067', '.luxel/events.json', problem.message, problem.suggestion);
    const policies = Object.fromEntries(Object.entries(view.events ?? {}).map(([event, spec]) => [event, spec?.policy ?? null]));
    diagnostics.push(...checkTargetDeclarations(viewId, at('.luxel/events.json'), view.subject, policies, config.views[viewId]?.static === true));
    for (const [event, spec] of Object.entries(view.events ?? {})) {
      if ((spec?.policy?.target === 'subject' || spec?.policy?.target === 'select') && !spec.param) {
        report('LUXEL-E075', '.luxel/events.json', `Event "${event}" of view "${viewId}" is missing its compiled collection parameter.`, 'Rebuild with a keyed dispatch.');
      }
    }
  }
  for (const [id, { file, manifest }] of manifests) {
    const base = contract[config.views[id]?.contract ?? id];
    if (!base) continue;
    const policies = Object.fromEntries(Object.entries(base.events ?? {}).map(([event, spec]) => [event, spec?.policy ?? null]));
    const projection = projections.get(id);
    diagnostics.push(...checkTargetDispatches(id, at(file), manifest, projection?.template ?? '', policies, projection?.slots ?? []));
  }
  // Sprint 11 (SEC-READ, ADR-050): the read events' handlers in the built bundle must not write
  // (the same rule as luxel build, LUXEL-E055, on what will run).
  // 0.4.0 (ADR-073): the views whose load declares a pending value (LUXEL-W006 below). 0.5.0: from the shape of
  // what the load gives to `ctx.snapshot`, in the bundle's syntax tree; whether a value is pending is only decided
  // when the load runs, so what the tree does not show is left to the host's log.
  let pendingViews = new Set<string>();
  const bundle = join(dir, '.luxel', 'events.mjs');
  const types = join(dir, '.luxel', 'server.ts');
  if (existsSync(bundle) && existsSync(types)) {
    const policies = (JSON.parse(readFileSync(contractFile, 'utf8')) as { views: Record<string, { events?: Record<string, { policy?: { effect?: string } | null }> }> }).views;
    const isRead = (view: string, event: string) => policies[view]?.events?.[event]?.policy?.effect === 'read';
    const code = readFileSync(bundle, 'utf8');
    const generated = readFileSync(types, 'utf8');
    diagnostics.push(...checkReadHandlers('.luxel/events.mjs', code, eventRefs(generated), isRead));
    diagnostics.push(...checkStaticLoads('.luxel/events.mjs', code, viewRefs(generated), (view) => config.views[view]?.static === true));
    // The bundle imports the app's own JavaScript files by a relative path: their text, when they are files of
    // this project (never one outside it, never a large one).
    const appFile = (specifier: string): string | undefined => {
      const file = resolve(dir, '.luxel', specifier);
      if (relative(resolve(dir), file).startsWith('..') || isAbsolute(relative(resolve(dir), file))) return undefined;
      try {
        return statSync(file).isFile() && statSync(file).size <= 1024 * 1024 ? readFileSync(file, 'utf8') : undefined;
      } catch {
        return undefined;
      }
    };
    pendingViews = pendingLoadViews(code, viewRefs(generated), appFile);
    diagnostics.push(...checkSignInLimits('.luxel/events.mjs', code, eventRefs(generated), (view) => config.views[view]));
  }
  const serverPaths = [...new Set(Object.values(contract).flatMap((v) => [...Object.values(v.zones).flatMap((z) => (z.bind?.includes('.') ? [z.bind] : [])), ...Object.keys(v.paths ?? {}).filter((p) => p.includes('.'))]))];

  /* ── JS budget per page (static) and ASEF (static) ── */
  const pages: ProjectReport['pages'] = [];
  for (const [pageId, view] of Object.entries(config.views)) {
    const mounted = view.contexts ?? [pageId];
    for (const [variantId, variant] of Object.entries(config.variants)) {
      const load = new Set<string>();
      for (const id of mounted) {
        const m = manifests.get(id);
        if (m) for (const name of modulesFor(m.manifest, variant, runtime).load) load.add(name);
      }
      const brotli = [...load].reduce((n, name) => n + (runtime.modules[name]?.brotli ?? 0), 0);
      pages.push({ page: pageId, variant: variantId, modules: [...load], executableBrotli: brotli });
      if (policies.jsBudgetKiB !== undefined && variant.projection === 'slots' && brotli > policies.jsBudgetKiB * 1024) {
        report('LUXEL-E030', view.page, `Page "${pageId}" (${variantId}) downloads ${(brotli / 1024).toFixed(2)} KiB of executable JavaScript (Brotli): over the budget of ${policies.jsBudgetKiB} KiB.`, `Modules: ${[...load].join(', ')}. Remove a capability the view does not need, or raise jsBudgetKiB.`);
      }
      // ADR-073 (amendment 2): a page whose load leaves values pending loads the parts module at start. With no room
      // for the module the host answers such a page whole, and the feature would be off without a word. A warning,
      // never an error, and only for a page with a view whose load declares a pending value in the bundle (a
      // function as a value, in place or by name: `pendingLoadViews`); a page that never uses the feature is not
      // warned about.
      const partsModule = runtime.parts;
      const partsBrotli = partsModule && !load.has(partsModule) ? runtime.modules[partsModule]?.brotli : undefined;
      if (policies.jsBudgetKiB !== undefined && partsModule && partsBrotli !== undefined && holdsPending(variant, runtime) && brotli <= policies.jsBudgetKiB * 1024 && brotli + partsBrotli > policies.jsBudgetKiB * 1024 && mounted.some((id) => { const m = manifests.get(id); return m !== undefined && hasLoadAgain(m.manifest) && pendingViews.has(id); })) {
        report('LUXEL-W006', view.page, `Page "${pageId}" (${variantId}) has no room in jsBudgetKiB (${policies.jsBudgetKiB} KiB) for the module "${partsModule}" (${partsBrotli} B Brotli; the page would download ${((brotli + partsBrotli) / 1024).toFixed(2)} KiB): its load declares a pending value (a function as a value), so the page is answered whole, waiting for it.`, `Give the value settled, or raise jsBudgetKiB to at least ${(Math.ceil(((brotli + partsBrotli) / 1024) * 100) / 100).toFixed(2)}.`);
      }
    }
  }
  // ASEF = 0: every executable the host can serve is a universal module, byte for byte the shipped
  // one, with no app string in it; nothing the app publishes is JavaScript.
  const appStrings = new Set<string>();
  /** The app's identifiers (always looked for); texts and labels are `appStrings` only. */
  const appIds = new Set<string>();
  for (const { manifest } of manifests.values()) {
    appIds.add(manifest.viewId);
    appIds.add(manifest.title);
    for (const e of manifest.events) appIds.add(e.event);
    for (const t of manifest.texts ?? []) appStrings.add(t);
    for (const z of manifest.zones) if (z.label && z.label.length >= 6) appStrings.add(z.label);
  }
  for (const id of appIds) appStrings.add(id);
  if (runtimeDir) {
    for (const [name, info] of Object.entries(runtime.modules)) {
      const file = join(runtimeDir, 'dist', info.file);
      if (!existsSync(file)) {
        report('LUXEL-E031', `runtime/${info.file}`, `Runtime module "${name}" is missing.`, 'Rebuild @luxel-framework/runtime.');
        continue;
      }
      const body = readFileSync(file);
      const shipped = createHash('sha256').update(body).digest('hex') === info.sha256;
      if (!shipped) report('LUXEL-E031', `runtime/${info.file}`, `Runtime module "${name}" is not the shipped universal file (hash differs).`, 'Rebuild @luxel-framework/runtime; never edit a module.');
      const text = body.toString('utf8');
      // Sprint 10 (found by H-DX-AGENT): a heading "Values" failed this check because the shipped
      // core happens to contain that word. When the module is byte for byte the shipped one, a short
      // plain word (letters only, under 12 characters) is a coincidence, not app input; ids, event
      // names, sentences and long texts are still looked for.
      // Sprint 12 (found by the documentation site, whose texts are about the runtime): in the shipped
      // module a text or label without a space ("createElement", "same-origin", "text()") is a code
      // token that happens to be named, not app input; the app's ids, event names and titles, and every
      // sentence, are still looked for.
      const distinctive = (value: string) => !shipped || ((appIds.has(value) || /\s/.test(value)) && (value.length >= 12 || /[^A-Za-z]/.test(value)));
      for (const s of appStrings) if (s.length >= 6 && distinctive(s) && text.includes(s)) report('LUXEL-E031', `runtime/${info.file}`, `Runtime module "${name}" contains the app string "${s}": it is not universal.`, 'The runtime takes no input from any app (decision 7): rebuild @luxel-framework/runtime from its own sources. If the module is the shipped file and the string is a common word, rename the text and report it.');
    }
  }
  for (const [name, file] of Object.entries(config.assets)) {
    if (/\.(m?js|cjs|wasm)$/.test(name) || /\.(m?js|cjs|wasm)$/.test(file)) report('LUXEL-E031', file, `The asset "${name}" is executable: an app publishes no JavaScript (ASEF = 0).`, 'Remove it; the only executables are the universal runtime modules.');
    if (file.startsWith('.luxel')) report('LUXEL-E031', file, 'A server-only output (.luxel/) is published as an asset.', 'Never publish .luxel/: it holds the server contract and the handlers.');
  }

  /* ── collections, payload, events, components, data class (static) ── */
  /** Tables the contract exempts from the page size, with their bounds (reported with the policy). */
  const exemptLists: string[] = [];
  for (const [viewId, { file, manifest }] of manifests) {
    for (const zone of manifest.zones) {
      if (zone.kind === 'collection' && policies.maxCollectionItems !== undefined && (zone.collection?.maxItems ?? Number.POSITIVE_INFINITY) > policies.maxCollectionItems) {
        report('LUXEL-E032', file, `Collection "${zone.zoneId}" of "${viewId}" allows ${zone.collection?.maxItems} items: over the policy (${policies.maxCollectionItems}).`, `Write maxItems={${policies.maxCollectionItems}} or less, and paginate.`);
      }
      // Sprint 7: rows of a form, options of a select, page size of a table.
      const row = zone.collection?.row;
      if (row?.inputs.length && policies.maxRows !== undefined && (zone.collection?.maxItems ?? 0) > policies.maxRows) report('LUXEL-E046', file, `Row collection "${zone.zoneId}" of "${viewId}" allows ${zone.collection?.maxItems} rows: over the policy (${policies.maxRows}).`, `Write maxItems={${policies.maxRows}} or less.`);
      // Sprint 12.3 (C14): a short, fixed list the contract exempts from the page size
      // (`collection({ …, page: false, maxItems })`, server-only, in .luxel/events.json). The exemption
      // holds only with its bound: an integer the protocol allows (1 to 512) that the view's own bound
      // does not exceed. The collection limit above (maxCollectionItems, LUXEL-E032) applies to an
      // exempt list as to any. Every declared exemption is reported with the policy, used or not.
      if (zone.kind === 'collection') {
        const shown = zone.collection?.maxItems ?? 0;
        const declared = Object.hasOwn(contract, viewId) && Object.hasOwn(contract[viewId]?.zones ?? {}, zone.zoneId) ? contract[viewId]?.zones[zone.zoneId] : undefined;
        const bound = declared?.maxItems;
        const claimed = declared?.page !== undefined || declared?.maxItems !== undefined;
        const valid = declared?.page === false && typeof bound === 'number' && Number.isInteger(bound) && bound >= 1 && bound <= MAX_ITEMS && shown <= bound;
        const over = row !== undefined && !row.inputs.length && policies.pageSize !== undefined && shown > policies.pageSize;
        const limit = Math.min(MAX_ITEMS, policies.maxCollectionItems ?? MAX_ITEMS);
        if (claimed) exemptLists.push(`${viewId}/${zone.zoneId} ${valid ? `≤ ${bound}` : '(not valid)'} (${over ? 'needed' : 'not needed'}: the view shows up to ${shown})`);
        if (over && !valid && claimed) {
  report('LUXEL-E048', file, `Table "${zone.zoneId}" of "${viewId}" shows up to ${shown} rows per page, over the policy (pageSize ${policies.pageSize}), and its exemption in the contract is not valid: page: false needs maxItems, an integer from 1 to ${MAX_ITEMS} that the view's maxItems does not exceed.`, `Declare collection({ …, page: false, maxItems: ${Math.min(shown, limit)} }) in the contract and rebuild with luxel build, or write maxItems={${policies.pageSize}} or less on <Collection> and paginate on the server.`);
        } else if (over && !valid) {
  report('LUXEL-E048', file, `Table "${zone.zoneId}" of "${viewId}" shows up to ${shown} rows per page: over the policy (pageSize ${policies.pageSize}).`, `Write maxItems={${policies.pageSize}} or less and paginate on the server. If it is a short, fixed list that is never paginated (the 12 months of a year), exempt it where it is declared, in the contract: collection({ …, page: false, maxItems: ${shown} }). maxItems still bounds it (at most ${limit}${policies.maxCollectionItems !== undefined && policies.maxCollectionItems < MAX_ITEMS ? ', policies.maxCollectionItems' : ''}) and the server refuses a state with more.`);
        }
      }
      for (const input of [...(zone.input ? [zone.input] : []), ...(row?.inputs ?? [])]) {
        if (input.inputType === 'select' && policies.maxOptions !== undefined && (input.maxOptions ?? 0) > policies.maxOptions) report('LUXEL-E047', file, `A select of "${zone.zoneId}" in "${viewId}" may list ${input.maxOptions} options: over the policy (${policies.maxOptions}).`, `Lower options({ max }) to ${policies.maxOptions}, and search on the server.`);
      }
      // Sprint 12.3 (C15): a sign-out control is its own component for the policy (it ends the session):
      // listed and excluded by name, not as the Text its zone is.
      const component = signOutZones.get(viewId)?.has(zone.zoneId) ? 'Logout' : zone.input?.inputType === 'select' ? 'Select' : (COMPONENT_OF_KIND[zone.kind] ?? zone.kind);
      if (policies.allowedComponents && !policies.allowedComponents.includes(component)) report('LUXEL-E035', file, `View "${viewId}" uses ${component} (zone "${zone.zoneId}"), which the policy does not allow.`, `Allowed: ${policies.allowedComponents.join(', ')}.`);
    }
    for (const event of manifest.events) {
      if (Array.isArray(policies.allowedEvents) && !policies.allowedEvents.includes(event.event)) report('LUXEL-E034', file, `View "${viewId}" sends "${event.event}", which the policy does not allow.`, `Allowed events: ${(policies.allowedEvents as string[]).join(', ')}.`);
      // A rows field (Sprint 7): at most maxItems rows of [key, ...one value per input].
      const fieldBytes = (f: { name: string; type: string }) => {
        const zone = manifest.zones.find((z) => z.zoneId === f.name);
        if (f.type !== 'rows') return 3 + INPUT_BYTES_PER_UNIT * (zone?.input?.maxLength ?? 512);
        const row = zone?.collection?.row;
        return 2 + (zone?.collection?.maxItems ?? 0) * (2 + 35 + (row?.inputs ?? []).reduce((m, i) => m + 3 + INPUT_BYTES_PER_UNIT * i.maxLength, 0));
      };
      const inputs = event.fields.reduce((n, f) => n + fieldBytes(f), 0);
      const bound = envelope(viewId) + inputs;
      if (policies.maxPayloadBytes !== undefined && bound > policies.maxPayloadBytes) report('LUXEL-E033', file, `Event "${event.event}" of "${viewId}" can produce a request of up to ${bound} bytes: over the policy (${policies.maxPayloadBytes}).`, 'Lower the maxLength of its fields, or raise maxPayloadBytes.');
    }
    const route = config.views[viewId];
    if (route?.public && DATA_CLASS_RANK[manifest.dataClass] > DATA_CLASS_RANK[policies.publicMaxDataClass ?? 'internal']) {
      report('LUXEL-E039', file, `View "${viewId}" is public (anonymous sessions) and shows "${manifest.dataClass}" data: above the policy (${policies.publicMaxDataClass}).`, 'Make the view private (loginView), or lower what it shows.');
    }
  }

  /* ── exposure in every public output (static) ── */
  const publicFiles = new Set<string>([...Object.values(config.assets), ...[...manifests.values()].map((m) => m.file), ...Object.values(config.views).map((v) => v.page)]);
  for (const file of [...publicFiles].sort()) {
    if (file.startsWith('.luxel') || !existsSync(join(dir, file))) continue;
    const text = readFileSync(join(dir, file), 'utf8');
    // Every form a client can receive (exposure.ts publicForms): as written, and with its escapes decoded.
    for (const finding of findExposuresIn(file, text, { serverPaths, policies, ...(options.env ? { env: options.env } : {}) })) {
      const { line, column } = lineColumn(text, finding.index);
      report(finding.code, file, `The public output ${file} contains ${finding.what} (${finding.match})${finding.decoded ? `, written with ${finding.decoded}` : ''}.`, 'Public outputs never carry server names, secrets, internal hosts or secret values: remove it from the view, the stylesheet or the asset.', line, column);
    }
  }

  /* ── policies that are not verifiable statically ── */
  if (policies.initialTransferKiB !== undefined) {
    const lower = Math.min(...pages.filter((p) => config.variants[p.variant]?.projection === 'slots').map((p) => p.executableBrotli));
    report('LUXEL-W002', 'luxel.config.json', `initialTransferKiB (${policies.initialTransferKiB} KiB): NOT VERIFIABLE STATICALLY — a first load carries user data. Static lower bound: ${(lower / 1024).toFixed(2)} KiB of runtime modules alone.`, 'Measure it (examples/bench) under the target network.');
  }
  if (policies.scalability) report('LUXEL-W002', 'luxel.config.json', `scalability (${JSON.stringify(policies.scalability)}): NOT VERIFIABLE STATICALLY — throughput and latency need a load test.`, 'Run a load test against the deployed host.');

  const sorted = sortDiagnostics(diagnostics);
  const codesOf = (...codes: Code[]) => sorted.filter((d) => codes.includes(d.code as Code));
  const verdict = (failed: Diagnostic[]): PolicyResult['verdict'] => (failed.length ? 'fail' : 'pass');
  const results: PolicyResult[] = [];
  const push = (policy: keyof Policies, failed: Diagnostic[], detail: string) =>
    results.push({ policy, verifiability: POLICY_KINDS[policy], verdict: POLICY_KINDS[policy] === 'measurement' ? 'NOT VERIFIABLE STATICALLY' : verdict(failed), detail });
  const slotPages = pages.filter((p) => config.variants[p.variant]?.projection === 'slots');
  if (policies.jsBudgetKiB !== undefined) push('jsBudgetKiB', codesOf('LUXEL-E030'), slotPages.map((p) => `${p.page}: ${(p.executableBrotli / 1024).toFixed(2)} KiB`).join('; '));
  push('asef', codesOf('LUXEL-E031'), 'every served executable is a universal module (hash and content checked)');
  if (policies.maxCollectionItems !== undefined) push('maxCollectionItems', codesOf('LUXEL-E032'), `≤ ${policies.maxCollectionItems}`);
  if (policies.maxRows !== undefined) push('maxRows', codesOf('LUXEL-E046'), `≤ ${policies.maxRows} rows per form`);
  if (policies.maxOptions !== undefined) push('maxOptions', codesOf('LUXEL-E047'), `≤ ${policies.maxOptions} options per select`);
  if (policies.pageSize !== undefined) push('pageSize', codesOf('LUXEL-E048'), `≤ ${policies.pageSize} rows per page${exemptLists.length ? `; exempt in the contract (page: false, bounded by maxItems): ${exemptLists.join('; ')}` : ''}`);
  if (policies.maxPayloadBytes !== undefined) push('maxPayloadBytes', codesOf('LUXEL-E033'), `≤ ${policies.maxPayloadBytes} B per request (worst case)`);
  push('allowedEvents', codesOf('LUXEL-E034'), Array.isArray(policies.allowedEvents) ? policies.allowedEvents.join(', ') : 'any event of the contract');
  if (policies.allowedComponents) push('allowedComponents', codesOf('LUXEL-E035'), policies.allowedComponents.join(', '));
  push('exposure', codesOf('LUXEL-E027', 'LUXEL-E036', 'LUXEL-E037', 'LUXEL-E038'), `${publicFiles.size} public outputs scanned`);
  push('publicMaxDataClass', codesOf('LUXEL-E039'), policies.publicMaxDataClass ?? 'internal');
  if (policies.initialTransferKiB !== undefined) push('initialTransferKiB', [], 'depends on user data: measure it');
  if (policies.scalability) push('scalability', [], 'needs a load test');
  return { ok: !sorted.some((d) => d.severity === 'error'), diagnostics: sorted, policies: results, pages };
}

/** RT3B-2: the warning for a gateway-jwt event store whose rollback the bindings' text does not show (undefined: none). */
function identityEventStoreRollback(dir: string, config: HostConfigLike): string | undefined {
  const identity = config.identity as { mode?: unknown } | undefined;
  if (identity?.mode !== 'gateway-jwt' || typeof config.bindings !== 'string') return undefined;
  let source: string;
  try {
    source = readFileSync(resolve(dir, config.bindings), 'utf8');
  } catch {
    return undefined;
  }
  if (!/\beventStore\b/.test(source)) return undefined;
  const bound = /export\s+const\s+eventStore\s*=\s*([^;]*)/.exec(source)?.[1]?.trim() ?? '';
  if (/^createMemoryEventStore\s*\(/.test(bound)) {
    if (/\bsnapshot\b/.test(bound)) return undefined;
    return 'eventStore: the memory event store without snapshot does not declare rollsBackOnThrow: true, which identity.mode "gateway-jwt" needs; luxel-host refuses to start in production (LUXEL-S057).';
  }
  return 'eventStore: rollsBackOnThrow: true, which identity.mode "gateway-jwt" needs, is NOT VERIFIABLE STATICALLY; luxel-host refuses to start in production without it (LUXEL-S057).';
}
