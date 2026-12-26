// A consumer program written for 0.4.0: the lower-level API with a load in parts (docs/guide/server.md), and a
// test helper that hand-builds a `LoadContext` with the `signal` 0.4.0 added and reads `LoadValues` back knowing a
// value may be pending. FROZEN: never edited to follow a later version (tests/types-compat/README.md).
import { defineEvent, defineLoad, eventRef, type LoadContext, type LoadValues, type Snapshot, viewRef } from '@luxel-framework/server';

export interface Orders {
  state: {
    'orders.filter': { type: 'text' };
    'orders.total': { type: 'money' };
    'orders.rows': { type: 'collection'; key: 'id'; fields: { customer: 'text'; amount: 'money' } };
  };
  messages: { saved: [string] };
  events: {
    'orders.search': { inputs: { filter: string }; param: false; read: true };
  };
}
const orders = viewRef<Orders>('orders');
const slowTotal = async (signal: AbortSignal): Promise<number> => (signal.aborted ? 0 : 1250);

export function ordersValues(signal: AbortSignal): LoadValues<Orders> {
  return {
    'orders.filter': '',
    'orders.rows': [{ id: 'o1', customer: 'Ana', amount: 1250 }],
    'orders.total': () => slowTotal(signal),
  };
}

export const load = defineLoad(orders, async (ctx) => ctx.snapshot(1, ordersValues(ctx.signal)));

export const search = defineEvent(eventRef<Orders, 'orders.search'>('orders', 'orders.search'), async ({ filter }, ctx) =>
  ctx.set('orders.filter', filter).set('orders.total', slowTotal(ctx.signal)),
);

// ── A test helper ─────────────────────────────────────────────────────────────────────────────────────
export async function totalOf(values: LoadValues<Orders>): Promise<number> {
  const total = values['orders.total'];
  return typeof total === 'function' ? total() : (total ?? 0);
}

export function fakeContext(userId: string): LoadContext<Orders> {
  return {
    session: { id: 's1', userId },
    tx: undefined,
    lang: 'en',
    signal: new AbortController().signal,
    message: (message, ...args) => ({ message, args }) as never,
    plural: (key, count, ...args) => ({ message: `${key}.${count === 1 ? 'one' : 'other'}`, args }) as never,
    snapshot: (version, values) => ({ version, values }) as unknown as Snapshot<Orders>,
  };
}
