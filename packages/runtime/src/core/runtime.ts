// createRuntime(): the only entry point. No singletons, no globals: every
// runtime owns its contexts; two runtimes on one page share nothing.
import type { Capability } from '@luxel-framework/protocol';
import { CORE_PROVIDES } from './capabilities.js';
import { Context } from './context.js';
import type { ContextSpec, ModuleLoader, RendererModule, TransportFactory } from './types.js';

export interface RuntimeOptions {
  transport: TransportFactory;
  renderers: readonly RendererModule[];
  /**
   * Decision 15: the renderers a context can use, resolved before it mounts (the boot loads the
   * Canvas module only for a context that asks for it). Default: `renderers`.
   */
  renderersFor?: (spec: ContextSpec) => Promise<readonly RendererModule[]>;
  /** Runtime modules on demand (e.g. "dynamic" for the Canvas → DOM fallback). */
  load?: ModuleLoader;
  /** Full-page navigation (default: location.assign). */
  navigate?: (url: string) => void;
  /** Client event ids (default: 16 random bytes, base64url). */
  randomId?: () => string;
}

export interface Runtime {
  /** Capabilities this runtime can grant in this environment. */
  provides(): Capability[];
  mount(spec: ContextSpec): Promise<Context>;
  unmount(contextId: string): void;
  context(contextId: string): Context | undefined;
  dispose(): void;
}

const ROUTE = /^\/[A-Za-z0-9/_-]*\{view\}[A-Za-z0-9/_-]*$/;

function defaultRandomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function createRuntime(options: RuntimeOptions): Runtime {
  const contexts = new Map<string, Context>();
  let disposed = false;
  const navigate = options.navigate ?? ((url: string) => window.location.assign(url));
  const randomId = options.randomId ?? defaultRandomId;

  return {
    provides() {
      const renderers = options.renderers.filter((r) => r.available());
      return [...CORE_PROVIDES, ...renderers.flatMap((r) => [r.capability, ...(r.provides ?? [])])];
    },

    async mount(spec) {
      if (disposed) throw new Error('disposed');
      if (contexts.has(spec.id)) throw new Error(`${spec.id} already mounted`);
      if (spec.route !== undefined && !ROUTE.test(spec.route)) throw new Error(`invalid route ${spec.route}`);
      const renderers = options.renderersFor ? await options.renderersFor(spec) : options.renderers;
      const context = new Context(spec, {
        // The gateway binding is this context's configuration, never a global.
        transport: options.transport(spec.gateway, spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {}),
        renderers,
        navigate,
        randomId,
        ...(options.load ? { load: options.load } : {}),
      });
      contexts.set(spec.id, context);
      await context.mount();
      return context;
    },

    unmount(contextId) {
      contexts.get(contextId)?.unmount();
      contexts.delete(contextId);
    },

    context: (contextId) => contexts.get(contextId),

    dispose() {
      for (const context of contexts.values()) context.unmount();
      contexts.clear();
      disposed = true;
    },
  };
}
