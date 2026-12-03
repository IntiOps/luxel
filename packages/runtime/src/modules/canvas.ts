// Runtime module "canvas" (decision 15): Luxel Visual. Loaded by the core only for a context
// that asks for render.canvas; it carries the render.canvas@1 grammar it reads, and it loads the
// semantic bridge module itself for the accessible profile.
import type { ModuleLoader, RendererModule } from '../core/types.js';
import type { SemanticBridge } from '../renderers/visual/bridge.js';
import { createVisualRendererModule } from '../renderers/visual/index.js';

export { createVisualRendererModule };

export async function create(profile: string | undefined, load: ModuleLoader): Promise<RendererModule> {
  const bridge = profile === 'accessible' ? ((await load('bridge')) as { createSemanticBridge: () => SemanticBridge }).createSemanticBridge : null;
  return createVisualRendererModule(bridge);
}
