// What luxel-host needs from the app. `data.loads` counts the runs of the view's load (the tests read it).
import { createMemorySessionStore } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';

export const sessionStore = createMemorySessionStore();
export const formatMoney = (cents) => String(cents);
export const data = { loads: 0 };
const store = createMemoryEventStore();
export const eventStore = {
  claims: store.claims,
  // P4 (ADR-068): the memory store's scope lock (a no-op: its writes run one at a time).
  lockScopes: store.lockScopes,
  lockScope: store.lockScope,
  discardEffects: store.discardEffects,
  appliedVersion: store.appliedVersion,
  read: (scope, work) => store.read(scope, () => work({ data })),
  write: (scope, work) => store.write(scope, () => work({ data })),
};
