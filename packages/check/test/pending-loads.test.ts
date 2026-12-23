import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pendingLoadViews } from '../src/read-check.js';

const refs = new Map([
  ['settled', 'settled'],
  ['arrow', 'arrow'],
  ['asyncArrow', 'async-arrow'],
  ['fn', 'fn'],
  ['mapped', 'mapped'],
  ['commented', 'commented'],
]);

const bundle = `
import { defineEvent, defineLoad, screenDefinitions } from "@luxel-framework/server";
import { screen as screen2 } from "@luxel-framework/server/screen";
var settledLoad = defineLoad(views.settled, async (ctx) => ctx.snapshot(1, { "a.rows": await rows(ctx.tx), "a.total": "3" }));
var arrowLoad = defineLoad(views.arrow, async (ctx) => {
  return ctx.snapshot(1, { "a.rows": [], "a.total": () => countText(pool, ctx.signal) });
});
var asyncLoad = defineLoad(views.asyncArrow, async (ctx) => ctx.snapshot(1, { "a.total": async (signal) => countText(pool, signal) }));
var fnLoad = defineLoad(views.fn, async (ctx) => ctx.snapshot(1, { total: function() { return 1; } }));
// A callback that is an argument, not a value of the snapshot, declares nothing.
var mappedLoad = defineLoad(views.mapped, async (ctx) => ctx.snapshot(1, { "a.rows": list.map((row) => item(row)), "a.total": String(list.length) }));
var commentedLoad = defineLoad(views.commented, async (ctx) => {
  // total: () => count(pool) was here
  return ctx.snapshot(1, { total: "1" /* later: () => 2 */ });
});
var s2 = screen2({ state: {} });
var plain_screen_default = s2.define({
  subject: "none",
  load: s2.load(anyone(), async (ctx) => ctx.snapshot(1, { line: "settled", rows: [] })),
  events: { go: s2.event({}, async (_input, ctx) => ctx.update({ line: () => "not a load" })) }
});
var counted_screen_default = s2.define({
  subject: "none",
  load: s2.load(anyone(), async (ctx) => {
    return ctx.snapshot(1, { line: "settled", rows: [], total: () => "later" });
  }),
  events: {}
});
var __luxelScreens = screenDefinitions({ "plain": plain_screen_default, "counted": counted_screen_default });
export { __luxelScreens };
`;

test('LUXEL-W006 (ADR-073, owner decision 2026-12-23): the views whose load declares a pending value are those with a function written as a value in the load\'s own text', () => {
  assert.deepEqual([...pendingLoadViews(bundle, refs)].sort(), ['arrow', 'async-arrow', 'counted', 'fn']);
});

test('LUXEL-W006: a bundle with no load, or whose loads are all settled, names no view', () => {
  assert.deepEqual([...pendingLoadViews('', refs)], []);
  assert.deepEqual([...pendingLoadViews('var l = defineLoad(views.settled, async (ctx) => ctx.snapshot(1, { a: 1 }));', refs)], []);
  // A view the generated table does not know is not named.
  assert.deepEqual([...pendingLoadViews('var l = defineLoad(views.unknown, async (ctx) => ctx.snapshot(1, { a: () => 1 }));', refs)], []);
});
