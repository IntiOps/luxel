// Dynamic surfaces (Sprint 6, Steps 2 and 5; ADR-017, ADR-020): a UI generated at run time, for
// example by an agent, arrives as untrusted JSON. checkSurface refuses it BEFORE anything is
// projected unless it passes a closed grammar and the app's policies:
//   - it binds a view of the server contract and shows only that view's state paths;
//   - it can only send events that the contract declares for that view (and the policy allows),
//     with exactly the inputs the contract defines, never longer than the contract allows;
//   - every collection is bounded; no text carries markup; no secret, internal host or server
//     name appears; its size is bounded; only allowed components; its data class is not lower
//     than the view it binds.
// projectSurface then writes the 0.6 manifest (no address table: the wire addresses it by path),
// a render.dom@1 layout, and the server-side zone bindings the framework translates paths with.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type DataClass, ID, LOAD_STATUS_ZONE, LOAD_ZONE, plainTextProblem, type StaticManifest, validateStaticManifest, type ZoneDecl } from '@luxel-framework/protocol';
import { type Code, type Diagnostic, diagnostic } from './diagnostics.js';
import { findExposures } from './exposure.js';
import { DATA_CLASS_RANK, DEFAULT_POLICIES, type Policies } from './policies.js';
import { eventRefs, surfaceHandlers } from './read-check.js';

export type SurfaceComponent =
  | { type: 'Text'; id: string; text: string; as?: 'h1' | 'h2' | 'p' }
  | { type: 'Value'; bind: string; label?: string; id?: string }
  | { type: 'Field'; name: string; label: string; input?: 'text' | 'decimal' | 'password'; maxLength?: number }
  | { type: 'Action'; id: string; event: string; label: string; status?: string; busyLabel?: string }
  | { type: 'Status'; id: string }
  | { type: 'List'; bind: string; maxItems: number; id?: string; label?: string; event?: string; status?: string };

export interface Surface {
  surface: string;
  contract: string;
  title: string;
  dataClass: DataClass;
  components: SurfaceComponent[];
}

/** What a surface may use of one contract view (from .luxel/events.json). */
export interface SurfaceContractView {
  paths: Record<string, { type: 'text' | 'money' | 'collection'; key?: string; fields?: string[] }>;
  events: Record<string, { fields: { name: string; input?: string; maxLength?: number }[]; param?: { collection: string; bind?: string }; policy?: { target?: 'subject' | 'select' | 'own' } | null }>;
}

export interface SurfaceContext {
  contract: Record<string, SurfaceContractView>;
  /** The compiled manifest of each contract view (data class, message templates, event shapes). */
  manifest: (viewId: string) => StaticManifest | undefined;
  policies?: Policies;
  env?: Readonly<Record<string, string | undefined>>;
}

export interface SurfaceCheck {
  ok: boolean;
  diagnostics: Diagnostic[];
  surface?: Surface;
}

interface SurfaceViewSettings {
  static?: boolean;
  identity?: string;
  contract?: string;
}

/** Static forms and sign-in views keep their own request path, including when aliased by a compiled view. */
export function surfaceContractNeedsSignIn(views: Readonly<Record<string, SurfaceViewSettings>>, contract: string, unproven?: (view: string) => boolean): boolean {
  const visited = new Set<string>();
  let id: string | undefined = contract;
  while (id !== undefined && Object.hasOwn(views, id) && !visited.has(id)) {
    visited.add(id);
    const view: SurfaceViewSettings = views[id] as SurfaceViewSettings;
    if (view.static === true || view.identity !== undefined || unproven?.(id)) return true;
    id = view.contract;
  }
  return false;
}

