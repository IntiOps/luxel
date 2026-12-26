// A consumer program written for 0.3.1: the lower-level API of @luxel-framework/server (docs/guide/server.md,
// reference/api.md), with a view's types written as `luxel build` generates them. A load that returns
// `LoadValues`, a function that builds them, and a test helper that reads them back and hand-builds a
// `LoadContext`. FROZEN: never edited to follow a later version (tests/types-compat/README.md).
import { defineEvent, defineLoad, eventRef, type LoadContext, type LoadValues, type Snapshot, viewRef } from '@luxel-framework/server';

/** View "orders", as generated in .luxel/server.ts. */
export interface Orders {
  state: {
    'orders.filter': { type: 'text' };
    'orders.total': { type: 'money' };
    'orders.rows': { type: 'collection'; key: 'id'; fields: { customer: 'text'; amount: 'money' } };
  };
  messages: {
    saved: [string];
    none: [];
  };
  events: {
    'orders.search': { inputs: { filter: string }; param: false; read: true };
    'order.pay': { inputs: Record<never, never>; param: true };
  };
}
const orders = viewRef<Orders>('orders');

/** The values of a load, built outside it. */
export function ordersValues(filter: string): LoadValues<Orders> {
  return {
    'orders.filter': filter,
    'orders.total': 1250,
    'orders.rows': [{ id: 'o1', customer: 'Ana', amount: 1250 }],
  };
}

export const load = defineLoad(orders, async (ctx) => ctx.snapshot(1, ordersValues('')));
export const plainLoad = defineLoad(orders, async () => ordersValues(''));

export const search = defineEvent(eventRef<Orders, 'orders.search'>('orders', 'orders.search'), async ({ filter }, ctx) => ctx.set('orders.filter', filter).set('orders.total', 0));
export const pay = defineEvent(eventRef<Orders, 'order.pay'>('orders', 'order.pay'), async (_input, ctx) => {
  const paid: string = ctx.param;
  return ctx.set('orders.total', 0).success('saved', paid);
});

// ── A test helper ─────────────────────────────────────────────────────────────────────────────────────
// It reads a load's values back: in 0.3.1 a value of `LoadValues` is the value itself.
export function totalOf(values: LoadValues<Orders>): number {
  const total: number | undefined = values['orders.total'];
  return total ?? 0;
}

// It runs a load function against a context built by hand, with every member the 0.3.1 interface has.
export function fakeContext(userId: string): LoadContext<Orders> {
  return {
    session: { id: 's1', userId },
    tx: undefined,
    lang: 'en',
    message: (message, ...args) => ({ message, args }) as never,
    plural: (key, count, ...args) => ({ message: `${key}.${count === 1 ? 'one' : 'other'}`, args }) as never,
    snapshot: (version, values) => ({ version, values }) as unknown as Snapshot<Orders>,
  };
}

export async function runLoad(fn: (ctx: LoadContext<Orders>) => Promise<LoadValues<Orders> | Snapshot<Orders>>): Promise<number> {
  const result = await fn(fakeContext('u1'));
  return 'orders.total' in result ? totalOf(result as LoadValues<Orders>) : 0;
}
