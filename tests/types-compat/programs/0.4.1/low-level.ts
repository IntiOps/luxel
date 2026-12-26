// A consumer program written for 0.4.1: the lower-level API with a load that leaves a value pending
// (docs/guide/server.md, "A load may leave values pending"). The 0.4.1 release notes say that `LoadValues<V>`
// "admits a function for each path since 0.4.0" and that a value read back "may need a narrowing": this program
// annotates values that hold a pending function with it, reads one back with that narrowing, and also returns
// such values from a load with no annotation. FROZEN: never edited to follow a later version
// (tests/types-compat/README.md).
import { defineEvent, defineLoad, eventRef, type LoadContext, type LoadValues, type Snapshot, viewRef } from '@luxel-framework/server';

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

// ── Settled values annotated with LoadValues (as a 0.3.1 program did) ─────────────────────────────────
export function emptyValues(): LoadValues<Stock> {
  return { 'stock.filter': '', 'stock.items': [], 'stock.value': 0 };
}

export const loadEmpty = defineLoad(stock, async (ctx) => ctx.snapshot(1, emptyValues()));

// ── Values with a pending function, annotated with LoadValues, which 0.4.1 says admits one ────────────
export function stockValues(signal: AbortSignal): LoadValues<Stock> {
  return {
    'stock.filter': '',
    'stock.items': [{ sku: 'a1', name: 'Bolt', price: 250 }],
    'stock.value': () => slowValue(signal),
  };
}

export const loadAnnotated = defineLoad(stock, async (ctx) => ctx.snapshot(2, stockValues(ctx.signal)));

export const search = defineEvent(eventRef<Stock, 'stock.search'>('stock', 'stock.search'), async ({ filter }, ctx) =>
  ctx.set('stock.filter', filter).set('stock.value', slowValue(ctx.signal)),
);

export const clear = defineEvent(eventRef<Stock, 'stock.clear'>('stock', 'stock.clear'), async (_input, ctx) =>
  ctx.set('stock.filter', '').set('stock.value', 0),
);

// ── Test helpers ──────────────────────────────────────────────────────────────────────────────────────
export async function stockValueOf(values: LoadValues<Stock>): Promise<number> {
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
