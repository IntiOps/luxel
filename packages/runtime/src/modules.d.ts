// The universal runtime modules, as the core imports them (resolved by the page's import map).
declare module 'luxel:canvas' {
  export const create: typeof import('./modules/canvas.js').create;
}
declare module 'luxel:bridge' {
  export const createSemanticBridge: typeof import('./renderers/visual/bridge.js').createSemanticBridge;
}
declare module 'luxel:dynamic' {
  export const project: typeof import('./modules/dynamic.js').project;
}
declare module 'luxel:collection' {
  export const read: typeof import('./modules/collection.js').read;
  export const paint: typeof import('./modules/collection.js').paint;
  export const rows: typeof import('./modules/collection.js').rows;
}
declare module 'luxel:forms' {
  export const options: typeof import('./modules/forms.js').options;
}
declare module 'luxel:numeric' {
  export const paint: typeof import('./modules/numeric.js').paint;
}
