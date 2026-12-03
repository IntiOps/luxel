// The handlers do what the test asks (read when they run): the bound is the framework's to enforce.
import { defineEvent, defineLoad, events, views } from '../.luxel/server.js';

type Counts = { data: { loads: number } };
const steps = () => (process.env['LINES_APP_STEPS'] ?? '+n1').split(',').filter(Boolean);

export const sheetLoad = defineLoad(views.sheet, async (ctx) => {
  (ctx.tx as Counts).data.loads += 1;
  return ctx.snapshot(0, { 'sheet.lines': [{ id: 'l1', qty: '1', note: '' }] });
});

// LINES_APP_STEPS: "+key" inserts a line, "-key" removes one (default: one insert of "n1").
const answer = <C extends { insert(path: 'sheet.lines', key: string, fields: { qty: string; note: string }, after: string): C; remove(path: 'sheet.lines', key: string): C }>(ctx: C): C => {
  let out: C | undefined;
  for (const step of steps()) out = step.startsWith('+') ? (out ?? ctx).insert('sheet.lines', step.slice(1), { qty: '1', note: '' }, '') : (out ?? ctx).remove('sheet.lines', step.slice(1));
  if (!out) throw new Error('nothing to do');
  return out;
};

export const sheetAdd = defineEvent(events.sheetAdd, async (_input, ctx) => answer(ctx));
export const sheetPush = defineEvent(events.sheetPush, async (_input, ctx) => answer(ctx));
