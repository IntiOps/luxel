// Entry of the core runtime module (decision 15): core + resume + transport + the DOM renderer,
// one universal ES module. It loads other universal modules only when a context needs them,
// through the specifiers the page's import map declares (with their integrity):
//   luxel:canvas   Luxel Visual (a context with data-luxel-renderer="visual");
//   luxel:bridge   the semantic bridge (Visual, accessible profile);
//   luxel:dynamic  dynamic projection (a page not filled by the server: the Canvas → DOM
//                  fallback, views generated at run time);
//   luxel:collection  the DOM side of zone.collection (a view with a collection zone);
//   luxel:forms    the options of select inputs (Sprint 7);
//   luxel:numeric  number and number-list slots (Sprint 7).
// A compiled DOM page loads this module only.
import { startBoot } from './boot-start.js';
import type { ModuleLoader } from './core/types.js';
import { domRenderer } from './renderers/dom.js';

// A closed list of specifiers: nothing a page or a server sends can choose what is imported.
const load: ModuleLoader = (name) =>
  name === 'canvas'
    ? import('luxel:canvas')
    : name === 'bridge'
      ? import('luxel:bridge')
      : name === 'collection'
        ? import('luxel:collection')
        : name === 'forms'
          ? import('luxel:forms')
          : name === 'numeric'
            ? import('luxel:numeric')
            : import('luxel:dynamic');

startBoot(domRenderer, load);