/** Check the same bundled handlers in luxel check and luxel-host without executing them. */
export function surfaceHandlerProof(dir: string, bundle: string | undefined) {
  const types = resolve(dir, '.luxel', 'server.ts');
  const file = bundle === undefined ? undefined : resolve(dir, bundle);
  const refs = existsSync(types) ? eventRefs(readFileSync(types, 'utf8')) : new Map();
  const proven = file && existsSync(file) ? surfaceHandlers(readFileSync(file, 'utf8'), refs) : undefined;
  const prove = (view: string, contractEvents: unknown, definitions?: readonly { view: string; event: string; handler: unknown; screen?: boolean }[]): boolean => {
    if (!isRecord(contractEvents)) return false;
    const required = Object.keys(contractEvents);
    const events = proven?.views.get(view);
    if (required.some((event) => !events?.get(event)) || [...(events?.values() ?? [])].includes(null)) return false;
    if (!definitions) return true;
    // A custom or dynamically registered handler may differ from the inline source we could read.
    const registered = new Set<string>();
    for (const { view: id, event, handler, screen } of definitions) {
      if (id !== view) continue;
      const proof = events?.get(event);
      if (!proof || proof.screen !== (screen === true) || typeof handler !== 'function' || proof.text !== Function.prototype.toString.call(handler)) return false;
      registered.add(event);
    }
    return required.every((event) => registered.has(event));
  };
  return Object.assign(prove, { problem: proven?.problem });
}

const SHAPES: Record<string, { required: string[]; optional: string[] }> = {
  Text: { required: ['type', 'id', 'text'], optional: ['as'] },
  Value: { required: ['type', 'bind'], optional: ['label', 'id'] },
  Field: { required: ['type', 'name', 'label'], optional: ['input', 'maxLength'] },
  Action: { required: ['type', 'id', 'event', 'label'], optional: ['status', 'busyLabel'] },
  Status: { required: ['type', 'id'], optional: [] },
  List: { required: ['type', 'bind', 'maxItems'], optional: ['id', 'label', 'event', 'status'] },
};
const TEXT_FIELDS = ['text', 'label', 'title', 'busyLabel'];
const FIELD_NAME = /^[a-z][a-zA-Z0-9]{0,31}$/;
const MAX_COMPONENTS = 64;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
// Sprint 11 (SEC-FUZZ, coverage-guided): the surface is untrusted; a field of the wrong type is
// reported by the checks, and must not throw here (a numeric "bind" did: c.bind.split).
const zoneIdOf = (c: SurfaceComponent): string => {
  const v = c as unknown as Record<string, unknown>;
  if (typeof v['id'] === 'string' && v['id']) return v['id'];
  if (c.type === 'Field') return typeof v['name'] === 'string' ? v['name'] : '';
  return typeof v['bind'] === 'string' ? (v['bind'].split('.').pop() as string) : '';
};

