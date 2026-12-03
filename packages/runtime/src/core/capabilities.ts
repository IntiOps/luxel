// Capability negotiation (VSA-0001 §6, decision 4). Sprint 6 (decision 15, ADR-016): the HOST
// negotiates. It resolves each manifest's requires/optional into the runtime modules a page loads
// and refuses to start when those modules do not provide a required capability in a matching
// version (packages/gateway/src/host.ts, with @luxel-framework/protocol's negotiate and the capabilities
// each module declares in runtime-manifest.json). The manifest and the modules are pinned by
// their integrity, so the browser runs what the host checked.
//
// What only the browser can know stays here: whether the requested renderer is available in this
// environment (a canvas, a document); otherwise the manifest's declared fallback is used.
import type { Capability, StaticManifest } from '@luxel-framework/protocol';
import type { RendererModule } from './types.js';

/** Zone kinds this runtime version implements, in every renderer (also in runtime-manifest.json). */
export const CORE_PROVIDES: readonly Capability[] = ['text', 'money', 'input', 'action', 'status', 'collection'].map((kind) => ({ name: `zone.${kind}`, version: '1.0.0' }));

export interface Selection {
  renderer: RendererModule;
  /** Set when the declared fallback replaced the requested renderer. */
  fallbackFrom?: string;
}

export type SelectionResult = { ok: true; selection: Selection } | { ok: false; reason: string };

export function selectRenderer(manifest: StaticManifest, requested: string, renderers: readonly RendererModule[]): SelectionResult {
  const usable = (name: string) => renderers.find((r) => r.capability.name === name && r.available() && (r.supports?.(manifest) ?? true));
  const renderer = usable(requested);
  if (renderer) return { ok: true, selection: { renderer } };
  const fallback = manifest.fallbacks?.find((f) => f.capability === requested);
  const other = fallback ? usable(fallback.use) : undefined;
  return other ? { ok: true, selection: { renderer: other, fallbackFrom: requested } } : { ok: false, reason: `renderer ${requested} unavailable` };
}
