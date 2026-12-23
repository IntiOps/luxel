// Decision 15: which universal runtime modules a view needs in a variant, from the runtime's own
// layout (runtime-manifest.json). Shared by the host (what a page loads) and luxel check (the JS
// budget of each page): one function, so what is checked is what is served.
import { type Capability, LOAD_EVENT, type StaticManifest } from '@luxel-framework/protocol';

/** The framework's universal runtime modules (packages/runtime/build.mjs MODULES; a test checks they agree). */
export const RUNTIME_MODULES: readonly string[] = Object.freeze(['core', 'collection', 'forms', 'numeric', 'canvas', 'bridge', 'dynamic', 'poll', 'styles', 'late']);

export interface RuntimeLayout {
  renderers: Record<string, { capability: string; module: string; zones: Record<string, string>; inputs?: Record<string, string>; unfilled?: string; capabilities?: Record<string, string>; pending?: boolean }>;
  profiles: Record<string, { module: string }>;
  /** 0.3.0 (ADR-072): the module that reads an answer in parts; mapped for a view that declares a read event. */
  parts?: string;
}

export interface RuntimeModuleInfo {
  file: string;
  sha256: string;
  integrity: string;
  bytes: number;
  brotli: number;
  provides: Capability[];
}

export interface RuntimeShipment extends RuntimeLayout {
  protocol: string;
  modules: Record<string, RuntimeModuleInfo>;
}

export interface VariantSettings {
  renderer: string;
  profile?: string;
  projection?: 'slots';
}

/**
 * 0.4.0 (ADR-073 decisions 5 and 6): whether a document of this variant may hold the pending values of a load (a
 * page the server fills, for a renderer that paints them, with the module that asks for them). Else it is whole.
 */
export const holdsPending = (variant: VariantSettings, layout: RuntimeLayout): boolean => variant.projection === 'slots' && layout.parts !== undefined && layout.renderers[variant.renderer]?.pending === true;

/**
 * `load`: the modules in the page (core first); `onDemand`: only through the import map, for the
 * manifest's declared fallback on a page the server did not fill for it.
 */
export function modulesFor(manifest: Pick<StaticManifest, 'zones' | 'fallbacks'> & Partial<Pick<StaticManifest, 'requires' | 'events'>>, variant: VariantSettings, layout: RuntimeLayout): { load: string[]; onDemand: string[] } {
  const renderer = layout.renderers[variant.renderer];
  if (!renderer) throw new Error(`variant renderer "${variant.renderer}" is not one the runtime provides`);
  const kinds = [...new Set(manifest.zones.map((z) => z.kind))];
  // Sprint 7: an input type may need its own module too (the options of a select: "forms").
  const inputTypes = [...new Set(manifest.zones.flatMap((z) => (z.input ? [z.input.inputType] : [])))];
  // Sprint 8: a required capability may have its own module too (refresh.poll: "poll").
  const required = (manifest.requires ?? []).map((c) => c.name);
  const needs = (r: RuntimeLayout['renderers'][string], filled: boolean) => [
    r.module,
    ...kinds.flatMap((k) => (r.zones[k] ? [r.zones[k] as string] : [])),
    ...inputTypes.flatMap((t) => (r.inputs?.[t] ? [r.inputs[t] as string] : [])),
    ...required.flatMap((c) => (r.capabilities?.[c] ? [r.capabilities[c] as string] : [])),
    ...(!filled && r.unfilled ? [r.unfilled] : []),
  ];
  const profile = variant.profile ? layout.profiles[variant.profile] : undefined;
  const load = [...new Set(['core', ...needs(renderer, variant.projection === 'slots'), ...(profile ? [profile.module] : [])])];
  const onDemand = new Set<string>();
  for (const fallback of manifest.fallbacks ?? []) {
    if (fallback.capability !== renderer.capability) continue;
    const other = Object.values(layout.renderers).find((r) => r.capability === fallback.use);
    for (const m of other ? needs(other, false) : []) if (!load.includes(m)) onDemand.add(m);
  }
  // 0.3.0 (ADR-072): the answer of a read may arrive in parts, whatever renders the view. The module that reads
  // them is fetched on the first such answer, never at start: it is mapped, not loaded.
  // 0.4.0 (ADR-073): the generated read "the load again" is sent only by a document with pending zones, which
  // loads the module itself (see `pendingModules`); a page without them is exactly the page it was.
  if (layout.parts && manifest.events?.some((event) => event.read && event.event !== LOAD_EVENT)) onDemand.add(layout.parts);
  return { load, onDemand: [...onDemand] };
}