/** Refuses an untrusted surface unless it passes the grammar and the policies. Projects nothing. */
export function checkSurface(value: unknown, ctx: SurfaceContext): SurfaceCheck {
  const policies: Policies = { ...DEFAULT_POLICIES, ...ctx.policies };
  const diagnostics: Diagnostic[] = [];
  const at = (index: number | null) => ({ file: 'surface.json', line: 1, column: index === null ? 1 : index + 2 });
  // Sprint 7 (SEC-S7): the surface is untrusted (an agent wrote it). Anything taken from it goes
  // in `data` (escaped, marked as data), never into the message or the suggestion.
  const report = (code: Code, index: number | null, message: string, suggestion: string, data?: unknown[]) => diagnostics.push(diagnostic(code, at(index), message, suggestion, data));
  const done = (): SurfaceCheck => (diagnostics.length ? { ok: false, diagnostics } : { ok: true, diagnostics, surface: value as Surface });

  const raw = JSON.stringify(value ?? null);
  if (Buffer.byteLength(raw) > (policies.maxSurfaceBytes ?? 16 * 1024)) {
    report('LUXEL-E033', null, `The surface is ${Buffer.byteLength(raw)} bytes: over the policy (${policies.maxSurfaceBytes}).`, 'Send a smaller surface.');
    return done();
  }
  if (!isRecord(value)) {
    report('LUXEL-E040', null, 'A surface is a JSON object.', '{ surface, contract, title, dataClass, components }');
    return done();
  }
  for (const key of Object.keys(value)) if (!['surface', 'contract', 'title', 'dataClass', 'components'].includes(key)) report('LUXEL-E040', null, 'Unknown field [data 0] (closed grammar).', 'Surfaces have surface, contract, title, dataClass and components only.', [key]);
  const { surface, contract, title, dataClass, components } = value;
  if (typeof surface !== 'string' || !ID.test(surface) || surface.length > 40) report('LUXEL-E040', null, '"surface" must be an id of at most 40 characters.', 'e.g. "assistant".');
  if (typeof title !== 'string' || plainTextProblem(title, 256)) report(typeof title === 'string' ? 'LUXEL-E041' : 'LUXEL-E040', null, `"title" must be plain text: ${typeof title === 'string' ? plainTextProblem(title, 256) : 'not a string'}.`, 'Plain text only: HTML never travels.');
  if (!['public', 'internal', 'confidential', 'restricted'].includes(dataClass as string)) report('LUXEL-E040', null, '"dataClass" must be public, internal, confidential or restricted.', 'Classify what the surface shows.');
  const view = typeof contract === 'string' && Object.hasOwn(ctx.contract, contract) ? ctx.contract[contract] : undefined;
  const manifest = typeof contract === 'string' ? ctx.manifest(contract) : undefined;
  if (!view || !manifest) {
    report('LUXEL-E040', null, '"contract" must name a view of the server contract (got [data 0]).', `Views: ${Object.keys(ctx.contract).join(', ')}.`, [contract]);
    return done();
  }
  if (typeof dataClass === 'string' && dataClass in DATA_CLASS_RANK && DATA_CLASS_RANK[dataClass as DataClass] < DATA_CLASS_RANK[manifest.dataClass]) {
    report('LUXEL-E039', null, `The surface says [data 0] but shows data of "${contract}" (${manifest.dataClass}).`, `Classify it as "${manifest.dataClass}" or higher.`, [dataClass]);
  }
  if (!Array.isArray(components) || components.length === 0 || components.length > MAX_COMPONENTS) {
    report('LUXEL-E040', null, `"components" must be a list of 1–${MAX_COMPONENTS} components.`, 'Describe the surface as components.');
    return done();
  }

  const zoneIds = new Set<string>();
  const fields = new Map<string, number>();
  const statuses = new Set<string>();
  const references: { index: number; status: string }[] = [];
  const sent: { index: number; event: string; collection?: string }[] = [];
  components.forEach((component: unknown, index: number) => {
    if (isRecord(component) && typeof component['type'] === 'string' && policies.allowedComponents && !policies.allowedComponents.includes(component['type'])) {
      report('LUXEL-E035', index, `Component ${index}: type [data 0] is not allowed by the policy.`, `Allowed: ${policies.allowedComponents.join(', ')}.`, [component['type']]);
      return;
    }
    if (!isRecord(component) || typeof component['type'] !== 'string' || !Object.hasOwn(SHAPES, component['type'])) {
      report('LUXEL-E040', index, `Component ${index}: unknown type [data 0].`, `Types: ${Object.keys(SHAPES).join(', ')}.`, [isRecord(component) ? component['type'] : component]);
      return;
    }
    const type = component['type'] as string;
    const shape = SHAPES[type] as { required: string[]; optional: string[] };
    for (const key of Object.keys(component)) if (![...shape.required, ...shape.optional].includes(key)) report('LUXEL-E040', index, `Component ${index} (${type}): unknown field [data 0] (closed grammar).`, `Fields: ${[...shape.required, ...shape.optional].join(', ')}.`, [key]);
    for (const key of shape.required) if (!Object.hasOwn(component, key)) report(key === 'maxItems' ? 'LUXEL-E029' : 'LUXEL-E040', index, `Component ${index} (${type}): "${key}" is required.`, key === 'maxItems' ? 'Every collection declares its limit.' : `Write "${key}".`);
    for (const key of TEXT_FIELDS) {
      if (!Object.hasOwn(component, key)) continue;
      const v = component[key];
      const problem = typeof v === 'string' ? plainTextProblem(v, key === 'text' ? 2048 : 256) : 'not a string';
      if (problem) report(/markup/.test(problem) ? 'LUXEL-E041' : 'LUXEL-E040', index, `Component ${index} (${type}): "${key}" ${problem}.`, 'Text is plain text: HTML never travels in VSA.');
    }
    for (const key of ['id', 'status']) if (Object.hasOwn(component, key) && (typeof component[key] !== 'string' || !ID.test(component[key] as string))) report('LUXEL-E040', index, `Component ${index}: "${key}" must be an id.`, 'Lowercase letters, digits and dashes.');
    // 0.4.0 (ADR-073, VSA 0.10.0): the framework's own zone ids; a surface that names one is refused here, as a
    // policy refusal, not later as a manifest that fails its grammar.
    for (const key of ['id', 'status']) if (component[key] === LOAD_ZONE || component[key] === LOAD_STATUS_ZONE) report('LUXEL-E040', index, `Component ${index}: "${key}" is a reserved id.`, 'Choose another id.');
    const c = component as unknown as SurfaceComponent;
    if (type === 'Text' && component['as'] !== undefined && !['h1', 'h2', 'p'].includes(component['as'] as string)) report('LUXEL-E040', index, 'Text "as" must be h1, h2 or p.', 'Choose h1, h2 or p.');
    if (type === 'Value' || type === 'List') {
      const bind = component['bind'];
      const leaf = typeof bind === 'string' && Object.hasOwn(view.paths, bind) ? view.paths[bind] : undefined;
      if (!leaf) report('LUXEL-E006', index, `Component ${index}: bind [data 0] is not a state path of "${contract}".`, `Paths: ${Object.keys(view.paths).join(', ') || '(none)'}.`, [bind]);
      else if ((type === 'List') !== (leaf.type === 'collection')) report('LUXEL-E014', index, `Component ${index}: ${type} cannot show the ${leaf.type} [data 0].`, leaf.type === 'collection' ? 'Use a List.' : 'Use a Value.', [bind]);
    }
    if (type === 'List') {
      const max = component['maxItems'];
      if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > 512) report('LUXEL-E029', index, `Component ${index}: maxItems must be an integer from 1 to 512.`, 'Every collection is bounded.');
      else if (policies.maxCollectionItems !== undefined && max > policies.maxCollectionItems) report('LUXEL-E032', index, `Component ${index}: maxItems ${max} is over the policy (${policies.maxCollectionItems}).`, `At most ${policies.maxCollectionItems}.`);
    }
    if (type === 'Field') {
      const name = component['name'];
      if (typeof name !== 'string' || !FIELD_NAME.test(name)) report('LUXEL-E040', index, `Component ${index}: field name [data 0] is not valid.`, 'Lowercase letters and digits.', [name]);
      else fields.set(name, index);
      if (component['input'] !== undefined && !['text', 'decimal', 'password'].includes(component['input'] as string)) report('LUXEL-E040', index, 'Field "input" must be text, decimal or password.', 'Choose one.');
      if (component['maxLength'] !== undefined && (typeof component['maxLength'] !== 'number' || !Number.isInteger(component['maxLength']) || (component['maxLength'] as number) < 1 || (component['maxLength'] as number) > 512)) report('LUXEL-E040', index, 'Field maxLength must be an integer from 1 to 512.', 'e.g. 80.');
    }
    if (type === 'Status' && typeof component['id'] === 'string') statuses.add(component['id']);
    if ((type === 'Action' || type === 'List') && component['event'] !== undefined) {
      const event = component['event'];
      if (typeof event !== 'string' || !Object.hasOwn(view.events, event)) report('LUXEL-E007', index, `Component ${index}: event [data 0] is not an event of "${contract}" in the contract.`, `Events: ${Object.keys(view.events).join(', ')}. An agent can only invoke events the contract declares.`, [event]);
      else if (Array.isArray(policies.allowedEvents) && !policies.allowedEvents.includes(event)) report('LUXEL-E034', index, `Component ${index}: event "${event}" is not allowed by the policy.`, `Allowed: ${(policies.allowedEvents as string[]).join(', ')}.`);
      else sent.push({ index, event, ...(type === 'List' ? { collection: zoneIdOf(c) } : {}) });
      if (typeof component['status'] === 'string') references.push({ index, status: component['status'] });
    }
    const zoneId = zoneIdOf(c);
    if (zoneId) {
      if (zoneIds.has(zoneId)) report('LUXEL-E005', index, `Component ${index}: zone id [data 0] is used twice.`, 'Give each component its own id.', [zoneId]);
      zoneIds.add(zoneId);
    }
  });
  for (const r of references) if (!statuses.has(r.status)) report('LUXEL-E013', r.index, `Component ${r.index}: status [data 0] names no Status of the surface.`, 'Add a Status component with that id.', [r.status]);
  // The contract defines each event's inputs: the surface must offer exactly those fields, no
  // longer than the contract allows, and a parameterized event only from a List.
  const checkedEvents = new Set<string>();
  for (const s of sent) {
    const spec = view.events[s.event] as SurfaceContractView['events'][string];
    const status = (components[s.index] as { status?: unknown }).status;
    if (spec.policy?.target === 'subject') {
      if (typeof status !== 'string' || !statuses.has(status)) {
        report('LUXEL-E074', s.index, `Action "${s.event}" needs a status zone for the stale-page refusal.`, 'Refer to a Status component with status="…".');
      }
      const bind = (components[s.index] as { bind?: unknown }).bind;
      if (checkedEvents.has(s.event) || !s.collection || (spec.param?.bind !== undefined && bind !== spec.param.bind)) {
        report('LUXEL-E075', s.index, `Checked event "${s.event}" needs the collection it uses in its base contract.`, 'Use one List bound to the collection of the checked action.');
      }
      checkedEvents.add(s.event);
    }
    if (spec.param && !s.collection) report('LUXEL-E042', s.index, `Event "${s.event}" takes an item key: only a List can send it.`, 'Put the event on a List.');
    if (!spec.param && s.collection) report('LUXEL-E042', s.index, `Event "${s.event}" takes no item key: a List cannot send it.`, 'Put the event on an Action.');
    for (const field of spec.fields) {
      const at = fields.get(field.name);
      if (at === undefined) report('LUXEL-E042', s.index, `Event "${s.event}" needs the input "${field.name}": the surface has no Field for it.`, `Add { "type": "Field", "name": "${field.name}", "label": "…" }.`);
      else {
        const declared = (components[at] as { maxLength?: number }).maxLength;
        if (declared !== undefined && field.maxLength !== undefined && declared > field.maxLength) report('LUXEL-E042', at, `Field "${field.name}" allows [data 0] characters; the contract allows ${field.maxLength}.`, `maxLength ≤ ${field.maxLength}.`, [declared]);
      }
    }
  }
  for (const [name, index] of fields) {
    if (!sent.some((s) => (view.events[s.event]?.fields ?? []).some((f) => f.name === name))) report('LUXEL-E042', index, 'Field [data 0] is not an input of any event the surface sends.', 'Remove it, or add the Action that sends it.', [name]);
  }
  // Exposure in everything the surface would show.
  const serverPaths = Object.keys(view.paths).filter((p) => p.includes('.'));
  const shown = components.flatMap((c: unknown) => (isRecord(c) ? TEXT_FIELDS.flatMap((k) => (typeof c[k] === 'string' ? [c[k] as string] : [])) : [])).concat(typeof title === 'string' ? [title] : []);
  for (const text of shown) {
    // The match itself is a secret or a server name: never repeated, not even as data.
    for (const f of findExposures(text, { serverPaths, policies, ...(ctx.env ? { env: ctx.env } : {}) })) report(f.code, null, `The surface shows ${f.what}.`, 'A surface never shows server names, secrets, internal hosts or secret values.');
  }
  return done();
}

