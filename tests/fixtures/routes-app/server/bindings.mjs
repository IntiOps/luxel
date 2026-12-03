// What luxel-host needs from the fixture: sessions and events in memory.
import { createMemorySessionStore } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';

export const sessionStore = createMemorySessionStore();
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = {};
