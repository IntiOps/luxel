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

// 0.5.0 (ADR-073 amendment 4): the shape of what the load gives to `ctx.snapshot`, from the bundle's syntax tree.
const shapes = new Map(['inline', 'local', 'top', 'imported', 'declared', 'shorthand', 'method', 'either', 'made', 'member', 'object', 'spread', 'nested', 'loadByName', 'alias', 'settledName', 'argument', 'opaqueCall', 'external', 'shadow'].map((name) => [name, name]));
const structural = `
import { defineLoad } from "@luxel-framework/server";
import { fromPackage } from "some-package";
// A function imported from a file of the app: bundled, it is a binding at the top of the bundle.
var slowTotal = (signal) => countText(pool, signal);
function declaredTotal() { return countText(pool); }
var sameTotal = slowTotal;
var label = "a text";
var maker = (pool2) => () => countText(pool2);
function blockMaker(pool2) { if (!pool2) return () => "none"; return async () => countText(pool2); }
var notAMaker = (pool2) => countText(pool2);
var sources = { total: () => countText(pool), label: "settled" };
var ledgerLoad = async (ctx) => ctx.snapshot(1, { total: slowTotal });
var inline = defineLoad(views.inline, async (ctx) => ctx.snapshot(1, { total: () => countText(pool) }));
var local = defineLoad(views.local, async (ctx) => {
  const total = (signal) => countText(pool, signal);
  return ctx.snapshot(1, { line: "x", "a.total": total });
});
var top = defineLoad(views.top, async (ctx) => ctx.snapshot(1, { total: slowTotal }));
var imported = defineLoad(views.imported, async (ctx) => ctx.snapshot(1, { line: label, total: sameTotal }));
var declared = defineLoad(views.declared, async (ctx) => ctx.snapshot(1, { total: declaredTotal }));
var shorthand = defineLoad(views.shorthand, async (ctx) => {
  const total = async () => countText(pool);
  return ctx.snapshot(1, { line: "x", total });
});
var method = defineLoad(views.method, async (ctx) => ctx.snapshot(1, { total() { return countText(pool); } }));
var either = defineLoad(views.either, async (ctx) => ctx.snapshot(1, { total: ctx.session ? slowTotal : "0" }));
var made = defineLoad(views.made, async (ctx) => ctx.snapshot(1, { total: maker(pool), other: blockMaker(pool) }));
var member = defineLoad(views.member, async (ctx) => ctx.snapshot(1, { total: sources.total }));
var object = defineLoad(views.object, async (ctx) => {
  const values = { line: "x", total: slowTotal };
  return ctx.snapshot(1, values);
});
var spread = defineLoad(views.spread, async (ctx) => ctx.snapshot(1, { line: "x", ...sources }));
var nested = defineLoad(views.nested, async (ctx) => ctx.snapshot(1, { account: { total: () => countText(pool) } }));
var loadByName = defineLoad(views.loadByName, ledgerLoad);
var alias = defineLoad(views.alias, async (ctx) => { const later = sameTotal; return ctx.snapshot(1, { total: later }); });
// Settled, however they are written.
var settledName = defineLoad(views.settledName, async (ctx) => ctx.snapshot(1, { line: label, total: sources.label, rows: await notAMaker(pool) }));
var argument = defineLoad(views.argument, async (ctx) => ctx.snapshot(1, { rows: list.map(slowTotal), total: String(list.filter((row) => row.ok).length) }));
// Pending when it runs, and nothing in the bundle says so: not named (the host logs it).
var opaqueCall = defineLoad(views.opaqueCall, async (ctx) => ctx.snapshot(1, { total: notAMaker(pool), other: pick("total") }));
var external = defineLoad(views.external, async (ctx) => ctx.snapshot(1, { total: fromPackage }));
// A name bound twice in the load is not followed.
var shadow = defineLoad(views.shadow, async (ctx) => {
  const total = "now";
  const inner = () => { const total = () => 1; return total; };
  return ctx.snapshot(1, { total });
});
`;

test('LUXEL-W006 (0.5.0): a function in place, by name (in the load, at the top of the bundle, imported and bundled, declared), as shorthand or a method names the view', () => {
  const named = pendingLoadViews(structural, shapes);
  for (const view of ['inline', 'local', 'top', 'imported', 'declared', 'shorthand', 'method']) assert.ok(named.has(view), view);
});

test('LUXEL-W006 (0.5.0): either side of a condition, a bundled function that returns a function, a member, an object by name, a spread, a nested object, a load given by name', () => {
  const named = pendingLoadViews(structural, shapes);
  for (const view of ['either', 'made', 'member', 'object', 'spread', 'nested', 'loadByName', 'alias']) assert.ok(named.has(view), view);
});

test('LUXEL-W006 (0.5.0): no pending value names no view; what only the run can tell is not guessed', () => {
  const named = pendingLoadViews(structural, shapes);
  for (const view of ['settledName', 'argument']) assert.ok(!named.has(view), `${view} is settled`);
  // Known limit: a value from a call that is not a bundled function returning a function, a function of a package.
  for (const view of ['opaqueCall', 'external', 'shadow']) assert.ok(!named.has(view), `${view} is not seen`);
  assert.equal(named.size, 15);
});

test('LUXEL-W006 (0.5.0): a bundle that does not parse names no view', () => {
  assert.deepEqual([...pendingLoadViews('var l = defineLoad(views.inline, async (ctx) => ctx.snapshot(1, { total: () => 1 });', shapes)], []);
});

test('LUXEL-W006 (0.5.0): a function exported by a JavaScript file of the app that the bundle imports is seen one step away; anything else of that file is not', () => {
  const bundle2 = `
import { defineLoad } from "@luxel-framework/server";
import { slowTotal, renamed as other, label, indirect } from "../server/totals.mjs";
import fallback from "../server/fallback.mjs";
import { missing } from "../server/absent.mjs";
import { typed } from "../server/typed.ts";
var a = defineLoad(views.inline, async (ctx) => ctx.snapshot(1, { total: slowTotal }));
var b = defineLoad(views.local, async (ctx) => ctx.snapshot(1, { total: other }));
var c = defineLoad(views.top, async (ctx) => ctx.snapshot(1, { total: fallback }));
var d = defineLoad(views.settledName, async (ctx) => ctx.snapshot(1, { total: label }));
var e = defineLoad(views.opaqueCall, async (ctx) => ctx.snapshot(1, { total: indirect }));
var f = defineLoad(views.external, async (ctx) => ctx.snapshot(1, { total: missing, other: typed }));
`;
  const files: Record<string, string> = {
    '../server/totals.mjs': 'export const slowTotal = () => 1;\nfunction later() { return 2; }\nconst same = later;\nexport { later as renamed, same as indirect };\nexport const label = "text";\n',
    '../server/fallback.mjs': 'export default async function () { return 3; }\n',
    '../server/typed.ts': 'export const typed = (): string => "4";\n',
  };
  const asked: string[] = [];
  const named = pendingLoadViews(bundle2, shapes, (specifier) => {
    asked.push(specifier);
    return files[specifier];
  });
  assert.deepEqual([...named].sort(), ['inline', 'local', 'top']);
  // Each file is read once, and only files given by a relative path.
  assert.deepEqual(asked.sort(), ['../server/absent.mjs', '../server/fallback.mjs', '../server/totals.mjs', '../server/typed.ts']);
  // Without a reader nothing of another file is known.
  assert.deepEqual([...pendingLoadViews(bundle2, shapes)], []);
});
