// The handlers return as many rows as the test asks for (read when they run): the declared bounds
// are the framework's to enforce, not the handler's.
import { defineEvent, defineLoad, events, views } from '../.luxel/server.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'Undecimber', 'Duodecimber'];
const count = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
// The rows as the transaction sees them (server/bindings.mjs): the base rows the test asks for, plus
// the rows a write stored, minus the rows a write deleted.
type List = 'months' | 'agencies';
type Tx = { kept: Record<List, string[]>; gone: Record<List, string[]>; data: { loads: number } };
const rowsOf = (tx: Tx, list: List, base: { id: string }[]) => [...tx.kept[list].map((id) => ({ id })), ...base].filter((row) => !tx.gone[list].includes(row.id));
const months = (tx: Tx) =>
  rowsOf(tx, 'months', MONTHS.slice(0, count('MONTHS_APP_MONTHS', 12)).map((_, i) => ({ id: `m${i + 1}` }))).map(({ id }) => ({ id, month: id.startsWith('m') ? (MONTHS[Number(id.slice(1)) - 1] as string) : 'Extra', total: '0.00' }));
const agencies = (tx: Tx) =>
  rowsOf(tx, 'agencies', Array.from({ length: count('MONTHS_APP_AGENCIES', 10) }, (_, i) => ({ id: `a${i + 1}` }))).map(({ id }) => ({ id, name: `Agency ${id}`, total: '0.00' }));

export const reportLoad = defineLoad(views.report, async (ctx) => {
  const tx = ctx.tx as Tx;
  tx.data.loads += 1;
  return ctx.snapshot(1, { 'report.months': months(tx), 'report.agencies': agencies(tx) });
});

// What a write did before it answered: the tests look for it after a refusal (`saved` is kept by the
// process, as a table would keep a row; the memory event store keeps the claim of each event id).
export const saved: string[] = [];

export const reportSync = defineEvent(events.reportSync, async (_input, ctx) =>
  then(ctx.sync(
    'report.months',
    months(ctx.tx as Tx).slice(0, 12).map((m) => m.id),
    MONTHS.slice(0, count('MONTHS_APP_SYNC', 12)).map((month, i) => ({ key: `m${i + 1}`, version: 1, fields: { month, total: `${i + 1}00.00` } })),
    ctx.seen,
  )),
);

// What follows a list given whole in the same answer: MONTHS_APP_THEN is a list of "+key" (insert)
// and "-key" (remove), applied after the sync or the set.
const then = <C extends { insert(path: 'report.months', key: string, fields: { month: string; total: string }, after: string): C; remove(path: 'report.months', key: string): C }>(changes: C): C => {
  let out = changes;
  for (const step of (process.env['MONTHS_APP_THEN'] ?? '').split(',').filter(Boolean)) out = step.startsWith('+') ? out.insert('report.months', step.slice(1), { month: 'Extra', total: '0.00' }, '') : out.remove('report.months', step.slice(1));
  return out;
};

// A write that stores rows and answers with item ops only (the list is not given whole):
// MONTHS_APP_INSERTS rows inserted (default 1) into MONTHS_APP_LIST (default months), after deleting
// the rows named in MONTHS_APP_DROP ("m12,m11").
export const reportAdd = defineEvent(events.reportAdd, async (_input, ctx) => {
  const tx = ctx.tx as Tx;
  const list = (process.env['MONTHS_APP_LIST'] ?? 'months') as List;
  const path = list === 'months' ? 'report.months' : 'report.agencies';
  const fields = (i: number) => (list === 'months' ? { month: `Extra ${i}`, total: '0.00' } : { name: `Extra ${i}`, total: '0.00' });
  // MONTHS_APP_NOSTORE=1: the handler answers without writing (an answer that is not the state's).
  const store = process.env['MONTHS_APP_NOSTORE'] !== '1';
  const stamp = tx.kept[list].length + tx.gone[list].length;
  let changes: ReturnType<typeof ctx.insert> | undefined;
  for (const id of (process.env['MONTHS_APP_DROP'] ?? '').split(',').filter(Boolean)) {
    if (store) tx.gone[list].push(id);
    changes = (changes ?? ctx).remove(path, id) as ReturnType<typeof ctx.insert>;
  }
  for (let i = 1; i <= count('MONTHS_APP_INSERTS', 1); i += 1) {
    const id = `x${stamp}n${i}`;
    if (store) tx.kept[list].push(id);
    changes = (changes ?? ctx).insert(path, id, fields(i) as never, '') as ReturnType<typeof ctx.insert>;
  }
  if (!changes) throw new Error('report.add: nothing to do');
  return changes;
});

export const reportSave = defineEvent(events.reportSave, async (_input, ctx) => {
  saved.push(ctx.eventId);
  if (process.env['MONTHS_APP_THROW'] === '1') throw new Error('the handler failed after its write');
  return ctx.set('report.months', months(ctx.tx as Tx)).set('report.agencies', agencies(ctx.tx as Tx));
});

export const reportRefresh = defineEvent(events.reportRefresh, async (_input, ctx) => then(ctx.set('report.months', months(ctx.tx as Tx)).set('report.agencies', agencies(ctx.tx as Tx))));