/** The surface's view id: its name and the hash of its content (one build of one surface). */
export const surfaceViewId = (surface: Surface): string => `${surface.surface.slice(0, 52)}-${createHash('sha256').update(JSON.stringify(surface)).digest('hex').slice(0, 10)}`;

/** Class names for the generated layout (the app's stylesheet; the framework holds none). */
export interface SurfaceStyle {
  container?: string;
  form?: string;
  button?: string;
  value?: string;
  valueLabel?: string;
  error?: string;
  success?: string;
  list?: string;
  item?: string;
  busy?: string;
}

/**
 * The 0.6 manifest of a checked surface (no address table: the wire addresses it by path) and the
 * server-side bindings of its zones (state path, item key and text field).
 */
export function projectSurface(surface: Surface, ctx: SurfaceContext, style: SurfaceStyle = {}): { viewId: string; manifest: StaticManifest; zones: Record<string, { kind: string; bind?: string; itemKey?: string; itemText?: string }> } {
  const view = ctx.contract[surface.contract] as SurfaceContractView;
  const base = ctx.manifest(surface.contract) as StaticManifest;
  const viewId = surfaceViewId(surface);
  const zones: ZoneDecl[] = [];
  const server: Record<string, { kind: string; bind?: string; itemKey?: string; itemText?: string }> = {};
  const children: Record<string, unknown>[] = [];
  const formChildren: Record<string, unknown>[] = [];
  const cls = (name: keyof SurfaceStyle) => (style[name] ? { class: style[name] } : {});
  const used = new Set<string>();
  for (const c of surface.components) {
    const zoneId = zoneIdOf(c);
    if (c.type === 'Text') {
      zones.push({ zoneId, kind: 'text', label: c.text });
      children.push({ zone: zoneId, el: c.as ?? 'p' });
    } else if (c.type === 'Value') {
      const leaf = view.paths[c.bind] as SurfaceContractView['paths'][string];
      zones.push({ zoneId, kind: leaf.type === 'money' ? 'money' : 'text', ...(c.label ? { label: c.label } : {}) });
      server[zoneId] = { kind: leaf.type === 'money' ? 'money' : 'text', bind: c.bind };
      children.push({ zone: zoneId, ...cls('value'), ...(style.valueLabel ? { labelClass: style.valueLabel } : {}) });
    } else if (c.type === 'Field') {
      const contractField = Object.values(view.events)
        .flatMap((e) => e.fields)
        .find((f) => f.name === c.name);
      const inputType = c.input === 'decimal' ? 'money' : c.input === 'password' ? 'secret' : 'text';
      zones.push({ zoneId, kind: 'input', label: c.label, input: { inputType, maxLength: c.maxLength ?? contractField?.maxLength ?? 512, required: true, autocomplete: 'off' } });
      formChildren.push({ zone: zoneId });
    } else if (c.type === 'Action') {
      used.add(c.event);
      zones.push({ zoneId, kind: 'action', label: c.label, action: { event: c.event, ...(c.status ? { statusZone: c.status } : {}), ...(c.busyLabel ? { busyLabel: c.busyLabel } : {}) } });
      formChildren.push({ zone: zoneId, ...cls('button'), ...(style.busy ? { busyClass: style.busy } : {}) });
    } else if (c.type === 'Status') {
      zones.push({ zoneId, kind: 'status' });
      children.push({ zone: zoneId, ...(style.error ? { errorClass: style.error } : {}), ...(style.success ? { successClass: style.success } : {}) });
    } else {
      const leaf = view.paths[c.bind] as SurfaceContractView['paths'][string];
      if (c.event) used.add(c.event);
      zones.push({ zoneId, kind: 'collection', ...(c.label ? { label: c.label } : {}), collection: c.event ? { itemKind: 'action', maxItems: c.maxItems, action: { event: c.event, ...(c.status ? { statusZone: c.status } : {}) } } : { itemKind: 'text', maxItems: c.maxItems } });
      server[zoneId] = { kind: 'collection', bind: c.bind, ...(leaf.key ? { itemKey: leaf.key } : {}), ...(leaf.fields?.[0] ? { itemText: leaf.fields[0] } : {}) };
      children.push({ zone: zoneId, ...cls('list'), ...(style.item ? { itemClass: style.item } : {}) });
    }
  }
  if (formChildren.length) children.push({ el: 'form', ...cls('form'), children: formChildren });
  const kinds = ['text', 'money', 'input', 'action', 'status', 'collection'].filter((k) => zones.some((z) => z.kind === k));
  // Events and message templates come from the contract view: the surface cannot redefine them.
  const events = base.events.filter((e) => used.has(e.event)).map((e) => (e.param ? { ...e, param: { type: 'key' as const, collection: zones.find((z) => z.collection?.action?.event === e.event)?.zoneId as string } } : e));
  const manifest = {
    vsa: base.vsa,
    type: 'StaticManifest' as const,
    manifestVersion: '1.0.0',
    viewId,
    title: surface.title,
    requires: kinds.map((k) => ({ name: `zone.${k}`, version: '^1.0.0' })),
    optional: [{ name: 'render.dom', version: '^1.0.0' }],
    trustDomain: base.trustDomain,
    dataClass: surface.dataClass,
    zones,
    events,
    ...(base.messages ? { messages: base.messages } : {}),
    ...(base.texts ? { texts: base.texts } : {}),
    extensions: { 'render.dom@1': { root: { el: 'section', ...cls('container'), children } } },
  } as unknown as StaticManifest;
  const checked = validateStaticManifest(manifest);
  if (!checked.ok) throw new Error(`surface ${surface.surface}: the projected manifest is not valid VSA: ${JSON.stringify(checked.errors.slice(0, 3))}`);
  return { viewId, manifest: checked.value, zones: server };
}
