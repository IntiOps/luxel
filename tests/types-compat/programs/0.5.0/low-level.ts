// A consumer program written for 0.5.0: the lower-level API with a load that leaves a value pending
// (docs/guide/server.md, "A load may leave values pending"). The 0.5.0 release notes say that `LoadValues<V>` is
// the settled values of a load again and that values holding a pending function are annotated with
// `CompleteOrPending<V>`: this program annotates settled values with the first and values in parts with the
// second, gives both to `ctx.snapshot`, reads a settled value back as the value itself and a value in parts
// with a narrowing, and also returns values in parts from a load with no annotation.
// FROZEN: never edited to follow a later version (tests/types-compat/README.md).
import { type CompleteOrPending, defineEvent, defineLoad, eventRef, type LoadContext, type LoadValues, type Snapshot, viewRef } from '@luxel-framework/server';

export interface Stock {
  state: {
    'stock.filter': { type: 'text' };
    'stock.value': { type: 'money' };
    'stock.items': { type: 'collection'; key: 'sku'; fields: { name: 'text'; price: 'money' } };
  };
  messages: { saved: [string] };
  events: {
    'stock.search': { inputs: { filter: string }; param: false; read: true };
    'stock.clear': { inputs: Record<string, never>; param: false };
  };
}
const stock = viewRef<Stock>('stock');
const slowValue = async (signal: AbortSignal): Promise<number> => (signal.aborted ? 0 : 99900);

// ── No annotation: the values go to ctx.snapshot directly, or are returned from the load as they are ──
export const load = defineLoad(stock, async (ctx) =>
  ctx.snapshot(3, {
    'stock.filter': '',
    'stock.items': [{ sku: 'a1', name: 'Bolt', price: 250 }],
    'stock.value': () => slowValue(ctx.signal),
  }),
);

export const loadPlain = defineLoad(stock, async (ctx) => ({
  'stock.filter': '',
  'stock.items': [],
  'stock.value': () => slowValue(ctx.signal),
}));

// ── Settled values, annotated with LoadValues: none is a function ─────────────────────────────────────
export function emptyValues(): LoadValues<Stock> {
  return { 'stock.filter': '', 'stock.items': [], 'stock.value': 0 };
}

export const loadEmpty = defineLoad(stock, async (ctx) => ctx.snapshot(1, emptyValues()));

// ── Values in parts, annotated with CompleteOrPending, as the 0.5.0 notes tell a program to ───────────
export function stockValues(signal: AbortSignal): CompleteOrPending<Stock> {
  return {
    'stock.filter': '',
    'stock.items': [{ sku: 'a1', name: 'Bolt', price: 250 }],
    'stock.value': () => slowValue(signal),
  };
}

// Settled values are values in parts too: the settled ones, with one left pending.
export function stockValuesFrom(signal: AbortSignal): CompleteOrPending<Stock> {
  return { ...emptyValues(), 'stock.value': () => slowValue(signal) };
}

export const settledAsInParts: CompleteOrPending<Stock> = emptyValues();

export const loadAnnotated = defineLoad(stock, async (ctx) => ctx.snapshot(2, stockValues(ctx.signal)));
export const loadFromSettled = defineLoad(stock, async (ctx) => ctx.snapshot(2, stockValuesFrom(ctx.signal)));

export const search = defineEvent(eventRef<Stock, 'stock.search'>('stock', 'stock.search'), async ({ filter }, ctx) =>
  ctx.set('stock.filter', filter).set('stock.value', slowValue(ctx.signal)),
);

export const clear = defineEvent(eventRef<Stock, 'stock.clear'>('stock', 'stock.clear'), async (_input, ctx) =>
  ctx.set('stock.filter', '').set('stock.value', 0),
);

// ── Test helpers ──────────────────────────────────────────────────────────────────────────────────────
/** A settled value read back is the value itself. */
export const settledValueOf = (values: LoadValues<Stock>): number => values['stock.value'] ?? 0;

/** A value in parts read back is the value or the function that gives it. */
export async function stockValueOf(values: CompleteOrPending<Stock>): Promise<number> {
  const value = values['stock.value'];
  return typeof value === 'function' ? value() : (value ?? 0);
}

export function filterOf(values: LoadValues<Stock>): string {
  const filter = values['stock.filter'];
  return typeof filter === 'string' ? filter : '';
}

export function fakeContext(userId: string): LoadContext<Stock> {
  return {
    session: { id: 's1', userId },
    tx: undefined,
    lang: 'en',
    signal: new AbortController().signal,
    message: (message, ...args) => ({ message, args }) as never,
    plural: (key, count, ...args) => ({ message: `${key}.${count === 1 ? 'one' : 'other'}`, args }) as never,
    snapshot: (version, values) => ({ version, values }) as unknown as Snapshot<Stock>,
  };
}
