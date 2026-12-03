// Runtime module "numeric" (decision 15, Sprint 7): number and number-list slots. Loaded only by a
// view with a number zone. It writes finite numbers the server sent into the attribute the
// manifest declares (fixed text + the number, e.g. a viewBox height or a bar's height): the
// browser's SVG engine does the scaling. It performs no arithmetic on any value.
import type { NumberDecl } from '@luxel-framework/protocol';
import type { EffectiveZone } from '../core/types.js';

const affixed = (d: NumberDecl, n: number) => `${d.pre ?? ''}${n}${d.post ?? ''}`;

export function paint(node: HTMLElement, zone: EffectiveZone): void {
  const d = zone.decl.number;
  const value = zone.state.number;
  if (!d || value === undefined) return;
  if (!Array.isArray(value)) return void node.setAttribute(d.attr, affixed(d, value));
  // A number-list: one value per child element of the slot, in order.
  const children = [...node.children];
  for (const [i, n] of value.entries()) children[i]?.setAttribute(d.attr, affixed(d, n));
}
