// The documentation site's bindings: no users, no data. Every page is a static public view and every
// event is a read that answers with the page to go to.
import { createMemorySessionStore, createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';

export const sessionStore = createMemorySessionStore();
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = {};

// A static view's events pass the per-address limit of public forms, made for sign-in forms (a burst
// of 10, then one every 6 s). Moving between documentation pages protects no account: a reader may
// click through 60 pages at once, then two per second.
export const publicRateLimiter = createRateLimiter({ capacity: 60, refillPerSecond: 2 });
