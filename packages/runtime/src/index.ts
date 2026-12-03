// Public API of @luxel-framework/runtime (for embedding and tests). The browser bundle's
// entry is boot.ts, which wires these together for pages declared with
// data-luxel-context.
export { CORE_PROVIDES, selectRenderer } from './core/capabilities.js';
export { Context } from './core/context.js';
export { createRuntime, type Runtime, type RuntimeOptions } from './core/runtime.js';
export * from './core/types.js';
export { ViewState } from './core/view-state.js';
export { domRenderer } from './renderers/dom.js';
export { createSemanticBridge } from './renderers/visual/bridge.js';
export * as geometry from './renderers/visual/geometry.js';
export { createVisualRendererModule } from './renderers/visual/index.js';
export { stampText } from './renderers/visual/stamp.js';
export { createHttpTransport } from './transport/http.js';
