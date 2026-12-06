// What luxel-host needs from the app: sessions and events in memory, and how money is formatted.
import { createMemorySessionStore } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';

export const sessionStore = createMemorySessionStore();
export const formatMoney = (cents) => String(cents);

// The app's rows, kept by the process as a table would: per list, the extra rows a write stored and
// the rows a write deleted. `loads` counts the runs of the view's load (the tests read it).
export const data = { kept: { months: [], agencies: [] }, gone: { months: [], agencies: [] }, loads: 0 };
const copy = () => ({ kept: { months: [...data.kept.months], agencies: [...data.kept.agencies] }, gone: { months: [...data.gone.months], agencies: [...data.gone.agencies] }, data });

// The memory event store, with a transaction over `data`: a handler works on a copy (ctx.tx), which
// replaces the rows only when the event's work ends without an error. A work that throws leaves the
// rows as they were (a rollback) and keeps no claim for its event id.
const claims = createMemoryEventStore();
export const eventStore = {
  claims: claims.claims,
  // P4 (ADR-068): the memory store's scope lock (a no-op: its writes run one at a time).
  lockScopes: claims.lockScopes,
  lockScope: claims.lockScope,
  discardEffects: claims.discardEffects,
  appliedVersion: claims.appliedVersion,
  read: (scope, work) => claims.read(scope, () => work(copy())),
  write: (scope, work) =>
    claims.write(scope, async () => {
      const tx = copy();
      const result = await work(tx);
      data.kept = tx.kept;
      data.gone = tx.gone;
      return result;
    }),
};
