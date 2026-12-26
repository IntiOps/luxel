// The consumer check's server-side helpers (see ../src/screens/orders.screen.tsx): the public types an application
// names outside its screens, from the PACKED packages. The lower-level API (`LoadValues`, `CompleteOrPending`, a `LoadContext` built by
// hand in a test helper), the host's types, and the PostgreSQL stores. Type-checked by `npm run typecheck`; the
// build does not read this file.
import { type Bindings, buildApp, createMemorySessionStore, type HostConfig, readHostConfig } from '@luxel-framework/gateway';
import { createPgSessionStore, type PgPoolLike } from '@luxel-framework/postgres';
import { type CompleteOrPending, defineLoad, type LoadContext, type LoadValues, type Snapshot, viewRef } from '@luxel-framework/server';

export interface Orders {
  state: {
    'orders.filter': { type: 'text' };
    'orders.total': { type: 'money' };
    'orders.rows': { type: 'collection'; key: 'id'; fields: { customer: 'text'; amount: 'money' } };
  };
  messages: { paid: [string] };
  events: Record<never, never>;
}
const orders = viewRef<Orders>('orders');
const slowTotal = async (signal: AbortSignal): Promise<number> => (signal.aborted ? 0 : 2240);

/** Settled values (`LoadValues`): a value read back is the value itself. */
export function settledValues(): LoadValues<Orders> {
  return { 'orders.filter': '', 'orders.rows': [{ id: 'o1', customer: 'Ana', amount: 1250 }], 'orders.total': 1250 };
}
export const settledTotal = (values: LoadValues<Orders>): number => values['orders.total'] ?? 0;

/** The values of a load in parts (`CompleteOrPending`): the settled ones, with the total left pending. */
export function ordersValues(signal: AbortSignal): CompleteOrPending<Orders> {
  return { ...settledValues(), 'orders.total': () => slowTotal(signal) };
}
export const load = defineLoad(orders, async (ctx) => ctx.snapshot(1, ordersValues(ctx.signal)));

/** A test helper: a load's context built by hand, and a value read back from what the load gave. */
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
export async function totalOf(values: CompleteOrPending<Orders>): Promise<number> {
  const total = values['orders.total'];
  return typeof total === 'function' ? total() : (total ?? 0);
}

// The host: the bindings an app exports, typed; one node or several.
export const bindings = (pool?: PgPoolLike): Bindings => ({
  sessionStore: pool ? createPgSessionStore({ pool }) : createMemorySessionStore(),
});

type Built = ReturnType<typeof buildApp>;
type Module = Built['modules'] extends Map<string, infer M> ? M : never;
export const fakeModule = (name: string): Module => ({ name, url: `/_luxel/runtime/${name}.js`, integrity: 'sha384-AAAA', provides: [], brotli: 368 });
export function built(path: string): { app: Built; config: HostConfig } {
  const { config, dir } = readHostConfig(path);
  return { app: buildApp(config, dir), config };
}
