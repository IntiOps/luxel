// Browser boot shared by every runtime build: it mounts the contexts a page
// declares with data attributes and keeps no global (the runtime lives in this
// closure; nothing is put on window). The build entry decides which renderers
// exist; the boot contains nothing about any app.
//
//   <div data-luxel-context data-luxel-view="transfer" data-luxel-manifest="/_luxel/m/…json"
//        data-luxel-manifest-integrity="sha256-…"
//        data-luxel-renderer="dom|visual" data-luxel-profile="accessible|pure"
//        data-luxel-gateway="/_luxel" data-luxel-route="/dom/{view}" data-luxel-timeout-ms="15000"></div>
import { createRuntime } from './core/runtime.js';
import type { ModuleLoader, RendererModule } from './core/types.js';
import { createHttpTransport } from './transport/http.js';

const RENDERER_CAPABILITY: Record<string, string> = { dom: 'render.dom', visual: 'render.canvas' };

export function startBoot(dom: RendererModule, load: ModuleLoader): void {
  const boot = (): void => {
    const runtime = createRuntime({
      transport: (gateway, options) => createHttpTransport(gateway, options),
      renderers: [dom],
      load,
      // Decision 15: the Canvas module (which loads the bridge) only for a context that asks for
      // it. DOM stays available as the declared fallback.
      renderersFor: async (spec) => (spec.renderer === 'render.canvas' ? [dom, await ((await load('canvas')) as typeof import('luxel:canvas')).create(spec.profile, load)] : [dom]),
    });
    // Context ids from each element's position (unique on the page; nothing is counted).
    for (const [index, host] of [...document.querySelectorAll<HTMLElement>('[data-luxel-context]')].entries()) {
      // Each attribute read once (Sprint 11: fewer bytes, the same checks).
      const {
        luxelRenderer = 'dom',
        luxelView: viewId,
        luxelManifest: manifestUrl,
        luxelManifestIntegrity: manifestIntegrity,
        luxelGateway: gateway = '/_luxel',
        luxelProfile: profile,
        luxelRoute: route,
        luxelTimeoutMs: timeout = '',
      } = host.dataset;
      const renderer = RENDERER_CAPABILITY[luxelRenderer];
      if (!viewId || !manifestUrl || !manifestIntegrity || !renderer) continue;
      void runtime
        .mount({
          id: `ctx${index}`,
          host,
          viewId,
          manifestUrl,
          manifestIntegrity,
          gateway,
          renderer,
          ...(profile ? { profile } : {}),
          ...(route ? { route } : {}),
          ...(/^[1-9]\d{0,6}$/.test(timeout) ? { timeoutMs: Number(timeout) } : {}),
        })
        .then((context) => {
          // A user-timing mark (no global): lets a benchmark read when the view became usable.
          performance.mark(`luxel:${context.spec.id}:${context.phase}`);
          host.dataset['luxelPhase'] = context.phase;
        });
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
}
