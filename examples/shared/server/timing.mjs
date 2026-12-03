// Server-time breakdown per page view (Sprint 6, Step 6; ADR-021). OFF unless
// LUXEL_SERVER_TIMING=1: measurements of record run without it, and a second pass with it gives the
// breakdown. Same span names for every implementation:
//   session   the session lookup (session.mjs)
//   query     the PostgreSQL work (the stores, the Luxel event store)
//   token     signing the view token (Luxel only)
//   projection | render   filling slots and assembling the page (Luxel) / the SSR or template
//             render (the remainder of the handler for the baselines)
//   compress  compressing the dynamic response
//   send      from the end of the response to the last byte handed to the socket
// One collector per process, shared through a well-known symbol: the lab's servers and the Luxel
// host each carry this same tiny implementation (packages/gateway/src/timing.ts), so neither
// imports the other's code. GET /__luxel_timing returns the aggregate and resets it.
import { AsyncLocalStorage } from 'node:async_hooks';

const KEY = Symbol.for('luxel.server-timing');

function create() {
  const enabled = process.env.LUXEL_SERVER_TIMING === '1';
  const als = new AsyncLocalStorage();
  let samples = [];
  return {
    enabled,
    /** Runs `fn` for one request; records its spans and total when the response finishes. */
    request(res, fn) {
      if (!enabled) return fn();
      const store = { started: performance.now(), spans: {}, endCalled: null };
      const end = res.end.bind(res);
      res.end = (...args) => {
        store.endCalled ??= performance.now();
        return end(...args);
      };
      res.once('finish', () => {
        const finished = performance.now();
        if (store.endCalled !== null) store.spans.send = (store.spans.send ?? 0) + (finished - store.endCalled);
        samples.push({ total: finished - store.started, spans: store.spans });
      });
      return als.run(store, fn);
    },
    /** Measures `fn` (sync or async) under `name` for the current request. */
    span(name, fn) {
      const store = enabled ? als.getStore() : undefined;
      if (!store) return fn();
      const t0 = performance.now();
      const add = () => {
        store.spans[name] = (store.spans[name] ?? 0) + (performance.now() - t0);
      };
      let result;
      try {
        result = fn();
      } catch (error) {
        add();
        throw error;
      }
      if (result && typeof result.then === 'function') return result.finally(add);
      add();
      return result;
    },
    /** The aggregate since the last dump: per span p50 and mean (ms), total, and the remainder. */
    dump() {
      const taken = samples;
      samples = [];
      const p50 = (xs) => {
        const s = [...xs].sort((a, b) => a - b);
        return s.length ? s[Math.ceil(s.length / 2) - 1] : null;
      };
      const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
      const names = [...new Set(taken.flatMap((s) => Object.keys(s.spans)))];
      const spans = Object.fromEntries(names.map((n) => [n, { p50: p50(taken.map((s) => s.spans[n] ?? 0)), mean: mean(taken.map((s) => s.spans[n] ?? 0)) }]));
      const remainder = taken.map((s) => s.total - Object.values(s.spans).reduce((a, b) => a + b, 0));
      return { count: taken.length, total: { p50: p50(taken.map((s) => s.total)), mean: mean(taken.map((s) => s.total)) }, spans, remainder: { p50: p50(remainder), mean: mean(remainder) } };
    },
  };
}

/** @returns {ReturnType<typeof create>} */
export function timing() {
  const g = /** @type {any} */ (globalThis);
  g[KEY] ??= create();
  return g[KEY];
}

/** Answers GET /__luxel_timing when enabled; returns true when it did. */
export function handleTimingRequest(req, res) {
  const t = timing();
  if (!t.enabled || (req.url ?? '').split('?')[0] !== '/__luxel_timing') return false;
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(t.dump()));
  return true;
}
