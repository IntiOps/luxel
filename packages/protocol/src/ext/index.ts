// Every capability extension grammar this package defines. Hosts validate a
// whole manifest against this list; a runtime imports only the grammars of the
// capabilities it provides.
import type { ExtensionGrammar } from '../extension.js';
import { projectionSlots } from './projection-slots.js';
import { renderCanvas } from './render-canvas.js';
import { renderDom } from './render-dom.js';

export * from './projection-slots.js';
export * from './render-canvas.js';
export * from './render-dom.js';

export const KNOWN_EXTENSIONS: readonly ExtensionGrammar<unknown>[] = [renderDom, renderCanvas, projectionSlots];
